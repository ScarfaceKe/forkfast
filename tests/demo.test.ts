import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { runMigrations } from '../src/server/db/migrator'
import { createTestEnv, type TestEnv } from './helpers'
import { newId, nowIso } from '../src/server/db/client'
import { generatePreview, approvePreview } from '../src/server/demo/service'

let context: TestEnv

beforeAll(async () => {
  context = await createTestEnv()
  await runMigrations(context.env.DB!)
})

afterAll(async () => {
  await context.dispose()
})

async function seedLead(category: string) {
  const db = context.env.DB!
  const leadId = newId()
  const now = nowIso()
  await db.prepare(`INSERT INTO leads (id, business_name, name_key, category, subcategory, description, business_model, offerings, website_status, website_url, website_domain, website_issues, location, town, county, shopping_mall, branch, maps_url, status, qualification, outreach_ready, sources, source_url, verification, physically_visited, contacted, priority, duplicate_of, created_by, created_at, updated_at)
     VALUES (?, ?, ?, ?, '', '', 'ready_made', '[]', 'none', '', '', '[]', 'CBD', 'Nairobi', '', '', '', '', 'new', 'qualified', 1, '[]', '', 'manual', 0, 0, 50, NULL, 'test', ?, ?)`).bind(leadId, 'Test Biz', 'testbiz', category, now, now).run()
  return leadId
}

describe('demo studio', () => {
  it('generates a preview with category content', async () => {
    const db = context.env.DB!
    const leadId = await seedLead('pizza')
    const preview = await generatePreview(db, 'admin', leadId)
    expect(preview.category).toBe('pizza')
    expect(preview.theme).toBe('deep-green-gold')
    const content = JSON.parse(preview.content)
    expect(content.products.length).toBeGreaterThan(0)
  })

  it('keeps an explicit colour theme choice', async () => {
    const db = context.env.DB!
    const leadId = await seedLead('fish')
    const preview = await generatePreview(db, 'admin', leadId, { theme: 'navy-amber' })
    expect(preview.theme).toBe('navy-amber')
  })

  it('locks burger theme to deep-green-gold', async () => {
    const db = context.env.DB!
    const leadId = await seedLead('burger')
    const preview = await generatePreview(db, 'admin', leadId)
    expect(preview.theme).toBe('deep-green-gold')
  })

  it('approves a preview', async () => {
    const db = context.env.DB!
    const leadId = await seedLead('bakery')
    const preview = await generatePreview(db, 'admin', leadId)
    const approved = await approvePreview(db, 'admin', preview.id)
    expect(approved.status).toBe('approved')
  })

  it('reuses draft preview', async () => {
    const db = context.env.DB!
    const leadId = await seedLead('cafe')
    const first = await generatePreview(db, 'admin', leadId)
    const second = await generatePreview(db, 'admin', leadId)
    expect(second.id).toBe(first.id)
  })
}
)
