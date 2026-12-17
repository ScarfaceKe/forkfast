// Tenant resolution conventions for the multi-tenant storefront that arrives in
// a later stage. Stage 2 ships the tables and this single entry point so the
// convention is fixed before any restaurant data exists.
//
// Rules (enforced by review and by these helpers, never by the browser):
// 1. A tenant is resolved from something the server can trust: the request's
//    hostname, or a demo slug in the path. Never from a body/query parameter.
// 2. Every tenant-scoped query filters on restaurant_id taken from the resolved
//    tenant context, not from input.
// 3. No query returns rows across restaurants; each future table carries
//    restaurant_id with a foreign key to restaurants(id).
import { all, first } from './db/client'

export type TenantKind = 'demo' | 'custom'

export interface TenantContext {
  restaurantId: string
  slug: string
  name: string
  host: string | null
  kind: TenantKind | 'slug'
}

interface TenantRow {
  id: string
  slug: string
  name: string
  kind: TenantKind
}

const normaliseHost = (value: string): string => value.trim().toLowerCase().split(':')[0]

/** Resolves the restaurant that owns the hostname the request actually arrived on. */
export async function resolveTenantByHost(db: D1Database, request: Request): Promise<TenantContext | null> {
  const host = normaliseHost(new URL(request.url).host)
  if (!host) return null
  const row = await first<TenantRow>(
    db,
    `SELECT r.id, r.slug, r.name, d.kind
       FROM restaurant_domains d
       JOIN restaurants r ON r.id = d.restaurant_id
      WHERE d.host = ? AND r.status IN ('demo', 'active')`,
    host,
  )
  if (!row) return null
  return { restaurantId: row.id, slug: row.slug, name: row.name, host, kind: row.kind }
}

/** Resolves a demo slug (the `/demo/<slug>` route) for previews on the shared host. */
export async function resolveTenantByDemoSlug(db: D1Database, slug: string): Promise<TenantContext | null> {
  const clean = slug.trim().toLowerCase()
  if (!/^[a-z0-9][a-z0-9-]{1,62}$/.test(clean)) return null
  const row = await first<{ id: string; slug: string; name: string }>(
    db,
    "SELECT id, slug, name FROM restaurants WHERE slug = ? AND status IN ('demo', 'active')",
    clean,
  )
  if (!row) return null
  return { restaurantId: row.id, slug: row.slug, name: row.name, host: null, kind: 'slug' }
}

/** Lists the demo hosts registered for one restaurant. Never across tenants. */
export async function listTenantDomains(db: D1Database, restaurantId: string): Promise<string[]> {
  const rows = await all<{ host: string }>(
    db,
    'SELECT host FROM restaurant_domains WHERE restaurant_id = ? ORDER BY is_primary DESC, host',
    restaurantId,
  )
  return rows.map((row) => row.host)
}
