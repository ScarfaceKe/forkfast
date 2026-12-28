import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { runMigrations } from '../src/server/db/migrator'
import { MIGRATIONS } from '../src/server/db/migrations'
import worker from '../src/worker'
import { createTestEnv, executionContext, jsonRequest, stubAssets, type TestEnv } from './helpers'

let context: TestEnv
const call = (request: Request, env = { ...context.env, ASSETS: stubAssets }) =>
  worker.fetch(request, env as typeof context.env, executionContext)

beforeAll(async () => {
  context = await createTestEnv()
})

afterAll(async () => {
  await context.dispose()
})

describe('storefront API contract (must not regress)', () => {
  it('GET /api/health keeps its exact response', async () => {
    const response = await call(new Request('https://forkfast.example/api/health'))
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ ok: true })
  })

  it('GET /api/menu returns the same category and dish shape', async () => {
    const response = await call(new Request('https://forkfast.example/api/menu'))
    expect(response.status).toBe(200)
    const body = (await response.json()) as {
      categories: unknown[]
      dishes: { slug: string; name: string; category: string; price: number; listPrice: number }[]
    }
    expect(Array.isArray(body.categories)).toBe(true)
    expect(body.categories.length).toBeGreaterThan(0)
    expect(body.dishes.length).toBeGreaterThan(0)
    expect(Object.keys(body.dishes[0]).sort()).toEqual(['category', 'listPrice', 'name', 'price', 'slug'])
  })

  it('POST /api/promo still reports an unusable code as a 422 field error', async () => {
    const menu = (await (await call(new Request('https://forkfast.example/api/menu'))).json()) as { dishes: { slug: string }[] }
    const lines = [{ slug: menu.dishes[0].slug, quantity: 5, extras: [] }]

    const response = await call(jsonRequest('https://forkfast.example/api/promo', { code: 'NOTACODE', method: 'delivery', lines }))
    expect(response.status).toBe(422)
    const body = (await response.json()) as { error: string; fieldErrors: Record<string, string> }
    expect(body.fieldErrors.code).toBeTruthy()
    expect(body.error).toBe('Please check the highlighted fields.')

    // An empty cart is still rejected on the lines field.
    const empty = await call(jsonRequest('https://forkfast.example/api/promo', { code: 'NOTACODE', method: 'delivery', lines: [] }))
    expect(empty.status).toBe(422)
    expect(((await empty.json()) as { fieldErrors: Record<string, string> }).fieldErrors.lines).toBeTruthy()
  })

  it('POST /api/orders still validates and rejects an empty order with 422', async () => {
    const response = await call(jsonRequest('https://forkfast.example/api/orders', {}))
    expect(response.status).toBe(422)
    const body = (await response.json()) as { fieldErrors: Record<string, string> }
    expect(Object.keys(body.fieldErrors).length).toBeGreaterThan(0)
  })

  it('POST /api/orders still rejects a body that is not a JSON object', async () => {
    const response = await call(
      new Request('https://forkfast.example/api/orders', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '[]' }),
    )
    expect(response.status).toBe(400)
    expect(await response.json()).toEqual({ error: 'Send a JSON object.' })
  })

  it('keeps the JSON 404 for unknown API paths', async () => {
    const response = await call(new Request('https://forkfast.example/api/nope'))
    expect(response.status).toBe(404)
    expect(await response.json()).toEqual({ error: 'Not found' })
  })

  it('still serves non-API routes from the asset binding', async () => {
    const response = await call(new Request('https://forkfast.example/menu'))
    expect(response.status).toBe(200)
    expect(await response.text()).toBe('asset')
  })
})

describe('database health', () => {
  it('reports an unconfigured database as 503', async () => {
    const response = await call(new Request('https://forkfast.example/api/health/db'), {
      ...context.env,
      DB: undefined,
      ASSETS: stubAssets,
    } as typeof context.env)
    expect(response.status).toBe(503)
    expect(await response.json()).toMatchObject({ ok: false, db: { configured: false } })
  })

  it('reports pending migrations as unhealthy, then healthy once applied', async () => {
    const before = await call(new Request('https://forkfast.example/api/health/db'))
    expect(before.status).toBe(503)
    const beforeBody = (await before.json()) as { ok: boolean; db: { migrations: { pending: number } } }
    expect(beforeBody.ok).toBe(false)
    expect(beforeBody.db.migrations.pending).toBeGreaterThan(0)

    await runMigrations(context.env.DB!)

    const after = await call(new Request('https://forkfast.example/api/health/db'))
    expect(after.status).toBe(200)
    const afterBody = (await after.json()) as { ok: boolean; db: { migrations: { pending: number; drifted: number; latest: number } } }
    expect(afterBody.ok).toBe(true)
    expect(afterBody.db.migrations.pending).toBe(0)
    expect(afterBody.db.migrations.drifted).toBe(0)
    expect(afterBody.db.migrations.latest).toBe(Math.max(...MIGRATIONS.map((m) => m.version)))
  })
})

describe('internal scheduler endpoint', () => {
  it('is disabled without a tick secret', async () => {
    // Pin the setting: a developer's local .dev.vars must not change the result.
    const response = await call(new Request('https://forkfast.example/api/internal/tick', { method: 'POST' }), {
      ...context.env,
      JOBS_TICK_SECRET: undefined,
      ASSETS: stubAssets,
    } as typeof context.env)
    expect(response.status).toBe(503)
    expect(await response.json()).toMatchObject({ ok: false, error: { code: 'tick_disabled' } })
  })

  it('rejects a wrong secret and accepts the configured one', async () => {
    const env = { ...context.env, JOBS_TICK_SECRET: 'test-secret-value', ASSETS: stubAssets }

    const wrong = await call(
      new Request('https://forkfast.example/api/internal/tick', { method: 'POST', headers: { Authorization: 'Bearer nope' } }),
      env as typeof context.env,
    )
    expect(wrong.status).toBe(401)

    // A missing database must not turn a rejected credential into another status.
    const wrongNoDb = await call(
      new Request('https://forkfast.example/api/internal/tick', { method: 'POST', headers: { Authorization: 'Bearer nope' } }),
      { ...env, DB: undefined } as typeof context.env,
    )
    expect(wrongNoDb.status).toBe(401)

    const right = await call(
      new Request('https://forkfast.example/api/internal/tick', { method: 'POST', headers: { Authorization: 'Bearer test-secret-value' } }),
      env as typeof context.env,
    )
    expect(right.status).toBe(200)
    const body = (await right.json()) as { ok: boolean; data: { claimed: number } }
    expect(body.ok).toBe(true)
    expect(body.data.claimed).toBe(0)
  })
})

describe('security headers', () => {
  it('adds baseline headers to API responses without changing the body', async () => {
    const response = await call(new Request('https://forkfast.example/api/health'))
    expect(response.headers.get('x-content-type-options')).toBe('nosniff')
    expect(response.headers.get('referrer-policy')).toBe('strict-origin-when-cross-origin')
    expect(await response.json()).toEqual({ ok: true })
  })

  it('marks admin responses no-store and adds a CSP', async () => {
    const response = await call(new Request('https://forkfast.example/admin'), {
      ...context.env,
      APP_ORIGIN: 'https://forkfast.example',
      // Pin deployment settings: a developer's .dev.vars must not change the result.
      APP_ENV: 'production',
      ADMIN_PASSWORD: undefined,
      ASSETS: stubAssets,
    } as typeof context.env)
    expect(response.headers.get('cache-control')).toContain('no-store')
    const csp = response.headers.get('content-security-policy')
    expect(csp).toContain("default-src 'self'")
    expect(csp).toContain("script-src 'self' https://static.cloudflareinsights.com")
    expect(csp).toContain("connect-src 'self' https://cloudflareinsights.com")
  })
})
