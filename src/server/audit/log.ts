// Append-only audit trail. The table itself rejects UPDATE and DELETE with a
// trigger; this module is the only writer and it never stores credentials.
import { newId, nowIso } from '../db/client'

export type AuditOutcome = 'success' | 'failure' | 'denied'

export interface AuditActor {
  id?: string | null
  email?: string | null
}

export interface AuditEntry {
  action: string
  actor?: AuditActor | null
  entityType?: string | null
  entityId?: string | null
  outcome?: AuditOutcome
  metadata?: Record<string, unknown>
  request?: Request
}

const REDACTED_KEYS = /(pass(word|phrase)?|secret|token|authorization|cookie|api[-_]?key|credential|private[-_]?key)/i
const MAX_METADATA = 4000

/** Drops secrets and caps size before anything is written. */
export function sanitiseMetadata(metadata: Record<string, unknown> | undefined): Record<string, unknown> {
  if (!metadata) return {}
  const clean: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(metadata)) {
    if (REDACTED_KEYS.test(key)) {
      clean[key] = '[redacted]'
      continue
    }
    clean[key] = scrub(value)
  }
  const json = JSON.stringify(clean)
  if (json.length > MAX_METADATA) return { truncated: true, bytes: json.length }
  return clean
}

function scrub(value: unknown, depth = 0): unknown {
  if (depth > 3) return '[deep]'
  if (value === null || value === undefined) return value
  if (typeof value === 'string') return value.length > 500 ? `${value.slice(0, 500)}…` : value
  if (typeof value === 'number' || typeof value === 'boolean') return value
  if (Array.isArray(value)) return value.slice(0, 20).map((item) => scrub(item, depth + 1))
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {}
    for (const [key, inner] of Object.entries(value as Record<string, unknown>)) {
      out[key] = REDACTED_KEYS.test(key) ? '[redacted]' : scrub(inner, depth + 1)
    }
    return out
  }
  return String(value)
}

/** Pseudonymous request fingerprint; no raw IP addresses are stored. */
export async function requestFingerprint(request: Request | undefined): Promise<{ ipHash: string | null; userAgent: string | null }> {
  if (!request) return { ipHash: null, userAgent: null }
  const ip = request.headers.get('CF-Connecting-IP') ?? request.headers.get('X-Forwarded-For')?.split(',')[0]?.trim() ?? ''
  const userAgent = request.headers.get('User-Agent')?.slice(0, 300) ?? null
  if (!ip) return { ipHash: null, userAgent }
  const data = new TextEncoder().encode(`forkfast-admin-v1:${ip}`)
  const digest = await crypto.subtle.digest('SHA-256', data)
  const hex = Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('')
  return { ipHash: hex.slice(0, 32), userAgent }
}

/**
 * Writes one audit row. Auditing must never take down the action it records, so
 * failures are logged to the console and swallowed.
 */
export async function recordAudit(db: D1Database, entry: AuditEntry): Promise<void> {
  try {
    const { ipHash, userAgent } = await requestFingerprint(entry.request)
    await db
      .prepare(
        `INSERT INTO audit_log
          (id, actor_admin_id, actor_email, action, entity_type, entity_id, outcome, metadata, ip_hash, user_agent, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        newId(),
        entry.actor?.id ?? null,
        entry.actor?.email ?? null,
        entry.action,
        entry.entityType ?? null,
        entry.entityId ?? null,
        entry.outcome ?? 'success',
        JSON.stringify(sanitiseMetadata(entry.metadata)),
        ipHash,
        userAgent,
        nowIso(),
      )
      .run()
  } catch (error) {
    console.error('audit_write_failed', entry.action, error instanceof Error ? error.message : String(error))
  }
}
