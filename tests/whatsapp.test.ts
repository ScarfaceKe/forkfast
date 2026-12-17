import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { runMigrations } from '../src/server/db/migrator'
import { createTestEnv, type TestEnv } from './helpers'
import { newId, nowIso } from '../src/server/db/client'
import { processInbound } from '../src/server/whatsapp/service'
import { ensureContact, ensureConversation } from '../src/server/whatsapp/service'
import * as repo from '../src/server/whatsapp/repository'

let context: TestEnv

beforeAll(async () => {
  context = await createTestEnv()
  await runMigrations(context.env.DB!)
  await context.env.DB!.prepare('DELETE FROM jobs').run()
})

afterAll(async () => {
  await context.dispose()
})

async function seedLead(phone: string) {
  const db = context.env.DB!
  const leadId = newId()
  const now = nowIso()
  await db.prepare(`INSERT INTO leads (id, business_name, name_key, category, subcategory, description, business_model, offerings, website_status, website_url, website_domain, website_issues, location, town, county, shopping_mall, branch, maps_url, status, qualification, outreach_ready, sources, source_url, verification, physically_visited, contacted, priority, duplicate_of, created_by, created_at, updated_at)
     VALUES (?, ?, ?, 'restaurant', '', '', 'ready_made', '[]', 'none', '', '', '[]', 'CBD', 'Nairobi', '', '', '', '', 'new', 'qualified', 1, '[]', '', 'manual', 0, 0, 50, NULL, 'test', ?, ?)`).bind(leadId, 'Test Cafe', 'testcafe', now, now).run()
  await db.prepare(`INSERT INTO lead_permissions (lead_id, status, channels, obtained_at, method, evidence, obtained_by, withdrawn_at, created_at, updated_at) VALUES (?, 'whatsapp', '["whatsapp"]', ?, 'manual', 'test', 'test', NULL, ?, ?)`).bind(leadId, now, now, now).run()
  await db.prepare('INSERT INTO lead_contact_channels (id, lead_id, kind, value, normalized, verified, created_at) VALUES (?, ?, ?, ?, ?, 1, ?)').bind(newId(), leadId, 'whatsapp', phone, phone, now).run()
  await ensureContact(db, leadId, phone, `${phone}@s.whatsapp.net`, 'Test Cafe')
  const contact = await repo.contactByPhone(db, phone)
  if (contact) await ensureConversation(db, leadId, phone, contact.jid)
  return { leadId, phone }
}

describe('whatsapp inbound processing', () => {
  it('stores an inbound message and generates reply candidates', async () => {
    const db = context.env.DB!
    const { phone } = await seedLead('254700000001')
    const result = await processInbound(context.env, db, {
      providerMessageId: 'msg-1',
      fromJid: `${phone}@s.whatsapp.net`,
      fromPhone: phone,
      body: 'How much does it cost?',
      messageType: 'text',
    })
    expect(['stored', 'stored_and_replied']).toContain(result.action)
    const candidates = await repo.getReplyCandidates(db, (await db.prepare("SELECT id FROM whatsapp_messages WHERE provider_message_id = 'msg-1'").first<{ id: string }>())!.id)
    expect(candidates).not.toBeNull()
    expect(candidates!.candidates.length).toBeGreaterThanOrEqual(3)
  })

  it('stops messaging after an opt-out', async () => {
    const db = context.env.DB!
    const { phone } = await seedLead('254700000002')
    const result = await processInbound(context.env, db, {
      providerMessageId: 'msg-2',
      fromJid: `${phone}@s.whatsapp.net`,
      fromPhone: phone,
      body: 'STOP',
      messageType: 'text',
    })
    expect(result.action).toBe('stored_and_suppressed')
    const suppressed = await repo.findSuppression(db, phone)
    expect(suppressed).not.toBeNull()
  })

  it('deduplicates by provider message id', async () => {
    const db = context.env.DB!
    const { phone } = await seedLead('254700000003')
    await processInbound(context.env, db, {
      providerMessageId: 'msg-3',
      fromJid: `${phone}@s.whatsapp.net`,
      fromPhone: phone,
      body: 'Hello',
      messageType: 'text',
    })
    const second = await processInbound(context.env, db, {
      providerMessageId: 'msg-3',
      fromJid: `${phone}@s.whatsapp.net`,
      fromPhone: phone,
      body: 'Hello',
      messageType: 'text',
    })
    expect(second.action).toBe('duplicate')
  })

  it('creates unmatched for unknown sender', async () => {
    const db = context.env.DB!
    const result = await processInbound(context.env, db, {
      providerMessageId: 'msg-4',
      fromJid: '254799999999@s.whatsapp.net',
      fromPhone: '254799999999',
      body: 'Hi',
      messageType: 'text',
    })
    expect(result.action).toBe('unmatched')
  })
}
)
