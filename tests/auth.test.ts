import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { all } from '../src/server/db/client'
import { runMigrations } from '../src/server/db/migrator'
import { createAdminRoutes } from '../src/server/routes/admin'
import type { Env } from '../src/server/env'
import { createTestEnv, executionContext, type TestEnv } from './helpers'

const PASSWORD = 'test-password-123'
let context: TestEnv
const db = () => context.env.DB!

const routes = createAdminRoutes()

const env = (overrides: Partial<Env> = {}): Env =>
  ({ ...context.env, ADMIN_PASSWORD: PASSWORD, APP_ORIGIN: 'https://sales.example', ...overrides }) as Env

let ipCounter = 0
const nextIp = () => `203.0.113.${(ipCounter += 1)}`

const login = (password: string, ip = nextIp(), overrides: Partial<Env> = {}) =>
  routes.fetch(
    new Request('https://sales.example/auth/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'cf-connecting-ip': ip },
      body: JSON.stringify({ password }),
    }),
    env(overrides),
    executionContext,
  )

const cookieFrom = (response: Response): string => {
  const header = response.headers.get('set-cookie') ?? ''
  return header.split(';')[0]
}

const me = (cookie?: string) =>
  routes.fetch(
    new Request('https://sales.example/me', { headers: cookie ? { cookie } : {} }),
    env(),
    executionContext,
  )

beforeAll(async () => {
  context = await createTestEnv()
  await runMigrations(db())
})

afterAll(async () => {
  await context.dispose()
})

describe('password sign-in', () => {
  it('reports missing configuration instead of accepting any password', async () => {
    const response = await login('anything', nextIp(), { ADMIN_PASSWORD: undefined })
    expect(response.status).toBe(503)
    const body = (await response.json()) as { error: { code: string; message: string } }
    expect(body.error.code).toBe('auth_not_configured')
    expect(body.error.message).toMatch(/ADMIN_PASSWORD/)
  })

  it('rejects a wrong password without issuing a session and audits the attempt', async () => {
    const response = await login('not-the-password')
    expect(response.status).toBe(401)
    expect(response.headers.get('set-cookie')).toBeNull()

    const denied = await all<{ action: string; outcome: string }>(
      db(),
      "SELECT action, outcome FROM audit_log WHERE action = 'admin.password_login_failed'",
    )
    expect(denied).toHaveLength(1)
    expect(denied[0].outcome).toBe('denied')
  })

  it('never stores the password or a hash of it', async () => {
    const rows = await all<Record<string, unknown>>(db(), 'SELECT * FROM admins')
    expect(JSON.stringify(rows)).not.toContain(PASSWORD)
    const audit = await all<{ metadata: string }>(db(), 'SELECT metadata FROM audit_log')
    expect(JSON.stringify(audit)).not.toContain(PASSWORD)
  })

  it('accepts the configured password and issues an HttpOnly session', async () => {
    const response = await login(PASSWORD)
    expect(response.status).toBe(200)
    const header = response.headers.get('set-cookie') ?? ''
    expect(header).toMatch(/forkfast_admin=/)
    expect(header).toMatch(/HttpOnly/)
    expect(header).toMatch(/SameSite=Lax/)

    const body = (await response.json()) as {
      data: { admin: { role: string; email: string }; canWrite: boolean; system: { authConfigured: boolean } }
    }
    expect(body.data.admin.role).toBe('owner')
    expect(body.data.admin.email).toBe('admin@forkfast.local')
    expect(body.data.canWrite).toBe(true)
    expect(body.data.system.authConfigured).toBe(true)
  })

  it('serves the session only with a valid cookie', async () => {
    const signIn = await login(PASSWORD)
    const cookie = cookieFrom(signIn)

    const authorized = await me(cookie)
    expect(authorized.status).toBe(200)
    expect(authorized.headers.get('cache-control')).toContain('no-store')

    expect((await me()).status).toBe(401)
    expect((await me(`${cookie}x`)).status).toBe(401)
    expect((await me('forkfast_admin=v1.abc.9999999999999.' + 'a'.repeat(64))).status).toBe(401)
  })

  it('throttles repeated failures from one address', async () => {
    const ip = nextIp()
    for (let attempt = 0; attempt < 8; attempt += 1) {
      expect((await login('wrong', ip)).status).toBe(401)
    }
    const blocked = await login(PASSWORD, ip)
    expect(blocked.status).toBe(429)
    const body = (await blocked.json()) as { error: { code: string } }
    expect(body.error.code).toBe('too_many_attempts')
  })

  it('clears the session on sign-out and audits it', async () => {
    const signIn = await login(PASSWORD)
    const cookie = cookieFrom(signIn)
    const response = await routes.fetch(
      new Request('https://sales.example/auth/logout', {
        method: 'POST',
        headers: { cookie, origin: 'https://sales.example', 'content-type': 'application/json' },
        body: '{}',
      }),
      env(),
      executionContext,
    )
    expect(response.status).toBe(200)
    expect(response.headers.get('set-cookie')).toMatch(/Max-Age=0/)
    const audit = await all<{ action: string }>(db(), "SELECT action FROM audit_log WHERE action = 'admin.signout'")
    expect(audit.length).toBeGreaterThan(0)
  })
})

describe('admin route protection', () => {
  const admin = {
    id: 'admin-test',
    authSubject: 'test-sub',
    email: 'admin@example.com',
    displayName: 'Test Admin',
    role: 'owner' as const,
    status: 'active' as const,
    lastSeenAt: null,
  }

  it('returns 401 for every admin endpoint when there is no session', async () => {
    const guarded = createAdminRoutes({ resolve: async () => ({ status: 'anonymous' }) })
    for (const path of ['/me', '/overview', '/activity', '/jobs', '/admins']) {
      const response = await guarded.fetch(new Request(`https://sales.example${path}`), env(), executionContext)
      expect(response.status, path).toBe(401)
      const body = (await response.json()) as { ok: boolean; error?: { code: string }; data?: unknown }
      expect(body.ok).toBe(false)
      expect(body.error?.code).toBe('unauthorized')
      expect(body.data).toBeUndefined()
    }
  })

  it('serves the session only to an authorised administrator', async () => {
    const guarded = createAdminRoutes({ resolve: async () => ({ status: 'authorized', admin }) })
    const response = await guarded.fetch(new Request('https://sales.example/me'), env(), executionContext)
    expect(response.status).toBe(200)
    expect(response.headers.get('cache-control')).toContain('no-store')
    const body = (await response.json()) as { data: { admin: { email: string }; canWrite: boolean; system: { currency: string } } }
    expect(body.data.admin.email).toBe('admin@example.com')
    expect(body.data.canWrite).toBe(true)
    expect(body.data.system.currency).toBe('KES')
  })

  it('rejects a cross-site state change even for an authorised administrator', async () => {
    const guarded = createAdminRoutes({ resolve: async () => ({ status: 'authorized', admin }) })
    const response = await guarded.fetch(
      new Request('https://sales.example/jobs/abc/retry', {
        method: 'POST',
        headers: { Origin: 'https://evil.example', 'Content-Type': 'application/json' },
        body: '{}',
      }),
      env(),
      executionContext,
    )
    expect(response.status).toBe(403)
    const body = (await response.json()) as { error: { code: string } }
    expect(body.error.code).toBe('csrf_rejected')
  })

  it('accepts a same-origin state change through the guard', async () => {
    const guarded = createAdminRoutes({ resolve: async () => ({ status: 'authorized', admin }) })
    const response = await guarded.fetch(
      new Request('https://sales.example/jobs/missing-job/retry', {
        method: 'POST',
        headers: { Origin: 'https://sales.example', 'Content-Type': 'application/json' },
        body: '{}',
      }),
      env(),
      executionContext,
    )
    // Reaches the handler: there is no such job, so it is a 409, not a 403.
    expect(response.status).toBe(409)
  })

  it('refuses writes from a read-only viewer', async () => {
    const guarded = createAdminRoutes({
      resolve: async () => ({ status: 'authorized', admin: { ...admin, role: 'viewer' } }),
    })
    const response = await guarded.fetch(
      new Request('https://sales.example/jobs/missing-job/retry', {
        method: 'POST',
        headers: { Origin: 'https://sales.example' },
      }),
      env(),
      executionContext,
    )
    expect(response.status).toBe(403)
    const body = (await response.json()) as { error: { message: string } }
    expect(body.error.message).toMatch(/read-only/i)
  })

  it('returns 503 instead of data when the database binding is missing', async () => {
    const guarded = createAdminRoutes({ resolve: async () => ({ status: 'authorized', admin }) })
    const response = await guarded.fetch(new Request('https://sales.example/me'), { ...env(), DB: undefined }, executionContext)
    expect(response.status).toBe(503)
  })
})
