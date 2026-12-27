import { describe, it, expect, beforeAll, afterAll } from 'vitest'

import { runMigrations } from '../src/server/db/migrator'
import { createTestEnv, executionContext, stubAssets, type TestEnv } from './helpers'
import { newId, nowIso } from '../src/server/db/client'
import { generatePreview, approvePreview } from '../src/server/demo/service'
import { startCheckout, simulatePayment } from '../src/server/purchase/service'
import * as purchaseRepo from '../src/server/purchase/repository'
import * as customerRepo from '../src/server/customers/repository'
import { runQualityCheck } from '../src/server/customers/service'
import worker from '../src/worker'

let context: TestEnv
const call = (request: Request) => worker.fetch(request, { ...context.env, ASSETS: stubAssets } as typeof context.env, executionContext)

beforeAll(async () => {
  context = await createTestEnv({ MPESA_TEST_MODE: 'true' } as any)
  await runMigrations(context.env.DB!)
})

afterAll(async () => {
  await context.dispose()
})

async function seedLead() {
  const db = context.env.DB!
  const leadId = newId()
  const now = nowIso()
  await db.prepare(`INSERT INTO leads (id, business_name, name_key, category, subcategory, description, business_model, offerings, website_status, website_url, website_domain, website_issues, location, town, county, shopping_mall, branch, maps_url, status, qualification, outreach_ready, sources, source_url, verification, physically_visited, contacted, priority, duplicate_of, created_by, created_at, updated_at)
     VALUES (?, ?, ?, 'burger', '', '', 'ready_made', '[]', 'none', '', '', '[]', 'CBD', 'Nairobi', '', '', '', '', 'new', 'qualified', 1, '[]', '', 'manual', 0, 0, 50, NULL, 'test', ?, ?)`).bind(leadId, 'Live Burger Place', 'liveburgerplace', now, now).run()
  return leadId
}

async function createPaidWebsite() {
  const db = context.env.DB!
  const leadId = await seedLead()
  const preview = await generatePreview(db, 'admin', leadId)
  await approvePreview(db, 'admin', preview.id)
  await purchaseRepo.updatePricing(db, { standardPriceMinor: 500000, setupFeeMinor: 500000, active: true, paymentMethods: ['mpesa'] }, 'admin')
  const checkout = await startCheckout(context.env, db, preview.id, {
    customerName: 'Jane Buyer',
    customerPhone: '254712345678',
    customerEmail: 'jane-live@example.com',
    themeKey: 'navy-amber',
  })
  await simulatePayment(db, checkout.purchaseId)
  const website = await customerRepo.findWebsiteByPurchase(db, checkout.purchaseId)
  if (!website) throw new Error('Website was not created.')
  return { website, preview }
}

async function prepareForLaunch(websiteId: string) {
  const db = context.env.DB!
  const website = await customerRepo.getWebsite(db, websiteId)
  if (!website) throw new Error('Website not found.')
  await customerRepo.getOrCreateOnboarding(db, website.id, website.customerId)
  await customerRepo.updateOnboarding(db, website.id, {
    businessName: 'Live Burger Place',
    businessDescription: 'Juicy burgers cooked fresh in Nairobi.',
    productsJson: JSON.stringify([{ name: 'Classic Beef Burger', description: 'Beef patty and cheese.', price: null }]),
    productPricesJson: JSON.stringify({ 'Classic Beef Burger': 850 }),
    phone: '254712345678',
    location: 'Nairobi CBD',
    deliveryArrangements: 'Delivery available around town.',
  })
  await runQualityCheck(db, website.id)
}

async function launch(websiteId: string) {
  const db = context.env.DB!
  const website = await customerRepo.getWebsite(db, websiteId)
  if (!website) throw new Error('Website not found.')
  const url = `https://${website.subdomain}.forkfast.app`
  await customerRepo.updateWebsite(db, website.id, { productionUrl: url, baseUrl: url, status: 'live' })
  await customerRepo.updateWebsiteStatus(db, website.id, 'live', 'Launched for test', 'admin')
}

describe('purchased website live page', () => {
  it('does not expose a paid website before launch', async () => {
    const { website } = await createPaidWebsite()
    await prepareForLaunch(website.id)
    const response = await call(new Request(`https://forkfast.example/site/${website.subdomain}`))
    expect(response.status).toBe(404)
  })

  it('serves the launched website with the same layout, theme and motion as the preview', async () => {
    const { website, preview } = await createPaidWebsite()
    await prepareForLaunch(website.id)
    await launch(website.id)

    const response = await call(new Request(`https://forkfast.example/site/${website.subdomain}`))
    expect(response.status).toBe(200)
    const html = await response.text()

    // Same responsive, themed site as the approved preview.
    expect(html).toContain('data-live-site="true"')
    expect(html).toContain('Live Burger Place')
    expect(html).toContain('--forest:#1e3a5f')
    expect(html).toContain('--sun:#f59e0b')
    expect(html).toContain('viewport-fit=cover')
    expect(html).toContain('@keyframes floaty')
    expect(html).toContain('IntersectionObserver')
    expect(html).toContain('prefers-reduced-motion')
    expect(html).toContain('/images/photos/burger.webp')
    expect(html).toContain('Classic Beef Burger')
    expect(html).toContain('KSh 850')
    expect(html).toContain('Juicy burgers cooked fresh in Nairobi.')
    expect(html).toContain('href="tel:+254712345678"')

    // No preview labels, theme picker or purchase form on the live site.
    expect(html).not.toContain('PREVIEW ONLY')
    expect(html).not.toContain('Website preview')
    expect(html).not.toContain('Choose your website colour')
    expect(html).not.toContain('Do you want this website for your business?')
    expect(html).not.toContain('/api/public/demo/')
    expect(html).not.toContain('class="theme-swatch')
    expect(html).not.toContain('id="swatches"')

    // The preview still has its preview tools and stays separate.
    const previewResponse = await call(new Request(`https://forkfast.example/demo/${preview.id}`))
    const previewHtml = await previewResponse.text()
    expect(previewHtml).toContain('PREVIEW ONLY')
    expect(previewHtml).toContain('Do you want this website for your business?')

    // Website id also resolves, and a subdomain host serves the live page at its root.
    const byId = await call(new Request(`https://forkfast.example/site/${website.id}`))
    expect(byId.status).toBe(200)
    const bySubdomain = await call(new Request(`https://${website.subdomain}.forkfast.app/`))
    expect(bySubdomain.status).toBe(200)
    const subdomainHtml = await bySubdomain.text()
    expect(subdomainHtml).toContain('data-live-site="true"')
    expect(subdomainHtml).toContain('Live Burger Place')

    // Static assets on the live host still come from the asset store, not the page.
    const image = await call(new Request(`https://${website.subdomain}.forkfast.app/images/photos/burger.webp`))
    expect(await image.text()).toBe('asset')
  })

  it('serves the live site on a verified custom domain', async () => {
    const { website } = await createPaidWebsite()
    await customerRepo.updateWebsite(context.env.DB!, website.id, { customDomain: 'liveburger.co.ke', domainStatus: 'verified', sslStatus: 'pending' })
    await prepareForLaunch(website.id)
    await launch(website.id)

    const response = await call(new Request('https://liveburger.co.ke/'))
    expect(response.status).toBe(200)
    const html = await response.text()
    expect(html).toContain('data-live-site="true"')
    expect(html).toContain('Live Burger Place')

    // An unverified custom domain is not served.
    const other = await createPaidWebsite()
    await customerRepo.updateWebsite(context.env.DB!, other.website.id, { customDomain: 'pending.co.ke', domainStatus: 'pending', sslStatus: 'pending' })
    await prepareForLaunch(other.website.id)
    await launch(other.website.id)
    const pending = await call(new Request('https://pending.co.ke/'))
    expect(await pending.text()).not.toContain('data-live-site="true"')
  })
})
