// The one place that decides whether a request belongs to an administrator.
// Authorisation lives on the server; the browser is never trusted to decide it,
// and no user id or email is taken from the request.
//
// Administrator sign-in is a password held in the deployment's ADMIN_PASSWORD
// secret. There is no third-party sign-in and no allowlist: a valid session
// cookie (see session.ts) is the only credential.
import { recordAudit } from '../audit/log'
import { newId, run } from '../db/client'
import type { Env } from '../env'
import { passwordConfigured, sessionAdminId, type SessionRow } from './session'

export type AdminRole = 'owner' | 'admin' | 'viewer'

export interface AdminRecord {
  id: string
  authSubject: string
  email: string
  displayName: string | null
  role: AdminRole
  status: 'active' | 'suspended'
  lastSeenAt: string | null
}

export type AdminAccess =
  | { status: 'authorized'; admin: AdminRecord }
  | { status: 'anonymous' }
  | { status: 'unavailable'; code: 'auth_not_configured' | 'db_unavailable'; message: string }

const toRecord = (row: SessionRow): AdminRecord => ({
  id: row.id,
  authSubject: row.auth_subject,
  email: row.email,
  displayName: row.display_name,
  role: row.role,
  status: row.status,
  lastSeenAt: row.last_seen_at,
})

const SIGNOUT_GAP_MS = 30 * 60 * 1000

export async function resolveAdmin(request: Request, env: Env): Promise<AdminAccess> {
  if (!passwordConfigured(env)) {
    return {
      status: 'unavailable',
      code: 'auth_not_configured',
      message: 'Password sign-in is not configured: add ADMIN_PASSWORD as a deployment secret.',
    }
  }
  if (!env.DB) {
    return { status: 'unavailable', code: 'db_unavailable', message: 'The sales database is not configured for this deployment.' }
  }

  const row = await sessionAdminId(request, env, env.DB)
  if (!row) return { status: 'anonymous' }
  return { status: 'authorized', admin: toRecord(row) }
}

/**
 * Records a sign-in when the previous activity is old enough to be a new
 * session. Called after a correct password, never with the password itself.
 */
export async function markSignIn(db: D1Database, admin: SessionRow, request: Request, force = false): Promise<void> {
  const now = Date.now()
  const last = admin.last_seen_at ? Date.parse(admin.last_seen_at) : Number.NaN
  const isNewSession = force || !Number.isFinite(last) || now - last > SIGNOUT_GAP_MS

  if (!isNewSession) {
    // Cheap throttle: no write on every request.
    if (now - last > 60_000) {
      await run(db, 'UPDATE admins SET last_seen_at = ? WHERE id = ?', new Date(now).toISOString(), admin.id)
    }
    return
  }

  const iso = new Date(now).toISOString()
  await run(db, 'UPDATE admins SET last_seen_at = ? WHERE id = ?', iso, admin.id)
  await run(
    db,
    'INSERT INTO admin_signins (id, admin_id, signed_in_at, last_seen_at, user_agent, ip_hash) VALUES (?, ?, ?, ?, ?, NULL)',
    newId(),
    admin.id,
    iso,
    iso,
    request.headers.get('User-Agent')?.slice(0, 300) ?? null,
  )
  await recordAudit(db, {
    action: 'admin.signin',
    actor: { id: admin.id, email: admin.email },
    entityType: 'admin',
    entityId: admin.id,
    metadata: { method: 'password', inferredFromActivityGap: !force },
    request,
  })
}

/** Roles allowed to change state. Viewers are read-only. */
export function canWrite(role: AdminRole): boolean {
  return role === 'owner' || role === 'admin'
}
