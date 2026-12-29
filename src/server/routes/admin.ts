// Admin API. Every route re-checks the session and role on the server; nothing
// here trusts the browser, and every state change is same-origin checked and
// audited.
import { Hono } from 'hono'

import { recordAudit } from '../audit/log'
import { canWrite, markSignIn, resolveAdmin, type AdminAccess, type AdminRecord } from '../auth/admin'
import {
  clearSessionCookie,
  ensurePasswordAdmin,
  issueSession,
  loginAllowed,
  passwordConfigured,
  recordLoginFailure,
  recordLoginSuccess,
  revokeCurrentSession,
  verifyPassword,
} from '../auth/session'
import { clientAddress, consumeRateLimit, resetRateLimit } from '../auth/rate-limit'
import { reportIncident } from '../ops/monitor'
import { requireSameOrigin, requireWrite, type AdminEnv } from '../auth/guard'
import { createEmailRoutes } from './email'
import { createWhatsAppRoutes } from './whatsapp'
import { createDemoRoutes } from './demo'
import { createPurchaseRoutes } from './purchase'
import { createCustomerRoutes } from './customers'
import { createAdminMegaPayRoutes } from './megapay'
import { createAdminCommercialRoutes } from './commercial'
import { createLeadRoutes } from './leads'
import { createResearchRoutes } from './research'
import { createIntelligenceRoutes } from './intelligence'
import { createAiRoutes } from './ai'
import { createSystemRoutes } from './system'
import { createAdminRestaurantRoutes } from './restaurants'
import { createPilotRoutes } from './pilot'
import { leadStats } from '../leads/repository'
import { readConfig } from '../config'
import { all, first, parseJson, requireDb } from '../db/client'
import { ensureSchema, getMigrationStatus, runMigrations } from '../db/migrator'
import type { Env } from '../env'
import { ApiError, handleApiError, unavailable, unauthorized } from '../http/errors'
import { jsonOk } from '../http/responses'
import { dueJobCount, jobCounts, listJobs, retryJob, type JobRow, type JobStatus } from '../jobs/queue'
import { runDueJobs } from '../jobs/handlers'
import type {
  AdminListResponse,
  AdminProfile,
  AuditEntryDto,
  JobCounts,
  JobDto,
  JobListResponse,
  SessionResponse,
  SystemSummary,
} from '../../shared/sales-api'

export interface AdminRouteDeps {
  /** Overridable for tests; production resolves the password session cookie. */
  resolve?: (request: Request, env: Env) => Promise<AdminAccess>
}

export function createAdminRoutes(deps: AdminRouteDeps = {}): Hono<AdminEnv> {
  const resolveSession = deps.resolve ?? resolveAdmin
  const routes = new Hono<AdminEnv>()

  // The login endpoint is the only route reachable without a session. It
  // verifies the password itself; every other route is guarded below.
  routes.post('/auth/login', async (c) => {
    const db = requireDb(c.env)
    await ensureSchema(db)
    if (!passwordConfigured(c.env)) {
      throw unavailable('auth_not_configured', 'Password sign-in is not configured: add ADMIN_PASSWORD as a deployment secret.')
    }

    const ip = clientAddress(c.req.raw)
    if (!loginAllowed(ip)) {
      throw new ApiError(429, 'too_many_attempts', 'Too many sign-in attempts. Wait a few minutes and try again.')
    }
    // Durable limit shared by all isolates; 8 attempts per 10 minutes per address.
    const gate = await consumeRateLimit(db, `admin-login:${ip}`, { limit: 8, windowSeconds: 600 })
    if (!gate.allowed) {
      await recordAudit(db, { action: 'security.auth_rate_limited', outcome: 'denied', metadata: { scope: 'admin_login' }, request: c.req.raw })
      await reportIncident(db, {
        fingerprint: 'auth.admin_login_rate_limited',
        severity: 'warning',
        title: 'Repeated administrator sign-in attempts were blocked',
        detail: { retryAfterSeconds: gate.retryAfterSeconds, attempts: gate.count },
        request: c.req.raw,
      }).catch(() => undefined)
      throw new ApiError(429, 'too_many_attempts', 'Too many sign-in attempts. Wait a few minutes and try again.')
    }

    const body = await c.req.json().catch(() => null) as { password?: unknown } | null
    const candidate = typeof body?.password === 'string' ? body.password : ''
    if (!(await verifyPassword(c.env, candidate))) {
      recordLoginFailure(ip)
      await recordAudit(db, {
        action: 'admin.password_login_failed',
        actor: null,
        outcome: 'denied',
        metadata: { reason: 'wrong_password' },
        request: c.req.raw,
      })
      throw unauthorized('Incorrect password.')
    }

    recordLoginSuccess(ip)
    await resetRateLimit(db, `admin-login:${ip}`).catch(() => undefined)
    const admin = await ensurePasswordAdmin(db, readConfig(c.env).adminEmails[0] ?? null)
    await markSignIn(db, admin, c.req.raw, true)
    const cookie = await issueSession(c.req.raw, c.env, admin.id)
    const session = await buildSession(
      {
        id: admin.id,
        authSubject: admin.auth_subject,
        email: admin.email,
        displayName: admin.display_name,
        role: admin.role,
        status: admin.status,
        lastSeenAt: admin.last_seen_at,
      },
      c.env,
    )
    return jsonOk(session, cookie ? { headers: { 'Set-Cookie': cookie } } : {})
  })

  routes.use('*', async (c, next) => {
    const db = requireDb(c.env)
    // Authorisation itself reads the `admins` table, so the schema has to be
    // current before the first sign-in can be judged. Idempotent and memoised
    // per isolate: only a pending migration writes.
    await ensureSchema(db)

    const access = await resolveSession(c.req.raw, c.env)
    if (access.status === 'anonymous') throw unauthorized()
    if (access.status === 'unavailable') throw unavailable(access.code, access.message)
    c.set('admin', access.admin)
    await next()
  })

async function systemSummary(env: Env): Promise<SystemSummary> {
  const db = requireDb(env)
  const config = readConfig(env)
  const migrations = await getMigrationStatus(db)
  const jobs = await jobCounts(db)
  const admins = await first<{ n: number }>(db, 'SELECT COUNT(*) AS n FROM admins')
  return {
    appEnv: config.appEnv,
    timezone: config.timezone,
    currency: config.currency,
    origin: config.origin,
    authConfigured: config.authConfigured,
    dbConfigured: Boolean(env.DB),
    migrations: {
      applied: migrations.applied.length,
      pending: migrations.pending.length,
      drifted: migrations.drifted.length,
      latest: migrations.latest,
    },
    jobs,
    admins: admins?.n ?? 0,
  }
}

interface AdminRowDto {
  id: string
  email: string
  display_name: string | null
  role: AdminProfile['role']
  status: AdminProfile['status']
  last_seen_at: string | null
}

const toProfile = (row: AdminRowDto): AdminProfile => ({
  id: row.id,
  email: row.email,
  displayName: row.display_name,
  role: row.role,
  status: row.status,
  lastSeenAt: row.last_seen_at,
})

interface AuditRow {
  id: string
  action: string
  outcome: AuditEntryDto['outcome']
  actor_email: string | null
  actor_admin_id: string | null
  entity_type: string | null
  entity_id: string | null
  metadata: string
  created_at: string
}

const toAudit = (row: AuditRow): AuditEntryDto => ({
  id: row.id,
  action: row.action,
  outcome: row.outcome,
  actorEmail: row.actor_email,
  actorAdminId: row.actor_admin_id,
  entityType: row.entity_type,
  entityId: row.entity_id,
  metadata: parseJson<Record<string, unknown>>(row.metadata, {}),
  createdAt: row.created_at,
})

const toJob = (row: JobRow): JobDto => ({
  id: row.id,
  type: row.type,
  status: row.status,
  attempts: row.attempts,
  maxAttempts: row.max_attempts,
  runAt: row.run_at,
  lastError: row.last_error,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
  finishedAt: row.finished_at,
  idempotencyKey: row.idempotency_key,
})

async function buildSession(admin: AdminRecord, env: Env): Promise<SessionResponse> {
  return {
    admin: {
      id: admin.id,
      email: admin.email,
      displayName: admin.displayName,
      role: admin.role,
      status: admin.status,
      lastSeenAt: admin.lastSeenAt,
    },
    system: await systemSummary(env),
    canWrite: canWrite(admin.role),
  }
}

routes.get('/me', async (c) => jsonOk(await buildSession(c.get('admin'), c.env)))

routes.post('/auth/logout', requireSameOrigin, async (c) => {
  const admin = c.get('admin')
  const db = requireDb(c.env)
  await revokeCurrentSession(c.req.raw, c.env, db).catch(() => false)
  await recordAudit(db, {
    action: 'admin.signout',
    actor: { id: admin.id, email: admin.email },
    entityType: 'admin',
    entityId: admin.id,
    metadata: { method: 'password' },
    request: c.req.raw,
  })
  return jsonOk({ signedOut: true }, { headers: { 'Set-Cookie': clearSessionCookie(c.req.raw) } })
})

// Recent real events for administrator notification sounds. Stable ids let the
// browser de-duplicate, so the same event never plays twice.
routes.get('/notifications', async (c) => {
  const db = requireDb(c.env)
  const [leads, purchases, maintenance] = await Promise.all([
    all<any>(db, "SELECT id, business_name, category, created_at FROM leads WHERE (created_by IS NULL OR created_by != 'system') ORDER BY created_at DESC LIMIT 15"),
    all<any>(db, 'SELECT id, business_name, status, amount_minor, currency, created_at FROM website_purchases ORDER BY created_at DESC LIMIT 15'),
    all<any>(db, 'SELECT id, subject, status, created_at FROM assistance_requests ORDER BY created_at DESC LIMIT 15'),
  ])
  const events = [
    ...leads.map((row) => ({
      id: `lead:${row.id}`,
      type: 'enquiry' as const,
      title: `New enquiry: ${row.business_name}`,
      detail: row.category ?? '',
      at: row.created_at as string,
    })),
    ...purchases.map((row) => ({
      id: `purchase:${row.id}`,
      type: row.status === 'paid' ? ('payment' as const) : ('purchase' as const),
      title: row.status === 'paid' ? `Payment confirmed: ${row.business_name}` : `New purchase: ${row.business_name}`,
      detail: row.status ?? '',
      at: row.created_at as string,
    })),
    ...maintenance.map((row) => ({
      id: `maintenance:${row.id}`,
      type: 'maintenance' as const,
      title: `New maintenance request: ${row.subject}`,
      detail: row.status ?? '',
      at: row.created_at as string,
    })),
  ]
    .sort((a, b) => String(b.at).localeCompare(String(a.at)))
    .slice(0, 20)
  return jsonOk({ events })
})

routes.get('/overview', async (c) => {
  const db = requireDb(c.env)
  const since = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString()
  const [system, activityCount, deniedCount, recent, due, oldestFailed, leads] = await Promise.all([
    systemSummary(c.env),
    first<{ n: number }>(db, 'SELECT COUNT(*) AS n FROM audit_log WHERE created_at >= ?', since),
    first<{ n: number }>(db, "SELECT COUNT(*) AS n FROM audit_log WHERE outcome = 'denied' AND created_at >= ?", since),
    all<AuditRow>(db, 'SELECT * FROM audit_log ORDER BY created_at DESC LIMIT 8'),
    dueJobCount(db),
    first<{ at: string | null }>(db, "SELECT MIN(updated_at) AS at FROM jobs WHERE status = 'failed'"),
    leadStats(db),
  ])
  return jsonOk({
    system,
    activity: { last24h: activityCount?.n ?? 0, deniedLast24h: deniedCount?.n ?? 0, recent: recent.map(toAudit) },
    jobs: { due, failed: system.jobs.failed, oldestFailedAt: oldestFailed?.at ?? null },
    leads,
  })
})

routes.get('/activity', async (c) => {
  const db = requireDb(c.env)
  const limit = Math.max(1, Math.min(Number(c.req.query('limit') ?? 50) || 50, 200))
  const outcome = c.req.query('outcome')
  const rows = outcome
    ? await all<AuditRow>(db, 'SELECT * FROM audit_log WHERE outcome = ? ORDER BY created_at DESC LIMIT ?', outcome, limit)
    : await all<AuditRow>(db, 'SELECT * FROM audit_log ORDER BY created_at DESC LIMIT ?', limit)
  return jsonOk({ entries: rows.map(toAudit), limit })
})

routes.get('/jobs', async (c) => {
  const db = requireDb(c.env)
  const status = c.req.query('status')
  const allowed: JobStatus[] = ['queued', 'running', 'succeeded', 'failed', 'canceled']
  const filter = allowed.includes(status as JobStatus) ? (status as JobStatus) : undefined
  const [jobs, counts] = await Promise.all([listJobs(db, { status: filter, limit: 100 }), jobCounts(db)])
  const body: JobListResponse = { jobs: jobs.map(toJob), counts: counts as JobCounts }
  return jsonOk(body)
})

// Manual trigger for surfaces without a cron trigger (for example Sites preview).
// Runs one due job by default so a slow vision or website inspection stays inside
// the request limit. Live production also has a one-minute cron tick.
routes.post('/jobs/process', requireWrite, async (c) => {
  const db = requireDb(c.env)
  const admin = c.get('admin')
  const body = await (c.req.json().catch(() => null)) as { limit?: unknown } | null
  const limit = Math.max(1, Math.min(Number(body?.limit ?? 1) || 1, 5))
  const summary = await runDueJobs(db, c.env, { worker: `admin:${admin.id.slice(0, 8)}`, limit, handlerTimeoutMs: 55_000 })
  await recordAudit(db, {
    action: 'system.manual_job_process',
    actor: { id: admin.id, email: admin.email },
    entityType: 'job',
    entityId: 'queue',
    metadata: { ...summary, requestedLimit: limit },
    request: c.req.raw,
  })
  return jsonOk(summary)
})

routes.post('/jobs/:id/retry', requireWrite, async (c) => {
  const db = requireDb(c.env)
  const admin = c.get('admin')
  const job = await retryJob(db, c.req.param('id'), admin.id)
  if (!job) throw new ApiError(409, 'not_retryable', 'Only failed or cancelled jobs can be retried.')
  await recordAudit(db, {
    action: 'job.retried',
    actor: { id: admin.id, email: admin.email },
    entityType: 'job',
    entityId: job.id,
    metadata: { type: job.type },
    request: c.req.raw,
  })
  return jsonOk({ job: toJob(job) })
})

routes.get('/admins', async (c) => {
  const db = requireDb(c.env)
  const rows = await all<AdminRowDto>(
    db,
    'SELECT id, email, display_name, role, status, last_seen_at FROM admins ORDER BY created_at ASC',
  )
  const body: AdminListResponse = { admins: rows.map(toProfile) }
  return jsonOk(body)
})

routes.post('/maintenance/migrate', requireWrite, async (c) => {
  const db = requireDb(c.env)
  const admin = c.get('admin')
  const result = await runMigrations(db)
  await recordAudit(db, {
    action: 'system.migrations_applied',
    actor: { id: admin.id, email: admin.email },
    entityType: 'database',
    entityId: 'schema',
    metadata: { applied: result.applied, alreadyApplied: result.alreadyApplied },
    request: c.req.raw,
  })
  return jsonOk({ ...result, status: await getMigrationStatus(db) })
})

routes.route('/leads', createLeadRoutes())
routes.route('/research', createResearchRoutes())
routes.route('/intelligence', createIntelligenceRoutes())
routes.route('/ai', createAiRoutes())
routes.route('/email', createEmailRoutes())
routes.route('/whatsapp', createWhatsAppRoutes())
routes.route('/demo', createDemoRoutes())
routes.route('/purchase', createPurchaseRoutes())
routes.route('/customers', createCustomerRoutes())
routes.route('/megapay', createAdminMegaPayRoutes())
routes.route('/commercial', createAdminCommercialRoutes())
routes.route('/system', createSystemRoutes())
routes.route('/restaurants', createAdminRestaurantRoutes())
routes.route('/pilot', createPilotRoutes())

routes.all('*', () => {
  throw new ApiError(404, 'not_found', 'Unknown admin endpoint.')
})

  routes.onError((error) => handleApiError(error))

  return routes
}
