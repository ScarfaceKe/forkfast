import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { runMigrations } from '../src/server/db/migrator'
import { createTestEnv, type TestEnv } from './helpers'
import { newId, nowIso } from '../src/server/db/client'
import { processInbound } from '../src/server/whatsapp/service'
import { ensureContact, ensureConversation } from '../src/server/whatsapp/service'
import * as repo from '../src/server/whatsapp/repository'
import { generatePreview, approvePreview } from '../src/server/demo/service'

let context: TestEnv

beforeAll(async () => {
  context = await createTestEnv()
  await runMigrations(context.env.DB!)
  await context.env.DB!.prepare('DELETE FROM jobs').run()
})

afterAll(async () => {
  await context.dispose()
})

async function seedLead(phone: string, category: string) {
  const db = context.env.DB!
  const leadId = newId()
  const now = nowIso()
  await db.prepare(`INSERT INTO leads (id, business_name, name_key, category, subcategory, description, business_model, offerings, website_status, website_url, website_domain, website_issues, location, town, county, shopping_mall, branch, maps_url, status, qualification, outreach_ready, sources, source_url, verification, physically_visited, contacted, priority, duplicate_of, created_by, created_at, updated_at)
     VALUES (?, ?, ?, ?, '', '', 'ready_made', '[]', 'none', '', '', '[]', 'CBD', 'Nairobi', '', '', '', '', 'new', 'qualified', 1, '[]', '', 'manual', 0, 0, 50, NULL, 'test', ?, ?)`).bind(leadId, 'Test Cafe', 'testcafe', category, now, now).run()
  await db.prepare(`INSERT INTO lead_permissions (lead_id, status, channels, obtained_at, method, evidence, obtained_by, withdrawn_at, created_at, updated_at) VALUES (?, 'whatsapp', '["whatsapp"]', ?, 'manual', 'test', 'test', NULL, ?, ?)`).bind(leadId, now, now, now).run()
  await db.prepare('INSERT INTO lead_contact_channels (id, lead_id, kind, value, normalized, verified, created_at) VALUES (?, ?, ?, ?, ?, 1, ?)').bind(newId(), leadId, 'whatsapp', phone, phone, now).run()
  await ensureContact(db, leadId, phone, `${phone}@s.whatsapp.net`, 'Test Cafe')
  const contact = await repo.contactByPhone(db, phone)
  if (contact) await ensureConversation(db, leadId, phone, contact.jid)
  return { leadId, phone }
}

describe('controlled whatsapp + demo preview flow', () => {
  it('auto-replies to a pricing question and references a preview URL', async () => {
    const db = context.env.DB!
    const env = context.env
    const { leadId, phone } = await seedLead('254720000001', 'pizza')
    const preview = await generatePreview(db, 'admin', leadId)
    await approvePreview(db, 'admin', preview.id)
    expect(preview.status === 'draft' || preview.status === 'approved').toBe(true)

    await repo.updateConnection(db, { status: 'connected', serviceUrl: 'http://127.0.0.1:9999', lastConnectedAt: nowIso() })
    await repo.updateAutomationSettings(db, { autoReplyEnabled: true, pauseAll: false, allowedAutoTypes: ['text'] }, 'admin')

    const result = await processInbound(env, db, {
      providerMessageId: 'e2e-1',
      fromJid: `${phone}@s.whatsapp.net`,
      fromPhone: phone,
      body: 'How much does it cost?',
      messageType: 'text',
    })
    expect(result.action).toBe('stored_and_replied')

    const inboundRow = await db.prepare("SELECT id FROM whatsapp_messages WHERE provider_message_id = 'e2e-1'").first<{ id: string }>()
    const candidates = await repo.getReplyCandidates(db, inboundRow!.id)
    expect(candidates).not.toBeNull()
    expect(candidates!.candidates.length).toBeGreaterThanOrEqual(3)
    expect(candidates!.candidates.some((c) => c.includes('/demo/'))).toBe(true)

    const messages = await repo.messagesForConversation(db, result.conversationId!)
    const outbound = messages.find((m) => m.direction === 'outbound')
    expect(outbound).toBeDefined()
    expect(['queued', 'approved']).toContain(outbound!.status)

    const jobCount = await db.prepare("SELECT COUNT(*) AS c FROM jobs WHERE type = 'whatsapp.send'").first<{ c: number }>()
    expect((jobCount?.c ?? 0)).toBeGreaterThan(0)

    const approvedPreview = await db.prepare('SELECT status, theme, category FROM demo_previews WHERE id = ?').bind(preview.id).first<{ status: string; theme: string; category: string }>()
    expect(approvedPreview?.status).toBe('approved')
    expect(approvedPreview?.category).toBe('pizza')
  })

  it('suppresses auto-reply after an opt-out', async () => {
    const db = context.env.DB!
    const env = context.env
    const { phone } = await seedLead('254720000002', 'cafe')
    const result = await processInbound(env, db, {
      providerMessageId: 'e2e-2',
      fromJid: `${phone}@s.whatsapp.net`,
      fromPhone: phone,
      body: 'STOP',
      messageType: 'text',
    })
    expect(result.action).toBe('stored_and_suppressed')
    const suppressed = await repo.findSuppression(db, phone)
    expect(suppressed).not.toBeNull()
  })

  it('creates an unmatched record for an unknown sender', async () => {
    const db = context.env.DB!
    const env = context.env
    const result = await processInbound(env, db, {
      providerMessageId: 'e2e-3',
      fromJid: '254799999999@s.whatsapp.net',
      fromPhone: '254799999999',
      body: 'Hi',
      messageType: 'text',
    })
    expect(result.action).toBe('unmatched')
  })

  it('does not auto-send when WhatsApp is not connected', async () => {
    const db = context.env.DB!
    const env = context.env
    const { leadId, phone } = await seedLead('254720000003', 'bakery')
    await generatePreview(db, 'admin', leadId)
    await repo.updateConnection(db, { status: 'not_connected', serviceUrl: null })
    await repo.updateAutomationSettings(db, { autoReplyEnabled: true, pauseAll: false, allowedAutoTypes: ['text'] }, 'admin')

    const result = await processInbound(env, db, {
      providerMessageId: 'e2e-4',
      fromJid: `${phone}@s.whatsapp.net`,
      fromPhone: phone,
      body: 'Can I see a demo?',
      messageType: 'text',
    })
    expect(result.action).toBe('stored')
    const messages = await repo.messagesForConversation(db, result.conversationId!)
    const outbound = messages.find((m) => m.direction === 'outbound')
    // Auto-reply drafts an approved message even when offline, but it is not queued.
    if (outbound) expect(outbound.status).toBe('approved')
    expect(result.action).toBe('stored')
  })

  it('locks the burger demo theme', async () => {
    const db = context.env.DB!
    const { leadId } = await seedLead('254720000004', 'burger')
    const preview = await generatePreview(db, 'admin', leadId)
    expect(preview.theme).toBe('deep-green-gold')
    expect(preview.category).toBe('burger')
  })
}
)
