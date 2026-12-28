// Password authentication for the administrator dashboard.
//
// The password itself is never stored here: it arrives from the deployment's
// ADMIN_PASSWORD secret (Sites -> Secrets), is compared in constant time and is
// also used as the HMAC key for the session cookie. Rotating the password
// therefore invalidates every existing session.
//
// No password, hash or token is ever written to the database, the audit log or
// the browser's JavaScript. The browser only receives an opaque HttpOnly cookie.
import { first, newId, nowIso, run } from '../db/client'

const COOKIE_NAME = 'forkfast_admin'
const SESSION_TTL_MS = 12 * 60 * 60 * 1000
const MAX_AGE_SECONDS = Math.floor(SESSION_TTL_MS / 1000)
const encoder = new TextEncoder()

const toHex = (bytes: ArrayBuffer): string =>
  [...new Uint8Array(bytes)].map((byte) => byte.toString(16).padStart(2, '0')).join('')

const digest = async (value: string): Promise<Uint8Array> =>
  new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(value)))

/** Compares two strings without leaking their length or content through timing. */
async function constantTimeEqual(left: string, right: string): Promise<boolean> {
  const [a, b] = await Promise.all([digest(left), digest(right)])
  let difference = a.length ^ b.length
  for (let index = 0; index < Math.max(a.length, b.length); index += 1) {
    difference |= (a[index] ?? 0) ^ (b[index] ?? 0)
  }
  return difference === 0
}

async function sign(key: string, value: string): Promise<string> {
  const imported = await crypto.subtle.importKey('raw', encoder.encode(key), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  return toHex(await crypto.subtle.sign('HMAC', imported, encoder.encode(value)))
}

export const passwordConfigured = (env: { ADMIN_PASSWORD?: string }): boolean => Boolean(env.ADMIN_PASSWORD?.trim())

export async function verifyPassword(env: { ADMIN_PASSWORD?: string }, candidate: string): Promise<boolean> {
  const configured = env.ADMIN_PASSWORD?.trim()
  if (!configured) return false
  if (candidate.length === 0 || candidate.length > 512) return false
  return constantTimeEqual(configured, candidate)
}

function readCookie(header: string | null, name: string): string | null {
  if (!header) return null
  for (const part of header.split(';')) {
    const index = part.indexOf('=')
    if (index < 0) continue
    if (part.slice(0, index).trim() === name) return part.slice(index + 1).trim()
  }
  return null
}

function isSecure(request: Request): boolean {
  return new URL(request.url).protocol === 'https:'
}

export async function issueSession(request: Request, env: { ADMIN_PASSWORD?: string }, adminId: string): Promise<string | null> {
  const key = env.ADMIN_PASSWORD?.trim()
  if (!key) return null
  const expiresAt = Date.now() + SESSION_TTL_MS
  const jti = newId()
  const payload = `v2.${adminId}.${expiresAt}.${jti}`
  const signature = await sign(key, payload)
  return [
    `${COOKIE_NAME}=${payload}.${signature}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${MAX_AGE_SECONDS}`,
    ...(isSecure(request) ? ['Secure'] : []),
  ].join('; ')
}

export function clearSessionCookie(request: Request): string {
  return [`${COOKIE_NAME}=`, 'Path=/', 'HttpOnly', 'SameSite=Lax', 'Max-Age=0', ...(isSecure(request) ? ['Secure'] : [])].join('; ')
}

export interface SessionRow {
  id: string
  auth_subject: string
  email: string
  display_name: string | null
  role: 'owner' | 'admin' | 'viewer'
  status: 'active' | 'suspended'
  last_seen_at: string | null
}

/** The administrator id in a valid, unexpired session cookie, or null. */
export async function sessionAdminId(request: Request, env: { ADMIN_PASSWORD?: string }, db: D1Database): Promise<SessionRow | null> {
  const key = env.ADMIN_PASSWORD?.trim()
  if (!key) return null
  const value = readCookie(request.headers.get('cookie'), COOKIE_NAME)
  if (!value) return null
  const match = /^v2\.([A-Za-z0-9-]{1,64})\.(\d{10,16})\.([A-Za-z0-9-]{1,64})\.([a-f0-9]{64})$/.exec(value)
  if (!match) return null
  const [, adminId, expires, jti, signature] = match
  if (Number(expires) <= Date.now()) return null
  const expected = await sign(key, `v2.${adminId}.${expires}.${jti}`)
  if (!(await constantTimeEqual(expected, signature))) return null
  const revoked = await first<{ jti: string }>(db, 'SELECT jti FROM admin_session_revocations WHERE jti = ?', jti)
  if (revoked) return null
  const admin = await first<SessionRow>(db, 'SELECT * FROM admins WHERE id = ? AND status = \'active\'', adminId)
  return admin ?? null
}

/** Records the current session token as revoked so it cannot be reused after logout. */
export async function revokeCurrentSession(request: Request, env: { ADMIN_PASSWORD?: string }, db: D1Database): Promise<boolean> {
  const key = env.ADMIN_PASSWORD?.trim()
  if (!key) return false
  const value = readCookie(request.headers.get('cookie'), COOKIE_NAME)
  if (!value) return false
  const match = /^v2\.([A-Za-z0-9-]{1,64})\.(\d{10,16})\.([A-Za-z0-9-]{1,64})\.([a-f0-9]{64})$/.exec(value)
  if (!match) return false
  const [, adminId, expires, jti] = match
  await run(
    db,
    'INSERT OR REPLACE INTO admin_session_revocations (jti, admin_id, expires_at, revoked_at) VALUES (?, ?, ?, ?)',
    jti,
    adminId,
    new Date(Number(expires)).toISOString(),
    nowIso(),
  )
  return true
}

/**
 * The single administrator account this deployment knows about. It is created
 * on first successful sign-in so audit entries have a stable actor id.
 */
export async function ensurePasswordAdmin(db: D1Database, email: string | null): Promise<SessionRow> {
  const subject = 'password:owner'
  const existing = await first<SessionRow>(db, 'SELECT * FROM admins WHERE auth_subject = ?', subject)
  if (existing) {
    if (existing.status !== 'active') {
      await run(db, "UPDATE admins SET status = 'active' WHERE id = ?", existing.id)
      existing.status = 'active'
    }
    return existing
  }

  const now = nowIso()
  const id = newId()
  try {
    await run(
      db,
      `INSERT INTO admins (id, auth_subject, email, display_name, role, status, created_at, created_by, last_seen_at)
       VALUES (?, ?, ?, 'Administrator', 'owner', 'active', ?, 'password_login', ?)`,
      id,
      subject,
      email ?? 'admin@forkfast.local',
      now,
      now,
    )
  } catch {
    // Another isolate created it first; use that row.
  }
  const created = await first<SessionRow>(db, 'SELECT * FROM admins WHERE auth_subject = ?', subject)
  if (!created) throw new Error('Administrator provisioning did not produce a row.')
  return created
}

// Best-effort, per-isolate brute-force throttle. It is not a substitute for a
// platform rate limit, but it stops a single client hammering one isolate.
const attempts = new Map<string, { count: number; resetAt: number }>()
const WINDOW_MS = 10 * 60 * 1000
const MAX_ATTEMPTS = 8

export function loginAllowed(key: string): boolean {
  const entry = attempts.get(key)
  if (!entry) return true
  if (entry.resetAt <= Date.now()) {
    attempts.delete(key)
    return true
  }
  return entry.count < MAX_ATTEMPTS
}

export function recordLoginFailure(key: string): void {
  const entry = attempts.get(key)
  if (!entry || entry.resetAt <= Date.now()) {
    attempts.set(key, { count: 1, resetAt: Date.now() + WINDOW_MS })
    return
  }
  entry.count += 1
}

export function recordLoginSuccess(key: string): void {
  attempts.delete(key)
}
