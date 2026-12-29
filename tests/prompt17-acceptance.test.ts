import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import worker from '../src/worker'
import { runMigrations } from '../src/server/db/migrator'
import { createAdminRoutes } from '../src/server/routes/admin'
import { internalRoutes } from '../src/server/routes/internal'
import { all, first, newId, nowIso, run } from '../src/server/db/client'
import { getBusinessProfile } from '../src/server/intelligence/repository'
import * as demoRepo from '../src/server/demo/repository'
import * as customerRepo from '../src/server/customers/repository'
import { createCustomer, createCustomerSession, createWebsite, updateOnboarding, getOrCreateOnboarding, updateWebsiteStatus } from '../src/server/customers/repository'
import { ensureRenewalCycleQueued, runRenewalCycle } from '../src/server/commercial/renewals'
import { createTestEnv, executionContext, stubAssets, type TestEnv } from './helpers'

let context: TestEnv
const origin = 'https://forkfast.example'
const tickSecret = 'p17-tick-secret'
const db = () => context.env.DB!

const env = () => ({ ...context.env, ASSETS: stubAssets, APP_ORIGIN: origin, JOBS_TICK_SECRET: tickSecret })

const owner = {
  id: 'admin-p17-owner',
  authSubject: 'sub-p17-owner',
  email: 'p17-owner@example.com',
  displayName: 'P17 Owner',
  role: 'owner' as const,
  status: 'active' as const,
  lastSeenAt: null,
}
const adminRoutes = createAdminRoutes({ resolve: async () => ({ status: 'authorized', admin: owner }) })

const admin = (path: string, init: RequestInit = {}) => {
  const headers = new Headers(init.headers)
  if (!headers.has('Origin')) headers.set('Origin', origin)
  return adminRoutes.fetch(new Request(`${origin}${path}`, { ...init, headers }), env() as any, executionContext)
}
const api = (path: string, init: RequestInit = {}) => worker.fetch(new Request(`${origin}${path}`, init), env() as any, executionContext)
const tick = () => internalRoutes.fetch(
  new Request(`${origin}/tick`, { method: 'POST', headers: { Authorization: `Bearer ${tickSecret}` } }),
  env() as any,
  executionContext,
)
const jsonInit = (body: unknown, method = 'POST', token?: string): RequestInit => ({
  method,
  headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
  body: JSON.stringify(body),
})
async function data(res: Response, status = 200): Promise<any> {
  const body: any = await res.json().catch(() => null)
  expect(res.status, JSON.stringify(body)).toBe(status)
  return body?.data
}

// --- Controllable public web + MegaPay stub ---------------------------------
const megaInitCalls: { apiKey: string; email: string; amount: number; msisdn: string; reference: string }[] = []
const megaStatusCalls: { apiKey: string; requestId: string }[] = []
const megaRequests = new Map<string, { amount: string; receipt: string; fail?: boolean }>()
let megaSeq = 0
let megaInitFailNext = false

const responseJson = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
const htmlResponse = (body: string, status = 200) => new Response(body, { status, headers: { 'content-type': 'text/html; charset=utf-8' } })

const BURGER_TIKTOK = `<!doctype html><html><head><meta charset="utf-8"><title>Savanna Burger Hub (@savannaburger) | TikTok</title><meta property="og:title" content="Savanna Burger Hub (@savannaburger)" /><meta property="og:description" content="Burgers and chips in Westlands." /></head><body><p>Savanna Burger Hub. Beef burgers, cheeseburgers, chips and drinks, freshly made. Located in Westlands. Delivery available. WhatsApp 254711222333 or call 0733222333.</p><a href="https://wa.me/254711222333">WhatsApp us</a><a href="tel:+254733222333">Call us</a><img src="https://cdn.tiktok.example/burger.jpg" alt="Burger" /></body></html>`

let siteRouter: (url: URL) => Response | null = () => null
const realFetch = globalThis.fetch

beforeAll(async () => {
  context = await createTestEnv({
    MPESA_TEST_MODE: 'true',
    MEGAPAY_ENCRYPTION_KEY: 'p17-megapay-encryption-key-0123456789',
  } as any)
  await runMigrations(db())
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const raw = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
    let url: URL
    try { url = new URL(raw) } catch { return htmlResponse('bad url', 400) }
    if (url.hostname === 'megapay.co.ke') {
      const body = JSON.parse(String(init?.body ?? '{}'))
      if (url.pathname.endsWith('/initiatestk')) {
        megaInitCalls.push({ apiKey: body.api_key, email: body.email, amount: body.amount, msisdn: body.msisdn, reference: body.reference })
        if (megaInitFailNext) {
          megaInitFailNext = false
          return responseJson({ success: '400', message: 'STK push was rejected by the provider.' })
        }
        const id = `MP-REQ-${++megaSeq}`
        megaRequests.set(id, { amount: String(body.amount), receipt: `MP-RCPT-${megaSeq}` })
        return responseJson({ success: '200', transaction_request_id: id, message: 'STK push sent.' })
      }
      if (url.pathname.endsWith('/transactionstatus')) {
        megaStatusCalls.push({ apiKey: body.api_key, requestId: body.transaction_request_id })
        const found = megaRequests.get(body.transaction_request_id)
        if (!found) return responseJson({ ResultCode: '1', ResultDesc: 'Invalid request' })
        if (found.fail) return responseJson({ ResultCode: '1', ResultDesc: 'Request cancelled by user', TransactionStatus: 'Failed' })
        return responseJson({
          ResultCode: '0', ResultDesc: 'Success', TransactionID: `MP-TX-${body.transaction_request_id}`,
          TransactionStatus: 'Completed', TransactionReceipt: found.receipt, TransactionAmount: found.amount,
        })
      }
      return responseJson({ error: 'not found' }, 404)
    }
    const routed = siteRouter(url)
    if (routed) return routed
    return htmlResponse('not found', 404)
  }) as typeof fetch
  // Generous AI settings for this test run.
  const settings = await admin('/intelligence/settings', jsonInit({ dailyResearchLimit: 100, maxJobsPerTick: 10 }, 'PATCH'))
  expect(settings.status).toBe(200)
})

afterAll(async () => {
  globalThis.fetch = realFetch
  await context.dispose()
})

async function makeSchedulerDue() {
  await run(db(), "UPDATE jobs SET run_at = ? WHERE type = 'intelligence.scheduler' AND status = 'queued'", new Date(Date.now() - 5000).toISOString())
}

async function loginCustomer(email: string): Promise<{ token: string; customerId: string }> {
  const otp = await data(await api('/api/public/customers/request-otp', jsonInit({ email })), 200)
  const verified = await data(await api('/api/public/customers/verify-otp', jsonInit({ customerId: otp.customerId, otp: otp.otp })), 200)
  return { token: verified.token, customerId: otp.customerId }
}

let websiteA: any
let websiteB: any
let tokenA = ''
let tokenB = ''
let previewId = ''
let leadId = ''
let purchaseId = ''
let customerEmail = 'jane.buyer@example.com'

describe('Prompt 17 end-to-end acceptance', () => {
  it('1-4: business discovery auto-runs research and creates a locked burger preview', async () => {
    siteRouter = (url) => (url.hostname.endsWith('tiktok.com') ? htmlResponse(BURGER_TIKTOK) : null)
    const intake = await data(await admin('/intelligence/intake', jsonInit({ tiktok: 'https://www.tiktok.com/@savannaburger' })), 201)
    leadId = intake.leadId
    expect(intake.researchQueued).toBe(true)

    await makeSchedulerDue()
    expect((await tick()).status).toBe(200)

    const lead = await first<any>(db(), 'SELECT * FROM leads WHERE id = ?', leadId)
    expect(lead.business_name).toContain('Savanna Burger Hub')
    const profile = await getBusinessProfile(db(), leadId)
    expect(profile?.qualification).toBe('qualified')
    expect(profile?.confirmedProducts.map((p) => p.name)).toEqual(expect.arrayContaining(['Burgers']))
    expect(profile?.location.town?.value).toBe('Westlands')

    const previews = await demoRepo.previewsForLead(db(), leadId)
    expect(previews).toHaveLength(1)
    expect(previews[0].status).toBe('pending_review')
    expect(previews[0].quality_status).toBe('passed')
    expect(previews[0].category).toBe('burger')
    expect(previews[0].theme).toBe('deep-green-gold')
    previewId = previews[0].id
    const content = JSON.parse(previews[0].content)
    expect(content.businessName).toContain('Savanna Burger Hub')
    expect(content.products.length).toBeGreaterThan(0)
    // The preview is interactive and does not create a purchase or charge.
    const previewHtml = await (await api(`/demo/${previewId}`)).text()
    expect(previewHtml).toContain('PREVIEW ONLY')
    expect(previewHtml).toContain('Do you want this website for your business?')
    expect(previewHtml).not.toContain(customerEmail)
    expect(await first<{ n: number }>(db(), 'SELECT COUNT(*) AS n FROM website_purchases WHERE preview_id = ?', previewId)).toEqual({ n: 0 })
    // The burger template stays locked to Deep Green + Golden Yellow.
    const themeChange = await api(`/api/public/demo/${previewId}/theme`, jsonInit({ themeKey: 'navy-amber' }))
    expect(themeChange.status).toBe(422)
    expect((await demoRepo.getPreview(db(), previewId))!.theme).toBe('deep-green-gold')
    expect(previewHtml).toContain('--forest:#104a2f')
    expect(previewHtml).toContain('--sun:#f7c32e')
  })

  it('5-6: customer purchases the preview at KSh 8,000 on the platform payment setup', async () => {
    const approved = await admin(`/demo/previews/${previewId}/approve`, { method: 'POST' })
    expect(approved.status).toBe(200)

    const pricing = await data(await api('/api/public/pricing'), 200)
    expect(pricing.pricing.standardPriceMinor).toBe(500000)
    expect(pricing.pricing.setupFeeMinor).toBe(500000)
    expect(pricing.pricing.lifetimePriceMinor).toBe(3000000)
    expect(pricing.pricing.maintenanceMonthlyMinor).toBe(0)

    const checkout = await data(await api(`/api/public/demo/${previewId}/checkout`, jsonInit({
      customerName: 'Jane Buyer',
      customerPhone: '254712345678',
      customerEmail,
      themeKey: 'deep-green-gold',
      packageType: 'monthly',
    })), 200)
    purchaseId = checkout.purchaseId
    expect(checkout.checkoutRequestId.startsWith('TEST-')).toBe(true)

    const purchase = await first<any>(db(), 'SELECT * FROM website_purchases WHERE id = ?', purchaseId)
    expect(purchase.amount_minor).toBe(1000000)
    expect(purchase.setup_fee_minor).toBe(500000)
    expect(purchase.status).toBe('pending_payment')
    // A pending payment does not activate the purchase.
    expect(await first<{ n: number }>(db(), 'SELECT COUNT(*) AS n FROM customers WHERE lower(email) = lower(?)', customerEmail)).toEqual({ n: 0 })

    // Wrong amount is rejected and stays unpaid.
    await api('/api/internal/mpesa/callback', jsonInit({
      Body: { stkCallback: { CheckoutRequestID: checkout.checkoutRequestId, ResultCode: 0, CallbackMetadata: { Item: [{ Name: 'Amount', Value: 100 }, { Name: 'MpesaReceiptNumber', Value: 'WRONG' }] } } },
    }))
    expect((await first<any>(db(), 'SELECT status FROM website_purchases WHERE id = ?', purchaseId)).status).toBe('pending_payment')

    // Correct callback marks it paid once.
    const ok = await api('/api/internal/mpesa/callback', jsonInit({
      Body: { stkCallback: { CheckoutRequestID: checkout.checkoutRequestId, ResultCode: 0, CallbackMetadata: { Item: [{ Name: 'Amount', Value: 10000 }, { Name: 'MpesaReceiptNumber', Value: 'RCPT-P17' }] } } },
    }))
    expect(ok.status).toBe(200)
    const paid = await first<any>(db(), 'SELECT * FROM website_purchases WHERE id = ?', purchaseId)
    expect(paid.status).toBe('paid')
    expect(paid.mpesa_receipt).toBe('RCPT-P17')
    expect(JSON.parse(paid.price_snapshot).amountMinor).toBe(1000000)

    // Purchase is linked to the lead, preview, customer, themed website, onboarding and monthly subscription.
    const website = await customerRepo.findWebsiteByPurchase(db(), purchaseId)
    expect(website).toBeTruthy()
    expect(website!.leadId).toBe(leadId)
    expect(website!.previewId).toBe(previewId)
    expect(website!.themeKey).toBe('deep-green-gold')
    expect(website!.packageType).toBe('monthly')
    const customer = await customerRepo.getCustomer(db(), website!.customerId)
    expect(customer?.email).toBe(customerEmail)
    expect((await first<any>(db(), 'SELECT status FROM leads WHERE id = ?', leadId)).status).toBe('converted')
    const onboarding = await customerRepo.getOnboarding(db(), website!.id)
    expect(onboarding).toBeTruthy()
    const sub = await first<any>(db(), 'SELECT * FROM website_subscriptions WHERE website_id = ?', website!.id)
    expect(sub).toBeTruthy()
    expect(sub.amount_minor).toBe(500000)
    expect(sub.status).toBe('active')
    // Payment does not publish a production website.
    const liveCheck = await api(`/site/${website!.subdomain}`)
    expect(liveCheck.status).toBe(404)
    websiteA = website

    const login = await loginCustomer(customerEmail)
    tokenA = login.token
  })

  it('7-8: onboarding, provisioning QA, customer approval and admin launch serve the live tenant site', async () => {
    // First submit with missing data: quality check fails safely.
    const submitEmpty = await api(`/api/public/customers/websites/${websiteA.id}/onboarding/submit`, jsonInit({}, 'POST', tokenA))
    expect(submitEmpty.status).toBe(200)
    expect((await tick()).status).toBe(200)
    expect((await customerRepo.getWebsite(db(), websiteA.id))!.status).toBe('awaiting_customer_info')

    // Fill onboarding through the real customer API and submit again.
    const save = await api(`/api/public/customers/websites/${websiteA.id}/onboarding`, jsonInit({
      businessName: 'Savanna Burger Hub',
      businessDescription: 'Fresh burgers and chips in Westlands, Nairobi.',
      products: [{ name: 'Classic Beef Burger', description: 'Beef patty and cheese.', price: 850 }],
      productPrices: { 'Classic Beef Burger': 850 },
      phone: '254711222333',
      location: 'Westlands, Nairobi',
      openingHours: '10:00-22:00',
      deliveryArrangements: 'Delivery in Westlands and collection at the shop.',
    }, 'PUT', tokenA))
    expect(save.status).toBe(200)
    expect((await api(`/api/public/customers/websites/${websiteA.id}/onboarding/submit`, jsonInit({}, 'POST', tokenA))).status).toBe(200)
    expect((await tick()).status).toBe(200)
    const afterProvision = await customerRepo.getWebsite(db(), websiteA.id)
    expect(afterProvision!.status).toBe('awaiting_customer_approval')
    const qc = await customerRepo.latestQualityCheck(db(), websiteA.id)
    expect(Boolean(qc?.passed)).toBe(true)

    // Customer approves, admin approves launch (no custom domain needed).
    expect((await api(`/api/public/customers/websites/${websiteA.id}/approve`, jsonInit({}, 'POST', tokenA))).status).toBe(200)
    expect((await customerRepo.getWebsite(db(), websiteA.id))!.status).toBe('awaiting_admin_approval')
    const launch = await data(await admin(`/customers/websites/${websiteA.id}/approve-launch`, { method: 'POST' }), 200)
    expect(launch.productionUrl).toContain('forkfast.app')
    const live = await customerRepo.getWebsite(db(), websiteA.id)
    expect(live!.status).toBe('live')

    const page = await api(`/site/${websiteA.subdomain}`)
    expect(page.status).toBe(200)
    const html = await page.text()
    expect(html).toContain('data-live-site="true"')
    expect(html).toContain('Savanna Burger Hub')
    expect(html).toContain('Classic Beef Burger')
    expect(html).toContain('Order online')
    expect(html).toContain('id="orderApp"')
    expect(html).toContain('--forest:#104a2f')
    expect(html).not.toContain('PREVIEW ONLY')

    // Menu is seeded from onboarding with prices in minor units.
    const menu = await data(await api(`/api/public/sites/${websiteA.subdomain}/menu`), 200)
    expect(menu.items.some((i: any) => i.name === 'Classic Beef Burger' && i.priceMinor === 85000)).toBe(true)
  })

  it('9-10: three MegaPay environments stay separate (platform, Restaurant A, Restaurant B)', async () => {
    // Restaurant B is a second independent tenant with its own website and customer account.
    const customerB = await createCustomer(db(), { leadId: null, purchaseId: null, previewId: null, name: 'Bistro B Owner', email: 'owner-b@example.com', phone: '254799888777' })
    const siteB = await createWebsite(db(), { customerId: customerB.id, leadId: null, purchaseId: null, previewId: null, businessName: 'Bistro B', packageName: 'monthly', packageType: 'monthly', themeKey: 'navy-amber' })
    await getOrCreateOnboarding(db(), siteB.id, customerB.id)
    await updateOnboarding(db(), siteB.id, {
      businessName: 'Bistro B',
      businessDescription: 'Bistro B in Nairobi.',
      productsJson: JSON.stringify([{ name: 'House Special', price: 500 }]),
      productPricesJson: JSON.stringify({ 'House Special': 500 }),
      phone: '254799888777',
      location: 'Nairobi CBD',
      deliveryArrangements: 'Delivery and collection.',
    } as any)
    await updateWebsiteStatus(db(), siteB.id, 'live', 'Launched for test', 'admin')
    websiteB = await customerRepo.getWebsite(db(), siteB.id)
    tokenB = await createCustomerSession(db(), customerB.id)

    // Connect credentials through the real APIs; keys are encrypted at rest.
    expect((await api('/api/public/megapay/connection', jsonInit({ email: 'rest-a@megapay.example', apiKey: 'pk-restaurant-a', accountLabel: 'Restaurant A' }, 'POST', tokenA))).status).toBe(200)
    expect((await api('/api/public/megapay/connection', jsonInit({ email: 'rest-b@megapay.example', apiKey: 'pk-restaurant-b', accountLabel: 'Restaurant B' }, 'POST', tokenB))).status).toBe(200)
    expect((await admin('/megapay/connection', jsonInit({ email: 'forkfast@megapay.example', apiKey: 'pk-platform', accountLabel: 'My Restaurant' }))).status).toBe(200)

    const conns = await all<any>(db(), 'SELECT tenant_type, tenant_id, megapay_email, encrypted_api_key FROM merchant_payment_connections ORDER BY created_at')
    const a = conns.find((c) => c.tenant_id === websiteA.id)
    const b = conns.find((c) => c.tenant_id === websiteB.id)
    const p = conns.find((c) => c.tenant_type === 'platform')
    expect(a.encrypted_api_key.startsWith('v2:')).toBe(true)
    expect(a.encrypted_api_key).not.toContain('pk-restaurant-a')
    expect(b.megapay_email).toBe('rest-b@megapay.example')
    expect(p.megapay_email).toBe('forkfast@megapay.example')
    // No API response exposes an API key.
    const connView = await api('/api/public/megapay/connection', { headers: { Authorization: `Bearer ${tokenA}` } })
    const connText = await connView.text()
    expect(connView.status).toBe(200)
    expect(connText).not.toContain('pk-restaurant-a')
    expect(connText).toContain('rest-a@megapay.example')
    // Restaurant A cannot see or change Restaurant B's connection through its own token.
    const cross = await api('/api/public/megapay/connection', jsonInit({ websiteId: websiteB.id, email: 'evil@example.com', apiKey: 'pk-evil' }, 'POST', tokenA))
    expect(cross.status).toBe(403)
  })

  it('11-13: customer order, independent restaurant payment, tracking and merchant status flow', async () => {
    // Restaurant A configures delivery and a menu item with variants and extras.
    expect((await api(`/api/public/customers/websites/${websiteA.id}/order-settings`, jsonInit({
      deliveryEnabled: true, collectionEnabled: true, deliveryFeeMinor: 10000, minOrderMinor: 50000,
      deliveryAreas: [{ name: 'Westlands', feeMinor: 15000 }], operatingHours: {},
    }, 'PUT', tokenA))).status).toBe(200)
    const createdItem = await data(await api(`/api/public/customers/websites/${websiteA.id}/menu`, jsonInit({
      name: 'Signature Burger', description: 'Double patty.', priceMinor: 60000,
      variants: [{ name: 'Large', priceMinor: 15000 }], extras: [{ name: 'Cheese', priceMinor: 5000 }],
    }, 'POST', tokenA)), 201)
    const menuItemId = createdItem.item.id

    // Place an order. Server calculates 2 x (600 + 150 + 50) + 150 delivery = KSh 1,750.
    const order = await data(await api(`/api/public/sites/${websiteA.subdomain}/orders`, jsonInit({
      customerName: 'Food Customer', customerPhone: '254733444555', fulfilment: 'delivery',
      deliveryAddress: '12 Waiyaki Way', deliveryArea: 'Westlands', notes: 'No onions',
      items: [{ menuItemId, quantity: 2, variants: ['Large'], extras: ['Cheese'] }],
    })), 201)
    expect(order.order.totalMinor).toBe(175000)
    expect(order.order.subtotalMinor).toBe(160000)
    expect(order.order.deliveryFeeMinor).toBe(15000)
    expect(order.order.status).toBe('pending_payment')
    const orderId = order.order.id
    const trackingToken = order.order.trackingToken
    // Totals cannot be supplied by the browser.
    const clientTotal = await api(`/api/public/sites/${websiteA.subdomain}/orders`, jsonInit({
      customerName: 'Bad Total', customerPhone: '254733444556', fulfilment: 'collection', totalMinor: 1, items: [{ menuItemId, quantity: 1 }],
    }))
    const forged = await data(clientTotal, 201)
    expect(forged.order.totalMinor).toBe(60000)
    // Below-minimum and unknown options are refused.
    expect((await api(`/api/public/sites/${websiteA.subdomain}/orders`, jsonInit({
      customerName: 'Too Small', customerPhone: '254733444557', fulfilment: 'collection', items: [{ menuItemId: createdItem.item.id, quantity: 1, variants: ['Unknown'] }],
    }))).status).toBe(422)

    // Explicit customer action starts STK Push on Restaurant A's own MegaPay account.
    const pay = await data(await api(`/api/public/sites/${websiteA.subdomain}/orders/${orderId}/pay`, jsonInit({ token: trackingToken })), 200)
    expect(pay.success).toBe(true)
    const lastInit = megaInitCalls[megaInitCalls.length - 1]
    expect(lastInit.apiKey).toBe('pk-restaurant-a')
    expect(lastInit.email).toBe('rest-a@megapay.example')
    expect(lastInit.amount).toBe(1750)
    expect(lastInit.reference).toBe(order.order.orderNumber)
    const tx = await first<any>(db(), "SELECT * FROM megapay_transactions WHERE order_id = ? AND order_type = 'food_order'", orderId)
    expect(tx.owner_type).toBe('restaurant')
    expect(tx.owner_id).toBe(websiteA.id)
    expect(tx.status).toBe('pending')
    // A repeated click does not start a second payment request for the same pending order.
    const payAgain = await data(await api(`/api/public/sites/${websiteA.subdomain}/orders/${orderId}/pay`, jsonInit({ token: trackingToken })), 200)
    expect(payAgain.transactionRequestId).toBe(pay.transactionRequestId)
    expect(megaInitCalls.filter((c) => c.reference === order.order.orderNumber)).toHaveLength(1)

    // Verified webhook (transaction status verified with Restaurant A's key) marks the order paid.
    const webhook = await api('/api/public/megapay/webhook', jsonInit({ ResponseCode: '0', CheckoutRequestID: pay.transactionRequestId, TransactionReceipt: 'RCPT-A-ORDER' }))
    expect(webhook.status).toBe(200)
    expect(megaStatusCalls[megaStatusCalls.length - 1].apiKey).toBe('pk-restaurant-a')
    const tracking = await data(await api(`/api/public/sites/${websiteA.subdomain}/orders/${orderId}?token=${trackingToken}`), 200)
    expect(tracking.order.paymentStatus).toBe('paid')
    expect(tracking.order.status).toBe('paid_awaiting_confirmation')
    expect(tracking.events.some((e: any) => e.status === 'paid_awaiting_confirmation')).toBe(true)
    // Duplicate webhook is a no-op.
    await api('/api/public/megapay/webhook', jsonInit({ ResponseCode: '0', CheckoutRequestID: pay.transactionRequestId }))
    expect(await first<{ n: number }>(db(), 'SELECT COUNT(*) AS n FROM payment_receipts WHERE transaction_id = ?', tx.id)).toEqual({ n: 1 })

    // Wrong tracking token or another tenant's site cannot read the order.
    expect((await api(`/api/public/sites/${websiteA.subdomain}/orders/${orderId}?token=wrong`)).status).toBe(404)
    expect((await api(`/api/public/sites/${websiteB.subdomain}/orders/${orderId}?token=${trackingToken}`)).status).toBe(404)

    // Merchant order management: payment status is read-only and transitions are validated.
    const merchantOrders = await data(await api(`/api/public/customers/websites/${websiteA.id}/orders`, { headers: { Authorization: `Bearer ${tokenA}` } }), 200)
    expect(merchantOrders.orders.some((o: any) => o.id === orderId)).toBe(true)
    expect((await api(`/api/public/customers/websites/${websiteA.id}/orders/${orderId}/status`, jsonInit({ status: 'accepted', paymentStatus: 'pending' }, 'POST', tokenA))).status).toBe(403)
    expect((await api(`/api/public/customers/websites/${websiteA.id}/orders/${orderId}/status`, jsonInit({ status: 'completed' }, 'POST', tokenA))).status).toBe(409)
    for (const status of ['accepted', 'preparing', 'ready_for_dispatch', 'out_for_delivery', 'completed']) {
      const res = await api(`/api/public/customers/websites/${websiteA.id}/orders/${orderId}/status`, jsonInit({ status }, 'POST', tokenA))
      expect(res.status, status).toBe(200)
    }
    const finalTracking = await data(await api(`/api/public/sites/${websiteA.subdomain}/orders/${orderId}?token=${trackingToken}`), 200)
    expect(finalTracking.order.status).toBe('completed')
    expect(finalTracking.events.map((e: any) => e.status)).toEqual(expect.arrayContaining(['pending_payment', 'paid_awaiting_confirmation', 'accepted', 'preparing', 'ready_for_dispatch', 'out_for_delivery', 'completed']))

    // Restaurant B cannot read Restaurant A's orders or change their status.
    expect((await api(`/api/public/customers/websites/${websiteA.id}/orders`, { headers: { Authorization: `Bearer ${tokenB}` } })).status).toBe(403)
    expect((await api(`/api/public/customers/websites/${websiteA.id}/orders/${orderId}/status`, jsonInit({ status: 'cancelled' }, 'POST', tokenB))).status).toBe(403)

    // Restaurant B order uses Restaurant B's own MegaPay credentials.
    const bItem = await data(await api(`/api/public/customers/websites/${websiteB.id}/menu`, jsonInit({ name: 'B Plate', priceMinor: 50000 }, 'POST', tokenB)), 201)
    const bOrder = await data(await api(`/api/public/sites/${websiteB.subdomain}/orders`, jsonInit({
      customerName: 'B Customer', customerPhone: '254733444999', fulfilment: 'collection', items: [{ menuItemId: bItem.item.id, quantity: 1 }],
    })), 201)
    expect(bOrder.order.totalMinor).toBe(50000)
    const bPay = await data(await api(`/api/public/sites/${websiteB.subdomain}/orders/${bOrder.order.id}/pay`, jsonInit({ token: bOrder.order.trackingToken })), 200)
    expect(bPay.success).toBe(true)
    expect(megaInitCalls[megaInitCalls.length - 1].apiKey).toBe('pk-restaurant-b')
    expect(megaInitCalls[megaInitCalls.length - 1].email).toBe('rest-b@megapay.example')
    expect(megaInitCalls[megaInitCalls.length - 1].amount).toBe(500)
    const bTx = await first<any>(db(), "SELECT * FROM megapay_transactions WHERE order_id = ? AND order_type = 'food_order'", bOrder.order.id)
    expect(bTx.owner_id).toBe(websiteB.id)
    expect(bTx.connection_id).not.toBe(tx.connection_id)

    // Failed payment: provider rejects STK or verification fails; nothing is marked paid.
    megaInitFailNext = true
    const failedStart = await data(await api(`/api/public/sites/${websiteB.subdomain}/orders/${bOrder.order.id}/pay`, jsonInit({ token: bOrder.order.trackingToken })), 200)
    // The order already has a pending request, so the repeat call returns that request; start a fresh order for the failure path.
    expect(failedStart.success).toBe(true)
    const bOrder2 = await data(await api(`/api/public/sites/${websiteB.subdomain}/orders`, jsonInit({
      customerName: 'B Customer 2', customerPhone: '254733444998', fulfilment: 'collection', items: [{ menuItemId: bItem.item.id, quantity: 1 }],
    })), 201)
    const rejected = await data(await api(`/api/public/sites/${websiteB.subdomain}/orders/${bOrder2.order.id}/pay`, jsonInit({ token: bOrder2.order.trackingToken })), 200)
    expect(rejected.success).toBe(false)
    const stillPending = await data(await api(`/api/public/sites/${websiteB.subdomain}/orders/${bOrder2.order.id}?token=${bOrder2.order.trackingToken}`), 200)
    expect(stillPending.order.paymentStatus).toBe('pending')
    expect(stillPending.order.status).toBe('pending_payment')

    // Verification failure after an STK request marks the order payment failed.
    const bOrder3 = await data(await api(`/api/public/sites/${websiteB.subdomain}/orders`, jsonInit({
      customerName: 'B Customer 3', customerPhone: '254733444997', fulfilment: 'collection', items: [{ menuItemId: bItem.item.id, quantity: 1 }],
    })), 201)
    const pay3 = await data(await api(`/api/public/sites/${websiteB.subdomain}/orders/${bOrder3.order.id}/pay`, jsonInit({ token: bOrder3.order.trackingToken })), 200)
    expect(pay3.success).toBe(true)
    megaRequests.get(pay3.transactionRequestId)!.fail = true
    await api('/api/public/megapay/webhook', jsonInit({ ResponseCode: '1', CheckoutRequestID: pay3.transactionRequestId }))
    const failedOrder = await first<any>(db(), 'SELECT * FROM restaurant_orders WHERE id = ?', bOrder3.order.id)
    expect(failedOrder.payment_status).toBe('failed')
    expect(failedOrder.status).toBe('payment_failed')
  })

  it('14: renewal invoices, customer-initiated payment, grace period, suspension and lifetime exemption', async () => {
    // Monthly invoice inside the reminder window. Background work creates the invoice and reminder only.
    const dueToday = new Date().toISOString().slice(0, 10)
    await run(db(), 'UPDATE website_subscriptions SET next_billing_date = ? WHERE website_id = ?', dueToday, websiteA.id)
    const beforeInits = megaInitCalls.length
    const pass = await data(await admin('/commercial/website-subscriptions/run-renewals', { method: 'POST' }), 200)
    expect(pass.invoicesCreated).toBeGreaterThanOrEqual(1)
    expect(megaInitCalls.length).toBe(beforeInits)
    const invoice = await first<any>(db(), 'SELECT * FROM subscription_invoices WHERE website_id = ? ORDER BY created_at DESC LIMIT 1', websiteA.id)
    expect(invoice.status).toBe('unpaid')
    expect(invoice.amount_minor).toBe(500000)
    expect(await first<{ n: number }>(db(), "SELECT COUNT(*) AS n FROM onboarding_notifications WHERE website_id = ? AND notification_type = 'renewal_reminder'", websiteA.id)).toEqual({ n: 1 })

    // Customer sees the invoice and chooses Pay Now.
    const billing = await data(await api(`/api/public/customers/websites/${websiteA.id}/subscription`, { headers: { Authorization: `Bearer ${tokenA}` } }), 200)
    expect(billing.invoices.some((i: any) => i.id === invoice.id && i.status === 'unpaid')).toBe(true)
    const payNow = await data(await api(`/api/public/customers/websites/${websiteA.id}/subscription/invoices/${invoice.id}/pay`, jsonInit({}, 'POST', tokenA)), 200)
    expect(payNow.status).toBe('pending_payment')
    expect(payNow.checkoutRequestId).toBe(`SUB-${invoice.id}`)
    // A second click does not create a second payment request.
    const payAgain = await data(await api(`/api/public/customers/websites/${websiteA.id}/subscription/invoices/${invoice.id}/pay`, jsonInit({}, 'POST', tokenA)), 200)
    expect(payAgain.checkoutRequestId).toBe(payNow.checkoutRequestId)

    // Customer cancels: the invoice stays unpaid and the subscription is not renewed.
    await api('/api/internal/mpesa/callback', jsonInit({
      Body: { stkCallback: { CheckoutRequestID: payNow.checkoutRequestId, ResultCode: 1032, CallbackMetadata: { Item: [] } } },
    }))
    const afterCancel = await first<any>(db(), 'SELECT * FROM subscription_invoices WHERE id = ?', invoice.id)
    expect(afterCancel.status).not.toBe('paid')
    expect(afterCancel.receipt).toBeNull()
    // A failed/cancelled payment does not renew: the billing date is unchanged.
    const notRenewed = await first<any>(db(), 'SELECT * FROM website_subscriptions WHERE website_id = ?', websiteA.id)
    expect(String(notRenewed.next_billing_date).slice(0, 10)).toBe(dueToday)

    // Retry with a successful callback: subscription renews one month.
    const retry = await data(await api(`/api/public/customers/websites/${websiteA.id}/subscription/invoices/${invoice.id}/pay`, jsonInit({}, 'POST', tokenA)), 200)
    expect(retry.checkoutRequestId).toBe(`SUB-${invoice.id}`)
    await api('/api/internal/mpesa/callback', jsonInit({
      Body: { stkCallback: { CheckoutRequestID: retry.checkoutRequestId, ResultCode: 0, CallbackMetadata: { Item: [{ Name: 'Amount', Value: 5000 }, { Name: 'MpesaReceiptNumber', Value: 'RCPT-SUB-1' }] } } },
    }))
    const paidInvoice = await first<any>(db(), 'SELECT * FROM subscription_invoices WHERE id = ?', invoice.id)
    expect(paidInvoice.status).toBe('paid')
    expect(paidInvoice.receipt).toBe('RCPT-SUB-1')
    const renewedSub = await first<any>(db(), 'SELECT * FROM website_subscriptions WHERE website_id = ?', websiteA.id)
    expect(renewedSub.status).toBe('active')
    expect(String(renewedSub.next_billing_date).slice(0, 10) > dueToday).toBe(true)

    // Platform MegaPay account receives the next renewal (My Restaurant revenue), not a restaurant key.
    const nextDue = new Date(Date.now() + 2 * 86400000).toISOString().slice(0, 10)
    await run(db(), 'UPDATE website_subscriptions SET next_billing_date = ? WHERE id = ?', nextDue, renewedSub.id)
    await runRenewalCycle(db(), new Date())
    const secondInvoice = await first<any>(db(), 'SELECT * FROM subscription_invoices WHERE website_id = ? AND due_date = ?', websiteA.id, nextDue)
    expect(secondInvoice).toBeTruthy()
    const { startSubscriptionPayment } = await import('../src/server/commercial/renewals')
    const platformEnv = { ...context.env, MPESA_TEST_MODE: 'false', MEGAPAY_ENCRYPTION_KEY: 'p17-megapay-encryption-key-0123456789' } as any
    await run(db(), "UPDATE customers SET phone = '254712345678' WHERE email = ?", customerEmail)
    const platformPay = await startSubscriptionPayment(platformEnv, db(), websiteA.id, secondInvoice.id)
    expect(platformPay.checkoutRequestId).toBeTruthy()
    const platformInit = megaInitCalls[megaInitCalls.length - 1]
    expect(platformInit.apiKey).toBe('pk-platform')
    expect(platformInit.email).toBe('forkfast@megapay.example')
    expect(platformInit.amount).toBe(5000)
    const platformTx = await first<any>(db(), "SELECT * FROM megapay_transactions WHERE transaction_request_id = ?", platformPay.checkoutRequestId)
    expect(platformTx.owner_type).toBe('platform')
    expect(platformTx.owner_id).toBe('forkfast')
    expect(platformTx.order_type).toBe('subscription')
    await api('/api/public/megapay/webhook', jsonInit({ ResponseCode: '0', CheckoutRequestID: platformPay.checkoutRequestId, TransactionReceipt: 'RCPT-SUB-PLATFORM' }))
    const platformInvoice = await first<any>(db(), 'SELECT * FROM subscription_invoices WHERE id = ?', secondInvoice.id)
    expect(platformInvoice.status).toBe('paid')
    expect(megaStatusCalls[megaStatusCalls.length - 1].apiKey).toBe('pk-platform')

    // Grace period and suspension after 7 days, with data preserved; lifetime stays exempt.
    const customerC = await createCustomer(db(), { leadId: null, purchaseId: null, previewId: null, name: 'Overdue Owner', email: 'overdue@example.com', phone: '254700111222' })
    const siteC = await createWebsite(db(), { customerId: customerC.id, leadId: null, purchaseId: null, previewId: null, businessName: 'Overdue Cafe', packageName: 'monthly', packageType: 'monthly', themeKey: 'cafe' as any })
    await getOrCreateOnboarding(db(), siteC.id, customerC.id)
    await updateOnboarding(db(), siteC.id, { businessName: 'Overdue Cafe', businessDescription: 'Cafe.', productsJson: JSON.stringify([{ name: 'Coffee', price: 200 }]), productPricesJson: JSON.stringify({ Coffee: 200 }), phone: '254700111222', location: 'Nairobi' } as any)
    await updateWebsiteStatus(db(), siteC.id, 'live', 'Live for test', 'admin')
    const now = new Date()
    const oldDue = new Date(now.getTime() - 10 * 86400000)
    await run(db(), `INSERT INTO website_subscriptions (id, customer_id, website_id, package_type, amount_minor, currency, status, billing_frequency, next_billing_date, last_payment_at, created_at, updated_at) VALUES (?, ?, ?, 'monthly', 500000, 'KES', 'active', 'monthly', ?, ?, ?, ?)`,
      newId(), customerC.id, siteC.id, oldDue.toISOString().slice(0, 10), nowIso(), nowIso(), nowIso())
    const cycle = await runRenewalCycle(db(), now)
    expect(cycle.pastDue).toBeGreaterThanOrEqual(1)
    expect(cycle.suspended).toBeGreaterThanOrEqual(1)
    const suspendedSite = await customerRepo.getWebsite(db(), siteC.id)
    expect(suspendedSite!.status).toBe('suspended')
    // Data is preserved after suspension.
    expect(await first<any>(db(), 'SELECT * FROM onboarding_submissions WHERE website_id = ?', siteC.id)).toBeTruthy()
    expect(await first<{ n: number }>(db(), 'SELECT COUNT(*) AS n FROM restaurant_menu_items WHERE website_id = ?', siteC.id)).toBeTruthy()
    expect((await api(`/site/${siteC.subdomain}`)).status).toBe(404)

    // Lifetime customer has no monthly subscription row and is not billed or suspended.
    const lifetimeCustomer = await createCustomer(db(), { leadId: null, purchaseId: null, previewId: null, name: 'Lifetime Owner', email: 'lifetime@example.com', phone: '254700333444' })
    const lifetimeSite = await createWebsite(db(), { customerId: lifetimeCustomer.id, leadId: null, purchaseId: null, previewId: null, businessName: 'Lifetime Bakery', packageName: 'lifetime', packageType: 'lifetime', themeKey: 'chocolate-sand' })
    await getOrCreateOnboarding(db(), lifetimeSite.id, lifetimeCustomer.id)
    await updateOnboarding(db(), lifetimeSite.id, { businessName: 'Lifetime Bakery', businessDescription: 'Bakery.', productsJson: JSON.stringify([{ name: 'Bread', price: 60 }]), productPricesJson: JSON.stringify({ Bread: 60 }), phone: '254700333444', location: 'Nairobi' } as any)
    await updateWebsiteStatus(db(), lifetimeSite.id, 'live', 'Live for test', 'admin')
    expect(await first<{ n: number }>(db(), 'SELECT COUNT(*) AS n FROM website_subscriptions WHERE website_id = ?', lifetimeSite.id)).toEqual({ n: 0 })
    await runRenewalCycle(db(), now)
    expect((await customerRepo.getWebsite(db(), lifetimeSite.id))!.status).toBe('live')
    const lifeBilling = await data(await api(`/api/public/customers/websites/${lifetimeSite.id}/subscription`, { headers: { Authorization: `Bearer ${await createCustomerSession(db(), lifetimeCustomer.id)}` } }), 200)
    expect(lifeBilling.lifetimeExempt).toBe(true)
    expect(lifeBilling.invoices).toHaveLength(0)
    ;(globalThis as any).__lifetimeSite = lifetimeSite
    ;(globalThis as any).__lifetimeCustomer = lifetimeCustomer
  })

  it('14b: maintenance rules: included for monthly, KSh 500 approved and paid for lifetime only', async () => {
    const lifetimeSite = (globalThis as any).__lifetimeSite
    const lifetimeCustomer = (globalThis as any).__lifetimeCustomer
    const lifetimeToken = await createCustomerSession(db(), lifetimeCustomer.id)

    // Monthly: basic upkeep included, no charge, no approval gate.
    const monthlyReq = await data(await api(`/api/public/customers/websites/${websiteA.id}/maintenance`, jsonInit({ subject: 'Update opening hours', message: 'Please change our hours.' }, 'POST', tokenA)), 201)
    expect(monthlyReq.request.chargeMinor).toBe(0)
    expect(monthlyReq.request.approvalStatus).toBe('not_required')
    expect(monthlyReq.request.paymentStatus).toBe('not_required')
    expect((await admin(`/commercial/maintenance-requests/${monthlyReq.request.id}/start`, { method: 'POST' })).status).toBe(200)

    // Lifetime: KSh 500, approval and payment required before work starts.
    const lifeReq = await data(await api(`/api/public/customers/websites/${lifetimeSite.id}/maintenance`, jsonInit({ subject: 'Add a new section', message: 'Please add our new pastry list.' }, 'POST', lifetimeToken)), 201)
    expect(lifeReq.request.chargeMinor).toBe(50000)
    expect(lifeReq.request.approvalStatus).toBe('pending')
    expect(lifeReq.request.paymentStatus).toBe('pending')
    expect((await admin(`/commercial/maintenance-requests/${lifeReq.request.id}/start`, { method: 'POST' })).status).toBe(409)
    expect((await api(`/api/public/customers/maintenance/${lifeReq.request.id}/pay`, jsonInit({}, 'POST', lifetimeToken))).status).toBe(409)
    const approved = await data(await api(`/api/public/customers/maintenance/${lifeReq.request.id}/approve`, jsonInit({}, 'POST', lifetimeToken)), 200)
    expect(approved.request.approvalStatus).toBe('approved')
    expect((await admin(`/commercial/maintenance-requests/${lifeReq.request.id}/start`, { method: 'POST' })).status).toBe(409)
    const paid = await data(await api(`/api/public/customers/maintenance/${lifeReq.request.id}/pay`, jsonInit({}, 'POST', lifetimeToken)), 200)
    expect(paid.request.paymentStatus).toBe('paid')
    expect(paid.request.paidAt).toBeTruthy()
    expect((await admin(`/commercial/maintenance-requests/${lifeReq.request.id}/start`, { method: 'POST' })).status).toBe(200)
    // Another customer cannot approve or pay this request.
    expect((await api(`/api/public/customers/maintenance/${lifeReq.request.id}/approve`, jsonInit({}, 'POST', tokenB))).status).toBe(404)
  })

  it('16: daily renewal job runs from the durable queue without starting any STK Push', async () => {
    const queued = await ensureRenewalCycleQueued(db())
    expect(queued).toBe(true)
    const before = megaInitCalls.length
    expect((await tick()).status).toBe(200)
    const job = await first<any>(db(), "SELECT * FROM jobs WHERE type = 'subscriptions.renewals' ORDER BY created_at DESC LIMIT 1")
    expect(job).toBeTruthy()
    expect(['queued', 'running', 'succeeded']).toContain(job.status)
    expect(megaInitCalls.length).toBe(before)
  })

  it('17: cross-module security checks still hold', async () => {
    // Preview links do not expose private customer data.
    const previewHtml = await (await api(`/demo/${previewId}`)).text()
    expect(previewHtml).not.toContain(customerEmail)
    expect(previewHtml).not.toContain('254712345678')

    // Payment callbacks with a configured secret reject the wrong credential.
    const guarded = await worker.fetch(
      new Request(`${origin}/api/internal/mpesa/callback`, jsonInit({ Body: { stkCallback: { CheckoutRequestID: 'x', ResultCode: 0 } } })),
      { ...env(), MPESA_CALLBACK_SECRET: 'callback-secret' } as any,
      executionContext,
    )
    expect(guarded.status).toBe(401)
    // MegaPay webhook with a configured secret rejects a forged signature.
    const badWebhook = await worker.fetch(
      new Request(`${origin}/api/public/megapay/webhook`, jsonInit({ ResponseCode: '0', TransactionReference: 'fake' })),
      { ...env(), MEGAPAY_WEBHOOK_SECRET: 'webhook-secret' } as any,
      executionContext,
    )
    expect(badWebhook.status).toBe(401)

    // Unauthenticated merchant calls are denied.
    expect((await api(`/api/public/customers/websites/${websiteA.id}/orders`)).status).toBe(401)
    expect((await api(`/api/public/customers/websites/${websiteA.id}/subscription/invoices/any/pay`, jsonInit({}))).status).toBe(401)
    // Restaurant staff cannot use administrator routes.
    const adminWithCustomer = createAdminRoutes({ resolve: async () => ({ status: 'authorized', admin: { ...owner, id: 'not-an-admin', role: 'viewer' as const } }) })
    const viewerWrite = await adminWithCustomer.fetch(new Request(`${origin}/customers/websites/${websiteA.id}/approve-launch`, { method: 'POST', headers: { Origin: origin } }), env() as any, executionContext)
    expect(viewerWrite.status).toBe(403)
  })
})
