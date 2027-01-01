// Operational monitoring and incident records. Values stored here are real
// measurements from requests, jobs, backups and payment callbacks. No uptime
// percentage is invented.

import { recordAudit } from '../audit/log'
import { first, newId, nowIso } from '../db/client'

export type Severity = 'info' | 'warning' | 'high' | 'critical'

export interface IncidentInput {
  fingerprint: string
  severity: Severity
  title: string
  detail?: Record<string, unknown>
  actor?: { id?: string | null; email?: string | null } | null
  request?: Request
}

export interface IncidentRow {
  id: string
  fingerprint: string
  severity: Severity
  status: 'open' | 'resolved'
  title: string
  detail: string
  occurrences: number
  first_seen_at: string
  last_seen_at: string
  resolved_at: string | null
  resolved_by: string | null
  alert_status: string
  alerted_at: string | null
}

/**
 * Opens an incident, or increments the open incident with the same
 * fingerprint. An unresolved incident produces one alert/audit entry only;
 * repeats are counted without sending duplicate notifications.
 */
export async function reportIncident(db: D1Database, input: IncidentInput): Promise<IncidentRow> {
  const now = nowIso()
  const detail = JSON.stringify(input.detail ?? {})
  const existing = await first<IncidentRow>(
    db,
    "SELECT * FROM system_incidents WHERE fingerprint = ? AND status = 'open' LIMIT 1",
    input.fingerprint,
  )
  if (existing) {
    await db
      .prepare('UPDATE system_incidents SET occurrences = occurrences + 1, last_seen_at = ?, severity = ?, detail = ? WHERE id = ?')
      .bind(now, input.severity, detail, existing.id)
      .run()
    return { ...existing, occurrences: existing.occurrences + 1, last_seen_at: now, detail }
  }

  const id = newId()
  try {
    await db
      .prepare(
        `INSERT INTO system_incidents (id, fingerprint, severity, status, title, detail, occurrences, first_seen_at, last_seen_at, alert_status, alerted_at)
         VALUES (?, ?, ?, 'open', ?, ?, 1, ?, ?, 'recorded', ?)`,
      )
      .bind(id, input.fingerprint, input.severity, input.title, detail, now, now, now)
      .run()
  } catch {
    // Concurrent insert on the open-fingerprint unique index: update the winner.
    const winner = await first<IncidentRow>(db, "SELECT * FROM system_incidents WHERE fingerprint = ? AND status = 'open' LIMIT 1", input.fingerprint)
    if (winner) {
      await db.prepare('UPDATE system_incidents SET occurrences = occurrences + 1, last_seen_at = ? WHERE id = ?').bind(now, winner.id).run()
      return { ...winner, occurrences: winner.occurrences + 1, last_seen_at: now }
    }
    throw new Error('Could not record incident.')
  }

  // Alerts use the existing append-only audit trail (one entry per incident,
  // never one per repeat) and the security event table for the dashboard.
  await recordAudit(db, {
    action: 'security.incident_opened',
    actor: input.actor ?? null,
    entityType: 'incident',
    entityId: id,
    outcome: 'failure',
    metadata: { fingerprint: input.fingerprint, severity: input.severity, title: input.title, ...(input.detail ?? {}) },
    request: input.request,
  })
  await recordSecurityEvent(db, {
    kind: 'incident',
    severity: input.severity,
    summary: input.title,
    detail: { incidentId: id, fingerprint: input.fingerprint },
  })
  return (await first<IncidentRow>(db, 'SELECT * FROM system_incidents WHERE id = ?', id))!
}

export async function resolveIncident(db: D1Database, id: string, adminId: string): Promise<IncidentRow | null> {
  const now = nowIso()
  const result = await db
    .prepare("UPDATE system_incidents SET status = 'resolved', resolved_at = ?, resolved_by = ? WHERE id = ? AND status = 'open'")
    .bind(now, adminId, id)
    .run()
  if (!(result.meta?.changes ?? 0)) return null
  const row = await first<IncidentRow>(db, 'SELECT * FROM system_incidents WHERE id = ?', id)
  await recordAudit(db, {
    action: 'security.incident_resolved',
    actor: { id: adminId },
    entityType: 'incident',
    entityId: id,
    metadata: { title: row?.title ?? null },
  })
  return row
}

export async function recordSecurityEvent(
  db: D1Database,
  event: { kind: string; severity: Severity; summary: string; detail?: Record<string, unknown> },
): Promise<void> {
  try {
    const sanitised = JSON.stringify(event.detail ?? {})
    await db
      .prepare('INSERT INTO security_events (id, kind, severity, summary, detail, created_at) VALUES (?, ?, ?, ?, ?, ?)')
      .bind(newId(), event.kind, event.severity, event.summary.slice(0, 300), sanitised, nowIso())
      .run()
  } catch {
    // Monitoring must not break the request.
  }
}

function pathGroup(pathname: string): string {
  const parts = pathname.split('/').filter(Boolean)
  if (parts.length === 0) return '/'
  if (parts[0] === 'api') {
    if (parts[1] === 'admin') return `/api/admin/${parts[2] ?? ''}`.slice(0, 80)
    if (parts[1] === 'public') return `/api/public/${parts[2] ?? ''}`.slice(0, 80)
    if (parts[1] === 'internal') return `/api/internal/${parts[2] ?? ''}`.slice(0, 80)
    return `/api/${parts[1] ?? ''}`.slice(0, 80)
  }
  return `/${parts[0]}`.slice(0, 80)
}

interface PendingRequestBucket {
  bucketStart: string
  group: string
  statusClass: string
  count: number
  durationMs: number
}

// Requests are counted in memory and written once per path group per minute.
// Writing on every request spent about a quarter of the daily D1 row writes on
// admin polling alone. A finished minute is flushed by the first request of the
// next minute (through waitUntil), so idle minutes write nothing.
const pendingRequestBuckets = new Map<string, PendingRequestBucket>()

/** Adds one request to a minute bucket. Only aggregate counts are stored. */
export async function recordApiRequest(
  db: D1Database,
  input: { path: string; status: number; durationMs: number },
): Promise<void> {
  // Liveness probes are polled often and must not write at all.
  if (input.path === '/api/health' || input.path === '/api/health/db') return
  try {
    const minute = Math.floor(Date.now() / 60000) * 60000
    const bucketStart = new Date(minute).toISOString()
    const group = pathGroup(input.path)
    const statusClass = `${Math.floor(input.status / 100)}xx`
    const key = `${bucketStart}|${group}|${statusClass}`
    const durationMs = Math.max(0, Math.round(input.durationMs))
    const current = pendingRequestBuckets.get(key)
    if (current) {
      current.count += 1
      current.durationMs += durationMs
    } else {
      pendingRequestBuckets.set(key, { bucketStart, group, statusClass, count: 1, durationMs })
    }
    const finished: PendingRequestBucket[] = []
    for (const [bucketKey, entry] of pendingRequestBuckets) {
      if (entry.bucketStart === bucketStart) continue
      finished.push(entry)
      pendingRequestBuckets.delete(bucketKey)
    }
    if (finished.length === 0) return
    const statement = db.prepare(
      `INSERT INTO api_request_buckets (bucket_start, path_group, status_class, count, duration_ms_total)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(bucket_start, path_group, status_class) DO UPDATE SET
         count = count + excluded.count, duration_ms_total = duration_ms_total + excluded.duration_ms_total`,
    )
    await db.batch(
      finished.map((entry) =>
        statement.bind(entry.bucketStart, entry.group, entry.statusClass, entry.count, entry.durationMs),
      ),
    )
  } catch {
    // Metrics must never break the response.
  }
}

export interface HealthIncident {
  id: string
  fingerprint: string
  severity: Severity
  status: 'open' | 'resolved'
  title: string
  occurrences: number
  firstSeenAt: string
  lastSeenAt: string
  resolvedAt: string | null
  resolvedBy: string | null
}

export function mapIncident(row: IncidentRow): HealthIncident {
  return {
    id: row.id,
    fingerprint: row.fingerprint,
    severity: row.severity,
    status: row.status,
    title: row.title,
    occurrences: row.occurrences,
    firstSeenAt: row.first_seen_at,
    lastSeenAt: row.last_seen_at,
    resolvedAt: row.resolved_at,
    resolvedBy: row.resolved_by,
  }
}
