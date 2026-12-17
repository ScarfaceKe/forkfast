// Administrator email API. Mounted at /api/admin/email behind the admin session
// middleware. Every mutation is same-origin and write-role guarded, and every
// sending decision is re-evaluated on the server.
import { Hono } from 'hono'

import { recordAudit } from '../audit/log'
import { requireWrite, type AdminEnv } from '../auth/guard'
import { readConfig } from '../config'
import { all, first, nowIso, requireDb } from '../db/client'
import {
  approveFollowup,
  approveMessage,
  cancelFollowup,
  createDraft,
  draftFromResearch,
  editDraft,
  emailPermission,
  emailUsageSummary,
  evaluateSend,
  pauseFollowup,
  queueMessageSend,
  rejectMessage,
  scheduleFollowup,
  suggestReply,
} from '../email/service'
import { emailProviderState } from '../email/provider'
import {
  addSuppression,
  conversationsForLead,
  getConversation,
  getMessageRow,
  insertMessage,
  leadEmailAddresses,
  listConversations,
  listFollowups,
  listMessages,
  listSuppressions,
  listUnmatched,
  markUnmatched,
  removeSuppression,
  toMessage,
  touchConversation,
  updateMessageFields,
} from '../email/repository'
import { dnsRecordsFor, readEmailSettings, saveEmailSettings, setDomainState, settingsProblem } from '../email/settings'
import { ApiError, handleApiError } from '../http/errors'
import { jsonOk } from '../http/responses'
import { retryJob } from '../jobs/queue'
import type {
  EmailConversationDto,
  EmailSettingsResponse,
  EmailUsageDto,
  SendEligibility,
} from '../../shared/email'
import { emailTextToHtml } from '../../shared/email'

async function readJson(request: { json: () => Promise<unknown> }): Promise<Record<string, unknown>> {
  const body = await request.json().catch(() => null)
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new ApiError(400, 'bad_request', 'Send a JSON object.')
  }
  return body as Record<string, unknown>
}

async function settingsResponse(env: AdminEnv['Bindings'], db: D1Database): Promise<EmailSettingsResponse> {
  const [settings, usage] = await Promise.all([readEmailSettings(db), emailUsageSummary(db)])
  const provider = emailProviderState(env, settings)
  const config = readConfig(env)
  const blocked =
    settings.domainStatus !== 'verified'
      ? 'The sender domain is not verified, so sending is blocked.'
      : !provider.configured
        ? provider.note
        : null
  return {
    settings,
    provider,
    dnsRecords: dnsRecordsFor(settings, env),
    schedulerConfigured: Boolean(config.jobsTickSecret),
    testRecipient: (env.EMAIL_TEST_RECIPIENT ?? '').trim() || null,
    usage,
    canSend: blocked === null,
    blockedReason: blocked,
  }
}

export function createEmailRoutes(): Hono<AdminEnv> {
  const routes = new Hono<AdminEnv>()

  // --- Overview, settings and usage ---------------------------------------
  routes.get('/', async (c) => jsonOk(await settingsResponse(c.env, requireDb(c.env))))

  routes.put('/settings', requireWrite, async (c) => {
    const db = requireDb(c.env)
    const admin = c.get('admin')
    const body = await readJson(c.req)
    const problem = settingsProblem(body)
    if (problem) throw new ApiError(422, 'validation_failed', problem)
    const settings = await saveEmailSettings(db, admin.id, body)
    await recordAudit(db, {
      action: 'email.settings_updated',
      actor: { id: admin.id, email: admin.email },
      entityType: 'email_settings',
      entityId: 'default',
      metadata: {
        provider: settings.provider,
        fromEmail: settings.fromEmail,
        sendingDomain: settings.sendingDomain,
        domainStatus: settings.domainStatus,
        dailySendLimit: settings.dailySendLimit,
      },
      request: c.req.raw,
    })
    return jsonOk(await settingsResponse(c.env, db))
  })

  routes.post('/settings/domain', requireWrite, async (c) => {
    const db = requireDb(c.env)
    const admin = c.get('admin')
    const body = await readJson(c.req)
    const action = body.action
    if (action !== 'verify' && action !== 'suspend' && action !== 'reset') {
      throw new ApiError(422, 'invalid_action', 'Choose verify, suspend or reset.')
    }
    const note = typeof body.note === 'string' ? body.note.trim().slice(0, 1000) : ''
    const settings = await setDomainState(db, admin.id, action, note)
    await recordAudit(db, {
      action: `email.domain_${action}`,
      actor: { id: admin.id, email: admin.email },
      entityType: 'email_settings',
      entityId: 'default',
      metadata: { domainStatus: settings.domainStatus, note },
      request: c.req.raw,
    })
    return jsonOk(await settingsResponse(c.env, db))
  })

  // --- Inbox, sent, drafts ------------------------------------------------
  routes.get('/inbox', async (c) => {
    const db = requireDb(c.env)
    const [conversations, usage] = await Promise.all([listConversations(db, { inbox: true }), emailUsageSummary(db)])
    return jsonOk({ conversations, usage } satisfies { conversations: EmailConversationDto[]; usage: EmailUsageDto })
  })

  routes.get('/conversations', async (c) => {
    const db = requireDb(c.env)
    const status = c.req.query('status') ?? undefined
    const leadId = c.req.query('leadId')
    const conversations = leadId
      ? await conversationsForLead(db, leadId)
      : await listConversations(db, { status: status === 'archived' ? 'archived' : undefined })
    return jsonOk({ conversations })
  })

  routes.get('/sent', async (c) => {
    const db = requireDb(c.env)
    const messages = await listMessages(db, {
      direction: 'outbound',
      statuses: ['accepted', 'delivered', 'bounced', 'complained', 'failed'],
      limit: 100,
      test: false,
    })
    const leads = new Map<string, { name: string; contact: string }>()
    for (const message of messages) {
      if (!leads.has(message.id)) {
        const conversation = await getConversation(db, message.conversation_id)
        leads.set(message.id, { name: conversation?.leadName ?? '', contact: conversation?.contactEmail ?? message.to_email })
      }
    }
    return jsonOk({
      messages: messages.map((message) => ({
        ...toMessage(message),
        leadName: leads.get(message.id)?.name ?? '',
      })),
    })
  })

  routes.get('/drafts', async (c) => {
    const db = requireDb(c.env)
    const messages = await listMessages(db, {
      direction: 'outbound',
      statuses: ['draft', 'pending_approval', 'approved', 'rejected'],
      limit: 100,
      test: false,
    })
    const rows: Record<string, unknown>[] = []
    for (const message of messages) {
      const conversation = await getConversation(db, message.conversation_id)
      rows.push({ ...toMessage(message), leadName: conversation?.leadName ?? '', leadId: conversation?.leadId ?? null })
    }
    return jsonOk({ messages: rows })
  })

  routes.get('/messages/:messageId', async (c) => {
    const db = requireDb(c.env)
    const message = await getMessageRow(db, c.req.param('messageId'))
    if (!message) throw new ApiError(404, 'not_found', 'That message does not exist.')
    const conversation = await getConversation(db, message.conversation_id)
    const eligibility: SendEligibility = await evaluateSend(c.env, db, message)
    return jsonOk({ message: toMessage(message), conversation, eligibility })
  })

  /** Preview always shows the escaped HTML and the current send checks. */
  routes.get('/messages/:messageId/preview', async (c) => {
    const db = requireDb(c.env)
    const message = await getMessageRow(db, c.req.param('messageId'))
    if (!message) throw new ApiError(404, 'not_found', 'That message does not exist.')
    const eligibility = await evaluateSend(c.env, db, message)
    return jsonOk({
      message: toMessage(message),
      html: message.body_html ?? emailTextToHtml(message.body_text),
      eligibility,
    })
  })

  routes.get('/messages/:messageId/reply-suggestion', async (c) => {
    const db = requireDb(c.env)
    const message = await getMessageRow(db, c.req.param('messageId'))
    if (!message) throw new ApiError(404, 'not_found', 'That message does not exist.')
    const conversation = await getConversation(db, message.conversation_id)
    if (!conversation) throw new ApiError(404, 'not_found', 'That conversation does not exist.')
    const suggestion = suggestReply({ classification: message.classification, businessName: conversation.leadName, subject: message.subject })
    return jsonOk({ suggestion, classification: message.classification, note: 'Suggestion only. Edit it, save it as a draft, and approve it before sending.' })
  })

  routes.get('/conversations/:conversationId', async (c) => {
    const db = requireDb(c.env)
    const conversation = await getConversation(db, c.req.param('conversationId'))
    if (!conversation) throw new ApiError(404, 'not_found', 'That conversation does not exist.')
    const [followups, permission, suppressions, addresses] = await Promise.all([
      listFollowups(db, 200).then((rows) => rows.filter((row) => row.conversationId === conversation.id)),
      emailPermission(db, conversation.leadId),
      listSuppressions(db, 200),
      leadEmailAddresses(db, conversation.leadId),
    ])
    return jsonOk({
      conversation,
      followups,
      permission,
      addresses,
      suppressed: suppressions.some((row) => row.normalized === conversation.contactEmail),
    })
  })

  // --- Conversation actions ----------------------------------------------
  routes.post('/conversations/:conversationId/read', requireWrite, async (c) => {
    const db = requireDb(c.env)
    await touchConversation(db, c.req.param('conversationId'), { unread: 0 })
    return jsonOk({ conversation: await getConversation(db, c.req.param('conversationId')) })
  })

  routes.post('/conversations/:conversationId/archive', requireWrite, async (c) => {
    const db = requireDb(c.env)
    const admin = c.get('admin')
    const id = c.req.param('conversationId')
    await touchConversation(db, id, { status: 'archived', unread: 0 })
    await recordAudit(db, {
      action: 'email.conversation_archived',
      actor: { id: admin.id, email: admin.email },
      entityType: 'email_conversation',
      entityId: id,
      request: c.req.raw,
    })
    return jsonOk({ conversation: await getConversation(db, id) })
  })

  routes.post('/conversations/:conversationId/reopen', requireWrite, async (c) => {
    const db = requireDb(c.env)
    const id = c.req.param('conversationId')
    await touchConversation(db, id, { status: 'open' })
    return jsonOk({ conversation: await getConversation(db, id) })
  })

  routes.post('/conversations/:conversationId/assign', requireWrite, async (c) => {
    const db = requireDb(c.env)
    const body = await readJson(c.req)
    const id = c.req.param('conversationId')
    const assignedAdminId = body.adminId === null ? null : String(body.adminId ?? '') || null
    if (assignedAdminId) {
      const admin = await first<{ id: string }>(db, "SELECT id FROM admins WHERE id = ? AND status = 'active'", assignedAdminId)
      if (!admin) throw new ApiError(422, 'invalid_admin', 'That administrator does not exist or is suspended.')
    }
    await touchConversation(db, id, { assignedAdminId })
    return jsonOk({ conversation: await getConversation(db, id) })
  })

  routes.post('/conversations/:conversationId/notes', requireWrite, async (c) => {
    const db = requireDb(c.env)
    const admin = c.get('admin')
    const id = c.req.param('conversationId')
    const body = await readJson(c.req)
    const text = typeof body.body === 'string' ? body.body.trim().slice(0, 4000) : ''
    if (text.length < 2) throw new ApiError(422, 'validation_failed', 'Write the note before saving it.')
    const conversation = await getConversation(db, id)
    if (!conversation) throw new ApiError(404, 'not_found', 'That conversation does not exist.')
    const note = await insertMessage(db, {
      conversationId: id,
      direction: 'note',
      status: 'note',
      fromEmail: '',
      toEmail: '',
      subject: 'Internal note',
      bodyText: text,
      authorAdminId: admin.id,
    })
    await recordAudit(db, {
      action: 'email.note_added',
      actor: { id: admin.id, email: admin.email },
      entityType: 'email_conversation',
      entityId: id,
      metadata: { messageId: note.id },
      request: c.req.raw,
    })
    return jsonOk({ message: toMessage(note) }, { status: 201 })
  })

  routes.post('/conversations/:conversationId/followups', requireWrite, async (c) => {
    const db = requireDb(c.env)
    const admin = c.get('admin')
    const id = c.req.param('conversationId')
    const body = await readJson(c.req)
    const result = await scheduleFollowup(db, admin.id, id, {
      body: typeof body.body === 'string' ? body.body : '',
      subject: typeof body.subject === 'string' ? body.subject : undefined,
      scheduledAt: typeof body.scheduledAt === 'string' ? body.scheduledAt : undefined,
    })
    await recordAudit(db, {
      action: 'email.followup_created',
      actor: { id: admin.id, email: admin.email },
      entityType: 'email_followup',
      entityId: result.followupId,
      metadata: { conversationId: id, messageId: result.messageId },
      request: c.req.raw,
    })
    return jsonOk(result, { status: 201 })
  })

  routes.post('/followups/:followupId/approve', requireWrite, async (c) => {
    const db = requireDb(c.env)
    const admin = c.get('admin')
    const result = await approveFollowup(db, admin.id, c.req.param('followupId'))
    return jsonOk(result)
  })

  routes.post('/followups/:followupId/pause', requireWrite, async (c) => {
    const db = requireDb(c.env)
    const admin = c.get('admin')
    const body = await readJson(c.req)
    await pauseFollowup(db, c.req.param('followupId'), typeof body.note === 'string' ? body.note.slice(0, 500) : 'Paused by an administrator.')
    await recordAudit(db, {
      action: 'email.followup_paused',
      actor: { id: admin.id, email: admin.email },
      entityType: 'email_followup',
      entityId: c.req.param('followupId'),
      request: c.req.raw,
    })
    return jsonOk({ followups: await listFollowups(db, 100) })
  })

  routes.post('/followups/:followupId/cancel', requireWrite, async (c) => {
    const db = requireDb(c.env)
    const admin = c.get('admin')
    const body = await readJson(c.req)
    await cancelFollowup(db, c.req.param('followupId'), typeof body.note === 'string' ? body.note.slice(0, 500) : 'Cancelled by an administrator.')
    await recordAudit(db, {
      action: 'email.followup_cancelled',
      actor: { id: admin.id, email: admin.email },
      entityType: 'email_followup',
      entityId: c.req.param('followupId'),
      request: c.req.raw,
    })
    return jsonOk({ followups: await listFollowups(db, 100) })
  })

  routes.get('/followups', async (c) => jsonOk({ followups: await listFollowups(requireDb(c.env), 100) }))

  // --- Composer -----------------------------------------------------------
  routes.get('/candidates', async (c) => {
    const db = requireDb(c.env)
    const query = (c.req.query('q') ?? '').trim().toLowerCase()
    const rows = await all<{ id: string; business_name: string; category: string | null; permission_status: string }>(
      db,
      `SELECT l.id, l.business_name, l.category, COALESCE(lp.status, 'not_obtained') AS permission_status
         FROM leads l LEFT JOIN lead_permissions lp ON lp.lead_id = l.id
        WHERE l.archived_at IS NULL AND l.business_name <> '' ${query ? 'AND lower(l.business_name) LIKE ?' : ''}
        ORDER BY l.priority DESC, l.updated_at DESC LIMIT 20`,
      ...(query ? [`%${query}%`] : []),
    )
    const candidates = []
    for (const row of rows) {
      const addresses = await leadEmailAddresses(db, row.id)
      if (addresses.length) {
        candidates.push({
          id: row.id,
          businessName: row.business_name,
          category: row.category,
          permissionStatus: row.permission_status,
          addresses,
        })
      }
    }
    return jsonOk({ candidates, query })
  })

  routes.post('/messages', requireWrite, async (c) => {
    const db = requireDb(c.env)
    const admin = c.get('admin')
    const body = await readJson(c.req)
    const message = await createDraft(db, admin.id, {
      leadId: String(body.leadId ?? ''),
      contactEmail: String(body.contactEmail ?? ''),
      subject: String(body.subject ?? ''),
      body: String(body.body ?? ''),
      ccEmail: body.ccEmail ? String(body.ccEmail) : null,
      conversationId: body.conversationId ? String(body.conversationId) : null,
    })
    await recordAudit(db, {
      action: 'email.draft_created',
      actor: { id: admin.id, email: admin.email },
      entityType: 'email_message',
      entityId: message.id,
      metadata: { conversationId: message.conversationId, aiGenerated: message.aiGenerated, manual: !message.aiGenerated },
      request: c.req.raw,
    })
    return jsonOk({ message }, { status: 201 })
  })

  routes.post('/drafts/from-research', requireWrite, async (c) => {
    const db = requireDb(c.env)
    const admin = c.get('admin')
    const body = await readJson(c.req)
    const message = await draftFromResearch(db, admin.id, String(body.leadId ?? ''), String(body.contactEmail ?? ''))
    await recordAudit(db, {
      action: 'email.draft_created',
      actor: { id: admin.id, email: admin.email },
      entityType: 'email_message',
      entityId: message.id,
      metadata: { conversationId: message.conversationId, aiGenerated: true, source: 'approved_research' },
      request: c.req.raw,
    })
    return jsonOk({ message }, { status: 201 })
  })

  routes.put('/messages/:messageId', requireWrite, async (c) => {
    const db = requireDb(c.env)
    const admin = c.get('admin')
    const body = await readJson(c.req)
    const message = await editDraft(db, admin.id, c.req.param('messageId'), {
      subject: body.subject,
      body: body.body,
      ccEmail: body.ccEmail,
    })
    await recordAudit(db, {
      action: 'email.draft_edited',
      actor: { id: admin.id, email: admin.email },
      entityType: 'email_message',
      entityId: message.id,
      metadata: { chars: message.body.length },
      request: c.req.raw,
    })
    return jsonOk({ message })
  })

  routes.post('/messages/:messageId/approve', requireWrite, async (c) => {
    const db = requireDb(c.env)
    const admin = c.get('admin')
    const message = await approveMessage(db, admin.id, c.req.param('messageId'))
    await recordAudit(db, {
      action: 'email.draft_approved',
      actor: { id: admin.id, email: admin.email },
      entityType: 'email_message',
      entityId: message.id,
      metadata: { conversationId: message.conversation_id },
      request: c.req.raw,
    })
    return jsonOk({ message: toMessage(message) })
  })

  routes.post('/messages/:messageId/reject', requireWrite, async (c) => {
    const db = requireDb(c.env)
    const admin = c.get('admin')
    const body = await readJson(c.req)
    const reason = typeof body.reason === 'string' ? body.reason : ''
    const message = await rejectMessage(db, c.req.param('messageId'), reason)
    await recordAudit(db, {
      action: 'email.draft_rejected',
      actor: { id: admin.id, email: admin.email },
      entityType: 'email_message',
      entityId: message.id,
      metadata: { reason: reason.slice(0, 500) },
      request: c.req.raw,
    })
    return jsonOk({ message: toMessage(message) })
  })

  routes.post('/messages/:messageId/send', requireWrite, async (c) => {
    const db = requireDb(c.env)
    const admin = c.get('admin')
    const result = await queueMessageSend(c.env, db, admin.id, c.req.param('messageId'))
    await recordAudit(db, {
      action: 'email.queued',
      actor: { id: admin.id, email: admin.email },
      entityType: 'email_message',
      entityId: result.message.id,
      metadata: { queued: result.queued, checks: result.eligibility.checks.map((check) => `${check.key}:${check.ok}`) },
      request: c.req.raw,
    })
    return jsonOk({ message: toMessage(result.message), queued: result.queued, eligibility: result.eligibility }, { status: 202 })
  })

  routes.post('/messages/:messageId/test-send', requireWrite, async (c) => {
    const db = requireDb(c.env)
    const admin = c.get('admin')
    const result = await queueMessageSend(c.env, db, admin.id, c.req.param('messageId'), { test: true, actorEmail: admin.email })
    await recordAudit(db, {
      action: 'email.test_sent',
      actor: { id: admin.id, email: admin.email },
      entityType: 'email_message',
      entityId: result.message.id,
      metadata: { to: result.message.to_email, status: result.message.status },
      request: c.req.raw,
    })
    return jsonOk({ message: toMessage(result.message), eligibility: result.eligibility })
  })

  /** Retries the failed send job; a duplicate provider acceptance is prevented. */
  routes.post('/messages/:messageId/retry', requireWrite, async (c) => {
    const db = requireDb(c.env)
    const admin = c.get('admin')
    const message = await getMessageRow(db, c.req.param('messageId'))
    if (!message) throw new ApiError(404, 'not_found', 'That message does not exist.')
    if (message.status !== 'failed') throw new ApiError(409, 'not_retryable', 'Only a failed send can be retried.')
    const job = await first<{ id: string }>(db, 'SELECT id FROM jobs WHERE idempotency_key = ?', `email.send:${message.id}`)
    if (job) await retryJob(db, job.id, admin.id)
    await updateMessageFields(db, message.id, { status: 'queued', error: null })
    await recordAudit(db, {
      action: 'email.retry_queued',
      actor: { id: admin.id, email: admin.email },
      entityType: 'email_message',
      entityId: message.id,
      request: c.req.raw,
    })
    return jsonOk({ message: toMessage((await getMessageRow(db, message.id))!) })
  })

  // --- Suppressions -------------------------------------------------------
  routes.get('/suppressions', async (c) => {
    const rows = await listSuppressions(requireDb(c.env), 200)
    return jsonOk({
      suppressions: rows.map((row) => ({
        id: row.id,
        email: row.email,
        reason: row.reason,
        source: row.source,
        note: row.note,
        createdAt: row.created_at,
      })),
    })
  })

  routes.post('/suppressions', requireWrite, async (c) => {
    const db = requireDb(c.env)
    const admin = c.get('admin')
    const body = await readJson(c.req)
    const email = String(body.email ?? '')
    const reason = 'manual'
    const row = await addSuppression(db, email, reason, {
      source: 'admin',
      note: typeof body.note === 'string' ? body.note.slice(0, 500) : null,
      createdBy: admin.id,
    })
    await recordAudit(db, {
      action: 'email.suppression_added',
      actor: { id: admin.id, email: admin.email },
      entityType: 'email_suppression',
      entityId: row.id,
      metadata: { email: row.normalized, reason },
      request: c.req.raw,
    })
    return jsonOk({ id: row.id }, { status: 201 })
  })

  /** Removal is an explicit administrator decision, never automatic. */
  routes.delete('/suppressions/:id', requireWrite, async (c) => {
    const db = requireDb(c.env)
    const admin = c.get('admin')
    const id = c.req.param('id')
    const row = await first<{ normalized: string }>(db, 'SELECT normalized FROM email_suppressions WHERE id = ?', id)
    if (!row) throw new ApiError(404, 'not_found', 'That suppression does not exist.')
    if (!(await removeSuppression(db, id))) throw new ApiError(404, 'not_found', 'That suppression does not exist.')
    await recordAudit(db, {
      action: 'email.suppression_removed',
      actor: { id: admin.id, email: admin.email },
      entityType: 'email_suppression',
      entityId: id,
      metadata: { email: row.normalized, reason: 'explicit_administrator_action' },
      request: c.req.raw,
    })
    return jsonOk({ removed: true })
  })

  // --- Unmatched inbound --------------------------------------------------
  routes.get('/unmatched', async (c) => jsonOk({ unmatched: await listUnmatched(requireDb(c.env), 100) }))

  routes.post('/unmatched/:id/link', requireWrite, async (c) => {
    const db = requireDb(c.env)
    const admin = c.get('admin')
    const body = await readJson(c.req)
    const conversationId = String(body.conversationId ?? '')
    const conversation = await getConversation(db, conversationId)
    if (!conversation) throw new ApiError(404, 'not_found', 'That conversation does not exist.')
    const row = await first<{ id: string; from_email: string; subject: string; body_text: string; provider: string; provider_message_id: string | null }>(
      db,
      'SELECT * FROM email_unmatched WHERE id = ?',
      c.req.param('id'),
    )
    if (!row) throw new ApiError(404, 'not_found', 'That unmatched message does not exist.')
    const message = await insertMessage(db, {
      conversationId,
      direction: 'inbound',
      status: 'received',
      fromEmail: row.from_email,
      toEmail: conversation.contactEmail,
      subject: row.subject || conversation.subject,
      bodyText: row.body_text,
      bodyHtml: emailTextToHtml(row.body_text),
      authorAdminId: null,
      provider: row.provider,
      providerMessageId: row.provider_message_id,
    })
    await touchConversation(db, conversationId, {
      status: 'replied',
      lastInboundAt: nowIso(),
      lastMessageAt: nowIso(),
    })
    await markUnmatched(db, row.id, 'linked', conversationId)
    await recordAudit(db, {
      action: 'email.unmatched_linked',
      actor: { id: admin.id, email: admin.email },
      entityType: 'email_conversation',
      entityId: conversationId,
      metadata: { unmatchedId: row.id, messageId: message.id },
      request: c.req.raw,
    })
    return jsonOk({ message: toMessage(message), conversation: await getConversation(db, conversationId) })
  })

  routes.post('/unmatched/:id/discard', requireWrite, async (c) => {
    const db = requireDb(c.env)
    const admin = c.get('admin')
    await markUnmatched(db, c.req.param('id'), 'discarded', null)
    await recordAudit(db, {
      action: 'email.unmatched_discarded',
      actor: { id: admin.id, email: admin.email },
      entityType: 'email_unmatched',
      entityId: c.req.param('id'),
      request: c.req.raw,
    })
    return jsonOk({ discarded: true })
  })

  routes.all('*', () => {
    throw new ApiError(404, 'not_found', 'Unknown email endpoint.')
  })

  routes.onError((error) => handleApiError(error))

  return routes
}

/** Used by the worker's public unsubscribe page; kept here to avoid a cycle. */
export async function emailReplyAddress(db: D1Database, conversationId: string): Promise<string | null> {
  const row = await first<{ email: string }>(
    db,
    'SELECT ec.email FROM email_conversations c JOIN email_contacts ec ON ec.id = c.contact_id WHERE c.id = ?',
    conversationId,
  )
  return row?.email ?? null
}

