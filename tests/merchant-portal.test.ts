import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import worker from '../src/worker'
import { runMigrations } from '../src/server/db/migrator'
import { createTestEnv, executionContext, createMemoryBucket, type TestEnv } from './helpers'
import { newId, nowIso } from '../src/server/db/client'
import { generatePreview, approvePreview } from '../src/server/demo/service'
import { startCheckout, simulatePayment } from '../src/server/purchase/service'
import * as customerRepo from '../src/server/customers/repository'
import * as orders from '../src/server/orders/service'

let context: TestEnv
const origin = 'https://forkfast.example'

const customerApi = (path: string, token: string, init: RequestInit = {}) => worker.fetch(new Request(`${origin}${path}`, { ...init, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, ...(init.headers || {}) } }), context.env as any, executionContext)

async function seedLead(name: string, category: string) {
  const db = context.env.DB!
  const leadId = newId()
  const now = nowIso()
  await db.prepare(`INSERT INTO leads (id, business_name, name_key, category, subcategory, description, business_model, offerings, website_status, website_url, website_domain, website_issues, location, town, county, shopping_mall, branch, maps_url, status, qualification, outreach_ready, sources, source_url, verification, physically_visited, contacted, priority, duplicate_of, created_by, created_at, updated_at)
     VALUES (?, ?, ?, ?, '', '', 'ready_made', '[]', 'none', '', '', '[]', 'Nairobi', 'Nairobi', '', '', '', '', 'new', 'qualified', 1, '[]', '', 'manual', 0, 0, 50, NULL, 'test', ?, ?)`).bind(leadId, name, name.toLowerCase().replace(/[^a-z0-9]/g, ''), category, now, now).run()
  return leadId
}

async function createRestaurant(name: string, category: string, phone: string) {
  const db = context.env.DB!
  const env = context.env
  const leadId = await seedLead(name, category)
  const preview = await generatePreview(db, 'admin', leadId)
  await approvePreview(db, 'admin', preview.id)
  const checkout = await startCheckout(env, db, preview.id, { customerName: name + ' Owner', customerPhone: phone, customerEmail: `${name.toLowerCase().replace(/[^a-z]/g, '')}@example.com`, themeKey: preview.theme, packageType: 'monthly' })
  await simulatePayment(db, checkout.purchaseId)
  const website = await customerRepo.findWebsiteByPurchase(db, checkout.purchaseId)
  const customer = website ? await customerRepo.getCustomer(db, website.customerId) : null
  if (!website || !customer) throw new Error('Website was not created.')
  // Log in through OTP test mode.
  const otpRes = await worker.fetch(new Request(`${origin}/api/public/customers/request-otp`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: customer.email }) }), env as any, executionContext)
  const otpBody: any = await otpRes.json() as any
  const verifyRes = await worker.fetch(new Request(`${origin}/api/public/customers/verify-otp`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ customerId: otpBody.data.customerId, otp: otpBody.data.otp }) }), env as any, executionContext)
  const verifyBody: any = await verifyRes.json() as any
  return { customer, website, token: verifyBody.data.token as string }
}

beforeAll(async () => {
  context = await createTestEnv({ MPESA_TEST_MODE: 'true', OTP_TEST_MODE: 'true', MEGAPAY_ENCRYPTION_KEY: 'mp-test-key-0123456789', FILES: createMemoryBucket() } as any)
  await runMigrations(context.env.DB!)
})

afterAll(async () => { await context.dispose() })

describe('merchant portal: categories, images, staff and analytics', () => {
  let a: any, b: any, c: any

  it('creates three separate restaurant accounts', async () => {
    a = await createRestaurant('Alpha Burger', 'burger', '254700000001')
    b = await createRestaurant('Bravo Pizza', 'pizza', '254700000002')
    c = await createRestaurant('Charlie Cake', 'cake-studio', '254700000003')
    expect(a.website.id).not.toBe(b.website.id)
    expect(b.website.id).not.toBe(c.website.id)
    expect(a.customer.id).not.toBe(b.customer.id)
  })

  it('manages categories per restaurant', async () => {
    await customerApi(`/api/public/customers/websites/${a.website.id}/menu`, a.token, { method: 'POST', body: JSON.stringify({ name: 'Burger', priceMinor: 50000, category: 'Mains' }) })
    await customerApi(`/api/public/customers/websites/${a.website.id}/menu`, a.token, { method: 'POST', body: JSON.stringify({ name: 'Soda', priceMinor: 15000, category: 'Drinks' }) })
    const cats = await (await customerApi(`/api/public/customers/websites/${a.website.id}/categories`, a.token)).json() as any
    expect(cats.data.categories).toEqual(expect.arrayContaining(['Mains', 'Drinks']))
    // Rename
    await customerApi(`/api/public/customers/websites/${a.website.id}/categories/Drinks`, a.token, { method: 'PATCH', body: JSON.stringify({ name: 'Beverages' }) })
    const cats2 = await (await customerApi(`/api/public/customers/websites/${a.website.id}/categories`, a.token)).json() as any
    expect(cats2.data.categories).toContain('Beverages')
    expect(cats2.data.categories).not.toContain('Drinks')
    // Delete category clears item category but keeps item
    await customerApi(`/api/public/customers/websites/${a.website.id}/categories/Beverages`, a.token, { method: 'DELETE' })
    const menu = await (await customerApi(`/api/public/customers/websites/${a.website.id}/menu`, a.token)).json() as any
    expect(menu.data.items).toHaveLength(2)
  })

  it('uploads a product image', async () => {
    const menu = await (await customerApi(`/api/public/customers/websites/${a.website.id}/menu`, a.token)).json() as any
    const itemId = menu.data.items[0].id
    const png = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 0])
    const form = new FormData()
    form.append('file', new Blob([png], { type: 'image/png' }), 'burger.png')
    const res = await worker.fetch(new Request(`${origin}/api/public/customers/websites/${a.website.id}/menu/${itemId}/image`, { method: 'POST', headers: { Authorization: `Bearer ${a.token}` }, body: form }), context.env as any, executionContext)
    const body: any = await res.json() as any
    expect(res.status).toBe(200)
    expect(body.data.url).toContain('/assets/')
    const menu2 = await (await customerApi(`/api/public/customers/websites/${a.website.id}/menu`, a.token)).json() as any
    const updated = menu2.data.items.find((i: any) => i.id === itemId)
    expect(updated.imageUrl).toBe(body.data.url)
  })

  it('manages staff permissions per restaurant', async () => {
    const created = await (await customerApi(`/api/public/customers/websites/${a.website.id}/staff`, a.token, { method: 'POST', body: JSON.stringify({ name: 'A Staff', email: 'astaff@example.com', role: 'kitchen' }) })).json() as any
    expect(created.data.staff.role).toBe('kitchen')
    const staffId = created.data.staff.id
    const list = await (await customerApi(`/api/public/customers/websites/${a.website.id}/staff`, a.token)).json() as any
    expect(list.data.staff).toHaveLength(1)
    // Update
    const updated = await (await customerApi(`/api/public/customers/websites/${a.website.id}/staff/${staffId}`, a.token, { method: 'PATCH', body: JSON.stringify({ role: 'manager', status: 'active' }) })).json() as any
    expect(updated.data.staff.role).toBe('manager')
    // B cannot see A staff
    const cross = await customerApi(`/api/public/customers/websites/${a.website.id}/staff`, b.token)
    expect(cross.status).toBe(403)
    // Delete
    await customerApi(`/api/public/customers/websites/${a.website.id}/staff/${staffId}`, a.token, { method: 'DELETE' })
    const list2 = await (await customerApi(`/api/public/customers/websites/${a.website.id}/staff`, a.token)).json() as any
    expect(list2.data.staff).toHaveLength(0)
  })

  it('records basic analytics per restaurant', async () => {
    // Create an order for A directly through the tenant order service.
    const menu = await (await customerApi(`/api/public/customers/websites/${a.website.id}/menu`, a.token)).json() as any
    const itemId = menu.data.items[0].id
    const result = await orders.createOrder(context.env.DB!, a.website.id, { customerName: 'Buyer', customerPhone: '254700000001', fulfilment: 'collection', items: [{ menuItemId: itemId, quantity: 2 }] })
    const orderId = result.order.id
    await orders.markOrderPaid(context.env.DB!, orderId, 'TEST-REF')
    const analytics = await (await customerApi(`/api/public/customers/websites/${a.website.id}/analytics`, a.token)).json() as any
    expect(analytics.data.analytics.totalOrders).toBe(1)
    expect(analytics.data.analytics.paidOrders).toBe(1)
    expect(analytics.data.analytics.revenueMinor).toBeGreaterThan(0)
    // B analytics unaffected
    const bAnalytics = await (await customerApi(`/api/public/customers/websites/${b.website.id}/analytics`, b.token)).json() as any
    expect(bAnalytics.data.analytics.totalOrders).toBe(0)
  })

  it('isolates menu and settings between restaurants', async () => {
    // Add item to B
    await customerApi(`/api/public/customers/websites/${b.website.id}/menu`, b.token, { method: 'POST', body: JSON.stringify({ name: 'Pizza', priceMinor: 90000, category: 'Mains' }) })
    const aMenu = await (await customerApi(`/api/public/customers/websites/${a.website.id}/menu`, a.token)).json() as any
    const bMenu = await (await customerApi(`/api/public/customers/websites/${b.website.id}/menu`, b.token)).json() as any
    const aNames = aMenu.data.items.map((i: any) => i.name)
    const bNames = bMenu.data.items.map((i: any) => i.name)
    expect(aNames).not.toContain('Pizza')
    expect(bNames).toContain('Pizza')
    // Settings isolation
    await customerApi(`/api/public/customers/websites/${b.website.id}/order-settings`, b.token, { method: 'PUT', body: JSON.stringify({ deliveryFeeMinor: 777, minOrderMinor: 1000 }) })
    const aSettings = await (await customerApi(`/api/public/customers/websites/${a.website.id}/order-settings`, a.token)).json() as any
    const bSettings = await (await customerApi(`/api/public/customers/websites/${b.website.id}/order-settings`, b.token)).json() as any
    expect(aSettings.data.settings.deliveryFeeMinor).not.toBe(777)
    expect(bSettings.data.settings.deliveryFeeMinor).toBe(777)
  })
})
