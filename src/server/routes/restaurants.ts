// Restaurant tenant routes. Every staff action checks the caller's membership
// in the restaurant named in the path. A membership in another restaurant, or
// a suspended membership, never grants access.
import { Hono, type Context } from 'hono'

import { recordAudit, type AuditActor } from '../audit/log'
import {
  authorizeRestaurantAction,
  getRestaurantMember,
  isRestaurantRole,
  RESTAURANT_ROLES,
  type RestaurantMember,
  type RestaurantPermission,
  type RestaurantRole,
} from '../auth/roles'
import { requireWrite, type AdminEnv } from '../auth/guard'
import { getCustomerBySessionToken } from '../customers/repository'
import { all, first, newId, nowIso, requireDb } from '../db/client'
import type { Env } from '../env'
import { ApiError, handleApiError } from '../http/errors'
import { jsonOk } from '../http/responses'

interface RestaurantRow {
  id: string
  slug: string
  name: string
  status: string
  currency: string
  timezone: string
  created_at: string
  updated_at: string
}

interface MemberRow {
  id: string
  restaurant_id: string
  user_ref: string
  role: RestaurantRole
  status: 'active' | 'suspended'
  created_at: string
  updated_at: string
}

const RESTAURANT_STATUSES = ['prospect', 'demo', 'active', 'paused', 'archived']

function isMemberStatus(value: unknown): value is MemberRow['status'] {
  return value === 'active' || value === 'suspended'
}

function mapRestaurant(row: RestaurantRow) {
  return {
    id: row.id,
    slug: row.slug,
    name: row.name,
    status: row.status,
    currency: row.currency,
    timezone: row.timezone,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

function mapMember(row: MemberRow) {
  return {
    id: row.id,
    restaurantId: row.restaurant_id,
    userRef: row.user_ref,
    role: row.role,
    status: row.status,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

function validateRestaurantFields(body: Record<string, unknown>, requireSlug: boolean) {
  const result: { name?: string; slug?: string; currency?: string; timezone?: string; status?: string } = {}
  if (requireSlug || body.slug !== undefined) {
    const slug = typeof body.slug === 'string' ? body.slug.trim().toLowerCase() : ''
    if (!/^[a-z0-9][a-z0-9-]{1,62}$/.test(slug)) {
      throw new ApiError(422, 'validation_failed', 'Slug must be 2-63 lowercase letters, numbers or hyphens.')
    }
    result.slug = slug
  }
  if (requireSlug || body.name !== undefined) {
    const name = typeof body.name === 'string' ? body.name.trim() : ''
    if (!name || name.length > 200) throw new ApiError(422, 'validation_failed', 'Restaurant name is required.')
    result.name = name
  }
  if (body.currency !== undefined) {
    const currency = typeof body.currency === 'string' ? body.currency.trim().toUpperCase() : ''
    if (!/^[A-Z]{3}$/.test(currency)) throw new ApiError(422, 'validation_failed', 'Currency must be a 3-letter code.')
    result.currency = currency
  }
  if (body.timezone !== undefined) {
    const timezone = typeof body.timezone === 'string' ? body.timezone.trim() : ''
    if (!timezone || timezone.length > 64) throw new ApiError(422, 'validation_failed', 'Timezone is required.')
    result.timezone = timezone
  }
  if (body.status !== undefined) {
    const status = typeof body.status === 'string' ? body.status : ''
    if (!RESTAURANT_STATUSES.includes(status)) throw new ApiError(422, 'validation_failed', 'Unknown restaurant status.')
    result.status = status
  }
  return result
}

async function getRestaurantRow(db: D1Database, id: string): Promise<RestaurantRow | null> {
  return first<RestaurantRow>(db, 'SELECT * FROM restaurants WHERE id = ?', id)
}

async function activeOwnerCount(db: D1Database, restaurantId: string): Promise<number> {
  const row = await first<{ n: number }>(
    db,
    "SELECT COUNT(*) AS n FROM restaurant_members WHERE restaurant_id = ? AND role = 'owner' AND status = 'active'",
    restaurantId,
  )
  return row?.n ?? 0
}

async function resolveCustomerId(db: D1Database, body: Record<string, unknown>): Promise<string> {
  const direct = typeof body.customerId === 'string' ? body.customerId.trim() : typeof body.userRef === 'string' ? body.userRef.trim() : ''
  if (direct) {
    const customer = await first<{ id: string }>(db, 'SELECT id FROM customers WHERE id = ?', direct)
    if (!customer) throw new ApiError(404, 'not_found', 'That customer account does not exist.')
    return customer.id
  }
  const email = typeof body.email === 'string' ? body.email.trim() : ''
  if (email) {
    const customer = await first<{ id: string }>(db, 'SELECT id FROM customers WHERE lower(email) = lower(?)', email)
    if (!customer) throw new ApiError(404, 'not_found', 'No customer account exists for that email.')
    return customer.id
  }
  throw new ApiError(422, 'validation_failed', 'A customer ID or email address is required.')
}

/**
 * Checks the caller's active membership and permission on one restaurant.
 * Denials are audited without exposing whether the restaurant exists.
 */
async function requireRestaurantPermission(
  db: D1Database,
  restaurantId: string,
  customerId: string,
  permission: RestaurantPermission,
  request: Request,
): Promise<RestaurantMember> {
  const allowed = await authorizeRestaurantAction(db, restaurantId, customerId, permission)
  const member = allowed ? await getRestaurantMember(db, restaurantId, customerId) : null
  if (!allowed || !member) {
    await recordAudit(db, {
      action: 'restaurant.access_denied',
      actor: { id: customerId },
      entityType: 'restaurant',
      entityId: restaurantId,
      outcome: 'denied',
      metadata: { permission },
      request,
    }).catch(() => undefined)
    throw new ApiError(403, 'forbidden', 'You do not have permission for this restaurant action.')
  }
  return member
}

async function readJsonObject(c: Context): Promise<Record<string, unknown>> {
  const body = await c.req.json().catch(() => null)
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new ApiError(400, 'bad_request', 'Send a JSON object.')
  }
  return body as Record<string, unknown>
}

/** Shared member-management operations used by both admin and staff routes. */

async function addRestaurantMember(
  db: D1Database,
  restaurantId: string,
  body: Record<string, unknown>,
  actor: AuditActor,
  request: Request,
  guard?: (role: RestaurantRole) => void,
): Promise<MemberRow> {
  const role = body.role
  if (!isRestaurantRole(role)) {
    throw new ApiError(422, 'validation_failed', 'Role must be one of owner, manager, staff, kitchen or delivery.')
  }
  guard?.(role)
  const customerId = await resolveCustomerId(db, body)
  const now = nowIso()
  await db
    .prepare(
      `INSERT INTO restaurant_members (id, restaurant_id, user_ref, role, status, created_at, updated_at)
       VALUES (?, ?, ?, ?, 'active', ?, ?)
       ON CONFLICT(restaurant_id, user_ref) DO UPDATE SET role = excluded.role, status = 'active', updated_at = excluded.updated_at`,
    )
    .bind(newId(), restaurantId, customerId, role, now, now)
    .run()
  const member = await first<MemberRow>(db, 'SELECT * FROM restaurant_members WHERE restaurant_id = ? AND user_ref = ?', restaurantId, customerId)
  await recordAudit(db, {
    action: 'restaurant.member_added',
    actor,
    entityType: 'restaurant_member',
    entityId: member?.id ?? customerId,
    metadata: { restaurantId, role },
    request,
  })
  return member!
}

async function updateRestaurantMember(
  db: D1Database,
  restaurantId: string,
  memberId: string,
  body: Record<string, unknown>,
  actor: AuditActor,
  request: Request,
  guard?: (member: MemberRow, nextRole: RestaurantRole) => void,
): Promise<MemberRow> {
  const member = await first<MemberRow>(db, 'SELECT * FROM restaurant_members WHERE id = ? AND restaurant_id = ?', memberId, restaurantId)
  if (!member) throw new ApiError(404, 'not_found', 'Restaurant member not found.')
  const nextRole = body.role === undefined ? member.role : body.role
  if (!isRestaurantRole(nextRole)) throw new ApiError(422, 'validation_failed', 'Unknown restaurant role.')
  const nextStatus = body.status === undefined ? member.status : body.status
  if (!isMemberStatus(nextStatus)) throw new ApiError(422, 'validation_failed', 'Unknown member status.')
  guard?.(member, nextRole)
  if (member.role === 'owner' && member.status === 'active' && (nextRole !== 'owner' || nextStatus !== 'active')) {
    if ((await activeOwnerCount(db, restaurantId)) <= 1) {
      throw new ApiError(409, 'last_owner', 'A restaurant must keep at least one active owner.')
    }
  }
  await db
    .prepare('UPDATE restaurant_members SET role = ?, status = ?, updated_at = ? WHERE id = ? AND restaurant_id = ?')
    .bind(nextRole, nextStatus, nowIso(), member.id, restaurantId)
    .run()
  await recordAudit(db, {
    action: 'restaurant.member_updated',
    actor,
    entityType: 'restaurant_member',
    entityId: member.id,
    metadata: { restaurantId, role: nextRole, status: nextStatus },
    request,
  })
  const updated = await first<MemberRow>(db, 'SELECT * FROM restaurant_members WHERE id = ?', member.id)
  return updated!
}

async function removeRestaurantMember(
  db: D1Database,
  restaurantId: string,
  memberId: string,
  actor: AuditActor,
  request: Request,
  guard?: (member: MemberRow) => void,
): Promise<void> {
  const member = await first<MemberRow>(db, 'SELECT * FROM restaurant_members WHERE id = ? AND restaurant_id = ?', memberId, restaurantId)
  if (!member) throw new ApiError(404, 'not_found', 'Restaurant member not found.')
  guard?.(member)
  if (member.role === 'owner' && member.status === 'active' && (await activeOwnerCount(db, restaurantId)) <= 1) {
    throw new ApiError(409, 'last_owner', 'A restaurant must keep at least one active owner.')
  }
  await db.prepare('DELETE FROM restaurant_members WHERE id = ? AND restaurant_id = ?').bind(member.id, restaurantId).run()
  await recordAudit(db, {
    action: 'restaurant.member_removed',
    actor,
    entityType: 'restaurant_member',
    entityId: member.id,
    metadata: { restaurantId, userRef: member.user_ref },
    request,
  })
}

function assertOwnerForRoleChange(caller: RestaurantMember, targetRole?: string, targetMember?: MemberRow): void {
  if (caller.role === 'owner') return
  if (targetRole === 'owner') throw new ApiError(403, 'forbidden', 'Only an owner can assign the owner role.')
  if (targetMember?.role === 'owner') throw new ApiError(403, 'forbidden', 'Only an owner can change another owner.')
}

/** Platform administrator routes for creating restaurants and their first members. */
export function createAdminRestaurantRoutes() {
  const routes = new Hono<AdminEnv>()

  routes.get('/', async (c) => {
    const db = requireDb(c.env)
    const rows = await all<RestaurantRow & { member_count: number }>(
      db,
      `SELECT r.*, (SELECT COUNT(*) FROM restaurant_members m WHERE m.restaurant_id = r.id) AS member_count
         FROM restaurants r ORDER BY r.created_at DESC LIMIT 200`,
    )
    return jsonOk({ restaurants: rows.map((row) => ({ ...mapRestaurant(row), memberCount: row.member_count })) })
  })

  routes.post('/', requireWrite, async (c) => {
    const db = requireDb(c.env)
    const admin = c.get('admin')
    const body = await readJsonObject(c)
    const fields = validateRestaurantFields(body, true)
    const id = newId()
    const now = nowIso()
    try {
      await db
        .prepare(
          `INSERT INTO restaurants (id, slug, name, status, currency, timezone, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(id, fields.slug, fields.name, fields.status ?? 'prospect', fields.currency ?? 'KES', fields.timezone ?? 'Africa/Nairobi', now, now)
        .run()
    } catch {
      throw new ApiError(409, 'already_exists', 'A restaurant with that slug already exists.')
    }
    await recordAudit(db, {
      action: 'restaurant.created',
      actor: { id: admin.id, email: admin.email },
      entityType: 'restaurant',
      entityId: id,
      metadata: { slug: fields.slug, name: fields.name },
      request: c.req.raw,
    })
    const restaurant = await getRestaurantRow(db, id)
    return jsonOk({ restaurant: mapRestaurant(restaurant!) }, { status: 201 })
  })

  routes.get('/:id', async (c) => {
    const db = requireDb(c.env)
    const restaurant = await getRestaurantRow(db, c.req.param('id'))
    if (!restaurant) throw new ApiError(404, 'not_found', 'Restaurant not found.')
    const members = await all<MemberRow>(db, 'SELECT * FROM restaurant_members WHERE restaurant_id = ? ORDER BY created_at ASC', restaurant.id)
    return jsonOk({ restaurant: mapRestaurant(restaurant), members: members.map(mapMember) })
  })

  routes.post('/:id/members', requireWrite, async (c) => {
    const db = requireDb(c.env)
    const admin = c.get('admin')
    const restaurantId = c.req.param('id')
    const restaurant = await getRestaurantRow(db, restaurantId)
    if (!restaurant) throw new ApiError(404, 'not_found', 'Restaurant not found.')
    const body = await readJsonObject(c)
    const member = await addRestaurantMember(db, restaurantId, body, admin, c.req.raw)
    return jsonOk({ member: mapMember(member) }, { status: 201 })
  })

  routes.patch('/:id/members/:memberId', requireWrite, async (c) => {
    const db = requireDb(c.env)
    const admin = c.get('admin')
    const restaurantId = c.req.param('id')
    const body = await readJsonObject(c)
    const member = await updateRestaurantMember(db, restaurantId, c.req.param('memberId'), body, admin, c.req.raw)
    return jsonOk({ member: mapMember(member) })
  })

  routes.delete('/:id/members/:memberId', requireWrite, async (c) => {
    const db = requireDb(c.env)
    const admin = c.get('admin')
    const restaurantId = c.req.param('id')
    await removeRestaurantMember(db, restaurantId, c.req.param('memberId'), admin, c.req.raw)
    return jsonOk({ ok: true })
  })

  routes.all('*', () => { throw new ApiError(404, 'not_found', 'Unknown restaurant endpoint.') })
  routes.onError((error) => handleApiError(error))
  return routes
}

/** Staff-facing restaurant routes authenticated by a customer OTP session. */
export function createPublicRestaurantRoutes() {
  const routes = new Hono<{ Bindings: Env }>()

  async function staffSession(c: Context<{ Bindings: Env }>) {
    const db = requireDb(c.env)
    const token = c.req.header('Authorization')?.replace('Bearer ', '') || c.req.query('token')
    if (!token) throw new ApiError(401, 'unauthorized', 'Session token required.')
    const customer = await getCustomerBySessionToken(db, token)
    if (!customer) throw new ApiError(401, 'unauthorized', 'Invalid or expired session.')
    return { db, customer }
  }

  routes.get('/', async (c) => {
    const { db, customer } = await staffSession(c)
    const rows = await all<RestaurantRow & { role: RestaurantRole }>(
      db,
      `SELECT r.*, m.role FROM restaurant_members m
         JOIN restaurants r ON r.id = m.restaurant_id
        WHERE m.user_ref = ? AND m.status = 'active'
        ORDER BY r.name ASC`,
      customer.id,
    )
    return jsonOk({ restaurants: rows.map((row) => ({ ...mapRestaurant(row), role: row.role })) })
  })

  routes.get('/:id', async (c) => {
    const { db, customer } = await staffSession(c)
    const restaurantId = c.req.param('id')
    const member = await requireRestaurantPermission(db, restaurantId, customer.id, 'business.read', c.req.raw)
    const restaurant = await getRestaurantRow(db, restaurantId)
    if (!restaurant) throw new ApiError(404, 'not_found', 'Restaurant not found.')
    return jsonOk({ restaurant: mapRestaurant(restaurant), role: member.role })
  })

  routes.patch('/:id', async (c) => {
    const { db, customer } = await staffSession(c)
    const restaurantId = c.req.param('id')
    await requireRestaurantPermission(db, restaurantId, customer.id, 'business.update', c.req.raw)
    const restaurant = await getRestaurantRow(db, restaurantId)
    if (!restaurant) throw new ApiError(404, 'not_found', 'Restaurant not found.')
    const body = await readJsonObject(c)
    // Status is platform-controlled and is not editable through this route.
    const fields = validateRestaurantFields(body, false)
    const updates: string[] = []
    const values: unknown[] = []
    if (fields.name !== undefined) { updates.push('name = ?'); values.push(fields.name) }
    if (fields.currency !== undefined) { updates.push('currency = ?'); values.push(fields.currency) }
    if (fields.timezone !== undefined) { updates.push('timezone = ?'); values.push(fields.timezone) }
    if (!updates.length) throw new ApiError(422, 'validation_failed', 'No supported fields were provided.')
    updates.push('updated_at = ?'); values.push(nowIso())
    await db.prepare(`UPDATE restaurants SET ${updates.join(', ')} WHERE id = ?`).bind(...values, restaurantId).run()
    await recordAudit(db, {
      action: 'restaurant.business_updated',
      actor: { id: customer.id, email: customer.email },
      entityType: 'restaurant',
      entityId: restaurantId,
      metadata: { fields: Object.keys(fields) },
      request: c.req.raw,
    })
    const updated = await getRestaurantRow(db, restaurantId)
    return jsonOk({ restaurant: mapRestaurant(updated!) })
  })

  routes.get('/:id/domains', async (c) => {
    const { db, customer } = await staffSession(c)
    const restaurantId = c.req.param('id')
    await requireRestaurantPermission(db, restaurantId, customer.id, 'business.read', c.req.raw)
    const rows = await all<{ host: string; kind: string; is_primary: number; created_at: string }>(
      db,
      'SELECT host, kind, is_primary, created_at FROM restaurant_domains WHERE restaurant_id = ? ORDER BY is_primary DESC, host',
      restaurantId,
    )
    return jsonOk({
      domains: rows.map((row) => ({ host: row.host, kind: row.kind, isPrimary: row.is_primary === 1, createdAt: row.created_at })),
    })
  })

  routes.get('/:id/members', async (c) => {
    const { db, customer } = await staffSession(c)
    const restaurantId = c.req.param('id')
    await requireRestaurantPermission(db, restaurantId, customer.id, 'staff.manage', c.req.raw)
    const members = await all<MemberRow>(db, 'SELECT * FROM restaurant_members WHERE restaurant_id = ? ORDER BY created_at ASC', restaurantId)
    return jsonOk({ members: members.map(mapMember) })
  })

  routes.post('/:id/members', async (c) => {
    const { db, customer } = await staffSession(c)
    const restaurantId = c.req.param('id')
    const caller = await requireRestaurantPermission(db, restaurantId, customer.id, 'staff.manage', c.req.raw)
    const body = await readJsonObject(c)
    const member = await addRestaurantMember(db, restaurantId, body, { id: customer.id, email: customer.email }, c.req.raw, (role) => {
      assertOwnerForRoleChange(caller, role)
    })
    return jsonOk({ member: mapMember(member) }, { status: 201 })
  })

  routes.patch('/:id/members/:memberId', async (c) => {
    const { db, customer } = await staffSession(c)
    const restaurantId = c.req.param('id')
    const caller = await requireRestaurantPermission(db, restaurantId, customer.id, 'staff.manage', c.req.raw)
    const body = await readJsonObject(c)
    const member = await updateRestaurantMember(
      db,
      restaurantId,
      c.req.param('memberId'),
      body,
      { id: customer.id, email: customer.email },
      c.req.raw,
      (target, nextRole) => assertOwnerForRoleChange(caller, nextRole === 'owner' ? 'owner' : undefined, target),
    )
    return jsonOk({ member: mapMember(member) })
  })

  routes.delete('/:id/members/:memberId', async (c) => {
    const { db, customer } = await staffSession(c)
    const restaurantId = c.req.param('id')
    const caller = await requireRestaurantPermission(db, restaurantId, customer.id, 'staff.manage', c.req.raw)
    await removeRestaurantMember(
      db,
      restaurantId,
      c.req.param('memberId'),
      { id: customer.id, email: customer.email },
      c.req.raw,
      (target) => assertOwnerForRoleChange(caller, undefined, target),
    )
    return jsonOk({ ok: true })
  })

  routes.all('*', () => { throw new ApiError(404, 'not_found', 'Unknown restaurant endpoint.') })
  routes.onError((error) => handleApiError(error))
  return routes
}

export { RESTAURANT_ROLES }
