import { Hono } from 'hono'

import { recordAudit } from '../audit/log'
import { requireWrite, type AdminEnv } from '../auth/guard'
import { all, first, nowIso, requireDb, run } from '../db/client'
import { ApiError, handleApiError } from '../http/errors'
import { jsonOk } from '../http/responses'
import * as service from '../whatsapp/service'
import * as repo from '../whatsapp/repository'

async function readJson(request: { json: () => Promise<unknown> }): Promise<Record<string, unknown>> {
  const body = await request.json().catch(() => null)
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new ApiError(400, 'bad_request', 'Send a JSON object.')
  return body as Record<string, unknown>
}

export function createWhatsAppRoutes(): Hono<AdminEnv> {
  const routes = new Hono<AdminEnv>()

  routes.get('/', async (c) => {
    const db = requireDb(c.env)
    const [conn, usage, settings] = await Promise.all([repo.getConnection(db), repo.whatsappUsage(db), repo.getAutomationSettings(db)])
    return jsonOk({
      connection: {
        id: conn.id,
        status: conn.status,
        phoneNumber: conn.phone_number,
        displayName: conn.display_name,
        qrCode: conn.qr_code,
        qrExpiresAt: conn.qr_expires_at,
        pairingCode: conn.pairing_code,
        pairingCodeExpiresAt: conn.pairing_code_expires_at,
        lastConnectedAt: conn.last_connected_at,
        lastIncomingAt: conn.last_incoming_at,
        lastOutgoingAt: conn.last_outgoing_at,
        lastHealthCheckAt: conn.last_health_check_at,
        reconnectAttempts: conn.reconnect_attempts,
        lastError: conn.last_error,
        serviceUrl: conn.service_url,
        updatedAt: conn.updated_at,
      },
      usage,
      settings,
    })
  })

  routes.get('/connection', async (c) => {
    const db = requireDb(c.env)
    const conn = await repo.getConnection(db)
    return jsonOk({
      connection: {
        id: conn.id,
        status: conn.status,
        phoneNumber: conn.phone_number,
        displayName: conn.display_name,
        qrCode: conn.qr_code,
        qrExpiresAt: conn.qr_expires_at,
        pairingCode: conn.pairing_code,
        pairingCodeExpiresAt: conn.pairing_code_expires_at,
        lastConnectedAt: conn.last_connected_at,
        lastIncomingAt: conn.last_incoming_at,
        lastOutgoingAt: conn.last_outgoing_at,
        lastHealthCheckAt: conn.last_health_check_at,
        reconnectAttempts: conn.reconnect_attempts,
        lastError: conn.last_error,
        serviceUrl: conn.service_url,
        updatedAt: conn.updated_at,
      },
    })
  })

  routes.get('/automation', async (c) => {
    const db = requireDb(c.env)
    const settings = await repo.getAutomationSettings(db)
    return jsonOk({ settings })
  })

  routes.put('/automation', requireWrite, async (c) => {
    const db = requireDb(c.env)
    const admin = c.get('admin')
    const body = await readJson(c.req)
    await repo.updateAutomationSettings(db, {
      autoReplyEnabled: typeof body.autoReplyEnabled === 'boolean' ? body.autoReplyEnabled : undefined,
      autoFollowupEnabled: typeof body.autoFollowupEnabled === 'boolean' ? body.autoFollowupEnabled : undefined,
      maxFollowups: typeof body.maxFollowups === 'number' ? body.maxFollowups : undefined,
      followupFirstDays: typeof body.followupFirstDays === 'number' ? body.followupFirstDays : undefined,
      followupSecondDays: typeof body.followupSecondDays === 'number' ? body.followupSecondDays : undefined,
      businessHoursStart: typeof body.businessHoursStart === 'number' ? body.businessHoursStart : undefined,
      businessHoursEnd: typeof body.businessHoursEnd === 'number' ? body.businessHoursEnd : undefined,
      timezone: typeof body.timezone === 'string' ? body.timezone : undefined,
      manualTakeoverDefault: typeof body.manualTakeoverDefault === 'boolean' ? body.manualTakeoverDefault : undefined,
      allowedAutoTypes: Array.isArray(body.allowedAutoTypes) ? body.allowedAutoTypes.map(String) : undefined,
      pauseAll: typeof body.pauseAll === 'boolean' ? body.pauseAll : undefined,
    }, admin.id)
    await recordAudit(db, { action: 'whatsapp.automation_updated', actor: { id: admin.id, email: admin.email }, entityType: 'whatsapp_settings', entityId: 'default', metadata: body, request: c.req.raw })
    return jsonOk({ settings: await repo.getAutomationSettings(db) })
  })

  routes.get('/conversations', async (c) => {
    const db = requireDb(c.env)
    const status = c.req.query('status') ?? undefined
    const leadId = c.req.query('leadId')
    const conversations = leadId
      ? await repo.conversationsForLead(db, leadId)
      : await repo.listConversations(db, { status })
    return jsonOk({ conversations })
  })

  routes.get('/conversations/:conversationId', async (c) => {
    const db = requireDb(c.env)
    const conversation = await repo.getConversation(db, c.req.param('conversationId'))
    if (!conversation) throw new ApiError(404, 'not_found', 'That conversation does not exist.')
    const followups = await repo.listFollowups(db, conversation.id)
    const candidates: Record<string, unknown> = {}
    for (const message of conversation.messages ?? []) {
      if (message.direction !== 'inbound') continue
      const found = await repo.getReplyCandidates(db, message.id)
      if (found) candidates[message.id] = found
    }
    return jsonOk({ conversation, followups, replyCandidates: candidates })
  })

  routes.post('/conversations/:conversationId/read', requireWrite, async (c) => {
    const db = requireDb(c.env)
    await repo.touchConversation(db, c.req.param('conversationId'), { unread: 0 })
    return jsonOk({ conversation: await repo.getConversation(db, c.req.param('conversationId')) })
  })

  routes.post('/conversations/:conversationId/archive', requireWrite, async (c) => {
    const db = requireDb(c.env)
    const admin = c.get('admin')
    const id = c.req.param('conversationId')
    await repo.touchConversation(db, id, { status: 'archived', unread: 0 })
    await recordAudit(db, { action: 'whatsapp.conversation_archived', actor: { id: admin.id, email: admin.email }, entityType: 'whatsapp_conversation', entityId: id, request: c.req.raw })
    return jsonOk({ conversation: await repo.getConversation(db, id) })
  })

  routes.post('/conversations/:conversationId/pause-automation', requireWrite, async (c) => {
    const db = requireDb(c.env)
    const admin = c.get('admin')
    const id = c.req.param('conversationId')
    await repo.touchConversation(db, id, { automationPaused: true })
    await recordAudit(db, { action: 'whatsapp.automation_paused', actor: { id: admin.id, email: admin.email }, entityType: 'whatsapp_conversation', entityId: id, request: c.req.raw })
    return jsonOk({ conversation: await repo.getConversation(db, id) })
  })

  routes.post('/conversations/:conversationId/resume-automation', requireWrite, async (c) => {
    const db = requireDb(c.env)
    const admin = c.get('admin')
    const id = c.req.param('conversationId')
    await repo.touchConversation(db, id, { automationPaused: false })
    await recordAudit(db, { action: 'whatsapp.automation_resumed', actor: { id: admin.id, email: admin.email }, entityType: 'whatsapp_conversation', entityId: id, request: c.req.raw })
    return jsonOk({ conversation: await repo.getConversation(db, id) })
  })

  routes.post('/conversations/:conversationId/not-interested', requireWrite, async (c) => {
    const db = requireDb(c.env)
    const admin = c.get('admin')
    const id = c.req.param('conversationId')
    await repo.touchConversation(db, id, { status: 'closed', stage: 'not_interested' })
    const conv = await repo.getConversationRow(db, id)
    if (conv) {
      const phone = (await repo.contactsForLead(db, conv.lead_id)).find((x) => x.id === conv.contact_id)?.phone
      if (phone) await repo.addSuppression(db, phone, 'manual', { source: 'admin', note: 'Marked not interested.', createdBy: admin.id })
    }
    await recordAudit(db, { action: 'whatsapp.marked_not_interested', actor: { id: admin.id, email: admin.email }, entityType: 'whatsapp_conversation', entityId: id, request: c.req.raw })
    return jsonOk({ conversation: await repo.getConversation(db, id) })
  })

  routes.post('/conversations/:conversationId/stop', requireWrite, async (c) => {
    const db = requireDb(c.env)
    const admin = c.get('admin')
    const id = c.req.param('conversationId')
    await repo.touchConversation(db, id, { automationPaused: true, status: 'closed', stage: 'closed' })
    await recordAudit(db, { action: 'whatsapp.stopped', actor: { id: admin.id, email: admin.email }, entityType: 'whatsapp_conversation', entityId: id, request: c.req.raw })
    return jsonOk({ conversation: await repo.getConversation(db, id) })
  })

  routes.post('/messages', requireWrite, async (c) => {
    const db = requireDb(c.env)
    const admin = c.get('admin')
    const body = await readJson(c.req)
    const message = await service.createDraft(db, admin.id, {
      leadId: String(body.leadId ?? ''),
      phone: String(body.phone ?? ''),
      body: String(body.body ?? ''),
      aiGenerated: Boolean(body.aiGenerated),
    })
    await recordAudit(db, { action: 'whatsapp.draft_created', actor: { id: admin.id, email: admin.email }, entityType: 'whatsapp_message', entityId: message.id, request: c.req.raw })
    return jsonOk({ message: repo.toMessage(message) }, { status: 201 })
  })

  routes.post('/messages/:messageId/approve', requireWrite, async (c) => {
    const db = requireDb(c.env)
    const admin = c.get('admin')
    const message = await service.approveMessage(db, admin.id, c.req.param('messageId'))
    await recordAudit(db, { action: 'whatsapp.draft_approved', actor: { id: admin.id, email: admin.email }, entityType: 'whatsapp_message', entityId: message.id, request: c.req.raw })
    return jsonOk({ message: repo.toMessage(message) })
  })

  routes.post('/messages/:messageId/reject', requireWrite, async (c) => {
    const db = requireDb(c.env)
    const admin = c.get('admin')
    const body = await readJson(c.req)
    const message = await repo.getMessageRow(db, c.req.param('messageId'))
    if (!message) throw new ApiError(404, 'not_found', 'That message does not exist.')
    await repo.updateMessageFields(db, message.id, { status: 'rejected', error: String(body.reason ?? '').slice(0, 500) })
    await recordAudit(db, { action: 'whatsapp.draft_rejected', actor: { id: admin.id, email: admin.email }, entityType: 'whatsapp_message', entityId: message.id, request: c.req.raw })
    return jsonOk({ message: repo.toMessage((await repo.getMessageRow(db, message.id))!) })
  })

  routes.post('/messages/:messageId/send', requireWrite, async (c) => {
    const db = requireDb(c.env)
    const admin = c.get('admin')
    const result = await service.queueMessageSend(db, admin.id, c.req.param('messageId'))
    await recordAudit(db, { action: 'whatsapp.queued', actor: { id: admin.id, email: admin.email }, entityType: 'whatsapp_message', entityId: result.message.id, request: c.req.raw })
    return jsonOk({ message: repo.toMessage(result.message), queued: result.queued }, { status: 202 })
  })

  routes.get('/messages/:messageId/reply-candidates', async (c) => {
    const db = requireDb(c.env)
    const rc = await repo.getReplyCandidates(db, c.req.param('messageId'))
    return jsonOk({ replyCandidates: rc })
  })

  routes.post('/first-contact', requireWrite, async (c) => {
    const db = requireDb(c.env)
    const admin = c.get('admin')
    const body = await readJson(c.req)
    const result = await service.sendFirstContact(c.env, db, admin.id, String(body.leadId ?? ''), String(body.phone ?? ''), {
      ...(typeof body.place === 'string' ? { place: body.place.trim().slice(0, 180) } : {}),
      ...(typeof body.branch === 'string' ? { branch: body.branch.trim().slice(0, 160) } : {}),
      ...(typeof body.message === 'string' ? { body: body.message } : {}),
    })
    await recordAudit(db, { action: 'whatsapp.first_contact', actor: { id: admin.id, email: admin.email }, entityType: 'whatsapp_message', entityId: result.messageId, request: c.req.raw, metadata: { variant: result.variant } })
    return jsonOk(result, { status: 201 })
  })

  routes.get('/first-contact/variants', async (c) => {
    const db = requireDb(c.env)
    const stats = await service.firstContactVariantStats(db)
    return jsonOk({ variants: stats })
  })

  routes.get('/unmatched', async (c) => jsonOk({ unmatched: await repo.listUnmatched(requireDb(c.env), 100) }))

  routes.post('/unmatched/:id/link', requireWrite, async (c) => {
    const db = requireDb(c.env)
    const admin = c.get('admin')
    const body = await readJson(c.req)
    const conversationId = String(body.conversationId ?? '')
    const conversation = await repo.getConversation(db, conversationId)
    if (!conversation) throw new ApiError(404, 'not_found', 'That conversation does not exist.')
    // fetch unmatched
    const row = await first<{ id: string; from_jid: string; from_phone: string; body_text: string; message_type: string }>(db, 'SELECT * FROM whatsapp_unmatched WHERE id = ?', c.req.param('id'))
    if (!row) throw new ApiError(404, 'not_found', 'That unmatched message does not exist.')
    const message = await repo.insertMessage(db, {
      conversationId,
      direction: 'inbound',
      status: 'received',
      fromJid: row.from_jid,
      toJid: conversation.jid,
      bodyText: row.body_text,
      messageType: row.message_type as any,
      authorAdminId: null,
    })
    await repo.touchConversation(db, conversationId, { status: 'replied', lastInboundAt: nowIso(), lastMessageAt: nowIso() })
    await repo.markUnmatched(db, row.id, 'linked', conversationId)
    await recordAudit(db, { action: 'whatsapp.unmatched_linked', actor: { id: admin.id, email: admin.email }, entityType: 'whatsapp_conversation', entityId: conversationId, metadata: { unmatchedId: row.id, messageId: message.id }, request: c.req.raw })
    return jsonOk({ message: repo.toMessage(message), conversation: await repo.getConversation(db, conversationId) })
  })

  routes.post('/unmatched/:id/discard', requireWrite, async (c) => {
    const db = requireDb(c.env)
    const admin = c.get('admin')
    await repo.markUnmatched(db, c.req.param('id'), 'discarded', null)
    await recordAudit(db, { action: 'whatsapp.unmatched_discarded', actor: { id: admin.id, email: admin.email }, entityType: 'whatsapp_unmatched', entityId: c.req.param('id'), request: c.req.raw })
    return jsonOk({ discarded: true })
  })

  routes.get('/suppressions', async (c) => {
    return jsonOk({ suppressions: await repo.listSuppressions(requireDb(c.env), 200) })
  })

  routes.post('/suppressions', requireWrite, async (c) => {
    const db = requireDb(c.env)
    const admin = c.get('admin')
    const body = await readJson(c.req)
    await repo.addSuppression(db, String(body.phone ?? ''), 'manual', { source: 'admin', note: typeof body.note === 'string' ? body.note.slice(0, 500) : null, createdBy: admin.id })
    await recordAudit(db, { action: 'whatsapp.suppression_added', actor: { id: admin.id, email: admin.email }, entityType: 'whatsapp_suppression', entityId: null, request: c.req.raw })
    return jsonOk({ added: true }, { status: 201 })
  })

  routes.delete('/suppressions/:id', requireWrite, async (c) => {
    const db = requireDb(c.env)
    const admin = c.get('admin')
    const id = c.req.param('id')
    const row = await first<{ normalized: string }>(db, 'SELECT normalized FROM whatsapp_suppressions WHERE id = ?', id)
    if (!row) throw new ApiError(404, 'not_found', 'That suppression does not exist.')
    await run(db, 'DELETE FROM whatsapp_suppressions WHERE id = ?', id)
    await recordAudit(db, { action: 'whatsapp.suppression_removed', actor: { id: admin.id, email: admin.email }, entityType: 'whatsapp_suppression', entityId: id, request: c.req.raw })
    return jsonOk({ removed: true })
  })

  routes.get('/followups', async (c) => {
    // list followups across conversations
    const db = requireDb(c.env)
    const rows = await all<{ id: string; conversation_id: string; lead_id: string; sequence: number; scheduled_at: string; status: string; created_at: string }>(db, 'SELECT id, conversation_id, lead_id, sequence, scheduled_at, status, created_at FROM whatsapp_followups ORDER BY scheduled_at ASC LIMIT 200')
    return jsonOk({ followups: rows })
  })

  // --- Baileys service control (proxied to the separate Node service) -----
  async function serviceCall(env: any, path: string, method = 'GET', body?: unknown): Promise<{ ok: boolean; status: number; data: any }> {
    const base = (env.WHATSAPP_SERVICE_URL ?? '').trim().replace(/\/+$/, '')
    const secret = (env.WHATSAPP_SERVICE_SECRET ?? '').trim()
    if (!base) return { ok: false, status: 503, data: { error: 'service_not_configured', message: 'WHATSAPP_SERVICE_URL is not configured.' } }
    if (!secret) return { ok: false, status: 503, data: { error: 'service_not_configured', message: 'WHATSAPP_SERVICE_SECRET is not configured.' } }
    try {
      const res = await fetch(`${base}${path}`, {
        method,
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${secret}` },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
        signal: AbortSignal.timeout(45_000),
      })
      const data = await res.json().catch(() => null)
      return { ok: res.ok, status: res.status, data }
    } catch (err) {
      return { ok: false, status: 502, data: { error: 'service_unreachable', message: 'The WhatsApp service did not answer in time. Please try again.' } }
    }
  }

  routes.get('/service/status', async (c) => {
    const result = await serviceCall(c.env, '/status')
    if (!result.ok) throw new ApiError(result.status, 'service_error', result.data?.message ?? 'Service call failed.')
    return jsonOk({ state: result.data?.state ?? null })
  })

  routes.post('/service/connect', requireWrite, async (c) => {
    const admin = c.get('admin')
    const result = await serviceCall(c.env, '/connect', 'POST')
    if (!result.ok) throw new ApiError(result.status, 'service_error', result.data?.error ?? result.data?.message ?? 'Connect failed.')
    const db = requireDb(c.env)
    await recordAudit(db, { action: 'whatsapp.service_connect', actor: { id: admin.id, email: admin.email }, entityType: 'whatsapp_connection', entityId: 'default', request: c.req.raw })
    return jsonOk({ state: result.data?.state ?? null })
  })

  routes.post('/service/disconnect', requireWrite, async (c) => {
    const admin = c.get('admin')
    const result = await serviceCall(c.env, '/disconnect', 'POST')
    if (!result.ok) throw new ApiError(result.status, 'service_error', result.data?.error ?? result.data?.message ?? 'Disconnect failed.')
    const db = requireDb(c.env)
    await recordAudit(db, { action: 'whatsapp.service_disconnect', actor: { id: admin.id, email: admin.email }, entityType: 'whatsapp_connection', entityId: 'default', request: c.req.raw })
    return jsonOk({ state: result.data?.state ?? null })
  })

  routes.post('/service/logout', requireWrite, async (c) => {
    const admin = c.get('admin')
    const result = await serviceCall(c.env, '/logout', 'POST')
    if (!result.ok) throw new ApiError(result.status, 'service_error', result.data?.error ?? result.data?.message ?? 'Logout failed.')
    const db = requireDb(c.env)
    await repo.updateConnection(db, { status: 'not_connected', qrCode: null, qrExpiresAt: null, pairingCode: null, pairingCodeExpiresAt: null, phoneNumber: null, displayName: null })
    await recordAudit(db, { action: 'whatsapp.service_logout', actor: { id: admin.id, email: admin.email }, entityType: 'whatsapp_connection', entityId: 'default', request: c.req.raw })
    return jsonOk({ state: result.data?.state ?? null })
  })

  routes.post('/service/pairing-code', requireWrite, async (c) => {
    const admin = c.get('admin')
    const body = await readJson(c.req)
    let phoneNumber = String(body.phoneNumber ?? '').trim()
    if (!phoneNumber) throw new ApiError(400, 'bad_request', 'phoneNumber is required.')
    // Normalise local Kenyan format (07XX/01XX) to international (254...).
    const digits = phoneNumber.replace(/[^0-9]/g, '')
    if (digits.startsWith('0')) phoneNumber = '254' + digits.slice(1)
    else phoneNumber = digits
    const result = await serviceCall(c.env, '/pairing-code', 'POST', { phoneNumber })
    if (!result.ok) throw new ApiError(result.status, 'service_error', result.data?.error ?? result.data?.message ?? 'Pairing code request failed.')
    const db = requireDb(c.env)
    await repo.updateConnection(db, { pairingCode: result.data?.code ?? null, pairingCodeExpiresAt: new Date(Date.now() + 60_000).toISOString(), qrCode: null, qrExpiresAt: null })
    await recordAudit(db, { action: 'whatsapp.pairing_code_requested', actor: { id: admin.id, email: admin.email }, entityType: 'whatsapp_connection', entityId: 'default', metadata: { phoneNumber }, request: c.req.raw })
    return jsonOk({ code: result.data?.code ?? null, state: result.data?.state ?? null })
  })

  routes.all('*', () => { throw new ApiError(404, 'not_found', 'Unknown WhatsApp endpoint.') })
  routes.onError((error) => handleApiError(error))
  return routes
}
