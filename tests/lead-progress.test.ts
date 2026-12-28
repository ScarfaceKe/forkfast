import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { runMigrations } from '../src/server/db/migrator'
import { createTestEnv, type TestEnv } from './helpers'
import { newId, nowIso } from '../src/server/db/client'
import * as progress from '../src/server/leads/progress'
import * as customerRepo from '../src/server/customers/repository'

let context: TestEnv
const db = () => context.env.DB!

beforeAll(async () => {
  context = await createTestEnv()
  await runMigrations(db())
})

afterAll(async () => {
  await context.dispose()
})

async function seedLead(businessName: string, status = 'new'): Promise<string> {
  const id = newId()
  const now = nowIso()
  await db().prepare(`INSERT INTO leads (id, business_name, name_key, category, status, qualification, outreach_ready, sources, created_by, created_at, updated_at)
     VALUES (?, ?, ?, 'restaurant', ?, 'qualified', 0, '[]', 'test', ?, ?)`).bind(id, businessName, businessName.toLowerCase(), status, now, now).run()
  return id
}

async function addPreview(leadId: string, status = 'pending_review'): Promise<string> {
  const id = newId()
  const now = nowIso()
  await db().prepare(`INSERT INTO demo_previews (id, lead_id, template_key, template_version, category, theme, business_name, content, status, preview_url, created_at, updated_at)
     VALUES (?, ?, 'forkfast-core', 1, 'restaurant', 'default', 'Biz', '{}', ?, 'http://x', ?, ?)`).bind(id, leadId, status, now, now).run()
  return id
}

async function addWaConversation(leadId: string): Promise<string> {
  const id = newId()
  const now = nowIso()
  await db().prepare(`INSERT INTO whatsapp_conversations (id, lead_id, jid, status, created_at, updated_at) VALUES (?, ?, '254700000000@s.whatsapp.net', 'open', ?, ?)`).bind(id, leadId, now, now).run()
  return id
}

async function addMessage(convId: string, direction: 'outbound' | 'inbound') {
  const id = newId()
  const now = nowIso()
  await db().prepare(`INSERT INTO whatsapp_messages (id, conversation_id, provider_message_id, direction, body_text, message_type, status, created_at, updated_at) VALUES (?, ?, ?, ?, 'hi', 'text', 'sent', ?, ?)`).bind(id, convId, `pm-${id}`, direction, now, now).run()
}

describe('computeLeadProgress', () => {
  it('new lead with no preview is at stage 1, in_progress, generate preview', async () => {
    const leadId = await seedLead('New Biz', 'draft')
    const row = await db().prepare('SELECT * FROM leads WHERE id = ?').bind(leadId).first<any>()
    ;(row as any).channels = []
    const p = await progress.computeLeadProgress(db(), row)
    expect(p.currentStage).toBe(2)
    expect(p.percentage).toBe(5) // 1/20
    expect(p.status).toBe('in_progress')
    expect(p.nextAction).toBe('Generate website preview')
    expect(p.previewId).toBeNull()
  })

  it('preview sent but not opened stays awaiting customer, no false open', async () => {
    const leadId = await seedLead('Sent Biz')
    await addPreview(leadId)
    const convId = await addWaConversation(leadId)
    await addMessage(convId, 'outbound')
    // permission
    const now = nowIso()
    await db().prepare(`INSERT INTO lead_permissions (lead_id, status, channels, obtained_at, method, evidence, obtained_by, created_at, updated_at) VALUES (?, 'whatsapp', '["whatsapp"]', ?, 'manual', 't', 'test', ?, ?)`).bind(leadId, now, now, now).run()
    const row = await db().prepare('SELECT * FROM leads WHERE id = ?').bind(leadId).first<any>()
    const channels = await db().prepare('SELECT kind, value, normalized FROM lead_contact_channels WHERE lead_id = ?').bind(leadId).all<any>()
    ;(row as any).channels = channels.results ?? []
    const p = await progress.computeLeadProgress(db(), row)
    expect(p.currentStage).toBe(7) // first gap after preview sent
    expect(p.previewStatus).toBe('pending_review')
    expect(p.nextAction).toContain('Wait for customer to open preview')
    expect(p.status).toBe('waiting_customer')
    // no open event => stage 8 not completed
    expect(p.stages.find((s) => s.index === 8)?.state).not.toBe('completed')
  })

  it('verified payment advances to payment verified stage', async () => {
    const leadId = await seedLead('Paid Biz')
    const previewId = await addPreview(leadId)
    // purchase paid
    const pid = newId()
    const now = nowIso()
    await db().prepare(`INSERT INTO website_purchases (id, preview_id, lead_id, business_name, package_name, currency, amount_minor, setup_fee_minor, maintenance_monthly_minor, theme_key, customer_name, customer_phone, status, payment_provider, created_at, updated_at, paid_at)
       VALUES (?, ?, ?, 'Paid Biz', 'standard', 'KES', 800000, 300000, 500000, 'burger', 'Cust', '254700000000', 'paid', 'mpesa', ?, ?, ?)`).bind(pid, previewId, leadId, now, now, now).run()
    const row = await db().prepare('SELECT * FROM leads WHERE id = ?').bind(leadId).first<any>()
    const channels = await db().prepare('SELECT kind, value, normalized FROM lead_contact_channels WHERE lead_id = ?').bind(leadId).all<any>()
    ;(row as any).channels = channels.results ?? []
    const p = await progress.computeLeadProgress(db(), row)
    expect(p.purchaseStatus).toBe('paid')
    expect(p.stages.find((s) => s.index === 15)?.state).toBe('completed')
    expect(p.percentage).toBeGreaterThanOrEqual(25)
    expect(p.nextAction).not.toBe('Wait for payment verification')
  })

  it('launched website reaches stage 20 and completed', async () => {
    const leadId = await seedLead('Launched Biz')
    const previewId = await addPreview(leadId)
    const customer = await customerRepo.createCustomer(db(), { leadId, purchaseId: null, previewId, name: 'Launched Biz', email: null, phone: null })
    const website = await customerRepo.createWebsite(db(), { customerId: customer.id, leadId, purchaseId: null, previewId, businessName: 'Launched Biz', packageName: 'standard', themeKey: 'burger' })
    // mark launched
    const now = nowIso()
    await db().prepare(`UPDATE customer_websites SET status = 'live', launched_at = ?, updated_at = ? WHERE id = ?`).bind(now, now, website.id).run()
    const row = await db().prepare('SELECT * FROM leads WHERE id = ?').bind(leadId).first<any>()
    const channels = await db().prepare('SELECT kind, value, normalized FROM lead_contact_channels WHERE lead_id = ?').bind(leadId).all<any>()
    ;(row as any).channels = channels.results ?? []
    const p = await progress.computeLeadProgress(db(), row)
    expect(p.stages.find((s) => s.index === 20)?.state).toBe('completed')
    expect(p.percentage).toBe(35)
    expect(p.status).toBe('completed')
    expect(p.nextAction).toBe('Completed')
    expect(p.websiteStatus).toBe('live')
  })
})

describe('listLeadProgress', () => {
  it('returns an array including seeded leads', async () => {
    const items = await progress.listLeadProgress(db(), 50)
    expect(Array.isArray(items)).toBe(true)
    expect(items.length).toBeGreaterThan(0)
  })
})
