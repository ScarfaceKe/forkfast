import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { runMigrations } from '../src/server/db/migrator'
import { createTestEnv, type TestEnv } from './helpers'
import { newId, nowIso } from '../src/server/db/client'
import { generatePreview, approvePreview } from '../src/server/demo/service'
import { startCheckout, simulatePayment } from '../src/server/purchase/service'
import * as purchaseRepo from '../src/server/purchase/repository'
import * as demoRepo from '../src/server/demo/repository'

let context: TestEnv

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
     VALUES (?, ?, ?, 'shawarma', '', '', 'ready_made', '[]', 'none', '', '', '[]', 'CBD', 'Nairobi', '', '', '', '', 'new', 'qualified', 1, '[]', '', 'manual', 0, 0, 50, NULL, 'test', ?, ?)`).bind(leadId, 'Sunset Shawarma', 'sunsetshawarma', now, now).run()
  return leadId
}

describe('purchase flow', () => {
  it('defaults a fresh database to KSh 5,000 setup and KSh 5,000 monthly', async () => {
    const pricing = await purchaseRepo.getPricing(context.env.DB!)
    expect(pricing.standardPriceMinor).toBe(500000)
    expect(pricing.setupFeeMinor).toBe(500000)
    expect(pricing.lifetimePriceMinor).toBe(3000000)
    expect(pricing.maintenanceMonthlyMinor).toBe(0)
  })

  it('requires pricing to be configured', async () => {
    const db = context.env.DB!
    const leadId = await seedLead()
    const preview = await generatePreview(db, 'admin', leadId)
    await approvePreview(db, 'admin', preview.id)
    await purchaseRepo.updatePricing(db, { active: false }, 'admin')
    await expect(startCheckout(context.env, db, preview.id, { customerName: 'Jane', customerPhone: '254712345678', themeKey: 'navy-amber' })).rejects.toThrow()
    await purchaseRepo.updatePricing(db, { active: true }, 'admin')
  })

  it('completes a test checkout and marks preview purchased', async () => {
    const db = context.env.DB!
    const leadId = await seedLead()
    const preview = await generatePreview(db, 'admin', leadId)
    await approvePreview(db, 'admin', preview.id)
    await purchaseRepo.updatePricing(db, { standardPriceMinor: 1500000, setupFeeMinor: 500000, active: true, paymentMethods: ['mpesa'] }, 'admin')
    const result = await startCheckout(context.env, db, preview.id, { customerName: 'Jane', customerPhone: '254712345678', themeKey: 'navy-amber' })
    expect(result.checkoutRequestId?.startsWith('TEST-')).toBe(true)
    await simulatePayment(db, result.purchaseId)
    const purchase = await purchaseRepo.getPurchase(db, result.purchaseId)
    expect(purchase?.status).toBe('paid')
    const updatedPreview = await demoRepo.getPreview(db, preview.id)
    expect(updatedPreview?.purchased_at).toBeTruthy()
  })

  it('blocks duplicate pending checkout', async () => {
    const db = context.env.DB!
    const leadId = await seedLead()
    const preview = await generatePreview(db, 'admin', leadId)
    await approvePreview(db, 'admin', preview.id)
    await purchaseRepo.updatePricing(db, { standardPriceMinor: 1000000, setupFeeMinor: 0, active: true, paymentMethods: ['mpesa'] }, 'admin')
    await startCheckout(context.env, db, preview.id, { customerName: 'Jane', customerPhone: '254712345678', themeKey: 'navy-amber' })
    await expect(startCheckout(context.env, db, preview.id, { customerName: 'Jane', customerPhone: '254712345678', themeKey: 'navy-amber' })).rejects.toThrow()
  })

  it('records preview opened event', async () => {
    const db = context.env.DB!
    await purchaseRepo.recordEvent(db, (await (async () => { const l = await seedLead(); const p = await generatePreview(db, 'admin', l); return p.id })()), 'opened', null, {})
    const counts = await purchaseRepo.eventCounts(db)
    expect(counts.opened).toBeGreaterThan(0)
  })
}
)
