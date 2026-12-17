// Persistence for email contacts, conversations, messages, events,
// suppressions, follow-ups and unmatched inbound mail. Every multi-row write
// is one D1 batch; nothing here calls a provider.
import type {
  EmailContactDto,
  EmailConversationDto,
  EmailEventDto,
  EmailFollowupDto,
  EmailMessageDto,
  EmailSettingsDto,
  EmailUnmatchedDto,
  EmailUsageDto,
  FollowupStatus,
  MessageDirection,
  MessageStatus,
  ReplyClassification,
  SuppressionReason,
} from '../../shared/email'
import { normaliseEmail } from '../../shared/leads'
import { all, first, newId, nowIso, parseJson, run } from '../db/client'

export interface ContactRow {
  id: string
  lead_id: string
  name: string
  email: string
  normalized: string
  is_primary: number
  created_at: string
}

export interface ConversationRow {
  id: string
  lead_id: string
  contact_id: string | null
  subject: string
  status: EmailConversationDto['status']
  assigned_admin_id: string | null
  unread: number
  provider_thread_id: string | null
  last_message_at: string | null
  last_inbound_at: string | null
  created_at: string
  updated_at: string
}

export interface MessageRow {
  id: string
  conversation_id: string
  direction: MessageDirection
  status: MessageStatus
  from_email: string
  to_email: string
  cc_email: string | null
  subject: string
  body_text: string
  body_html: string | null
  ai_generated: number
  is_test: number
  author_admin_id: string | null
  approved_by: string | null
  approved_at: string | null
  sent_by: string | null
  provider: string | null
  provider_message_id: string | null
  internet_message_id: string | null
  in_reply_to: string | null
  references_header: string | null
  classification: ReplyClassification | null
  classification_confidence: number | null
  classification_reviewed: number
  error: string | null
  created_at: string
  updated_at: string
  sent_at: string | null
  delivered_at: string | null
  lead_name?: string | null
  lead_id?: string | null
  contact_email?: string | null
}

export interface FollowupRow {
  id: string
  conversation_id: string
  lead_id: string
  sequence: number
  scheduled_at: string
  status: FollowupStatus
  message_id: string | null
  note: string | null
  created_by: string | null
  approved_by: string | null
  approved_at: string | null
  created_at: string
  updated_at: string
  business_name?: string | null
  subject?: string | null
}

export const toContact = (row: ContactRow): EmailContactDto => ({
  id: row.id,
  name: row.name,
  email: row.email,
  isPrimary: row.is_primary === 1,
})

export const toMessage = (row: MessageRow): EmailMessageDto => ({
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
  classification: (row.classification ?? null),
  classificationConfidence: row.classification_confidence,
  classificationReviewed: row.classification_reviewed === 1,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
  sentAt: row.sent_at,
  deliveredAt: row.delivered_at,
})

const toFollowup = (row: FollowupRow): EmailFollowupDto => ({
  id: row.id,
  conversationId: row.conversation_id,
  leadId: row.lead_id,
  leadName: row.business_name ?? '',
  subject: row.subject ?? null,
  sequence: row.sequence,
  scheduledAt: row.scheduled_at,
  status: row.status,
  messageId: row.message_id,
  note: row.note,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
})

// --- Contacts -------------------------------------------------------------

export async function ensureContact(
  db: D1Database,
  leadId: string,
  email: string,
  name = '',
): Promise<ContactRow> {
  const normalized = normaliseEmail(email)
  if (!normalized) throw new Error('A valid email address is required.')
  const existing = await first<ContactRow>(db, 'SELECT * FROM email_contacts WHERE lead_id = ? AND normalized = ?', leadId, normalized)
  if (existing) return existing
  const id = newId()
  const now = nowIso()
  // A second address for the same business is allowed; the unique index is per
  // lead + address, so two businesses can never share a contact row.
  await run(
    db,
    'INSERT INTO email_contacts (id, lead_id, name, email, normalized, is_primary, created_at) VALUES (?, ?, ?, ?, ?, 0, ?)',
    id,
    leadId,
    name.slice(0, 200),
    normalized,
    normalized,
    now,
  )
  const created = await first<ContactRow>(db, 'SELECT * FROM email_contacts WHERE id = ?', id)
  if (!created) throw new Error('Contact insert did not produce a row.')
  return created
}

export async function listContacts(db: D1Database, leadId: string): Promise<ContactRow[]> {
  return all<ContactRow>(db, 'SELECT * FROM email_contacts WHERE lead_id = ? ORDER BY is_primary DESC, created_at ASC', leadId)
}

/** Addresses stored for a lead, including its recorded email channels. */
export async function leadEmailAddresses(db: D1Database, leadId: string): Promise<string[]> {
  const rows = await all<{ email: string }>(
    db,
    `SELECT normalized AS email FROM email_contacts WHERE lead_id = ?
     UNION
     SELECT normalized FROM lead_contact_channels WHERE lead_id = ? AND kind = 'email'
     UNION
     SELECT lower(email) FROM lead_contacts WHERE lead_id = ? AND email IS NOT NULL AND email <> ''`,
    leadId,
    leadId,
    leadId,
  )
  return [...new Set(rows.map((row) => row.email))].filter((email) => Boolean(normaliseEmail(email)))
}

// --- Conversations --------------------------------------------------------

const CONVERSATION_SELECT = `SELECT c.*, l.business_name, l.category, ec.email AS contact_email, ec.name AS contact_name,
    COALESCE(lp.status, 'not_obtained') AS permission_status,
    EXISTS (SELECT 1 FROM email_suppressions s, email_contacts ec2
             WHERE ec2.id = c.contact_id AND s.normalized = ec2.normalized) AS suppressed
   FROM email_conversations c
   JOIN leads l ON l.id = c.lead_id
   LEFT JOIN email_contacts ec ON ec.id = c.contact_id
   LEFT JOIN lead_permissions lp ON lp.lead_id = c.lead_id`

type ConversationJoined = ConversationRow & {
  business_name: string
  category: string | null
  contact_email: string | null
  contact_name: string | null
  permission_status: string
  suppressed: number
}

const toConversation = (row: ConversationJoined): EmailConversationDto => ({
  id: row.id,
  leadId: row.lead_id,
  leadName: row.business_name,
  category: row.category,
  contactId: row.contact_id,
  contactName: row.contact_name,
  contactEmail: row.contact_email ?? '',
  subject: row.subject,
  status: row.status,
  assignedAdminId: row.assigned_admin_id,
  unread: row.unread > 0,
  permissionStatus: row.permission_status,
  suppressed: row.suppressed === 1,
  lastMessageAt: row.last_message_at,
  lastInboundAt: row.last_inbound_at,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
})

export async function createConversation(
  db: D1Database,
  input: { leadId: string; contactId: string | null; subject: string; assignedAdminId?: string | null },
): Promise<ConversationRow> {
  const id = newId()
  const now = nowIso()
  await run(
    db,
    `INSERT INTO email_conversations (id, lead_id, contact_id, subject, status, assigned_admin_id, unread, created_at, updated_at)
     VALUES (?, ?, ?, ?, 'open', ?, 0, ?, ?)`,
    id,
    input.leadId,
    input.contactId,
    input.subject.slice(0, 300),
    input.assignedAdminId ?? null,
    now,
    now,
  )
  const created = await first<ConversationRow>(db, 'SELECT * FROM email_conversations WHERE id = ?', id)
  if (!created) throw new Error('Conversation insert did not produce a row.')
  return created
}

export async function getConversationRow(db: D1Database, id: string): Promise<ConversationJoined | null> {
  return first<ConversationJoined>(db, `${CONVERSATION_SELECT} WHERE c.id = ?`, id)
}

export async function getConversation(db: D1Database, id: string): Promise<EmailConversationDto | null> {
  const row = await getConversationRow(db, id)
  if (!row) return null
  const [messages, events] = await Promise.all([
    all<MessageRow>(db, 'SELECT * FROM email_messages WHERE conversation_id = ? ORDER BY created_at ASC, rowid ASC', id),
    all<{ id: string; type: string; occurred_at: string; created_at: string; message_id: string | null }>(
      db,
      `SELECT e.id, e.type, e.occurred_at, e.created_at, e.message_id FROM email_events e
        WHERE e.conversation_id = ? OR e.message_id IN (SELECT id FROM email_messages WHERE conversation_id = ?)
        ORDER BY e.created_at DESC LIMIT 100`,
      id,
      id,
    ),
  ])
  return {
    ...toConversation(row),
    messages: messages.map(toMessage),
    events: events.map<EmailEventDto>((event) => ({
      id: event.id,
      type: event.type,
      occurredAt: event.occurred_at,
      createdAt: event.created_at,
      detail: event.message_id ? `Message ${event.message_id.slice(0, 8)}` : 'Conversation event',
    })),
  }
}

export async function listConversations(
  db: D1Database,
  options: { status?: string; limit?: number; inbox?: boolean } = {},
): Promise<EmailConversationDto[]> {
  const limit = Math.max(1, Math.min(options.limit ?? 100, 200))
  const where: string[] = []
  const params: unknown[] = []
  if (options.inbox) {
    where.push("c.status IN ('open', 'replied')")
  } else if (options.status) {
    where.push('c.status = ?')
    params.push(options.status)
  }
  const sql = `${CONVERSATION_SELECT}${where.length ? ` WHERE ${where.join(' AND ')}` : ''}
    ORDER BY COALESCE(c.last_message_at, c.updated_at) DESC LIMIT ?`
  const rows = await all<ConversationJoined>(db, sql, ...params, limit)
  return rows.map(toConversation)
}

export async function conversationsForLead(db: D1Database, leadId: string): Promise<EmailConversationDto[]> {
  const rows = await all<ConversationJoined>(db, `${CONVERSATION_SELECT} WHERE c.lead_id = ? ORDER BY c.updated_at DESC`, leadId)
  return rows.map(toConversation)
}

export async function conversationsForAddress(db: D1Database, normalized: string): Promise<ConversationJoined[]> {
  return all<ConversationJoined>(
    db,
    `${CONVERSATION_SELECT} WHERE c.lead_id IN (SELECT lead_id FROM email_contacts WHERE normalized = ?)
      ORDER BY c.updated_at DESC`,
    normalized,
  )
}

export async function touchConversation(
  db: D1Database,
  conversationId: string,
  patch: Partial<{ status: EmailConversationDto['status']; assignedAdminId: string | null; unread: number; lastMessageAt: string; lastInboundAt: string; subject: string }>,
): Promise<void> {
  const sets: string[] = []
  const params: unknown[] = []
  if (patch.status !== undefined) {
    sets.push('status = ?')
    params.push(patch.status)
  }
  if (patch.assignedAdminId !== undefined) {
    sets.push('assigned_admin_id = ?')
    params.push(patch.assignedAdminId)
  }
  if (patch.unread !== undefined) {
    sets.push('unread = ?')
    params.push(patch.unread)
  }
  if (patch.lastMessageAt !== undefined) {
    sets.push('last_message_at = ?')
    params.push(patch.lastMessageAt)
  }
  if (patch.lastInboundAt !== undefined) {
    sets.push('last_inbound_at = ?')
    params.push(patch.lastInboundAt)
  }
  if (patch.subject !== undefined) {
    sets.push('subject = ?')
    params.push(patch.subject)
  }
  if (!sets.length) return
  sets.push('updated_at = ?')
  params.push(nowIso(), conversationId)
  await run(db, `UPDATE email_conversations SET ${sets.join(', ')} WHERE id = ?`, ...params)
}

// --- Messages -------------------------------------------------------------

export interface NewMessage {
  conversationId: string
  direction: MessageDirection
  status: MessageStatus
  fromEmail: string
  toEmail: string
  ccEmail?: string | null
  subject: string
  bodyText: string
  bodyHtml?: string | null
  aiGenerated?: boolean
  isTest?: boolean
  authorAdminId: string | null
  internetMessageId?: string | null
  inReplyTo?: string | null
  referencesHeader?: string | null
  provider?: string | null
  providerMessageId?: string | null
}

export async function insertMessage(db: D1Database, input: NewMessage): Promise<MessageRow> {
  const id = newId()
  const now = nowIso()
  await run(
    db,
    `INSERT INTO email_messages (id, conversation_id, direction, status, from_email, to_email, cc_email, subject,
       body_text, body_html, ai_generated, is_test, author_admin_id, provider, provider_message_id,
       internet_message_id, in_reply_to, references_header, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    id,
    input.conversationId,
    input.direction,
    input.status,
    input.fromEmail,
    input.toEmail,
    input.ccEmail ?? null,
    input.subject.slice(0, 300),
    input.bodyText,
    input.bodyHtml ?? null,
    input.aiGenerated ? 1 : 0,
    input.isTest ? 1 : 0,
    input.authorAdminId,
    input.provider ?? null,
    input.providerMessageId ?? null,
    input.internetMessageId ?? null,
    input.inReplyTo ?? null,
    input.referencesHeader ?? null,
    now,
    now,
  )
  const created = await first<MessageRow>(db, 'SELECT * FROM email_messages WHERE id = ?', id)
  if (!created) throw new Error('Message insert did not produce a row.')
  return created
}

export async function getMessageRow(db: D1Database, id: string): Promise<MessageRow | null> {
  return first<MessageRow>(db, 'SELECT * FROM email_messages WHERE id = ?', id)
}

export async function messagesForConversation(db: D1Database, conversationId: string): Promise<MessageRow[]> {
  return all<MessageRow>(db, 'SELECT * FROM email_messages WHERE conversation_id = ? ORDER BY created_at ASC, rowid ASC', conversationId)
}

export async function listMessages(
  db: D1Database,
  options: { statuses?: MessageStatus[]; direction?: MessageDirection; limit?: number; test?: boolean } = {},
): Promise<MessageRow[]> {
  const where: string[] = []
  const params: unknown[] = []
  if (options.statuses?.length) {
    where.push(`status IN (${options.statuses.map(() => '?').join(', ')})`)
    params.push(...options.statuses)
  }
  if (options.direction) {
    where.push('direction = ?')
    params.push(options.direction)
  }
  if (options.test === false) where.push('is_test = 0')
  const limit = Math.max(1, Math.min(options.limit ?? 100, 200))
  return all<MessageRow>(
    db,
    `SELECT * FROM email_messages${where.length ? ` WHERE ${where.join(' AND ')}` : ''}
      ORDER BY created_at DESC LIMIT ?`,
    ...params,
    limit,
  )
}

export async function updateMessageFields(
  db: D1Database,
  id: string,
  patch: Partial<{
    status: MessageStatus
    subject: string
    bodyText: string
    bodyHtml: string | null
    ccEmail: string | null
    approvedBy: string | null
    approvedAt: string | null
    sentBy: string | null
    provider: string | null
    providerMessageId: string | null
    internetMessageId: string | null
    error: string | null
    sentAt: string | null
    deliveredAt: string | null
    classification: ReplyClassification | null
    classificationConfidence: number | null
    classificationReviewed: number
  }>,
): Promise<void> {
  const columns: Record<string, string> = {
    status: 'status',
    subject: 'subject',
    bodyText: 'body_text',
    bodyHtml: 'body_html',
    ccEmail: 'cc_email',
    approvedBy: 'approved_by',
    approvedAt: 'approved_at',
    sentBy: 'sent_by',
    provider: 'provider',
    providerMessageId: 'provider_message_id',
    internetMessageId: 'internet_message_id',
    error: 'error',
    sentAt: 'sent_at',
    deliveredAt: 'delivered_at',
    classification: 'classification',
    classificationConfidence: 'classification_confidence',
    classificationReviewed: 'classification_reviewed',
  }
  const sets: string[] = []
  const params: unknown[] = []
  for (const [key, column] of Object.entries(columns)) {
    if (key in patch) {
      sets.push(`${column} = ?`)
      params.push((patch as Record<string, unknown>)[key])
    }
  }
  if (!sets.length) return
  sets.push('updated_at = ?')
  params.push(nowIso(), id)
  await run(db, `UPDATE email_messages SET ${sets.join(', ')} WHERE id = ?`, ...params)
}

export async function countSentSince(db: D1Database, since: string): Promise<number> {
  const row = await first<{ n: number }>(
    db,
    "SELECT COUNT(*) AS n FROM email_messages WHERE direction = 'outbound' AND is_test = 0 AND sent_at IS NOT NULL AND sent_at >= ?",
    since,
  )
  return row?.n ?? 0
}

// --- Events ---------------------------------------------------------------

/** Returns false when the provider event id was already stored. */
export async function recordEvent(
  db: D1Database,
  input: {
    provider: string
    eventId: string
    type: string
    occurredAt: string
    messageId?: string | null
    conversationId?: string | null
    payload: unknown
  },
): Promise<boolean> {
  try {
    await run(
      db,
      `INSERT INTO email_events (id, provider, provider_event_id, message_id, conversation_id, type, occurred_at, payload, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      newId(),
      input.provider,
      input.eventId,
      input.messageId ?? null,
      input.conversationId ?? null,
      input.type,
      input.occurredAt,
      JSON.stringify(input.payload ?? {}),
      nowIso(),
    )
    return true
  } catch {
    return false
  }
}

// --- Suppressions ---------------------------------------------------------

export interface SuppressionRow {
  id: string
  email: string
  normalized: string
  reason: SuppressionReason
  source: string | null
  note: string | null
  created_by: string | null
  created_at: string
  updated_at: string
}

export async function findSuppression(db: D1Database, email: string): Promise<SuppressionRow | null> {
  const normalized = normaliseEmail(email)
  if (!normalized) return null
  return first<SuppressionRow>(db, 'SELECT * FROM email_suppressions WHERE normalized = ?', normalized)
}

export async function addSuppression(
  db: D1Database,
  email: string,
  reason: SuppressionReason,
  options: { source?: string | null; note?: string | null; createdBy?: string | null } = {},
): Promise<SuppressionRow> {
  const normalized = normaliseEmail(email)
  if (!normalized) throw new Error('A valid email address is required for suppression.')
  const now = nowIso()
  await run(
    db,
    `INSERT INTO email_suppressions (id, email, normalized, reason, source, note, created_by, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (normalized) DO UPDATE SET reason = excluded.reason, source = excluded.source,
       note = excluded.note, updated_at = excluded.updated_at`,
    newId(),
    normalized,
    normalized,
    reason,
    options.source ?? null,
    options.note ?? null,
    options.createdBy ?? null,
    now,
    now,
  )
  const stored = await first<SuppressionRow>(db, 'SELECT * FROM email_suppressions WHERE normalized = ?', normalized)
  if (!stored) throw new Error('Suppression insert did not produce a row.')
  return stored
}

export async function listSuppressions(db: D1Database, limit = 100): Promise<SuppressionRow[]> {
  return all<SuppressionRow>(db, 'SELECT * FROM email_suppressions ORDER BY created_at DESC LIMIT ?', Math.max(1, Math.min(limit, 200)))
}

export async function removeSuppression(db: D1Database, id: string): Promise<boolean> {
  return (await run(db, 'DELETE FROM email_suppressions WHERE id = ?', id)) > 0
}

export async function cancelFollowupsForConversation(
  db: D1Database,
  conversationId: string,
  note: string,
): Promise<number> {
  return run(
    db,
    `UPDATE email_followups SET status = 'cancelled', note = ?, updated_at = ?
      WHERE conversation_id = ? AND status IN ('awaiting_approval', 'scheduled', 'paused')`,
    note,
    nowIso(),
    conversationId,
  )
}

// --- Follow-ups -----------------------------------------------------------

export async function insertFollowup(
  db: D1Database,
  input: { conversationId: string; leadId: string; sequence: number; scheduledAt: string; messageId: string; createdBy: string; note?: string | null },
): Promise<FollowupRow> {
  const id = newId()
  const now = nowIso()
  await run(
    db,
    `INSERT INTO email_followups (id, conversation_id, lead_id, sequence, scheduled_at, status, message_id, note, created_by, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, 'awaiting_approval', ?, ?, ?, ?, ?)`,
    id,
    input.conversationId,
    input.leadId,
    input.sequence,
    input.scheduledAt,
    input.messageId,
    input.note ?? null,
    input.createdBy,
    now,
    now,
  )
  const created = await first<FollowupRow>(db, 'SELECT * FROM email_followups WHERE id = ?', id)
  if (!created) throw new Error('Follow-up insert did not produce a row.')
  return created
}

export async function getFollowupRow(db: D1Database, id: string): Promise<FollowupRow | null> {
  return first<FollowupRow>(db, 'SELECT * FROM email_followups WHERE id = ?', id)
}

export async function listFollowups(db: D1Database, limit = 100): Promise<EmailFollowupDto[]> {
  const rows = await all<FollowupRow>(
    db,
    `SELECT f.*, l.business_name, m.subject
       FROM email_followups f
       JOIN leads l ON l.id = f.lead_id
       LEFT JOIN email_messages m ON m.id = f.message_id
      ORDER BY f.scheduled_at ASC LIMIT ?`,
    Math.max(1, Math.min(limit, 200)),
  )
  return rows.map(toFollowup)
}

export async function listFollowupsForConversation(db: D1Database, conversationId: string): Promise<EmailFollowupDto[]> {
  const rows = await all<FollowupRow>(
    db,
    `SELECT f.*, l.business_name, m.subject FROM email_followups f JOIN leads l ON l.id = f.lead_id
      LEFT JOIN email_messages m ON m.id = f.message_id WHERE f.conversation_id = ? ORDER BY f.sequence ASC`,
    conversationId,
  )
  return rows.map(toFollowup)
}

export async function updateFollowup(
  db: D1Database,
  id: string,
  patch: Partial<{ status: FollowupStatus; scheduledAt: string; approvedBy: string | null; approvedAt: string | null; note: string | null }>,
): Promise<void> {
  const sets: string[] = []
  const params: unknown[] = []
  if (patch.status) {
    sets.push('status = ?')
    params.push(patch.status)
  }
  if (patch.scheduledAt) {
    sets.push('scheduled_at = ?')
    params.push(patch.scheduledAt)
  }
  if (patch.approvedBy !== undefined) {
    sets.push('approved_by = ?')
    params.push(patch.approvedBy)
  }
  if (patch.approvedAt !== undefined) {
    sets.push('approved_at = ?')
    params.push(patch.approvedAt)
  }
  if (patch.note !== undefined) {
    sets.push('note = ?')
    params.push(patch.note)
  }
  if (!sets.length) return
  sets.push('updated_at = ?')
  params.push(nowIso(), id)
  await run(db, `UPDATE email_followups SET ${sets.join(', ')} WHERE id = ?`, ...params)
}

export async function dueFollowups(db: D1Database, now: string, limit = 10): Promise<FollowupRow[]> {
  return all<FollowupRow>(
    db,
    "SELECT * FROM email_followups WHERE status = 'scheduled' AND scheduled_at <= ? ORDER BY scheduled_at ASC LIMIT ?",
    now,
    Math.max(1, Math.min(limit, 50)),
  )
}

export async function followupCounts(db: D1Database): Promise<{ scheduled: number; awaiting: number; paused: number; failed: number }> {
  const rows = await all<{ status: FollowupStatus; n: number }>(db, 'SELECT status, COUNT(*) AS n FROM email_followups GROUP BY status')
  const counts = { scheduled: 0, awaiting: 0, paused: 0, failed: 0 }
  for (const row of rows) {
    if (row.status === 'scheduled') counts.scheduled = row.n
    if (row.status === 'awaiting_approval') counts.awaiting = row.n
    if (row.status === 'paused') counts.paused = row.n
    if (row.status === 'failed') counts.failed = row.n
  }
  return counts
}

// --- Unmatched inbound ----------------------------------------------------

export async function insertUnmatched(
  db: D1Database,
  input: { provider: string; providerMessageId: string | null; fromEmail: string; toEmail: string; subject: string; body: string; reason: string },
): Promise<string> {
  const id = newId()
  const now = nowIso()
  await run(
    db,
    `INSERT INTO email_unmatched (id, provider, provider_message_id, from_email, to_email, subject, body_text, reason, status, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?)`,
    id,
    input.provider,
    input.providerMessageId,
    input.fromEmail,
    input.toEmail,
    input.subject.slice(0, 300),
    input.body.slice(0, 20_000),
    input.reason,
    now,
    now,
  )
  return id
}

export async function listUnmatched(db: D1Database, limit = 50): Promise<EmailUnmatchedDto[]> {
  const rows = await all<{
    id: string
    from_email: string
    subject: string
    body_text: string
    reason: string
    status: EmailUnmatchedDto['status']
    created_at: string
  }>(
    db,
    "SELECT id, from_email, subject, body_text, reason, status, created_at FROM email_unmatched WHERE status = 'pending' ORDER BY created_at DESC LIMIT ?",
    Math.max(1, Math.min(limit, 100)),
  )
  return rows.map((row) => ({
    id: row.id,
    fromEmail: row.from_email,
    subject: row.subject,
    body: row.body_text,
    reason: row.reason,
    status: row.status,
    createdAt: row.created_at,
  }))
}

export async function getUnmatched(db: D1Database, id: string) {
  return first<{
    id: string
    from_email: string
    subject: string
    body_text: string
    reason: string
    status: string
    provider: string
    provider_message_id: string | null
  }>(db, 'SELECT * FROM email_unmatched WHERE id = ?', id)
}

export async function markUnmatched(
  db: D1Database,
  id: string,
  status: 'linked' | 'discarded',
  conversationId: string | null,
): Promise<void> {
  await run(
    db,
    'UPDATE email_unmatched SET status = ?, conversation_id = ?, updated_at = ? WHERE id = ?',
    status,
    conversationId,
    nowIso(),
    id,
  )
}

// --- Usage ----------------------------------------------------------------

export async function emailUsage(db: D1Database, settings: EmailSettingsDto): Promise<EmailUsageDto> {
  const monthStart = `${new Date().toISOString().slice(0, 7)}-01T00:00:00.000Z`
  const counts = await first<{
    sent: number
    accepted: number
    delivered: number
    failed: number
    bounced: number
    complained: number
    replies: number
    pending: number
    suppressed: number
    unmatched: number
    month_sent: number
  }>(
    db,
    `SELECT
       (SELECT COUNT(*) FROM email_messages WHERE direction = 'outbound' AND is_test = 0 AND sent_at IS NOT NULL) AS sent,
       (SELECT COUNT(*) FROM email_messages WHERE status = 'accepted') AS accepted,
       (SELECT COUNT(*) FROM email_messages WHERE status = 'delivered') AS delivered,
       (SELECT COUNT(*) FROM email_messages WHERE status = 'failed') AS failed,
       (SELECT COUNT(*) FROM email_messages WHERE status = 'bounced') AS bounced,
       (SELECT COUNT(*) FROM email_messages WHERE status = 'complained') AS complained,
       (SELECT COUNT(*) FROM email_messages WHERE direction = 'inbound') AS replies,
       (SELECT COUNT(*) FROM email_messages WHERE status = 'pending_approval') AS pending,
       (SELECT COUNT(*) FROM email_suppressions) AS suppressed,
       (SELECT COUNT(*) FROM email_unmatched WHERE status = 'pending') AS unmatched,
       (SELECT COUNT(*) FROM email_messages WHERE direction = 'outbound' AND is_test = 0 AND sent_at >= ?) AS month_sent`,
    monthStart,
  )
  const followups = await followupCounts(db)
  const unsubscribes = await first<{ n: number }>(
    db,
    "SELECT COUNT(*) AS n FROM email_suppressions WHERE reason IN ('unsubscribe', 'opt_out')",
  )
  const monthSent = counts?.month_sent ?? 0
  // Resend free plan: 3,000/month. Only a volume estimate; no invoice exists.
  const billable = Math.max(0, monthSent - 3000)
  const estimatedUsd = (billable / 1000) * 0.9
  void settings
  return {
    sent: counts?.sent ?? 0,
    accepted: counts?.accepted ?? 0,
    delivered: counts?.delivered ?? 0,
    failed: counts?.failed ?? 0,
    hardBounces: counts?.bounced ?? 0,
    complaints: counts?.complained ?? 0,
    replies: counts?.replies ?? 0,
    unsubscribes: unsubscribes?.n ?? 0,
    pendingApprovals: counts?.pending ?? 0,
    queuedFollowups: followups.scheduled,
    suppressed: counts?.suppressed ?? 0,
    unmatched: counts?.unmatched ?? 0,
    estimatedCost: {
      amount: Number(estimatedUsd.toFixed(4)),
      currency: 'USD',
      basis:
        'Estimate only: Resend free includes 3,000 emails/month; overage is estimated at $0.90 per 1,000. Provider invoices are authoritative.',
    },
  }
}

export const parseEventPayload = (value: string | null): Record<string, unknown> => parseJson(value, {})
