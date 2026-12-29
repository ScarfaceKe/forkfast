// Email business rules. Nothing here trusts the browser: recipient ownership,
// documented permission, suppression, sender-domain state, provider state,
// approval and daily limits are re-checked at send time. Provider acceptance is
// never called delivery; only a delivery webhook moves a message to delivered.
import {
  emailTextToHtml,
  headerSafe,
  plainTextFrom,
  type EmailMessageDto,
  type EmailSettingsDto,
  type EmailUsageDto,
  type ReplyClassification,
  type SendCheck,
  type SendEligibility,
} from '../../shared/email'
import { normaliseEmail } from '../../shared/leads'
import { recordAudit } from '../audit/log'
import { readConfig } from '../config'
import { first, nowIso } from '../db/client'
import type { Env } from '../env'
import { isAiProvidersUnavailable, runAiTask } from '../ai'
import { ApiError } from '../http/errors'
import { enqueueJob } from '../jobs/queue'
import { getLead } from '../leads/repository'
import {
  emailProviderState,
  fetchReceivedEmail,
  normaliseEvent,
  sendViaProvider,
  type NormalisedEvent,
} from './provider'
import {
  addSuppression,
  cancelFollowupsForConversation,
  conversationsForAddress,
  countSentSince,
  createConversation,
  ensureContact,
  findSuppression,
  getConversationRow,
  getFollowupRow,
  getMessageRow,
  insertFollowup,
  insertMessage,
  insertUnmatched,
  leadEmailAddresses,
  listFollowupsForConversation,
  listMessages,
  recordEvent,
  touchConversation,
  updateFollowup,
  updateMessageFields,
  emailUsage,
  type MessageRow,
} from './repository'
import { readEmailSettings } from './settings'

export const EMAIL_BODY_MAX = 20_000
export const OPT_OUT_PATTERNS =
  /(^|\b)(unsubscribe|stop|remove me|do not contact|don't contact|opt out|opt-out|leave me alone)(\b|$)/i

const DAY_MS = 24 * 60 * 60 * 1000
const EAT_OFFSET_MS = 3 * 60 * 60 * 1000

const normalised = (value: string): string | null => normaliseEmail(value)

function requireAddress(value: unknown, label: string): string {
  const email = typeof value === 'string' ? normaliseEmail(value) : null
  if (!email) throw new ApiError(422, 'invalid_email', `${label} must be a valid email address.`)
  return email
}

function bodyProblem(body: string): void {
  if (body.trim().length < 10) {
    throw new ApiError(422, 'validation_failed', 'Write at least a sentence before saving the draft.', {
      fieldErrors: { body: 'At least 10 characters.' },
    })
  }
  if (body.length > EMAIL_BODY_MAX) {
    throw new ApiError(422, 'validation_failed', `Keep the message under ${EMAIL_BODY_MAX.toLocaleString()} characters.`)
  }
}

/** Documented permission, not a public address. */
export async function emailPermission(
  db: D1Database,
  leadId: string,
): Promise<{ ok: boolean; status: string; channels: string[]; detail: string }> {
  const row = await first<{ status: string; channels: string; withdrawn_at: string | null }>(
    db,
    'SELECT status, channels, withdrawn_at FROM lead_permissions WHERE lead_id = ?',
    leadId,
  )
  if (!row) return { ok: false, status: 'not_obtained', channels: [], detail: 'No communication permission is recorded for this business.' }
  let channels: string[] = []
  try {
    channels = JSON.parse(row.channels) as string[]
  } catch {
    channels = []
  }
  if (row.withdrawn_at) {
    return { ok: false, status: row.status, channels, detail: 'Communication permission was withdrawn.' }
  }
  if (row.status === 'do_not_contact') {
    return { ok: false, status: row.status, channels, detail: 'The business is marked do-not-contact.' }
  }
  if (row.status !== 'email' && row.status !== 'multiple') {
    return { ok: false, status: row.status, channels, detail: 'Email contact permission is not recorded.' }
  }
  if (!channels.includes('email')) {
    return { ok: false, status: row.status, channels, detail: 'Permission does not include email.' }
  }
  return { ok: true, status: row.status, channels, detail: 'Email contact permission is recorded.' }
}

async function recipientBelongsToLead(db: D1Database, leadId: string, email: string): Promise<boolean> {
  const addresses = await leadEmailAddresses(db, leadId)
  return addresses.includes(email)
}

/** Creates or returns a conversation for a lead + contact pair. */
export async function ensureConversation(
  db: D1Database,
  input: { leadId: string; contactEmail: string; subject: string; adminId: string },
) {
  const contact = await ensureContact(db, input.leadId, input.contactEmail)
  const existing = await first<{ id: string }>(
    db,
    'SELECT id FROM email_conversations WHERE lead_id = ? AND contact_id = ? ORDER BY updated_at DESC LIMIT 1',
    input.leadId,
    contact.id,
  )
  if (existing) {
    await touchConversation(db, existing.id, { subject: input.subject || undefined })
    const row = await getConversationRow(db, existing.id)
    if (!row) throw new ApiError(500, 'conversation_missing', 'The conversation could not be read.')
    return { conversation: row, contact }
  }
  const conversation = await createConversation(db, {
    leadId: input.leadId,
    contactId: contact.id,
    subject: input.subject,
    assignedAdminId: input.adminId,
  })
  const row = await getConversationRow(db, conversation.id)
  if (!row) throw new ApiError(500, 'conversation_missing', 'The conversation could not be read.')
  return { conversation: row, contact }
}

export interface DraftInput {
  leadId: string
  contactEmail: string
  subject: string
  body: string
  ccEmail?: string | null
  aiGenerated?: boolean
  conversationId?: string | null
}

/** A manually written draft needs no AI provider and no research report. */
export async function createDraft(db: D1Database, adminId: string, input: DraftInput): Promise<EmailMessageDto> {
  const lead = await getLead(db, input.leadId)
  if (!lead) throw new ApiError(404, 'not_found', 'That lead does not exist.')
  if (lead.archivedAt) throw new ApiError(409, 'lead_archived', 'Restore the lead before emailing it.')

  const to = requireAddress(input.contactEmail, 'Recipient')
  if (!(await recipientBelongsToLead(db, lead.id, to))) {
    throw new ApiError(
      422,
      'recipient_not_linked',
      'That address is not recorded for this business. Add it to the lead before sending, so mail cannot go to the wrong company.',
    )
  }
  const subject = headerSafe(typeof input.subject === 'string' ? input.subject : '')
  if (subject.length < 3) throw new ApiError(422, 'validation_failed', 'Add a subject line.', { fieldErrors: { subject: 'At least 3 characters.' } })
  const settings = await readEmailSettings(db)
  const plainBody = plainTextFrom(typeof input.body === 'string' ? input.body : '')
  bodyProblem(plainBody)
  const signature = settings.signature.trim()
  // The configured signature is part of the draft the administrator reviews,
  // so it cannot differ from what was approved at send time.
  const body = signature && !plainBody.includes(signature) ? `${plainBody}\n\n${signature}` : plainBody
  const cc = input.ccEmail ? requireAddress(input.ccEmail, 'CC') : null

  let conversationId = input.conversationId ?? null
  if (conversationId) {
    const existing = await getConversationRow(db, conversationId)
    if (!existing || existing.lead_id !== lead.id) {
      throw new ApiError(404, 'not_found', 'That conversation does not belong to this lead.')
    }
  } else {
    const created = await ensureConversation(db, { leadId: lead.id, contactEmail: to, subject, adminId })
    conversationId = created.conversation.id
  }

  const message = await insertMessage(db, {
    conversationId,
    direction: 'outbound',
    status: 'draft',
    fromEmail: settings.fromEmail,
    toEmail: to,
    ccEmail: cc,
    subject,
    bodyText: body,
    bodyHtml: emailTextToHtml(body),
    aiGenerated: Boolean(input.aiGenerated),
    authorAdminId: adminId,
  })
  await touchConversation(db, conversationId, { lastMessageAt: nowIso() })
  return toDto(message)
}

const toDto = (row: MessageRow): EmailMessageDto => {
  // Kept local to avoid leaking the row shape to callers.
  return {
    id: row.id,
    conversationId: row.conversation_id,
    direction: row.direction,
    status: row.status,
    fromEmail: row.from_email,
    toEmail: row.to_email,
    ccEmail: row.cc_email,
    subject: row.subject,
    body: row.body_text,
    html: row.body_html,
    aiGenerated: row.ai_generated === 1,
    isTest: row.is_test === 1,
    authorAdminId: row.author_admin_id,
    approvedBy: row.approved_by,
    approvedAt: row.approved_at,
    providerMessageId: row.provider_message_id,
    internetMessageId: row.internet_message_id,
    error: row.error,
    classification: row.classification ?? null,
    classificationConfidence: row.classification_confidence,
    classificationReviewed: row.classification_reviewed === 1,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    sentAt: row.sent_at,
    deliveredAt: row.delivered_at,
  }
}

export async function editDraft(
  db: D1Database,
  adminId: string,
  messageId: string,
  patch: { subject?: unknown; body?: unknown; ccEmail?: unknown },
): Promise<EmailMessageDto> {
  const message = await getMessageRow(db, messageId)
  if (!message) throw new ApiError(404, 'not_found', 'That message does not exist.')
  if (message.direction !== 'outbound') throw new ApiError(409, 'not_editable', 'Only an outgoing message can be edited.')
  if (!['draft', 'pending_approval', 'rejected'].includes(message.status)) {
    throw new ApiError(409, 'not_editable', 'A message can only be edited before it is approved.')
  }
  const subject = patch.subject === undefined ? message.subject : headerSafe(String(patch.subject))
  if (subject.trim().length < 3) throw new ApiError(422, 'validation_failed', 'Add a subject line.')
  const body = patch.body === undefined ? message.body_text : plainTextFrom(String(patch.body))
  bodyProblem(body)
  const cc = patch.ccEmail === undefined ? message.cc_email : patch.ccEmail ? requireAddress(patch.ccEmail, 'CC') : null
  await updateMessageFields(db, messageId, {
    subject,
    bodyText: body,
    bodyHtml: emailTextToHtml(body),
    ccEmail: cc,
    // Editing returns a rejected draft to review, never straight to approved.
    status: message.status === 'rejected' ? 'draft' : message.status,
    approvedBy: null,
    approvedAt: null,
  })
  void adminId
  const updated = await getMessageRow(db, messageId)
  if (!updated) throw new ApiError(404, 'not_found', 'That message does not exist.')
  return toDto(updated)
}

export async function approveMessage(db: D1Database, adminId: string, messageId: string): Promise<MessageRow> {
  const message = await getMessageRow(db, messageId)
  if (!message) throw new ApiError(404, 'not_found', 'That message does not exist.')
  if (message.direction !== 'outbound' || message.is_test === 1) {
    throw new ApiError(409, 'not_approvable', 'Only an outgoing draft can be approved.')
  }
  if (!['draft', 'pending_approval', 'rejected'].includes(message.status)) {
    throw new ApiError(409, 'not_approvable', 'This message has already been approved or sent.')
  }
  await updateMessageFields(db, messageId, { status: 'approved', approvedBy: adminId, approvedAt: nowIso() })
  const updated = await getMessageRow(db, messageId)
  if (!updated) throw new ApiError(404, 'not_found', 'That message does not exist.')
  return updated
}

export async function rejectMessage(db: D1Database, messageId: string, reason: string): Promise<MessageRow> {
  const message = await getMessageRow(db, messageId)
  if (!message) throw new ApiError(404, 'not_found', 'That message does not exist.')
  if (!['draft', 'pending_approval', 'approved'].includes(message.status)) {
    throw new ApiError(409, 'not_rejectable', 'Only a draft or approved, unsent message can be rejected.')
  }
  if (reason.trim().length < 3) throw new ApiError(422, 'reason_required', 'Record why the message is being rejected.')
  await updateMessageFields(db, messageId, { status: 'rejected', approvedBy: null, approvedAt: null, error: reason.slice(0, 500) })
  const updated = await getMessageRow(db, messageId)
  if (!updated) throw new ApiError(404, 'not_found', 'That message does not exist.')
  return updated
}

export interface SendOptions {
  /** A test send only ever goes to the configured internal address. */
  test?: boolean
  actorEmail?: string | null
}

/**
 * Every mandatory condition, checked against the database at send time. The
 * browser can change what it sends, but it cannot change these results.
 */
export async function evaluateSend(
  env: Env,
  db: D1Database,
  message: MessageRow,
  options: SendOptions = {},
): Promise<SendEligibility> {
  const settings = await readEmailSettings(db)
  const checks: SendCheck[] = []
  const add = (key: string, label: string, ok: boolean, detail: string) => checks.push({ key, label, ok, detail })

  const conversation = await getConversationRow(db, message.conversation_id)
  const lead = conversation ? await getLead(db, conversation.lead_id) : null
  add('lead', 'Business exists', Boolean(lead), lead ? `${lead.businessName} is on file.` : 'The linked business no longer exists.')
  if (options.test) {
    add('recipient', 'Recipient is the internal test address', true, 'A test copy goes only to the configured internal address.')
  } else {
    const linked = lead ? await recipientBelongsToLead(db, lead.id, message.to_email) : false
    const linkedName = lead?.businessName ?? ''
    add(
      'recipient',
      'Recipient is linked to the business',
      linked,
      linked ? `${message.to_email} is recorded for ${linkedName}.` : 'The recipient is not a recorded address for this business.',
    )
  }
  if (!options.test) {
    if (lead) {
      const permission = await emailPermission(db, lead.id)
      add('permission', 'Documented email permission', permission.ok, permission.detail)
    } else {
      add('permission', 'Documented email permission', false, 'No lead is linked.')
    }
  }

  const suppressed = await findSuppression(db, message.to_email)
  add(
    'suppression',
    'Recipient not suppressed',
    !suppressed,
    suppressed ? `Suppressed: ${suppressed.reason.replace(/_/g, ' ')}.` : 'No suppression record for this address.',
  )

  const approved = ['approved', 'queued', 'sending', 'accepted', 'delivered'].includes(message.status)
  add(
    'approval',
    'Message approved',
    options.test ? true : approved,
    options.test ? 'A test send to the internal address does not need approval.' : approved ? 'Approved by an administrator.' : 'This message is not approved.',
  )

  if (!options.test) {
    const archived = Boolean(lead?.archivedAt)
    add('lead_archived', 'Business is active', !archived, archived ? 'The business is archived.' : 'Not archived.')
    const conversationOpen = conversation ? !['archived', 'closed'].includes(conversation.status) : false
    add('conversation', 'Conversation is open', conversationOpen, conversationOpen ? 'The conversation is open.' : 'Archive is final until reopened.')
  }

  add(
    'domain',
    'Sender domain verified',
    settings.domainStatus === 'verified',
    settings.domainStatus === 'verified'
      ? settings.provider === 'test'
        ? 'Marked verified in test mode; no DNS lookup was performed.'
        : 'The sender domain is marked verified.'
      : `Sender domain state: ${settings.domainStatus.replace(/_/g, ' ')}.`,
  )
  const provider = emailProviderState(env, settings)
  add(
    'provider',
    'Email provider active',
    provider.configured && (provider.mode === 'live' || provider.mode === 'simulation'),
    provider.note,
  )

  if (!options.test) {
    const limit = settings.dailySendLimit
    const sentToday = await countSentSince(db, `${new Date().toISOString().slice(0, 10)}T00:00:00.000Z`)
    add('daily_limit', 'Daily sending limit', sentToday < limit, `${sentToday} of ${limit} sent today.`)
  }

  const blocked = checks.find((check) => !check.ok)
  return { ok: !blocked, checks, blockedBy: blocked?.key ?? null }
}

/** Queues an approved message. The durable job performs the actual send. */
export async function queueMessageSend(
  env: Env,
  db: D1Database,
  adminId: string,
  messageId: string,
  options: SendOptions = {},
): Promise<{ message: MessageRow; queued: boolean; eligibility: SendEligibility }> {
  const message = await getMessageRow(db, messageId)
  if (!message) throw new ApiError(404, 'not_found', 'That message does not exist.')
  if (message.direction !== 'outbound') throw new ApiError(409, 'not_sendable', 'Only an outgoing message can be sent.')
  if (['accepted', 'delivered', 'queued', 'sending'].includes(message.status)) {
    throw new ApiError(409, 'already_queued', 'This message is already queued or has been sent.')
  }
  if (['bounced', 'complained'].includes(message.status)) {
    throw new ApiError(409, 'address_blocked', 'This address bounced or complained. Use a different address or review the suppression.')
  }
  const eligibility = await evaluateSend(env, db, message, options)
  if (!eligibility.ok) {
    throw new ApiError(409, eligibility.blockedBy === 'permission' ? 'permission_required' : 'send_blocked', 'This message cannot be sent yet.', {
      checks: eligibility.checks,
    })
  }

  if (options.test) {
    const result = await sendTestCopy(env, db, message, options.actorEmail ?? null)
    return { message: result, queued: false, eligibility }
  }

  await updateMessageFields(db, messageId, { status: 'queued', error: null })
  await enqueueJob(db, {
    type: 'email.send',
    payload: { messageId },
    idempotencyKey: `email.send:${messageId}`,
    maxAttempts: 3,
    priority: 40,
    createdBy: adminId,
  })
  const queued = await getMessageRow(db, messageId)
  if (!queued) throw new ApiError(404, 'not_found', 'That message does not exist.')
  return { message: queued, queued: true, eligibility }
}

/**
 * Performs the provider call for a queued message. Safe under job retries: a
 * message the provider already accepted is never sent a second time.
 */
export async function deliverMessage(
  env: Env,
  db: D1Database,
  messageId: string,
  options: SendOptions = {},
): Promise<MessageRow> {
  const message = await getMessageRow(db, messageId)
  if (!message) throw new ApiError(404, 'not_found', 'That message does not exist.')
  if (['accepted', 'delivered'].includes(message.status)) return message
  if (!['queued', 'approved', 'sending'].includes(message.status)) {
    throw new ApiError(409, 'not_sendable', `A message with status ${message.status} cannot be sent.`)
  }

  const eligibility = await evaluateSend(env, db, message, options)
  if (!eligibility.ok) {
    await updateMessageFields(db, messageId, {
      status: 'failed',
      error: `Blocked: ${eligibility.blockedBy}`,
    })
    throw new ApiError(409, 'send_blocked', 'This message is no longer allowed to send.', { checks: eligibility.checks })
  }

  const settings = await readEmailSettings(db)
  const provider = emailProviderState(env, settings)
  const config = readConfig(env)
  await updateMessageFields(db, messageId, { status: 'sending' })

  // A compliance footer is appended at send time so it cannot be edited away.
  const unsubscribe = unsubscribeUrl(env, message.to_email)
  const footer = unsubscribe
    ? `\n\n---\nYou are receiving this email because we believe it may be relevant to your business. To stop receiving emails, reply STOP or unsubscribe: ${unsubscribe}`
    : '\n\n---\nTo stop receiving these emails, reply STOP.'
  const text = message.body_text.includes('unsubscribe') || message.body_text.includes('reply STOP') ? message.body_text : `${message.body_text}${footer}`
  const html = emailTextToHtml(text)
  const messageIdHeader = `<${message.id}.${crypto.randomUUID().slice(0, 8)}@${settings.sendingDomain || config.origin?.replace(/^https?:\/\//, '') || 'forkfast.local'}>`

  try {
    const result = await sendViaProvider(env, settings, {
      fromName: settings.fromName,
      fromEmail: settings.fromEmail,
      replyTo: settings.replyTo || null,
      to: message.to_email,
      cc: message.cc_email,
      subject: message.subject,
      text,
      html,
      inReplyTo: message.in_reply_to,
      references: message.references_header,
    })
    await updateMessageFields(db, messageId, {
      status: 'accepted',
      provider: provider.provider,
      providerMessageId: result.providerMessageId,
      internetMessageId: messageIdHeader,
      sentBy: options.actorEmail ?? null,
      sentAt: nowIso(),
      error: null,
    })
    await touchConversation(db, message.conversation_id, { lastMessageAt: nowIso() })
    await recordAudit(db, {
      action: options.test ? 'email.test_sent' : 'email.accepted',
      actor: { email: options.actorEmail ?? null },
      entityType: 'email_message',
      entityId: messageId,
      metadata: {
        conversationId: message.conversation_id,
        provider: provider.provider,
        providerMessageId: result.providerMessageId,
        test: Boolean(options.test),
        mode: provider.mode,
      },
    })
    const updated = await getMessageRow(db, messageId)
    if (!updated) throw new ApiError(404, 'not_found', 'That message does not exist.')
    return updated
  } catch (error) {
    await updateMessageFields(db, messageId, {
      status: 'failed',
      error: error instanceof Error ? error.message.slice(0, 500) : 'The provider rejected the message.',
    })
    throw error
  }
}

/**
 * Sends a copy of an outbound message to the configured internal address. The
 * real draft and its recipient are untouched; the copy is marked as a test and
 * no permission check is implied for the business.
 */
export async function sendTestCopy(
  env: Env,
  db: D1Database,
  original: MessageRow,
  actorEmail: string | null,
): Promise<MessageRow> {
  const recipient = (env.EMAIL_TEST_RECIPIENT ?? '').trim().toLowerCase()
  if (!recipient) {
    throw new ApiError(409, 'test_recipient_missing', 'EMAIL_TEST_RECIPIENT is not configured, so test sends are disabled.')
  }
  const settings = await readEmailSettings(db)
  const provider = emailProviderState(env, settings)
  if (!provider.configured || settings.domainStatus !== 'verified') {
    throw new ApiError(409, 'send_blocked', 'Configure and verify the sender before sending a test.')
  }
  const copy = await insertMessage(db, {
    conversationId: original.conversation_id,
    direction: 'outbound',
    status: 'queued',
    fromEmail: original.from_email || settings.fromEmail,
    toEmail: recipient,
    subject: `[TEST] ${original.subject}`,
    bodyText: original.body_text,
    bodyHtml: original.body_html,
    aiGenerated: original.ai_generated === 1,
    isTest: true,
    authorAdminId: original.author_admin_id,
  })
  const delivered = await deliverMessage(env, db, copy.id, { test: true, actorEmail })
  return delivered
}

// --- Inbound mail and provider events ------------------------------------

const REFERENCE_SPLIT = /[\s,]+/

/** Deterministic, rule-based classification. No AI provider is required. */
export function classifyReply(text: string): { classification: ReplyClassification; confidence: number } {
  const value = text.toLowerCase()
  if (OPT_OUT_PATTERNS.test(value)) return { classification: 'opt_out', confidence: 0.95 }
  if (/\b(not interested|no thanks|no thank you|not for us)\b/.test(value)) return { classification: 'not_interested', confidence: 0.85 }
  if (/\b(later|not now|next (month|quarter|year)|busy right now|follow up)\b/.test(value)) return { classification: 'not_now', confidence: 0.6 }
  if (/\b(wrong (person|contact|number)|not the owner|no longer (work|here))\b/.test(value)) return { classification: 'wrong_contact', confidence: 0.8 }
  if (/\b(price|pricing|cost|how much|quote|quotation|package)\b/.test(value)) return { classification: 'pricing', confidence: 0.85 }
  if (/\b(demo|demonstration|see it|show me|sample site|preview)\b/.test(value)) return { classification: 'wants_demo', confidence: 0.85 }
  if (/\b(meet|meeting|visit|call|appointment|discuss)\b/.test(value)) return { classification: 'meeting', confidence: 0.7 }
  if (/\b(interested|sounds good|tell me more|how does it work|more information|information)\b/.test(value)) {
    return { classification: /\bmore information|tell me more\b/.test(value) ? 'more_info' : 'interested', confidence: 0.75 }
  }
  return { classification: 'unclear', confidence: 0.3 }
}

async function matchConversation(db: D1Database, inbound: NormalisedEvent) {
  const message = inbound.message
  const references = [message?.inReplyTo, ...(message?.references ?? '').split(REFERENCE_SPLIT)]
    .filter((value): value is string => Boolean(value && value.trim()))
    .map((value) => value.replace(/^<|>$/g, '').trim())
  for (const reference of references) {
    const found = await first<{ conversation_id: string }>(
      db,
      'SELECT conversation_id FROM email_messages WHERE internet_message_id = ? LIMIT 1',
      `<${reference}>`,
    )
    if (found) return { conversationId: found.conversation_id, reason: 'thread_headers' as const }
    const loose = await first<{ conversation_id: string }>(
      db,
      'SELECT conversation_id FROM email_messages WHERE internet_message_id = ? LIMIT 1',
      reference,
    )
    if (loose) return { conversationId: loose.conversation_id, reason: 'thread_headers' as const }
  }

  const from = message ? normalised(message.from) : null
  if (!from) return { conversationId: null, reason: 'missing_sender' as const }
  const conversations = await conversationsForAddress(db, from)
  if (conversations.length === 1) return { conversationId: conversations[0].id, reason: 'single_contact' as const }
  if (conversations.length > 1) return { conversationId: null, reason: 'ambiguous_contact' as const }
  return { conversationId: null, reason: 'unknown_sender' as const }
}

/**
 * Applies one normalised provider event. Duplicate delivery is rejected by the
 * event id unique index before anything else happens.
 */
/** Injectable so tests can stand in for Resend's receiving API. */
export type ReceivedEmailFetcher = (receivedEmailId: string) => Promise<NonNullable<NormalisedEvent['message']>>

export async function processEmailEvent(
  env: Env,
  db: D1Database,
  provider: string,
  body: Record<string, unknown>,
  fetchReceived: ReceivedEmailFetcher = (id) => fetchReceivedEmail(env, id),
): Promise<{ processed: boolean; duplicate: boolean; type: string; action: string }> {
  const event = normaliseEvent(body)
  if (!event) throw new ApiError(422, 'unknown_event', 'That provider event is not recognised.')
  // Resend's email.received webhook is metadata only: no body, no thread headers.
  // Fetch the real message before recording the event, so a failed fetch returns
  // a retryable error and Resend delivers the event again instead of the reply
  // being lost. Simulation events already carry their body and skip this step.
  if (event.type === 'inbound' && provider === 'resend' && !event.message?.fetched) {
    if (!event.receivedEmailId) {
      throw new ApiError(422, 'invalid_inbound', 'The inbound event has no received-email id to fetch.')
    }
    event.message = await fetchReceived(event.receivedEmailId)
  }
  return applyEvent(env, db, provider, event, body)
}

export async function applyEvent(
  env: Env,
  db: D1Database,
  provider: string,
  event: NormalisedEvent,
  raw: Record<string, unknown>,
): Promise<{ processed: boolean; duplicate: boolean; type: string; action: string }> {
  void env
  let message: MessageRow | null = null
  if (event.providerMessageId) {
    message = await first<MessageRow>(
      db,
      'SELECT * FROM email_messages WHERE provider = ? AND provider_message_id = ? LIMIT 1',
      provider,
      event.providerMessageId,
    )
  }
  const stored = await recordEvent(db, {
    provider,
    eventId: event.eventId,
    type: event.type,
    occurredAt: event.occurredAt,
    messageId: message?.id ?? null,
    conversationId: message?.conversation_id ?? null,
    payload: raw,
  })
  if (!stored) return { processed: false, duplicate: true, type: event.type, action: 'duplicate' }

  if (event.type === 'inbound') return recordInbound(env, db, provider, event)
  if (event.type === 'unsubscribe') {
    if (event.message?.from) {
      await addSuppression(db, event.message.from, 'unsubscribe', { source: `${provider}:webhook`, note: 'Provider unsubscribe event.' })
    }
    return { processed: true, duplicate: false, type: event.type, action: 'suppressed' }
  }
  if (!message) return { processed: true, duplicate: false, type: event.type, action: 'no_matching_message' }

  switch (event.type) {
    case 'delivered':
      await updateMessageFields(db, message.id, { status: 'delivered', deliveredAt: event.occurredAt })
      return { processed: true, duplicate: false, type: event.type, action: 'marked_delivered' }
    case 'accepted':
    case 'sent':
      if (['queued', 'sending', 'approved'].includes(message.status)) {
        await updateMessageFields(db, message.id, { status: 'accepted' })
      }
      return { processed: true, duplicate: false, type: event.type, action: 'marked_accepted' }
    case 'deferred':
    case 'soft_bounce':
      return { processed: true, duplicate: false, type: event.type, action: 'recorded_transient' }
    case 'hard_bounce':
      await updateMessageFields(db, message.id, { status: 'bounced', error: 'Hard bounce reported by the provider.' })
      await addSuppression(db, message.to_email, 'hard_bounce', { source: `${provider}:webhook`, note: 'Hard bounce.' })
      await cancelFollowupsForConversation(db, message.conversation_id, 'Cancelled because the address hard-bounced.')
      await recordAudit(db, {
        action: 'email.hard_bounce',
        entityType: 'email_message',
        entityId: message.id,
        metadata: { provider, eventId: event.eventId },
      })
      return { processed: true, duplicate: false, type: event.type, action: 'suppressed_and_cancelled' }
    case 'complaint':
      await updateMessageFields(db, message.id, { status: 'complained', error: 'Spam complaint reported by the provider.' })
      await addSuppression(db, message.to_email, 'complaint', { source: `${provider}:webhook`, note: 'Spam complaint.' })
      await cancelFollowupsForConversation(db, message.conversation_id, 'Cancelled because the recipient complained.')
      await recordAudit(db, {
        action: 'email.complaint',
        entityType: 'email_message',
        entityId: message.id,
        metadata: { provider, eventId: event.eventId },
      })
      return { processed: true, duplicate: false, type: event.type, action: 'suppressed_and_cancelled' }
    case 'rejected':
    case 'failed':
      await updateMessageFields(db, message.id, { status: 'failed', error: 'Rejected by the provider.' })
      return { processed: true, duplicate: false, type: event.type, action: 'marked_failed' }
    default:
      return { processed: true, duplicate: false, type: event.type, action: 'recorded' }
  }
}

async function recordInbound(
  env: Env,
  db: D1Database,
  provider: string,
  event: NormalisedEvent,
): Promise<{ processed: boolean; duplicate: boolean; type: string; action: string }> {
  const inbound = event.message
  if (!inbound) throw new ApiError(422, 'invalid_inbound', 'The inbound event has no message.')
  const from = normalised(inbound.from)
  if (!from) throw new ApiError(422, 'invalid_inbound', 'The inbound message has no valid sender.')

  if (event.providerMessageId) {
    const existing = await first<{ id: string }>(
      db,
      'SELECT id FROM email_messages WHERE provider = ? AND provider_message_id = ? LIMIT 1',
      provider,
      event.providerMessageId,
    )
    if (existing) return { processed: false, duplicate: true, type: 'inbound', action: 'duplicate_message' }
  }

  const match = await matchConversation(db, event)
  if (!match.conversationId) {
    await insertUnmatched(db, {
      provider,
      providerMessageId: event.providerMessageId,
      fromEmail: from,
      toEmail: normalised(inbound.to) ?? inbound.to,
      subject: inbound.subject,
      body: inbound.text,
      reason: match.reason,
    })
    await recordAudit(db, {
      action: 'email.inbound_unmatched',
      entityType: 'email_unmatched',
      metadata: { provider, eventId: event.eventId, reason: match.reason },
    })
    return { processed: true, duplicate: false, type: 'inbound', action: 'queued_unmatched' }
  }

  const conversation = await getConversationRow(db, match.conversationId)
  if (!conversation) {
    await insertUnmatched(db, {
      provider,
      providerMessageId: event.providerMessageId,
      fromEmail: from,
      toEmail: normalised(inbound.to) ?? inbound.to,
      subject: inbound.subject,
      body: inbound.text,
      reason: 'conversation_missing',
    })
    return { processed: true, duplicate: false, type: 'inbound', action: 'queued_unmatched' }
  }

  // The contact must still belong to the conversation's lead.
  const ours = (await leadEmailAddresses(db, conversation.lead_id)).includes(from)
  if (!ours) {
    await insertUnmatched(db, {
      provider,
      providerMessageId: event.providerMessageId,
      fromEmail: from,
      toEmail: normalised(inbound.to) ?? inbound.to,
      subject: inbound.subject,
      body: inbound.text,
      reason: 'sender_not_linked_to_lead',
    })
    return { processed: true, duplicate: false, type: 'inbound', action: 'queued_unmatched' }
  }

  const classifier = classifyReply(inbound.text)
  const received = await insertMessage(db, {
    conversationId: conversation.id,
    direction: 'inbound',
    status: 'received',
    fromEmail: from,
    toEmail: normalised(inbound.to) ?? '',
    subject: headerSafe(inbound.subject || conversation.subject),
    bodyText: inbound.text,
    // Only text derived from the email is stored. Raw provider HTML is never
    // kept or rendered; the plain text already carries the readable body.
    bodyHtml: emailTextToHtml(inbound.text),
    authorAdminId: null,
    provider,
    providerMessageId: event.providerMessageId,
    internetMessageId: inbound.internetMessageId,
    inReplyTo: inbound.inReplyTo,
    referencesHeader: inbound.references,
  })
  await updateMessageFields(db, received.id, {
    classification: classifier.classification,
    classificationConfidence: classifier.confidence,
    classificationReviewed: 0,
  })
  await touchConversation(db, conversation.id, {
    status: 'replied',
    unread: 1,
    lastMessageAt: nowIso(),
    lastInboundAt: nowIso(),
  })
  await cancelFollowupsForConversation(db, conversation.id, 'Cancelled because the business replied.')

  if (OPT_OUT_PATTERNS.test(inbound.text) || classifier.classification === 'opt_out') {
    await addSuppression(db, from, 'unsubscribe', {
      source: `${provider}:inbound`,
      note: 'Opt-out words received in an email reply.',
    })
    await cancelFollowupsForConversation(db, conversation.id, 'Cancelled because the recipient opted out.')
    await recordAudit(db, {
      action: 'email.opted_out',
      entityType: 'lead',
      entityId: conversation.lead_id,
      metadata: { provider, conversationId: conversation.id, messageId: received.id },
    })
  }

  // Optional AI-assisted reply candidate generation with deterministic fallback.
  // Candidates are stored as a draft for administrator review; nothing is sent.
  try {
    const lead = await getLead(db, conversation.lead_id)
    const verifiedFacts: string[] = []
    const verifiedProducts: { name: string; price?: string }[] = []
    if (lead?.businessName) verifiedFacts.push(`Business name: ${lead.businessName}`)
    if (lead?.category) verifiedFacts.push(`Category: ${lead.category}`)
    if (lead?.location) verifiedFacts.push(`Location: ${lead.location}`)
    if (lead?.websiteUrl) verifiedFacts.push(`Website: ${lead.websiteUrl}`)
    if (lead?.offeringLabels?.length) {
      verifiedFacts.push(`Products/services: ${lead.offeringLabels.join(', ')}`)
      for (const name of lead.offeringLabels) verifiedProducts.push({ name })
    }
    const approvedReport = await first<{ sections: string }>(db, "SELECT sections FROM research_reports WHERE lead_id = ? AND status = 'approved' ORDER BY version DESC LIMIT 1", conversation.lead_id)
    if (approvedReport?.sections) {
      try {
        const sections = JSON.parse(approvedReport.sections) as { businessOverview?: { name?: string; location?: string; products?: string[] } }
        const overview = sections.businessOverview ?? {}
        if (overview.name) verifiedFacts.push(`Verified business name: ${overview.name}`)
        if (overview.location) verifiedFacts.push(`Verified location: ${overview.location}`)
        for (const product of overview.products ?? []) {
          if (product && !verifiedProducts.some((entry) => entry.name === product)) verifiedProducts.push({ name: product })
          if (product) verifiedFacts.push(`Product: ${product}`)
        }
      } catch {
        // Ignore malformed report.
      }
    }
    const reply = await generateEmailReplyCandidatesWithAi(env, db, {
      inboundText: inbound.text,
      businessName: lead?.businessName ?? 'your business',
      classification: classifier.classification,
      subject: inbound.subject,
      businessFacts: verifiedFacts,
      products: verifiedProducts,
    })
    const selected = reply.candidates[reply.selectedIndex] ?? reply.candidates[0]
    if (selected) {
      const settings = await readEmailSettings(db)
      const draftSubject = inbound.subject ? (inbound.subject.startsWith('Re:') ? inbound.subject : `Re: ${inbound.subject}`) : conversation.subject
      await insertMessage(db, {
        conversationId: conversation.id,
        direction: 'outbound',
        status: 'draft',
        fromEmail: settings.fromEmail,
        toEmail: from,
        subject: headerSafe(draftSubject),
        bodyText: selected,
        bodyHtml: emailTextToHtml(selected),
        aiGenerated: true,
        authorAdminId: null,
      })
    }
  } catch {
    // Inbound handling must not fail because AI generation failed.
  }

  await recordAudit(db, {
    action: 'email.inbound_received',
    entityType: 'email_conversation',
    entityId: conversation.id,
    metadata: {
      provider,
      messageId: received.id,
      matchedBy: match.reason,
      classification: classifier.classification,
      confidence: classifier.confidence,
    },
  })
  return { processed: true, duplicate: false, type: 'inbound', action: 'stored_and_cancelled_followups' }
}

// --- Follow-ups -----------------------------------------------------------

/** East Africa Time weekday/working-window check (UTC+3, Mon-Fri, 08:00-18:00). */
function isBusinessTime(date: Date): boolean {
  const eat = new Date(date.getTime() + EAT_OFFSET_MS)
  const day = eat.getUTCDay()
  const hour = eat.getUTCHours()
  return day >= 1 && day <= 5 && hour >= 8 && hour < 18
}

/** Moves a time forward to the next weekday 08:00 EAT when it falls outside. */
export function nextBusinessTime(date: Date): Date {
  let candidate = new Date(date.getTime())
  for (let guard = 0; guard < 14 * 24 * 4 && !isBusinessTime(candidate); guard += 1) {
    candidate = new Date(candidate.getTime() + 30 * 60 * 1000)
  }
  return candidate
}

export function defaultFollowupTime(settings: EmailSettingsDto, sequence: 1 | 2 | 3, from = new Date()): string {
  const days = sequence === 1 ? settings.followupFirstDays : settings.followupSecondDays
  const interval = Math.max(settings.minFollowupHours, 24) * 60 * 60 * 1000
  const target = new Date(Math.max(from.getTime() + days * DAY_MS, from.getTime() + interval))
  return nextBusinessTime(target).toISOString()
}

export async function scheduleFollowup(
  db: D1Database,
  adminId: string,
  conversationId: string,
  input: { body: string; subject?: string; scheduledAt?: string },
): Promise<{ followupId: string; messageId: string }> {
  const conversation = await getConversationRow(db, conversationId)
  if (!conversation) throw new ApiError(404, 'not_found', 'That conversation does not exist.')
  const settings = await readEmailSettings(db)
  if (!settings.followupEnabled) throw new ApiError(409, 'followups_disabled', 'Follow-ups are disabled in the email settings.')
  const body = plainTextFrom(input.body ?? '')
  bodyProblem(body)
  const existing = await listFollowupsForConversation(db, conversationId)
  if (existing.filter((entry) => !['cancelled', 'failed'].includes(entry.status)).length >= settings.maxAttempts) {
    throw new ApiError(409, 'followup_limit', `This conversation already has ${settings.maxAttempts} follow-up attempts.`)
  }
  const sequence = Math.min(3, existing.length + 1)
  const contact = conversation.contact_id
    ? await first<{ email: string }>(db, 'SELECT email FROM email_contacts WHERE id = ?', conversation.contact_id)
    : null
  if (!contact) throw new ApiError(409, 'no_contact', 'Add a contact address before scheduling a follow-up.')
  const subject = headerSafe(input.subject || (conversation.subject.startsWith('Re:') ? conversation.subject : `Re: ${conversation.subject}`))
  const message = await insertMessage(db, {
    conversationId,
    direction: 'outbound',
    status: 'draft',
    fromEmail: settings.fromEmail,
    toEmail: contact.email,
    subject,
    bodyText: body,
    bodyHtml: emailTextToHtml(body),
    aiGenerated: false,
    authorAdminId: adminId,
  })
  const scheduledAt = input.scheduledAt ? nextBusinessTime(new Date(input.scheduledAt)).toISOString() : defaultFollowupTime(settings, sequence as 1 | 2 | 3)
  const followup = await insertFollowup(db, {
    conversationId,
    leadId: conversation.lead_id,
    sequence,
    scheduledAt,
    messageId: message.id,
    createdBy: adminId,
    note: 'Requires administrator approval before it is scheduled.',
  })
  return { followupId: followup.id, messageId: message.id }
}

/** Approving a follow-up approves its draft and queues the durable job. */
export async function approveFollowup(
  db: D1Database,
  adminId: string,
  followupId: string,
): Promise<{ followupId: string; scheduledAt: string }> {
  const followup = await getFollowupRow(db, followupId)
  if (!followup) throw new ApiError(404, 'not_found', 'That follow-up does not exist.')
  if (followup.status !== 'awaiting_approval') throw new ApiError(409, 'not_approvable', 'Only a follow-up awaiting approval can be approved.')
  if (!followup.message_id) throw new ApiError(409, 'no_message', 'This follow-up has no draft to send.')
  const message = await getMessageRow(db, followup.message_id)
  if (!message) throw new ApiError(404, 'not_found', 'The follow-up draft is missing.')
  const conversation = await getConversationRow(db, followup.conversation_id)
  if (!conversation) throw new ApiError(404, 'not_found', 'The conversation is missing.')
  if (conversation.last_inbound_at) {
    throw new ApiError(409, 'recipient_replied', 'The business replied, so this follow-up was not scheduled. Cancel it instead.')
  }
  const permission = await emailPermission(db, conversation.lead_id)
  if (!permission.ok) {
    throw new ApiError(409, 'permission_required', 'Follow-ups need documented email permission.')
  }
  if (await findSuppression(db, message.to_email)) {
    throw new ApiError(409, 'suppressed', 'This recipient is suppressed, so the follow-up cannot be scheduled.')
  }
  await updateMessageFields(db, message.id, { status: 'approved', approvedBy: adminId, approvedAt: nowIso() })
  await updateFollowup(db, followup.id, { status: 'scheduled', approvedBy: adminId, approvedAt: nowIso(), note: null })
  await enqueueJob(db, {
    type: 'email.followup',
    payload: { followupId: followup.id },
    idempotencyKey: `email.followup:${followup.id}`,
    runAt: followup.scheduled_at,
    maxAttempts: 3,
    priority: 50,
    createdBy: adminId,
  })
  await recordAudit(db, {
    action: 'email.followup_approved',
    actor: { id: adminId },
    entityType: 'email_followup',
    entityId: followup.id,
    metadata: { conversationId: followup.conversation_id, scheduledAt: followup.scheduled_at, sequence: followup.sequence },
  })
  return { followupId: followup.id, scheduledAt: followup.scheduled_at }
}

export async function pauseFollowup(db: D1Database, followupId: string, note: string): Promise<void> {
  await updateFollowup(db, followupId, { status: 'paused', note })
}

export async function cancelFollowup(db: D1Database, followupId: string, note: string): Promise<void> {
  await updateFollowup(db, followupId, { status: 'cancelled', note })
}

/** Runs one due follow-up inside the durable job. */
export async function processFollowup(
  env: Env,
  db: D1Database,
  followupId: string,
): Promise<{ action: string }> {
  const followup = await getFollowupRow(db, followupId)
  if (!followup) return { action: 'missing' }
  if (followup.status !== 'scheduled') return { action: `not_scheduled:${followup.status}` }
  if (new Date(followup.scheduled_at).getTime() > Date.now()) return { action: 'not_due' }
  if (!followup.message_id) {
    await updateFollowup(db, followupId, { status: 'failed', note: 'No draft message was attached.' })
    return { action: 'failed_no_message' }
  }
  const conversation = await getConversationRow(db, followup.conversation_id)
  if (!conversation) {
    await updateFollowup(db, followupId, { status: 'cancelled', note: 'The conversation no longer exists.' })
    return { action: 'cancelled_missing_conversation' }
  }
  if (conversation.last_inbound_at && (!followup.approved_at || conversation.last_inbound_at >= followup.created_at)) {
    await updateFollowup(db, followupId, { status: 'cancelled', note: 'Cancelled because the business replied.' })
    return { action: 'cancelled_replied' }
  }
  const permission = await emailPermission(db, conversation.lead_id)
  if (!permission.ok) {
    await updateFollowup(db, followupId, { status: 'paused', note: permission.detail })
    return { action: 'paused_permission' }
  }
  const message = await getMessageRow(db, followup.message_id)
  if (!message) {
    await updateFollowup(db, followupId, { status: 'failed', note: 'The draft message is missing.' })
    return { action: 'failed_missing_message' }
  }
  if (await findSuppression(db, message.to_email)) {
    await updateFollowup(db, followupId, { status: 'cancelled', note: 'Cancelled because the recipient is suppressed.' })
    return { action: 'cancelled_suppressed' }
  }
  if (!isBusinessTime(new Date())) {
    const next = nextBusinessTime(new Date())
    await updateFollowup(db, followupId, { scheduledAt: next.toISOString(), note: 'Moved to the next East Africa Time working window.' })
    await enqueueJob(db, {
      type: 'email.followup',
      payload: { followupId },
      idempotencyKey: `email.followup:${followupId}:${next.getTime()}`,
      runAt: next.toISOString(),
      maxAttempts: 3,
      priority: 50,
    })
    return { action: 'deferred_to_business_hours' }
  }

  try {
    await deliverMessage(env, db, message.id)
    await updateFollowup(db, followupId, { status: 'sent', note: null })
    return { action: 'sent' }
  } catch (error) {
    // A blocked (4xx) send will not fix itself: fail it visibly. A provider or
    // network failure stays scheduled so the job queue can retry it.
    const permanent = error instanceof ApiError && error.status < 500
    await updateFollowup(db, followupId, {
      status: permanent ? 'failed' : 'scheduled',
      note: error instanceof Error ? error.message.slice(0, 300) : 'Follow-up failed.',
    })
    return { action: permanent ? 'failed' : 'retry_queued' }
  }
}

// --- Research-assisted drafting ------------------------------------------

const CATEGORY_ORDERING: Record<string, string> = {
  burger_restaurant: 'browse the burgers and combos, build a meal, add extras and sides, and send the order for delivery or collection',
  pizza_restaurant: 'browse the pizza varieties, choose toppings and extras, and place an order online',
  shawarma: 'browse shawarma varieties, choose extras, and order a meal without calling the shop',
  bakery: 'browse the ready-made cakes, pastries and bread, and order for collection or delivery',
  cake_shop: 'browse the ready-made cakes and place an order for a specific date',
  cake_studio: 'browse ready-made cakes and send a custom cake enquiry with reference photographs, preferred designs, inscriptions and the required date',
  wedding_cakes: 'share wedding cake references, discuss designs and confirm a date through a structured enquiry',
  cupcakes: 'order cupcakes and boxes online for collection or delivery',
  doughnuts: 'order doughnuts and boxes online',
  pastry: 'browse the pastry counter and order online',
  dessert: 'browse desserts and order online',
  cafe: 'browse the menu and order ahead for collection',
}

/**
 * A short, editable reply suggestion for a classified inbound reply. It is
 * built from the lead's own facts only (name, category, products recorded in
 * the report) and never invents prices, customer numbers or findings. It is
 * returned as a starting point for a human-written draft: nothing is sent
 * automatically and there is no send path here.
 */
export function suggestReply(input: {
  classification: ReplyClassification | null
  businessName: string
  subject?: string | null
}): string {
  const name = input.businessName.trim() || 'your business'
  switch (input.classification) {
    case 'opt_out':
      return `Thank you for letting us know. We have removed you from our email list and will not contact you again.`
    case 'not_interested':
      return `Thank you for your reply. I understand, and I will not follow up further.`
    case 'not_now':
      return `Thank you for your reply. I understand that now is not a good time. I can follow up later if that would help, or leave it here.`
    case 'wrong_contact':
      return `Thank you for letting me know. Could you point me to the person responsible for online orders at ${name}, or should I contact the business through a different address?`
    case 'pricing':
      return `Thank you for asking. I can share the details of how a site would work for ${name} and what it includes, so you can see whether it fits. Would a short summary by email be useful?`
    case 'wants_demo':
      return `Thank you. I can prepare a short demo using ${name}'s own products and photographs we record together, with no obligation.`
    case 'meeting':
      return `Thank you. I am happy to arrange a short call or visit at a time that suits ${name}. Please let me know which times work for you.`
    case 'more_info':
    case 'interested':
      return `Thank you for your interest. A simple site for ${name} would let customers browse your products and place orders for delivery or collection. I can send more detail if that would help.`
    default:
      return `Thank you for your reply. I am happy to answer questions about a simple online ordering website for ${name}.`
  }
}

const EMAIL_REPLY_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['candidates', 'selectedIndex', 'reasoning', 'risk'],
  properties: {
    candidates: { type: 'array', items: { type: 'string' }, minItems: 1, maxItems: 4 },
    selectedIndex: { type: 'integer', minimum: 0, maximum: 3 },
    reasoning: { type: 'string' },
    risk: { type: 'string', enum: ['low', 'high'] },
  },
} as const

export async function generateEmailReplyCandidatesWithAi(
  env: Env,
  db: D1Database,
  input: {
    inboundText: string
    businessName: string
    classification: ReplyClassification | null
    subject?: string | null
    businessFacts?: string[]
    products?: { name: string; price?: string }[]
  },
): Promise<{ candidates: string[]; selectedIndex: number; reasoning: string; risk: 'low' | 'high'; aiUsed: boolean; fallbackUsed: boolean }> {
  const deterministicText = suggestReply({ classification: input.classification, businessName: input.businessName, subject: input.subject })
  const deterministic = { candidates: [deterministicText], selectedIndex: 0, reasoning: 'Deterministic reply suggestion.', risk: 'low' as const }
  try {
    const facts = (input.businessFacts ?? []).slice(0, 20)
    const products = (input.products ?? []).slice(0, 20).map((entry) => `${entry.name}${entry.price ? ` (${entry.price})` : ''}`)
    const result = await runAiTask(env, db, {
      task: 'customer_reply',
      system:
        'You write short email reply candidates for My Restaurant, which sells online-ordering websites to food businesses in Kenya. ' +
        'Use only verified business information, real prices and real product details. ' +
        'Never invent availability, discounts, delivery promises or commercial commitments. ' +
        'Keep replies concise, natural and relevant. Avoid repetitive sales pitches. ' +
        'Write like a real person: short sentences, casual tone, sometimes skip the final full stop, no robotic phrases, no AI disclaimer. ' +
        'Escalate complaints, negotiations, uncertain questions and sensitive situations by setting risk to high. ' +
        'Return JSON only.',
      prompt:
        `Inbound email: ${input.inboundText}\n` +
        `Business: ${input.businessName}\nClassification: ${input.classification ?? 'unclear'}\nSubject: ${input.subject ?? ''}\n` +
        `Verified facts: ${JSON.stringify(facts)}\n` +
        `Verified products/prices: ${JSON.stringify(products)}\n` +
        'Generate 3 or 4 candidate replies. Select the most appropriate for a routine, clearly understood question.',
      jsonSchema: EMAIL_REPLY_SCHEMA as unknown as Record<string, unknown>,
      schemaName: 'forkfast_email_reply',
      maxOutputTokens: 700,
      temperature: 0.4,
    })
    const parsed = (result.json && typeof result.json === 'object' ? result.json : {}) as Record<string, unknown>
    const candidatesRaw = Array.isArray(parsed.candidates) ? parsed.candidates.filter((entry): entry is string => typeof entry === 'string' && entry.trim().length > 0) : []
    const candidates = [...new Set(candidatesRaw.map((entry) => entry.trim()))].slice(0, 4)
    const selectedIndex = typeof parsed.selectedIndex === 'number' ? Math.max(0, Math.min(candidates.length - 1, Math.floor(parsed.selectedIndex))) : 0
    const reasoning = typeof parsed.reasoning === 'string' ? parsed.reasoning.slice(0, 500) : deterministic.reasoning
    const risk = (parsed.risk === 'high' ? 'high' : 'low') as 'low' | 'high'
    if (candidates.length < 1) throw new Error('No AI candidates')
    const text = input.inboundText ?? ''
    let finalRisk = risk
    if (/\b(complain|refund|discount|negotiate|legal|contract|unsubscribe|stop)\b/i.test(text)) finalRisk = 'high'
    return { candidates, selectedIndex, reasoning, risk: finalRisk, aiUsed: true, fallbackUsed: false }
  } catch (error) {
    void isAiProvidersUnavailable(error)
    return { ...deterministic, aiUsed: false, fallbackUsed: true }
  }
}

/** Builds a draft from an approved research report. If the report already has an
 * approved email draft, that text is used. Otherwise a category-specific
 * message is assembled from the verified report sections. No provider call is
 * made, and nothing is sent.
 */
export async function draftFromResearch(
  db: D1Database,
  adminId: string,
  leadId: string,
  contactEmail: string,
): Promise<EmailMessageDto> {
  const lead = await getLead(db, leadId)
  if (!lead) throw new ApiError(404, 'not_found', 'That lead does not exist.')
  const report = await first<{
    id: string
    sections: string
    engine: string
    status: string
  }>(db, "SELECT id, sections, engine, status FROM research_reports WHERE lead_id = ? AND status = 'approved' ORDER BY version DESC LIMIT 1", leadId)
  if (!report) {
    throw new ApiError(
      409,
      'research_required',
      'There is no approved research report for this business. You can still write the email manually; nothing requires AI.',
    )
  }
  const approvedDraft = await first<{ body: string; status: string }>(
    db,
    "SELECT body, status FROM research_drafts WHERE report_id = ? AND channel = 'email' ORDER BY CASE status WHEN 'approved' THEN 0 ELSE 1 END LIMIT 1",
    report.id,
  )
  let sections: Record<string, unknown> = {}
  try {
    sections = JSON.parse(report.sections) as Record<string, unknown>
  } catch {
    sections = {}
  }
  const overview = (sections.businessOverview ?? {}) as { name?: string; location?: string; products?: string[] }
  const businessName = lead.businessName || overview.name || 'your business'
  const ordering = CATEGORY_ORDERING[lead.category ?? ''] ?? 'browse the menu and place an order online'
  const body =
    approvedDraft && approvedDraft.body.trim().length >= 10
      ? approvedDraft.body
      : [
          `Hello ${businessName} team,`,
          '',
          `I am writing about a simple online ordering website for ${businessName}${overview.location ? ` in ${overview.location}` : ''}.`,
          '',
          `The site would let your customers ${ordering}. It works on a phone, shows your own prices and products, and sends each order to one place your team can manage.`,
          '',
          'I am not claiming to have reviewed anything that is not in your public information, and I will not promise sales figures. If this is useful, I can prepare a short demo using your business name and a few of your products.',
          '',
          'Would you be open to a brief conversation this week?',
          '',
          'Kind regards,',
        ].join('\n')

  return createDraft(db, adminId, {
    leadId,
    contactEmail,
    subject: `Online ordering for ${businessName}`,
    body,
    aiGenerated: true,
  })
}

// --- Unsubscribe ----------------------------------------------------------

const base64url = (value: string): string => btoa(value).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
const fromBase64url = (value: string): string => atob(value.replace(/-/g, '+').replace(/_/g, '/'))

async function unsubscribeSignature(env: Env, email: string): Promise<string | null> {
  const secret = (env.EMAIL_UNSUBSCRIBE_SECRET ?? env.EMAIL_WEBHOOK_SECRET ?? '').trim()
  if (!secret) return null
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  const digest = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`unsubscribe:${email}`))
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('')
}

export async function unsubscribeUrl(env: Env, email: string): Promise<string | null> {
  const normalized = normalised(email)
  const origin = readConfig(env).origin
  if (!normalized || !origin) return null
  const signature = await unsubscribeSignature(env, normalized)
  if (!signature) return null
  return `${origin}/api/email/unsubscribe?email=${encodeURIComponent(base64url(normalized))}&token=${signature}`
}

export async function verifyUnsubscribeToken(env: Env, encodedEmail: string, token: string): Promise<string | null> {
  try {
    const email = fromBase64url(encodedEmail)
    if (!normalised(email)) return null
    const expected = await unsubscribeSignature(env, normalised(email)!)
    if (!expected || expected.length !== token.length) return null
    let diff = 0
    for (let i = 0; i < expected.length; i += 1) diff |= expected.charCodeAt(i) ^ token.charCodeAt(i)
    return diff === 0 ? normalised(email) : null
  } catch {
    return null
  }
}

export async function unsubscribe(env: Env, db: D1Database, encodedEmail: string, token: string): Promise<string> {
  const email = await verifyUnsubscribeToken(env, encodedEmail, token)
  if (!email) throw new ApiError(400, 'invalid_token', 'This unsubscribe link is invalid or has expired.')
  await addSuppression(db, email, 'unsubscribe', { source: 'one_click_link', note: 'One-click unsubscribe link.' })
  const conversations = await conversationsForAddress(db, email)
  for (const conversation of conversations) {
    await cancelFollowupsForConversation(db, conversation.id, 'Cancelled because the recipient unsubscribed.')
    await touchConversation(db, conversation.id, { status: 'closed' })
  }
  await recordAudit(db, {
    action: 'email.unsubscribed',
    entityType: 'email_suppression',
    metadata: { email, conversations: conversations.length, source: 'one_click_link' },
  })
  return email
}

export async function emailUsageSummary(db: D1Database): Promise<EmailUsageDto> {
  const settings = await readEmailSettings(db)
  return emailUsage(db, settings)
}

export async function queuedMessageCount(db: D1Database): Promise<number> {
  const rows = await listMessages(db, { statuses: ['queued'], direction: 'outbound', limit: 200 })
  return rows.length
}
