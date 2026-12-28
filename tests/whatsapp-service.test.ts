import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

import { runMigrations } from '../src/server/db/migrator'
import { createAdminRoutes } from '../src/server/routes/admin'
import { createTestEnv, executionContext, type TestEnv } from './helpers'

const origin = 'https://sales.example'

let context: TestEnv
const db = () => context.env.DB!

const admin = {
  id: 'admin-wa',
  authSubject: 'sub-wa',
  email: 'wa@example.com',
  displayName: 'WA Admin',
  role: 'owner' as const,
  status: 'active' as const,
  lastSeenAt: null,
}

const routesFor = (_env: any) =>
  createAdminRoutes({ resolve: async () => ({ status: 'authorized', admin }) })

const call = (env: any, path: string, init: RequestInit = {}) =>
  routesFor(env).fetch(new Request(`${origin}${path}`, init), env, executionContext)

const json = (body: unknown, method = 'POST') =>
  ({ method, headers: { 'Content-Type': 'application/json', Origin: origin }, body: JSON.stringify(body) }) satisfies RequestInit

beforeAll(async () => {
  context = await createTestEnv()
  await runMigrations(context.env.DB!)
})

afterAll(async () => {
  await context.dispose()
  vi.restoreAllMocks()
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('whatsapp service proxy: unconfigured', () => {
  it('returns 503 for status when service URL is missing', async () => {
    const env = { ...context.env, APP_ORIGIN: origin }
    const res = await call(env, '/whatsapp/service/status')
    expect(res.status).toBe(503)
  })

  it('returns 503 for connect when service URL is missing', async () => {
    const env = { ...context.env, APP_ORIGIN: origin }
    const res = await call(env, '/whatsapp/service/connect', json({}))
    expect(res.status).toBe(503)
  })

  it('returns 503 for pairing-code when secret is missing', async () => {
    const env = { ...context.env, APP_ORIGIN: origin, WHATSAPP_SERVICE_URL: 'http://fake' }
    const res = await call(env, '/whatsapp/service/pairing-code', json({ phoneNumber: '254700000000' }))
    expect(res.status).toBe(503)
  })
})

describe('whatsapp service proxy: success', () => {
  it('returns the service state envelope', async () => {
    const env = { ...context.env, APP_ORIGIN: origin, WHATSAPP_SERVICE_URL: 'http://fake', WHATSAPP_SERVICE_SECRET: 'secret' }
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify({ state: { status: 'connected', pairingCode: null } }), { status: 200, headers: { 'Content-Type': 'application/json' } }))
    const res = await call(env, '/whatsapp/service/status')
    expect(res.status).toBe(200)
    const body = (await res.json()) as { data: { state: { status: string } } }
    expect(body.data.state.status).toBe('connected')
  })

  it('stores the pairing code returned by the service', async () => {
    const env = { ...context.env, APP_ORIGIN: origin, WHATSAPP_SERVICE_URL: 'http://fake', WHATSAPP_SERVICE_SECRET: 'secret' }
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify({ code: 'ABCD-EFGH', state: { status: 'qr_required' } }), { status: 200, headers: { 'Content-Type': 'application/json' } }))
    const res = await call(env, '/whatsapp/service/pairing-code', json({ phoneNumber: '254700000000' }))
    expect(res.status).toBe(200)
    const body = (await res.json()) as { data: { code: string } }
    expect(body.data.code).toBe('ABCD-EFGH')
    const row = await db().prepare('SELECT pairing_code FROM whatsapp_connections WHERE id = ?').bind('default').first<{ pairing_code: string }>()
    expect(row?.pairing_code).toBe('ABCD-EFGH')
  })
})

describe('whatsapp service proxy: unreachable', () => {
  it('returns 502 when the service throws', async () => {
    const env = { ...context.env, APP_ORIGIN: origin, WHATSAPP_SERVICE_URL: 'http://fake', WHATSAPP_SERVICE_SECRET: 'secret' }
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('ECONNREFUSED'))
    const res = await call(env, '/whatsapp/service/connect', json({}))
    expect(res.status).toBe(502)
  })
})
