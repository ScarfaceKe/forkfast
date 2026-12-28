import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { runMigrations } from '../src/server/db/migrator'
import { createTestEnv, type TestEnv } from './helpers'
import { newId } from '../src/server/db/client'
import * as customerRepo from '../src/server/customers/repository'
import * as orders from '../src/server/orders/service'

let context: TestEnv
const db = () => context.env.DB!

beforeAll(async () => {
  context = await createTestEnv()
  await runMigrations(db())
})

afterAll(async () => {
  await context.dispose()
})

async function seedWebsite(businessName: string): Promise<string> {
  const customer = await customerRepo.createCustomer(db(), { leadId: null, purchaseId: null, previewId: null, name: businessName, email: null, phone: null })
  const website = await customerRepo.createWebsite(db(), { customerId: customer.id, leadId: null, purchaseId: null, previewId: null, businessName, packageName: 'standard', themeKey: 'burger' })
  return website.id
}

async function insertOrder(websiteId: string, opts: { created_at: string; total: number; status: string; payment: string; fulfilment: string }) {
  await db().prepare(`INSERT INTO restaurant_orders (id, order_number, website_id, customer_name, customer_phone, fulfilment, subtotal_minor, delivery_fee_minor, total_minor, currency, status, payment_status, tracking_token, created_at, updated_at)
     VALUES (?, ?, ?, 'Cust', '254700000000', ?, ?, 0, ?, 'KES', ?, ?, ?, ?, ?)`).bind(
    newId(), `ORD-${Math.random().toString(36).slice(2, 8)}`, websiteId, opts.fulfilment, opts.total, opts.total, opts.status, opts.payment, newId(), opts.created_at, opts.created_at,
  ).run()
}

describe('restaurant analytics date filter (SQL)', () => {
  it('filters by From/To (inclusive) and isolates tenants', async () => {
    const wA = await seedWebsite('Restaurant A')
    const wB = await seedWebsite('Restaurant B')

    // Nairobi dates -> stored as UTC ISO. Use helper by passing date strings; insert created_at as UTC ISO for boundary control.
    // We insert using UTC timestamps corresponding to Nairobi midnight boundaries.
    const toUtc = (d: string, h = 0) => new Date(`${d}T${String(h).padStart(2, '0')}:00:00+03:00`).toISOString()

    // before range
    await insertOrder(wA, { created_at: toUtc('2026-01-09', 23), total: 10000, status: 'completed', payment: 'paid', fulfilment: 'collection' }) // Jan 9 23:00 Nairobi = Jan 9 20:00 UTC (before Jan 10)
    // on from date
    await insertOrder(wA, { created_at: toUtc('2026-01-10', 0), total: 20000, status: 'completed', payment: 'paid', fulfilment: 'delivery' })
    // within
    await insertOrder(wA, { created_at: toUtc('2026-01-12', 12), total: 30000, status: 'cancelled', payment: 'pending', fulfilment: 'collection' })
    // on to date (late)
    await insertOrder(wA, { created_at: toUtc('2026-01-15', 23), total: 40000, status: 'completed', payment: 'paid', fulfilment: 'delivery' })
    // after range
    await insertOrder(wA, { created_at: toUtc('2026-01-16', 1), total: 50000, status: 'completed', payment: 'paid', fulfilment: 'collection' })
    // other restaurant inside range
    await insertOrder(wB, { created_at: toUtc('2026-01-11', 10), total: 99999, status: 'completed', payment: 'paid', fulfilment: 'collection' })

    const analytics = await orders.getAnalytics(db(), wA, '2026-01-10', '2026-01-15')
    expect(analytics.totalOrders).toBe(3) // from, within, to (late)
    expect(analytics.revenueMinor).toBe(20000 + 40000) // paid only
    expect(analytics.paidOrders).toBe(2)
    expect(analytics.pendingOrders).toBe(1)
    // cancelled count via statusCounts
    const cancelled = analytics.statusCounts.find((s: any) => s.status === 'cancelled')
    expect(cancelled?.count).toBe(1)

    // changing range changes totals
    const analytics2 = await orders.getAnalytics(db(), wA, '2026-01-12', '2026-01-12')
    expect(analytics2.totalOrders).toBe(1)

    // invalid range returns? just ensure no crash with from>to still runs (backend doesn't validate; frontend should)
    // tenant isolation: B's analytics excludes A
    const bAnalytics = await orders.getAnalytics(db(), wB, '2026-01-10', '2026-01-15')
    expect(bAnalytics.totalOrders).toBe(1)
    expect(bAnalytics.revenueMinor).toBe(99999)
  })
})
