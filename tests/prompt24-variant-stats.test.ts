import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { createTestEnv, type TestEnv } from './helpers'
import { runMigrations } from '../src/server/db/migrator'
import { newId, nowIso, run } from '../src/server/db/client'
import { firstContactVariantStats } from '../src/server/whatsapp/service'

let context: TestEnv

beforeAll(async () => {
  context = await createTestEnv()
  await runMigrations(context.env.DB!)
})

afterAll(async () => {
  await context.dispose()
})

async function seedLead(name: string) {
  const db = context.env.DB!
  const leadId = newId()
  const now = nowIso()
  await db.prepare(`INSERT INTO leads (id, business_name, name_key, category, subcategory, description, business_model, offerings, website_status, website_url, website_domain, website_issues, location, town, county, shopping_mall, branch, maps_url, status, qualification, outreach_ready, sources, source_url, verification, physically_visited, contacted, priority, duplicate_of, created_by, created_at, updated_at)
     VALUES (?, ?, ?, 'restaurant', '', '', 'ready_made', '[]', 'none', '', '', '[]', 'CBD', 'Nairobi', '', '', '', '', 'new', 'qualified', 1, '[]', '', 'manual', 0, 0, 50, NULL, 'test', ?, ?)`).bind(leadId, name, name.toLowerCase(), now, now).run()
  return leadId
}

describe('firstContactVariantStats', () => {
  it('counts sent and replied per variant', async () => {
    const db = context.env.DB!
    const now = new Date()
    const earlier = new Date(now.getTime() - 60 * 60 * 1000).toISOString()
    const later = new Date(now.getTime() + 60 * 60 * 1000).toISOString()

    // variant 0: first contact then a later inbound reply
    const lead0 = await seedLead('Lead Zero')
    const conv0 = newId()
    await run(db, `INSERT INTO whatsapp_conversations (id, lead_id, jid, status, stage, created_at, updated_at) VALUES (?, ?, ?, 'open', 'new_contact', ?, ?)`, conv0, lead0, '254700000001@s.whatsapp.net', earlier, earlier)
    const msg0 = newId()
    await run(db, `INSERT INTO whatsapp_messages (id, conversation_id, direction, status, body_text, message_type, created_at, updated_at) VALUES (?, ?, 'outbound', 'sent', 'hi', 'text', ?, ?)`, msg0, conv0, earlier, earlier)
    await db.prepare(`INSERT INTO audit_log (id, action, outcome, entity_type, entity_id, metadata, created_at) VALUES (?, 'whatsapp.first_contact', 'success', 'whatsapp_message', ?, ?, ?)`).bind(newId(), msg0, JSON.stringify({ variant: 0 }), earlier).run()
    await run(db, `INSERT INTO whatsapp_messages (id, conversation_id, direction, status, body_text, message_type, created_at, updated_at) VALUES (?, ?, 'inbound', 'received', 'hello', 'text', ?, ?)`, newId(), conv0, later, later)

    // variant 1: first contact with no reply
    const lead1 = await seedLead('Lead One')
    const conv1 = newId()
    await run(db, `INSERT INTO whatsapp_conversations (id, lead_id, jid, status, stage, created_at, updated_at) VALUES (?, ?, ?, 'open', 'new_contact', ?, ?)`, conv1, lead1, '254700000002@s.whatsapp.net', earlier, earlier)
    const msg1 = newId()
    await run(db, `INSERT INTO whatsapp_messages (id, conversation_id, direction, status, body_text, message_type, created_at, updated_at) VALUES (?, ?, 'outbound', 'sent', 'hi', 'text', ?, ?)`, msg1, conv1, earlier, earlier)
    await db.prepare(`INSERT INTO audit_log (id, action, outcome, entity_type, entity_id, metadata, created_at) VALUES (?, 'whatsapp.first_contact', 'success', 'whatsapp_message', ?, ?, ?)`).bind(newId(), msg1, JSON.stringify({ variant: 1 }), earlier).run()

    // variant 0 again: first contact with no reply
    const lead2 = await seedLead('Lead Two')
    const conv2 = newId()
    await run(db, `INSERT INTO whatsapp_conversations (id, lead_id, jid, status, stage, created_at, updated_at) VALUES (?, ?, ?, 'open', 'new_contact', ?, ?)`, conv2, lead2, '254700000003@s.whatsapp.net', earlier, earlier)
    const msg2 = newId()
    await run(db, `INSERT INTO whatsapp_messages (id, conversation_id, direction, status, body_text, message_type, created_at, updated_at) VALUES (?, ?, 'outbound', 'sent', 'hi', 'text', ?, ?)`, msg2, conv2, earlier, earlier)
    await db.prepare(`INSERT INTO audit_log (id, action, outcome, entity_type, entity_id, metadata, created_at) VALUES (?, 'whatsapp.first_contact', 'success', 'whatsapp_message', ?, ?, ?)`).bind(newId(), msg2, JSON.stringify({ variant: 0 }), earlier).run()

    const stats = await firstContactVariantStats(db)
    const v0 = stats.find((s) => s.variant === 0)!
    const v1 = stats.find((s) => s.variant === 1)!
    expect(v0.sent).toBe(2)
    expect(v0.replied).toBe(1)
    expect(v0.replyRate).toBe(0.5)
    expect(v1.sent).toBe(1)
    expect(v1.replied).toBe(0)
    expect(v1.replyRate).toBe(0)
  })
})