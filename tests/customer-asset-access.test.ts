import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import worker from '../src/worker'
import { runMigrations } from '../src/server/db/migrator'
import { createTestEnv, executionContext, createMemoryBucket, type TestEnv } from './helpers'
import { newId, nowIso } from '../src/server/db/client'
import { generatePreview, approvePreview } from '../src/server/demo/service'
import { startCheckout, simulatePayment } from '../src/server/purchase/service'
import * as customerRepo from '../src/server/customers/repository'

let context: TestEnv
const origin = 'https://forkfast.example'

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

describe('customer asset access', () => {
  let account: any
  let productUrl = ''
  let logoUrl = ''
  let otherUrl = ''

  beforeAll(async () => {
    account = await createRestaurant('Asset Cafe', 'cafe', '254700000099')
  })

  it('uploads a product photo, logo and other asset', async () => {
    const png = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 0])
    const upload = async (category: string) => {
      const form = new FormData()
      form.append('file', new Blob([png], { type: 'image/png' }), `${category}.png`)
      form.append('category', category)
      const res = await worker.fetch(new Request(`${origin}/api/public/customers/websites/${account.website.id}/assets`, { method: 'POST', headers: { Authorization: `Bearer ${account.token}` }, body: form }), context.env as any, executionContext)
      const body: any = await res.json() as any
      expect(res.status).toBe(200)
      return body.data.url as string
    }
    productUrl = await upload('product')
    logoUrl = await upload('logo')
    otherUrl = await upload('other')
  })

  it('serves product photos without a session token', async () => {
    const res = await worker.fetch(new Request(`${origin}${productUrl}`), context.env as any, executionContext)
    expect(res.status).toBe(200)
  })

  it('requires a session token for logos', async () => {
    const noToken = await worker.fetch(new Request(`${origin}${logoUrl}`), context.env as any, executionContext)
    expect(noToken.status).toBe(401)
    const withToken = await worker.fetch(new Request(`${origin}${logoUrl}`, { headers: { Authorization: `Bearer ${account.token}` } }), context.env as any, executionContext)
    expect(withToken.status).toBe(200)
  })

  it('requires a session token for other assets', async () => {
    const noToken = await worker.fetch(new Request(`${origin}${otherUrl}`), context.env as any, executionContext)
    expect(noToken.status).toBe(401)
    const withToken = await worker.fetch(new Request(`${origin}${otherUrl}`, { headers: { Authorization: `Bearer ${account.token}` } }), context.env as any, executionContext)
    expect(withToken.status).toBe(200)
  })

  it('rejects another customer session for private assets', async () => {
    const otherAccount = await createRestaurant('Other Cafe', 'cafe', '254700000100')
    const res = await worker.fetch(new Request(`${origin}${logoUrl}`, { headers: { Authorization: `Bearer ${otherAccount.token}` } }), context.env as any, executionContext)
    expect(res.status).toBe(403)
  })
})
