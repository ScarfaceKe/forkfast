import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { runMigrations } from '../src/server/db/migrator'
import { createAdminRoutes } from '../src/server/routes/admin'
import { createCustomer } from '../src/server/customers/repository'
import { all } from '../src/server/db/client'
import type { Env } from '../src/server/env'
import { createTestEnv, executionContext, type TestEnv } from './helpers'

const PASSWORD = 'test-password-123'
let context: TestEnv
const db = () => context.env.DB!

const admin = {
  id: 'admin-restaurants',
  authSubject: 'test-sub',
  email: 'admin@example.com',
  displayName: 'Test Admin',
  role: 'owner' as const,
  status: 'active' as const,
  lastSeenAt: null,
}

const routes = createAdminRoutes({ resolve: async () => ({ status: 'authorized', admin }) })

const env = (): Env =>
  ({ ...context.env, ADMIN_PASSWORD: PASSWORD, APP_ORIGIN: 'https://sales.example' }) as Env

const call = (method: string, path: string, body?: unknown) =>
  routes.fetch(
    new Request(`https://sales.example${path}`, {
      method,
      headers: {
        Origin: 'https://sales.example',
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    }),
    env(),
    executionContext,
  )

const readData = async <T>(response: Response): Promise<T> => {
  const body = (await response.json()) as { ok: boolean; data: T }
  expect(body.ok).toBe(true)
  return body.data
}

beforeAll(async () => {
  context = await createTestEnv()
  await runMigrations(db())
})

afterAll(async () => {
  await context.dispose()
})

describe('admin restaurant routes', () => {
  it('creates, reads and updates restaurants and manages members with write guards', async () => {
    const created = await call('POST', '/restaurants', { slug: 'alpha-grill', name: 'Alpha Grill' })
    expect(created.status).toBe(201)
    const { restaurant } = await readData<{ restaurant: { id: string; slug: string; name: string; status: string; currency: string } }>(created)
    expect(restaurant.slug).toBe('alpha-grill')
    expect(restaurant.name).toBe('Alpha Grill')
    expect(restaurant.status).toBe('prospect')
    expect(restaurant.currency).toBe('KES')

    expect((await call('POST', '/restaurants', { slug: 'alpha-grill', name: 'Duplicate' })).status).toBe(409)
    expect((await call('POST', '/restaurants', { slug: 'x', name: 'Bad Slug' })).status).toBe(422)

    const list = await call('GET', '/restaurants')
    expect(list.status).toBe(200)
    const listed = await readData<{ restaurants: { id: string; memberCount: number }[] }>(list)
    expect(listed.restaurants.some((row) => row.id === restaurant.id)).toBe(true)

    const owner = await createCustomer(db(), { leadId: null, purchaseId: null, previewId: null, name: 'Owner', email: 'owner@alpha.example', phone: null })
    const staff = await createCustomer(db(), { leadId: null, purchaseId: null, previewId: null, name: 'Staff', email: 'staff@alpha.example', phone: null })
    const secondOwner = await createCustomer(db(), { leadId: null, purchaseId: null, previewId: null, name: 'Second', email: 'second@alpha.example', phone: null })

    const ownerAdded = await call('POST', `/restaurants/${restaurant.id}/members`, { email: owner.email, role: 'owner' })
    expect(ownerAdded.status).toBe(201)
    const ownerMember = (await readData<{ member: { id: string; role: string; status: string } }>(ownerAdded)).member
    expect(ownerMember.role).toBe('owner')

    expect((await call('POST', `/restaurants/${restaurant.id}/members`, { email: owner.email, role: 'superuser' })).status).toBe(422)
    expect((await call('POST', `/restaurants/${restaurant.id}/members`, { email: 'missing@alpha.example', role: 'staff' })).status).toBe(404)

    const staffAdded = await call('POST', `/restaurants/${restaurant.id}/members`, { customerId: staff.id, role: 'staff' })
    expect(staffAdded.status).toBe(201)
    const staffMember = (await readData<{ member: { id: string; role: string } }>(staffAdded)).member

    const promoted = await call('PATCH', `/restaurants/${restaurant.id}/members/${staffMember.id}`, { role: 'manager' })
    expect(promoted.status).toBe(200)
    expect((await readData<{ member: { role: string } }>(promoted)).member.role).toBe('manager')

    const suspended = await call('PATCH', `/restaurants/${restaurant.id}/members/${staffMember.id}`, { status: 'suspended' })
    expect(suspended.status).toBe(200)
    expect((await readData<{ member: { status: string } }>(suspended)).member.status).toBe('suspended')

    // The last active owner cannot be demoted or removed.
    const demoteOwner = await call('PATCH', `/restaurants/${restaurant.id}/members/${ownerMember.id}`, { role: 'staff' })
    expect(demoteOwner.status).toBe(409)
    expect(((await demoteOwner.json()) as { error: { code: string } }).error.code).toBe('last_owner')
    expect((await call('DELETE', `/restaurants/${restaurant.id}/members/${ownerMember.id}`)).status).toBe(409)

    const secondAdded = await call('POST', `/restaurants/${restaurant.id}/members`, { customerId: secondOwner.id, role: 'owner' })
    expect(secondAdded.status).toBe(201)
    expect((await call('DELETE', `/restaurants/${restaurant.id}/members/${ownerMember.id}`)).status).toBe(200)
    expect((await call('DELETE', `/restaurants/${restaurant.id}/members/${staffMember.id}`)).status).toBe(200)

    const detail = await call('GET', `/restaurants/${restaurant.id}`)
    expect(detail.status).toBe(200)
    const { members } = await readData<{ members: { userRef: string; role: string }[] }>(detail)
    expect(members).toHaveLength(1)
    expect(members[0].role).toBe('owner')

    expect((await call('GET', '/restaurants/missing')).status).toBe(404)
    expect((await call('DELETE', `/restaurants/${restaurant.id}/members/missing`)).status).toBe(404)

    const audit = await all<{ action: string }>(db(), "SELECT action FROM audit_log WHERE entity_type IN ('restaurant', 'restaurant_member')")
    const actions = audit.map((row) => row.action)
    expect(actions).toContain('restaurant.created')
    expect(actions).toContain('restaurant.member_added')
    expect(actions).toContain('restaurant.member_updated')
    expect(actions).toContain('restaurant.member_removed')
  })

  it('rejects writes from a read-only administrator', async () => {
    const viewerRoutes = createAdminRoutes({
      resolve: async () => ({ status: 'authorized', admin: { ...admin, role: 'viewer' as const } }),
    })
    const response = await viewerRoutes.fetch(
      new Request('https://sales.example/restaurants', {
        method: 'POST',
        headers: { Origin: 'https://sales.example', 'Content-Type': 'application/json' },
        body: JSON.stringify({ slug: 'viewer-grill', name: 'Viewer Grill' }),
      }),
      env(),
      executionContext,
    )
    expect(response.status).toBe(403)
    expect(((await response.json()) as { error: { message: string } }).error.message).toMatch(/read-only/i)
  })
})
