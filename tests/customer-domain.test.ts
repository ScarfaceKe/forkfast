import { describe, it, expect, beforeAll, afterAll } from 'vitest'

import { runMigrations } from '../src/server/db/migrator'
import { createTestEnv, executionContext, type TestEnv } from './helpers'
import { newId, nowIso } from '../src/server/db/client'
import { generatePreview, approvePreview } from '../src/server/demo/service'
import { startCheckout, simulatePayment } from '../src/server/purchase/service'
import * as purchaseRepo from '../src/server/purchase/repository'
import * as customerRepo from '../src/server/customers/repository'
import { createAdminRoutes } from '../src/server/routes/admin'
import { createPublicCustomerRoutes } from '../src/server/routes/customers'

let context: TestEnv
let origin = 'https://forkfast.example'
const owner = {
  id: 'admin-domain-owner',
  authSubject: 'sub-domain-owner',
  email: 'domain-owner@example.com',
  displayName: 'Domain Owner',
  role: 'owner' as const,
  status: 'active' as const,
  lastSeenAt: null,
}

let adminRoutes: ReturnType<typeof createAdminRoutes>
let publicRoutes: ReturnType<typeof createPublicCustomerRoutes>

beforeAll(async () => {
  context = await createTestEnv({ MPESA_TEST_MODE: 'true', APP_ORIGIN: origin } as any)
  origin = context.env.APP_ORIGIN || origin
  await runMigrations(context.env.DB!)
  adminRoutes = createAdminRoutes({ resolve: async () => ({ status: 'authorized', admin: owner }) })
  publicRoutes = createPublicCustomerRoutes()
})

afterAll(async () => {
  await context.dispose()
})

const adminCall = (path: string, init: RequestInit = {}) => {
  const headers = new Headers(init.headers)
  if (!headers.has('Origin')) headers.set('Origin', origin)
  return adminRoutes.fetch(new Request(`${origin}${path}`, { ...init, headers }), context.env as any, executionContext)
}

const publicCall = (path: string, init: RequestInit = {}) =>
  publicRoutes.fetch(new Request(`${origin}${path}`, init), context.env as any, executionContext)

async function seedLead() {
  const db = context.env.DB!
  const leadId = newId()
  const now = nowIso()
  await db.prepare(`INSERT INTO leads (id, business_name, name_key, category, subcategory, description, business_model, offerings, website_status, website_url, website_domain, website_issues, location, town, county, shopping_mall, branch, maps_url, status, qualification, outreach_ready, sources, source_url, verification, physically_visited, contacted, priority, duplicate_of, created_by, created_at, updated_at)
     VALUES (?, ?, ?, 'pizza', '', '', 'ready_made', '[]', 'none', '', '', '[]', 'CBD', 'Nairobi', '', '', '', '', 'new', 'qualified', 1, '[]', '', 'manual', 0, 0, 50, NULL, 'test', ?, ?)`).bind(leadId, 'Domain Test Pizza', 'domaintestpizza', now, now).run()
  return leadId
}

async function createPaidWebsite() {
  const db = context.env.DB!
  const env = context.env
  const leadId = await seedLead()
  const preview = await generatePreview(db, 'admin', leadId)
  await approvePreview(db, 'admin', preview.id)
  await purchaseRepo.updatePricing(db, { standardPriceMinor: 1000000, setupFeeMinor: 500000, active: true, paymentMethods: ['mpesa'] }, 'admin')
  const checkout = await startCheckout(env, db, preview.id, {
    customerName: 'Jane Domain',
    customerPhone: '254712345678',
    customerEmail: 'jane-domain@example.com',
    themeKey: preview.theme,
  })
  await simulatePayment(db, checkout.purchaseId)

  const website = await customerRepo.findWebsiteByPurchase(db, checkout.purchaseId)
  const customer = website ? await customerRepo.getCustomer(db, website.customerId) : null
  if (!customer || !website) throw new Error('Customer or website was not created.')

  // Log the customer in through the public OTP flow.
  const otpRes = await publicCall('/request-otp', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: customer.email }),
  })
  const otpBody: any = await otpRes.json()
  expect(otpRes.status).toBe(200)
  const verifyRes = await publicCall('/verify-otp', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ customerId: otpBody.data.customerId, otp: otpBody.data.otp }),
  })
  const verifyBody: any = await verifyRes.json()
  expect(verifyRes.status).toBe(200)
  return { customer, website, token: verifyBody.data.token as string }
}

async function prepareForLaunch(websiteId: string, token: string) {
  // Save enough onboarding data for the quality check to pass.
  const onboardingRes = await publicCall(`/websites/${websiteId}/onboarding`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify({
      businessName: 'Domain Test Pizza',
      products: ['Pizza'],
      productPrices: { Pizza: 1200 },
      phone: '254712345678',
      location: 'Nairobi',
    }),
  })
  expect(onboardingRes.status).toBe(200)

  const qcRes = await adminCall(`/customers/websites/${websiteId}/quality-check`, { method: 'POST' })
  const qcBody: any = await qcRes.json()
  expect(qcRes.status).toBe(200)
  expect(qcBody.data.passed).toBe(true)

  const statusRes = await adminCall(`/customers/websites/${websiteId}/status`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ status: 'awaiting_admin_approval', reason: 'Ready for launch test.' }),
  })
  expect(statusRes.status).toBe(200)
}

describe('customer website domain handling', () => {
  it('allows an optional custom-domain request and can clear it', async () => {
    const { website, token } = await createPaidWebsite()

    const requestRes = await publicCall(`/websites/${website.id}/domain`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ customDomain: 'example.co.ke' }),
    })
    const requestBody: any = await requestRes.json()
    expect(requestRes.status).toBe(200)
    expect(requestBody.data.website.customDomain).toBe('example.co.ke')
    expect(requestBody.data.website.domainStatus).toBe('pending')

    const clearRes = await publicCall(`/websites/${website.id}/domain`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ customDomain: '' }),
    })
    const clearBody: any = await clearRes.json()
    expect(clearRes.status).toBe(200)
    expect(clearBody.data.website.customDomain).toBeNull()
    expect(clearBody.data.website.domainStatus).toBe('not_configured')
  })

  it('uses the verified custom domain when launching', async () => {
    const { website, token } = await createPaidWebsite()

    const requestRes = await publicCall(`/websites/${website.id}/domain`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ customDomain: 'verified.example.com' }),
    })
    expect(requestRes.status).toBe(200)

    const verifyRes = await adminCall(`/customers/websites/${website.id}/domain/verify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ verified: true }),
    })
    expect(verifyRes.status).toBe(200)

    await prepareForLaunch(website.id, token)

    const launchRes = await adminCall(`/customers/websites/${website.id}/approve-launch`, { method: 'POST' })
    const launchBody: any = await launchRes.json()
    expect(launchRes.status).toBe(200)
    expect(launchBody.data.productionUrl).toBe('https://verified.example.com')

    const updated = await customerRepo.getWebsite(context.env.DB!, website.id)
    expect(updated?.status).toBe('live')
    expect(updated?.productionUrl).toBe('https://verified.example.com')
    expect(updated?.domainStatus).toBe('active')
  })

  it('falls back to the subdomain when no custom domain is verified', async () => {
    const { website, token } = await createPaidWebsite()
    await prepareForLaunch(website.id, token)

    const launchRes = await adminCall(`/customers/websites/${website.id}/approve-launch`, { method: 'POST' })
    const launchBody: any = await launchRes.json()
    expect(launchRes.status).toBe(200)
    expect(launchBody.data.productionUrl).toBe(`https://${website.subdomain}.forkfast.app`)

    const updated = await customerRepo.getWebsite(context.env.DB!, website.id)
    expect(updated?.status).toBe('live')
    expect(updated?.productionUrl).toBe(`https://${website.subdomain}.forkfast.app`)
  })
})
