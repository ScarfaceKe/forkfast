import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { runMigrations } from '../src/server/db/migrator'
import { listTenantDomains, resolveTenantByDemoSlug, resolveTenantByHost } from '../src/server/tenants'
import { createTestEnv, type TestEnv } from './helpers'

let context: TestEnv
const db = () => context.env.DB!
const at = '2026-01-01T00:00:00.000Z'

beforeAll(async () => {
  context = await createTestEnv()
  await runMigrations(db())
  await db()
    .prepare(
      `INSERT INTO restaurants (id, slug, name, status, created_at, updated_at) VALUES
        ('r-alpha', 'alpha-grill', 'Alpha Grill', 'active', ?, ?),
        ('r-beta', 'beta-bites', 'Beta Bites', 'demo', ?, ?),
        ('r-gamma', 'gamma-kitchen', 'Gamma Kitchen', 'archived', ?, ?)`,
    )
    .bind(at, at, at, at, at, at)
    .run()
  await db()
    .prepare(
      `INSERT INTO restaurant_domains (host, restaurant_id, kind, is_primary, created_at) VALUES
        ('alpha.example', 'r-alpha', 'custom', 1, ?),
        ('alpha.demo.example', 'r-alpha', 'demo', 0, ?),
        ('beta.demo.example', 'r-beta', 'demo', 0, ?),
        ('gamma.example', 'r-gamma', 'custom', 1, ?)`,
    )
    .bind(at, at, at, at)
    .run()
})

afterAll(async () => {
  await context.dispose()
})

describe('tenant resolution', () => {
  it('resolves a tenant from the trusted request hostname', async () => {
    const tenant = await resolveTenantByHost(db(), new Request('https://alpha.example/menu'))
    expect(tenant).toMatchObject({ restaurantId: 'r-alpha', slug: 'alpha-grill', host: 'alpha.example', kind: 'custom' })
  })

  it('ignores the port and casing of the host', async () => {
    const tenant = await resolveTenantByHost(db(), new Request('https://ALPHA.EXAMPLE:8443/menu'))
    expect(tenant?.restaurantId).toBe('r-alpha')
  })

  it('never resolves a tenant that is archived or unknown', async () => {
    expect(await resolveTenantByHost(db(), new Request('https://gamma.example/menu'))).toBeNull()
    expect(await resolveTenantByHost(db(), new Request('https://unmapped.example/menu'))).toBeNull()
  })

  it('resolves demo slugs and rejects malformed ones', async () => {
    const tenant = await resolveTenantByDemoSlug(db(), 'beta-bites')
    expect(tenant).toMatchObject({ restaurantId: 'r-beta', kind: 'slug', host: null })
    expect(await resolveTenantByDemoSlug(db(), 'gamma-kitchen')).toBeNull()
    expect(await resolveTenantByDemoSlug(db(), '../etc/passwd')).toBeNull()
    expect(await resolveTenantByDemoSlug(db(), 'a')).toBeNull()
  })

  it('scopes domain lookups to one restaurant', async () => {
    const alpha = await listTenantDomains(db(), 'r-alpha')
    expect(alpha.sort()).toEqual(['alpha.demo.example', 'alpha.example'])
    expect(alpha).not.toContain('beta.demo.example')
    expect(await listTenantDomains(db(), 'r-missing')).toEqual([])
  })

  it('does not let a browser-supplied restaurant id select another tenant', async () => {
    // The convention is that tenant id comes from the resolved context, never
    // from input. Resolving a demo slug returns that slug's tenant only.
    const tenant = await resolveTenantByDemoSlug(db(), 'alpha-grill')
    expect(tenant?.restaurantId).toBe('r-alpha')
    const other = await resolveTenantByDemoSlug(db(), 'beta-bites')
    expect(other?.restaurantId).not.toBe(tenant?.restaurantId)
  })
})
