// Administrator system health, incident and backup monitoring API.
// Every value is read live from the database, storage binding or clock; no
// uptime percentage or synthetic status is generated.
import { Hono } from 'hono'

import { recordAudit } from '../audit/log'
import { requireWrite, type AdminEnv } from '../auth/guard'
import { all, first, requireDb } from '../db/client'
import { getMigrationStatus } from '../db/migrator'
import type { Env } from '../env'
import { ApiError, handleApiError } from '../http/errors'
import { jsonOk } from '../http/responses'
import { jobCounts, listJobs, dueJobCount } from '../jobs/queue'
import { BACKUP_MAX_AGE_HOURS, runBackup, verifyBackup, type BackupRunRow } from '../ops/backup'
import { mapIncident, resolveIncident, type IncidentRow, type Severity } from '../ops/monitor'

async function safeCount(db: D1Database, sql: string, ...params: unknown[]): Promise<number | null> {
  try {
    const row = await first<{ n: number }>(db, sql, ...params)
    return row?.n ?? 0
  } catch {
    return null
  }
}

function mapBackup(row: BackupRunRow) {
  return {
    id: row.id,
    status: row.status,
    storageKey: row.storage_key,
    checksum: row.checksum,
    sizeBytes: row.size_bytes,
    tableCount: row.table_count,
    rowCount: row.row_count,
    verification: row.verification,
    error: row.error,
    triggeredBy: row.triggered_by,
    startedAt: row.started_at,
    finishedAt: row.finished_at,
    verifiedAt: row.verified_at,
    prunedAt: row.pruned_at,
    assetCount: row.asset_count,
    assetBytes: row.asset_bytes,
    assetChecksum: row.asset_checksum,
  }
}

function mapEvent(row: any) {
  return {
    id: row.id,
    kind: row.kind,
    severity: row.severity as Severity,
    summary: row.summary,
    detail: (() => { try { return JSON.parse(row.detail) } catch { return {} } })(),
    createdAt: row.created_at,
  }
}

async function buildHealth(env: Env) {
  const db = requireDb(env)
  const now = new Date()
  const since24h = new Date(now.getTime() - 24 * 60 * 60 * 1000).toISOString()
  const bucketSince = new Date(Math.floor((now.getTime() - 24 * 60 * 60 * 1000) / 60000) * 60000).toISOString()

  // Database measured live.
  const dbStarted = Date.now()
  let dbReachable = true
  let dbError: string | null = null
  let migrations: Awaited<ReturnType<typeof getMigrationStatus>> | null = null
  try {
    await db.prepare('SELECT 1 AS ok').first()
    migrations = await getMigrationStatus(db)
  } catch (error) {
    dbReachable = false
    dbError = error instanceof Error ? error.message : String(error)
  }
  const dbLatencyMs = Date.now() - dbStarted

  const [
    jobs,
    due,
    failedRecent,
    oldestFailed,
    mpesaPending,
    mpesaFailed,
    mpesaCompleted,
    purchasesFailed,
    authFailures,
    rateLimited,
    incidentsOpen,
    incidentsRecent,
    backups,
    securityEvents,
    requestTotals,
  ] = await Promise.all([
    jobCounts(db).catch(() => ({ queued: 0, running: 0, succeeded: 0, failed: 0, canceled: 0 })),
    dueJobCount(db).catch(() => 0),
    safeCount(db, "SELECT COUNT(*) AS n FROM jobs WHERE status = 'failed' AND updated_at >= ?", since24h),
    first<{ at: string | null }>(db, "SELECT MIN(updated_at) AS at FROM jobs WHERE status = 'failed'").catch(() => null),
    safeCount(db, "SELECT COUNT(*) AS n FROM megapay_transactions WHERE status = 'pending'"),
    safeCount(db, "SELECT COUNT(*) AS n FROM megapay_transactions WHERE status = 'failed'"),
    safeCount(db, "SELECT COUNT(*) AS n FROM megapay_transactions WHERE status = 'completed'"),
    safeCount(db, "SELECT COUNT(*) AS n FROM website_purchases WHERE status = 'failed'"),
    safeCount(db, "SELECT COUNT(*) AS n FROM audit_log WHERE action = 'admin.password_login_failed' AND created_at >= ?", since24h),
    safeCount(db, "SELECT COUNT(*) AS n FROM audit_log WHERE action = 'security.auth_rate_limited' AND created_at >= ?", since24h),
    all<IncidentRow>(db, "SELECT * FROM system_incidents WHERE status = 'open' ORDER BY CASE severity WHEN 'critical' THEN 0 WHEN 'high' THEN 1 WHEN 'warning' THEN 2 ELSE 3 END, last_seen_at DESC LIMIT 100").catch(() => []),
    all<IncidentRow>(db, 'SELECT * FROM system_incidents ORDER BY last_seen_at DESC LIMIT 20').catch(() => []),
    all<BackupRunRow>(db, 'SELECT * FROM backup_runs ORDER BY started_at DESC LIMIT 20').catch(() => []),
    all<any>(db, 'SELECT * FROM security_events ORDER BY created_at DESC LIMIT 30').catch(() => []),
    all<{ status_class: string; count: number; duration_ms_total: number }>(
      db,
      'SELECT status_class, SUM(count) AS count, SUM(duration_ms_total) AS duration_ms_total FROM api_request_buckets WHERE bucket_start >= ? GROUP BY status_class',
      bucketSince,
    ).catch(() => []),
  ])

  const emailFailed = await safeCount(db, "SELECT COUNT(*) AS n FROM email_messages WHERE status = 'failed'")
  const whatsappFailed = await safeCount(db, "SELECT COUNT(*) AS n FROM whatsapp_messages WHERE status = 'failed'")
  const emailAccepted = await safeCount(db, "SELECT COUNT(*) AS n FROM email_messages WHERE status IN ('accepted', 'delivered')")
  const whatsappSent = await safeCount(db, "SELECT COUNT(*) AS n FROM whatsapp_messages WHERE status IN ('sent', 'delivered')")

  const recentFailedJobs = await listJobs(db, { status: 'failed', limit: 10 }).catch(() => [])

  let totalRequests = 0
  let totalErrors = 0
  let totalServerErrors = 0
  let durationTotal = 0
  for (const row of requestTotals) {
    const count = Number(row.count ?? 0)
    totalRequests += count
    durationTotal += Number(row.duration_ms_total ?? 0)
    if (row.status_class === '4xx') totalErrors += count
    if (row.status_class === '5xx') { totalErrors += count; totalServerErrors += count }
  }
  const apiErrors24h = totalErrors
  const apiErrorRate24h = totalRequests > 0 ? Math.round((totalErrors / totalRequests) * 10000) / 100 : null
  const apiServerErrorRate24h = totalRequests > 0 ? Math.round((totalServerErrors / totalRequests) * 10000) / 100 : null
  const avgDurationMs24h = totalRequests > 0 ? Math.round((durationTotal / totalRequests) * 10) / 10 : null

  const lastSuccess = backups.find((run) => run.status === 'succeeded' && run.verified_at && !run.pruned_at) ?? null
  const backupAgeHours = lastSuccess ? (now.getTime() - Date.parse(lastSuccess.verified_at ?? lastSuccess.finished_at ?? lastSuccess.started_at)) / 3600000 : null
  const backupHealthy = Boolean(lastSuccess) && backupAgeHours !== null && backupAgeHours <= BACKUP_MAX_AGE_HOURS

  const incidents = incidentsOpen.map(mapIncident)
  const criticalOpen = incidents.some((incident) => incident.severity === 'critical' || incident.severity === 'high')
  const backupLastFailed = backups[0]?.status === 'failed'
  const status = !dbReachable
    ? 'unavailable'
    : criticalOpen || !backupHealthy || (failedRecent ?? 0) > 0 || backupLastFailed
      ? 'degraded'
      : 'operational'

  return {
    generatedAt: now.toISOString(),
    status,
    limits: {
      backupRetentionRuns: 30,
      backupMaxAgeHours: BACKUP_MAX_AGE_HOURS,
      note: 'Counts and latencies are live measurements. There is no historical uptime percentage. Database and R2 limits still apply.',
    },
    app: {
      appEnv: env.APP_ENV ?? 'unknown',
      origin: env.APP_ORIGIN ?? null,
      authConfigured: Boolean(env.ADMIN_PASSWORD?.trim()),
      timezone: env.BUSINESS_TIMEZONE ?? 'Africa/Nairobi',
    },
    database: {
      configured: Boolean(env.DB),
      reachable: dbReachable,
      latencyMs: dbLatencyMs,
      error: dbError,
      migrations: migrations
        ? { applied: migrations.applied.length, pending: migrations.pending.length, drifted: migrations.drifted.length, latest: migrations.latest }
        : null,
    },
    storage: {
      configured: Boolean(env.FILES),
      backupStorage: Boolean(env.FILES),
      status: env.FILES ? 'configured' : 'not_configured',
    },
    jobs: {
      counts: jobs,
      due,
      failedLast24h: failedRecent,
      oldestFailedAt: oldestFailed?.at ?? null,
      recentFailed: recentFailedJobs.map((job) => ({
        id: job.id,
        type: job.type,
        attempts: job.attempts,
        maxAttempts: job.max_attempts,
        lastError: job.last_error,
        updatedAt: job.updated_at,
      })),
    },
    api: {
      windowHours: 24,
      requests: totalRequests,
      errors: apiErrors24h,
      serverErrors: totalServerErrors,
      errorRatePercent: apiErrorRate24h,
      serverErrorRatePercent: apiServerErrorRate24h,
      avgDurationMs: avgDurationMs24h,
    },
    auth: {
      failedLogins24h: authFailures,
      rateLimited24h: rateLimited,
    },
    payments: {
      pending: mpesaPending,
      failed: mpesaFailed,
      completed: mpesaCompleted,
      failedPurchases: purchasesFailed,
      verificationFailuresOpen: incidents.filter((incident) => incident.fingerprint.startsWith('payment.')).length,
    },
    notifications: {
      emailAccepted,
      emailFailed,
      whatsappSent,
      whatsappFailed,
    },
    backups: {
      healthy: backupHealthy,
      lastSuccessful: lastSuccess ? mapBackup(lastSuccess) : null,
      ageHours: backupAgeHours !== null ? Math.round(backupAgeHours * 10) / 10 : null,
      recent: backups.map(mapBackup),
    },
    incidents: {
      open: incidents,
      recent: incidentsRecent.map(mapIncident),
    },
    securityEvents: securityEvents.map(mapEvent),
  }
}

export function createSystemRoutes() {
  const routes = new Hono<AdminEnv>()

  routes.get('/health', async (c) => jsonOk(await buildHealth(c.env)))

  routes.get('/incidents', async (c) => {
    const db = requireDb(c.env)
    const status = c.req.query('status')
    const rows = status === 'open'
      ? await all<IncidentRow>(db, "SELECT * FROM system_incidents WHERE status = 'open' ORDER BY last_seen_at DESC LIMIT 200")
      : await all<IncidentRow>(db, 'SELECT * FROM system_incidents ORDER BY last_seen_at DESC LIMIT 200')
    return jsonOk({ incidents: rows.map(mapIncident) })
  })

  routes.post('/incidents/:id/resolve', requireWrite, async (c) => {
    const db = requireDb(c.env)
    const admin = c.get('admin')
    const incident = await resolveIncident(db, c.req.param('id'), admin.id)
    if (!incident) throw new ApiError(404, 'not_found', 'Open incident not found.')
    await recordAudit(db, {
      action: 'security.incident_resolved',
      actor: { id: admin.id, email: admin.email },
      entityType: 'incident',
      entityId: incident.id,
      metadata: { title: incident.title },
      request: c.req.raw,
    }).catch(() => undefined)
    return jsonOk({ incident: mapIncident(incident) })
  })

  routes.get('/backups', async (c) => {
    const db = requireDb(c.env)
    const rows = await all<BackupRunRow>(db, 'SELECT * FROM backup_runs ORDER BY started_at DESC LIMIT 50')
    return jsonOk({ backups: rows.map(mapBackup) })
  })

  routes.post('/backups/run', requireWrite, async (c) => {
    const db = requireDb(c.env)
    const admin = c.get('admin')
    const run = await runBackup(db, c.env, { triggeredBy: admin.id, request: c.req.raw })
    if (run.status === 'succeeded') {
      await recordAudit(db, {
        action: 'system.backup_triggered',
        actor: { id: admin.id, email: admin.email },
        entityType: 'backup',
        entityId: run.id,
        metadata: { checksum: run.checksum, rows: run.row_count },
        request: c.req.raw,
      }).catch(() => undefined)
    }
    return jsonOk({ backup: mapBackup(run) }, { status: run.status === 'succeeded' ? 201 : 500 })
  })

  routes.post('/backups/:id/verify', requireWrite, async (c) => {
    const db = requireDb(c.env)
    const admin = c.get('admin')
    const result = await verifyBackup(db, c.env, c.req.param('id'))
    await recordAudit(db, {
      action: 'system.backup_verified',
      actor: { id: admin.id, email: admin.email },
      entityType: 'backup',
      entityId: c.req.param('id'),
      outcome: result.ok ? 'success' : 'failure',
      metadata: { message: result.message },
      request: c.req.raw,
    }).catch(() => undefined)
    if (!result.run) throw new ApiError(404, 'not_found', 'Backup run not found.')
    return jsonOk({ verified: result.ok, message: result.message, backup: mapBackup(result.run) })
  })

  routes.all('*', () => { throw new ApiError(404, 'not_found', 'Unknown system endpoint.') })
  routes.onError((error) => handleApiError(error))
  return routes
}
