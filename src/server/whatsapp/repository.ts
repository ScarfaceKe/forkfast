import type {
  WhatsAppConnectionStatus,
  WhatsAppConversationDto,
  WhatsAppMessageDto,
  WhatsAppMessageType,
  WhatsAppUnmatchedDto,
} from '../../shared/whatsapp'
import { normalisePhone } from '../../shared/whatsapp'
import { all, first, newId, nowIso, run } from '../db/client'

export interface ConnectionRow {
  id: string
  status: WhatsAppConnectionStatus
  phone_number: string | null
  display_name: string | null
  qr_code: string | null
  qr_expires_at: string | null
  pairing_code: string | null
  pairing_code_expires_at: string | null
  last_connected_at: string | null
  last_incoming_at: string | null
  last_outgoing_at: string | null
  last_health_check_at: string | null
  reconnect_attempts: number
  last_error: string | null
  service_url: string | null
  updated_at: string
}

export interface ContactRow {
  id: string
  lead_id: string
  phone: string
  jid: string
  name: string
  branch: string
  preview_id: string | null
  is_primary: number
  created_at: string
}

export interface ConversationRow {
  id: string
  lead_id: string
  contact_id: string | null
  jid: string
  status: WhatsAppConversationDto['status']
  assigned_admin_id: string | null
  stage: string
  automation_paused: number
  unread: number
  last_message_at: string | null
  last_inbound_at: string | null
  created_at: string
  updated_at: string
  lead_name?: string | null
  category?: string | null
  contact_phone?: string | null
  contact_name?: string | null
}

export interface MessageRow {
  id: string
  conversation_id: string
  direction: 'outbound' | 'inbound' | 'note'
  status: WhatsAppMessageDto['status']
  from_jid: string
  to_jid: string
  body_text: string
  message_type: WhatsAppMessageType
  media_id: string | null
  provider_message_id: string | null
  from_me: number
  message_timestamp: string | null
  ai_generated: number
  is_test: number
  author_admin_id: string | null
  approved_by: string | null
  approved_at: string | null
  sent_by: string | null
  classification: string | null
  classification_confidence: number | null
  classification_reviewed: number
  error: string | null
  created_at: string
  updated_at: string
  sent_at: string | null
  delivered_at: string | null
  read_at: string | null
  lead_name?: string | null
}

const CONVERSATION_SELECT = `SELECT c.*, l.business_name, l.category, wc.phone AS contact_phone, wc.name AS contact_name
   FROM whatsapp_conversations c
   JOIN leads l ON l.id = c.lead_id
   LEFT JOIN whatsapp_contacts wc ON wc.id = c.contact_id`

const toConversation = (row: ConversationRow): WhatsAppConversationDto => ({
  id: row.id,
  leadId: row.lead_id,
  leadName: row.lead_name ?? '',
  category: row.category ?? null,
  contactId: row.contact_id,
  contactName: row.contact_name ?? null,
  phone: row.contact_phone ?? '',
  jid: row.jid,
  status: row.status,
  assignedAdminId: row.assigned_admin_id,
  stage: row.stage,
  automationPaused: row.automation_paused === 1,
  unread: row.unread > 0,
  lastMessageAt: row.last_message_at,
  lastInboundAt: row.last_inbound_at,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
})

const toMessage = (row: MessageRow): WhatsAppMessageDto => ({
  id: row.id,
  conversationId: row.conversation_id,
  direction: row.direction,
  status: row.status,
  fromJid: row.from_jid,
  toJid: row.to_jid,
  body: row.body_text,
  messageType: row.message_type,
  mediaId: row.media_id,
  providerMessageId: row.provider_message_id,
  fromMe: row.from_me === 1,
  messageTimestamp: row.message_timestamp,
  aiGenerated: row.ai_generated === 1,
  isTest: row.is_test === 1,
  authorAdminId: row.author_admin_id,
  approvedBy: row.approved_by,
  approvedAt: row.approved_at,
  sentBy: row.sent_by,
  classification: row.classification,
  classificationConfidence: row.classification_confidence,
  classificationReviewed: row.classification_reviewed === 1,
  error: row.error,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
  sentAt: row.sent_at,
  deliveredAt: row.delivered_at,
  readAt: row.read_at,
})

// --- Connection ----------------------------------------------------------

export async function getConnection(db: D1Database): Promise<ConnectionRow> {
  const row = await first<ConnectionRow>(db, 'SELECT * FROM whatsapp_connections WHERE id = ?', 'default')
  if (row) return row
  const now = nowIso()
  await run(db, "INSERT OR IGNORE INTO whatsapp_connections (id, status, updated_at) VALUES ('default', 'not_connected', ?)", now)
  const created = await first<ConnectionRow>(db, 'SELECT * FROM whatsapp_connections WHERE id = ?', 'default')
  if (!created) throw new Error('Connection row missing.')
  return created
}

export async function updateConnection(db: D1Database, patch: Partial<{
  status: ConnectionRow['status']
  phoneNumber: string | null
  displayName: string | null
  qrCode: string | null
  qrExpiresAt: string | null
  pairingCode: string | null
  pairingCodeExpiresAt: string | null
  lastConnectedAt: string | null
  lastIncomingAt: string | null
  lastOutgoingAt: string | null
  lastHealthCheckAt: string | null
  reconnectAttempts: number
  lastError: string | null
  serviceUrl: string | null
}>): Promise<void> {
  const sets: string[] = []
  const params: unknown[] = []
  const columns: Record<string, string> = {
    status: 'status',
    phoneNumber: 'phone_number',
    displayName: 'display_name',
    qrCode: 'qr_code',
    qrExpiresAt: 'qr_expires_at',
    pairingCode: 'pairing_code',
    pairingCodeExpiresAt: 'pairing_code_expires_at',
    lastConnectedAt: 'last_connected_at',
    lastIncomingAt: 'last_incoming_at',
    lastOutgoingAt: 'last_outgoing_at',
    lastHealthCheckAt: 'last_health_check_at',
    reconnectAttempts: 'reconnect_attempts',
    lastError: 'last_error',
    serviceUrl: 'service_url',
  }
  for (const [key, column] of Object.entries(columns)) {
    const value = (patch as Record<string, unknown>)[key]
    if (value !== undefined) {
      sets.push(`${column} = ?`)
      params.push(value)
    }
  }
  if (!sets.length) return
  sets.push('updated_at = ?')
  params.push(nowIso(), 'default')
  await run(db, `UPDATE whatsapp_connections SET ${sets.join(', ')} WHERE id = ?`, ...params)
}

// --- Contacts ------------------------------------------------------------

export async function ensureContact(db: D1Database, leadId: string, phone: string, jid: string, name = '', branch = ''): Promise<ContactRow> {
  const normalized = normalisePhone(phone)
  if (!normalized) throw new Error('A valid phone number is required.')
  const cleanBranch = branch.trim().slice(0, 160)
  const existing = await first<ContactRow>(db, 'SELECT * FROM whatsapp_contacts WHERE lead_id = ? AND phone = ?', leadId, normalized)
  if (existing) {
    if (cleanBranch && existing.branch !== cleanBranch) {
      await run(db, 'UPDATE whatsapp_contacts SET branch = ? WHERE id = ?', cleanBranch, existing.id)
      return { ...existing, branch: cleanBranch }
    }
    return existing
  }
  const id = newId()
  const now = nowIso()
  await run(db, 'INSERT INTO whatsapp_contacts (id, lead_id, phone, jid, name, branch, is_primary, created_at) VALUES (?, ?, ?, ?, ?, ?, 0, ?)', id, leadId, normalized, jid, name.slice(0, 200), cleanBranch, now)
  const created = await first<ContactRow>(db, 'SELECT * FROM whatsapp_contacts WHERE id = ?', id)
  if (!created) throw new Error('Contact insert did not produce a row.')
  return created
}

export async function contactsForLead(db: D1Database, leadId: string): Promise<ContactRow[]> {
  return all<ContactRow>(db, 'SELECT * FROM whatsapp_contacts WHERE lead_id = ? ORDER BY is_primary DESC, created_at ASC', leadId)
}

export async function contactByPhone(db: D1Database, phone: string): Promise<ContactRow | null> {
  const normalized = normalisePhone(phone)
  if (!normalized) return null
  return first<ContactRow>(db, 'SELECT * FROM whatsapp_contacts WHERE phone = ? LIMIT 1', normalized)
}

export async function conversationsForPhone(db: D1Database, phone: string): Promise<ConversationRow[]> {
  return all<ConversationRow>(
    db,
    `${CONVERSATION_SELECT} WHERE c.lead_id IN (SELECT lead_id FROM whatsapp_contacts WHERE phone = ?) ORDER BY c.updated_at DESC`,
    normalisePhone(phone),
  )
}

// --- Conversations -------------------------------------------------------

export async function createConversation(db: D1Database, input: { leadId: string; contactId: string | null; jid: string }): Promise<ConversationRow> {
  const id = newId()
  const now = nowIso()
  await run(db, `INSERT INTO whatsapp_conversations (id, lead_id, contact_id, jid, status, unread, created_at, updated_at) VALUES (?, ?, ?, ?, 'open', 0, ?, ?)`, id, input.leadId, input.contactId, input.jid, now, now)
  const created = await first<ConversationRow>(db, `${CONVERSATION_SELECT} WHERE c.id = ?`, id)
  if (!created) throw new Error('Conversation insert did not produce a row.')
  return created
}

export async function getConversationRow(db: D1Database, id: string): Promise<ConversationRow | null> {
  return first<ConversationRow>(db, `${CONVERSATION_SELECT} WHERE c.id = ?`, id)
}

export async function getConversation(db: D1Database, id: string): Promise<WhatsAppConversationDto | null> {
  const row = await getConversationRow(db, id)
  if (!row) return null
  const messages = await all<MessageRow>(db, 'SELECT * FROM whatsapp_messages WHERE conversation_id = ? ORDER BY created_at ASC, rowid ASC', id)
  return { ...toConversation(row), messages: messages.map(toMessage) }
}

export async function listConversations(db: D1Database, options: { status?: string; limit?: number } = {}): Promise<WhatsAppConversationDto[]> {
  const limit = Math.max(1, Math.min(options.limit ?? 100, 200))
  const where: string[] = []
  const params: unknown[] = []
  if (options.status) { where.push('c.status = ?'); params.push(options.status) }
  const sql = `${CONVERSATION_SELECT}${where.length ? ` WHERE ${where.join(' AND ')}` : ''} ORDER BY COALESCE(c.last_message_at, c.updated_at) DESC LIMIT ?`
  const rows = await all<ConversationRow>(db, sql, ...params, limit)
  return rows.map(toConversation)
}

export async function conversationsForLead(db: D1Database, leadId: string): Promise<WhatsAppConversationDto[]> {
  const rows = await all<ConversationRow>(db, `${CONVERSATION_SELECT} WHERE c.lead_id = ? ORDER BY c.updated_at DESC`, leadId)
  return rows.map(toConversation)
}

export async function touchConversation(db: D1Database, conversationId: string, patch: Partial<{ status: WhatsAppConversationDto['status']; stage: string; automationPaused: boolean; assignedAdminId: string | null; unread: number; lastMessageAt: string; lastInboundAt: string }>): Promise<void> {
  const sets: string[] = []
  const params: unknown[] = []
  if (patch.status !== undefined) { sets.push('status = ?'); params.push(patch.status) }
  if (patch.assignedAdminId !== undefined) { sets.push('assigned_admin_id = ?'); params.push(patch.assignedAdminId) }
  if (patch.stage !== undefined) { sets.push('stage = ?'); params.push(patch.stage) }
  if (patch.automationPaused !== undefined) { sets.push('automation_paused = ?'); params.push(patch.automationPaused ? 1 : 0) }
  if (patch.unread !== undefined) { sets.push('unread = ?'); params.push(patch.unread) }
  if (patch.lastMessageAt !== undefined) { sets.push('last_message_at = ?'); params.push(patch.lastMessageAt) }
  if (patch.lastInboundAt !== undefined) { sets.push('last_inbound_at = ?'); params.push(patch.lastInboundAt) }
  if (!sets.length) return
  sets.push('updated_at = ?')
  params.push(nowIso(), conversationId)
  await run(db, `UPDATE whatsapp_conversations SET ${sets.join(', ')} WHERE id = ?`, ...params)
}

// --- Messages ------------------------------------------------------------

export interface NewMessage {
  conversationId: string
  direction: 'outbound' | 'inbound' | 'note'
  status: WhatsAppMessageDto['status']
  fromJid: string
  toJid: string
  bodyText: string
  messageType?: WhatsAppMessageType
  mediaId?: string | null
  providerMessageId?: string | null
  fromMe?: boolean
  messageTimestamp?: string | null
  aiGenerated?: boolean
  isTest?: boolean
  authorAdminId?: string | null
  classification?: string | null
}

export async function insertMessage(db: D1Database, input: NewMessage): Promise<MessageRow> {
  const id = newId()
  const now = nowIso()
  await run(db, `INSERT INTO whatsapp_messages (id, conversation_id, direction, status, from_jid, to_jid, body_text, message_type, media_id, provider_message_id, from_me, message_timestamp, ai_generated, is_test, author_admin_id, classification, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    id, input.conversationId, input.direction, input.status, input.fromJid, input.toJid, input.bodyText,
    input.messageType ?? 'text', input.mediaId ?? null, input.providerMessageId ?? null, input.fromMe ? 1 : 0,
    input.messageTimestamp ?? null, input.aiGenerated ? 1 : 0, input.isTest ? 1 : 0, input.authorAdminId ?? null,
    input.classification ?? null, now, now)
  const created = await first<MessageRow>(db, 'SELECT * FROM whatsapp_messages WHERE id = ?', id)
  if (!created) throw new Error('Message insert did not produce a row.')
  return created
}

export async function getMessageRow(db: D1Database, id: string): Promise<MessageRow | null> {
  return first<MessageRow>(db, 'SELECT * FROM whatsapp_messages WHERE id = ?', id)
}

export async function messagesForConversation(db: D1Database, conversationId: string): Promise<MessageRow[]> {
  return all<MessageRow>(db, 'SELECT * FROM whatsapp_messages WHERE conversation_id = ? ORDER BY created_at ASC, rowid ASC', conversationId)
}

export async function updateMessageFields(db: D1Database, id: string, patch: Partial<{
  status: WhatsAppMessageDto['status']
  bodyText: string
  error: string | null
  approvedBy: string | null
  approvedAt: string | null
  sentBy: string | null
  providerMessageId: string | null
  classification: string | null
  classificationConfidence: number | null
  classificationReviewed: number
  sentAt: string | null
  deliveredAt: string | null
  readAt: string | null
}>): Promise<void> {
  const columns: Record<string, string> = {
    status: 'status', bodyText: 'body_text', error: 'error', approvedBy: 'approved_by', approvedAt: 'approved_at',
    sentBy: 'sent_by', providerMessageId: 'provider_message_id', classification: 'classification',
    classificationConfidence: 'classification_confidence', classificationReviewed: 'classification_reviewed',
    sentAt: 'sent_at', deliveredAt: 'delivered_at', readAt: 'read_at',
  }
  const sets: string[] = []
  const params: unknown[] = []
  for (const [key, column] of Object.entries(columns)) {
    if (key in patch) { sets.push(`${column} = ?`); params.push((patch as Record<string, unknown>)[key]) }
  }
  if (!sets.length) return
  sets.push('updated_at = ?')
  params.push(nowIso(), id)
  await run(db, `UPDATE whatsapp_messages SET ${sets.join(', ')} WHERE id = ?`, ...params)
}

export async function findMessageByProviderId(db: D1Database, providerMessageId: string): Promise<MessageRow | null> {
  return first<MessageRow>(db, 'SELECT * FROM whatsapp_messages WHERE provider_message_id = ?', providerMessageId)
}

// --- Media ---------------------------------------------------------------

export async function insertMedia(db: D1Database, input: { messageId: string | null; fileName: string; contentType: string; sizeBytes: number; storageKey: string; sha256?: string | null }): Promise<string> {
  const id = newId()
  const now = nowIso()
  await run(db, 'INSERT INTO whatsapp_media (id, message_id, file_name, content_type, size_bytes, storage_key, sha256, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    id, input.messageId, input.fileName.slice(0, 255), input.contentType.slice(0, 120), input.sizeBytes, input.storageKey, input.sha256 ?? null, now)
  return id
}

// --- Unmatched -----------------------------------------------------------

export async function insertUnmatched(db: D1Database, input: { fromJid: string; fromPhone: string; body: string; messageType: WhatsAppMessageType; mediaId?: string | null; reason: string }): Promise<string> {
  const id = newId()
  const now = nowIso()
  await run(db, `INSERT INTO whatsapp_unmatched (id, from_jid, from_phone, body_text, message_type, media_id, reason, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?)`,
    id, input.fromJid, input.fromPhone, input.body.slice(0, 20_000), input.messageType, input.mediaId ?? null, input.reason, now, now)
  return id
}

export async function listUnmatched(db: D1Database, limit = 50): Promise<WhatsAppUnmatchedDto[]> {
  const rows = await all<{ id: string; from_jid: string; from_phone: string; body_text: string; message_type: WhatsAppMessageType; reason: string; status: WhatsAppUnmatchedDto['status']; created_at: string }>(
    db, "SELECT id, from_jid, from_phone, body_text, message_type, reason, status, created_at FROM whatsapp_unmatched WHERE status = 'pending' ORDER BY created_at DESC LIMIT ?",
    Math.max(1, Math.min(limit, 100)),
  )
  return rows.map((row) => ({ id: row.id, fromJid: row.from_jid, fromPhone: row.from_phone, body: row.body_text, messageType: row.message_type, reason: row.reason, status: row.status, createdAt: row.created_at }))
}

export async function markUnmatched(db: D1Database, id: string, status: 'linked' | 'discarded', conversationId: string | null): Promise<void> {
  await run(db, 'UPDATE whatsapp_unmatched SET status = ?, conversation_id = ?, updated_at = ? WHERE id = ?', status, conversationId, nowIso(), id)
}

// --- Suppressions --------------------------------------------------------

export async function findSuppression(db: D1Database, phone: string): Promise<{ id: string; reason: string } | null> {
  const normalized = normalisePhone(phone)
  if (!normalized) return null
  return first<{ id: string; reason: string }>(db, 'SELECT id, reason FROM whatsapp_suppressions WHERE normalized = ?', normalized)
}

export async function addSuppression(db: D1Database, phone: string, reason: string, options: { source?: string | null; note?: string | null; createdBy?: string | null } = {}): Promise<void> {
  const normalized = normalisePhone(phone)
  if (!normalized) throw new Error('A valid phone number is required.')
  const now = nowIso()
  await run(db, `INSERT INTO whatsapp_suppressions (id, phone, normalized, reason, source, note, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (normalized) DO UPDATE SET reason = excluded.reason, source = excluded.source, note = excluded.note, updated_at = excluded.updated_at`,
    newId(), normalized, normalized, reason, options.source ?? null, options.note ?? null, options.createdBy ?? null, now, now)
}

// --- Usage ---------------------------------------------------------------

export async function whatsappUsage(db: D1Database): Promise<{ conversations: number; messages: number; inbound: number; outbound: number; pendingApprovals: number; unmatched: number; suppressed: number }> {
  const row = await first<{ conversations: number; messages: number; inbound: number; outbound: number; pending: number; unmatched: number; suppressed: number }>(db,
    `SELECT
      (SELECT COUNT(*) FROM whatsapp_conversations) AS conversations,
      (SELECT COUNT(*) FROM whatsapp_messages) AS messages,
      (SELECT COUNT(*) FROM whatsapp_messages WHERE direction = 'inbound') AS inbound,
      (SELECT COUNT(*) FROM whatsapp_messages WHERE direction = 'outbound') AS outbound,
      (SELECT COUNT(*) FROM whatsapp_messages WHERE status = 'pending_approval') AS pending,
      (SELECT COUNT(*) FROM whatsapp_unmatched WHERE status = 'pending') AS unmatched,
      (SELECT COUNT(*) FROM whatsapp_suppressions) AS suppressed`)
  return {
    conversations: row?.conversations ?? 0,
    messages: row?.messages ?? 0,
    inbound: row?.inbound ?? 0,
    outbound: row?.outbound ?? 0,
    pendingApprovals: row?.pending ?? 0,
    unmatched: row?.unmatched ?? 0,
    suppressed: row?.suppressed ?? 0,
  }
}

export async function getAutomationSettings(db: D1Database): Promise<{
  autoReplyEnabled: boolean
  autoFollowupEnabled: boolean
  maxFollowups: number
  followupFirstDays: number
  followupSecondDays: number
  businessHoursStart: number
  businessHoursEnd: number
  timezone: string
  manualTakeoverDefault: boolean
  allowedAutoTypes: string[]
  pauseAll: boolean
}> {
  const row = await first<{
    auto_reply_enabled: number; auto_followup_enabled: number; max_followups: number; followup_first_days: number;
    followup_second_days: number; business_hours_start: number; business_hours_end: number; timezone: string;
    manual_takeover_default: number; allowed_auto_types: string; pause_all: number
  }>(db, 'SELECT * FROM whatsapp_automation_settings WHERE id = ?', 'default')
  if (!row) {
    return { autoReplyEnabled: true, autoFollowupEnabled: true, maxFollowups: 2, followupFirstDays: 3, followupSecondDays: 4, businessHoursStart: 9, businessHoursEnd: 17, timezone: 'Africa/Nairobi', manualTakeoverDefault: false, allowedAutoTypes: ['text'], pauseAll: false }
  }
  let allowed: string[] = ['text']
  try { allowed = JSON.parse(row.allowed_auto_types) as string[] } catch { allowed = ['text'] }
  return {
    autoReplyEnabled: row.auto_reply_enabled === 1,
    autoFollowupEnabled: row.auto_followup_enabled === 1,
    maxFollowups: row.max_followups,
    followupFirstDays: row.followup_first_days,
    followupSecondDays: row.followup_second_days,
    businessHoursStart: row.business_hours_start,
    businessHoursEnd: row.business_hours_end,
    timezone: row.timezone,
    manualTakeoverDefault: row.manual_takeover_default === 1,
    allowedAutoTypes: allowed,
    pauseAll: row.pause_all === 1,
  }
}

export async function updateAutomationSettings(db: D1Database, patch: Partial<{
  autoReplyEnabled: boolean; autoFollowupEnabled: boolean; maxFollowups: number; followupFirstDays: number;
  followupSecondDays: number; businessHoursStart: number; businessHoursEnd: number; timezone: string;
  manualTakeoverDefault: boolean; allowedAutoTypes: string[]; pauseAll: boolean
}>, adminId: string): Promise<void> {
  const sets: string[] = []
  const params: unknown[] = []
  const map: Record<string, string> = {
    autoReplyEnabled: 'auto_reply_enabled', autoFollowupEnabled: 'auto_followup_enabled', maxFollowups: 'max_followups',
    followupFirstDays: 'followup_first_days', followupSecondDays: 'followup_second_days', businessHoursStart: 'business_hours_start',
    businessHoursEnd: 'business_hours_end', timezone: 'timezone', manualTakeoverDefault: 'manual_takeover_default', pauseAll: 'pause_all',
  }
  for (const [key, column] of Object.entries(map)) {
    if (key in patch) {
      sets.push(`${column} = ?`)
      params.push(typeof (patch as Record<string, unknown>)[key] === 'boolean' ? ((patch as Record<string, unknown>)[key] ? 1 : 0) : (patch as Record<string, unknown>)[key])
    }
  }
  if (patch.allowedAutoTypes) { sets.push('allowed_auto_types = ?'); params.push(JSON.stringify(patch.allowedAutoTypes)) }
  if (!sets.length) return
  sets.push('updated_at = ?', 'updated_by = ?')
  params.push(nowIso(), adminId, 'default')
  await run(db, `UPDATE whatsapp_automation_settings SET ${sets.join(', ')} WHERE id = ?`, ...params)
}

export async function insertReplyCandidates(db: D1Database, messageId: string, candidates: string[], selectedIndex: number, selectedText: string, reasoning: string, autoSent: boolean): Promise<void> {
  await run(db, 'INSERT INTO whatsapp_reply_candidates (id, message_id, candidates, selected_index, selected_text, reasoning, auto_sent, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    newId(), messageId, JSON.stringify(candidates), selectedIndex, selectedText, reasoning, autoSent ? 1 : 0, nowIso())
}

export async function getReplyCandidates(db: D1Database, messageId: string): Promise<{ candidates: string[]; selectedIndex: number; selectedText: string; reasoning: string | null; autoSent: boolean } | null> {
  const row = await first<{ candidates: string; selected_index: number; selected_text: string; reasoning: string | null; auto_sent: number }>(db, 'SELECT * FROM whatsapp_reply_candidates WHERE message_id = ? ORDER BY created_at DESC LIMIT 1', messageId)
  if (!row) return null
  let candidates: string[] = []
  try { candidates = JSON.parse(row.candidates) as string[] } catch { candidates = [] }
  return { candidates, selectedIndex: row.selected_index, selectedText: row.selected_text, reasoning: row.reasoning, autoSent: row.auto_sent === 1 }
}

export async function listSuppressions(db: D1Database, limit = 200): Promise<{ id: string; phone: string; normalized: string; reason: string; source: string | null; note: string | null; created_at: string }[]> {
  return all<{ id: string; phone: string; normalized: string; reason: string; source: string | null; note: string | null; created_at: string }>(db, 'SELECT id, phone, normalized, reason, source, note, created_at FROM whatsapp_suppressions ORDER BY created_at DESC LIMIT ?', Math.max(1, Math.min(limit, 500)))
}

export async function listFollowups(db: D1Database, conversationId: string, limit = 100): Promise<{ id: string; conversationId: string; leadId: string; sequence: number; scheduledAt: string; status: string; messageId: string | null; createdAt: string }[]> {
  const rows = await all<{ id: string; conversation_id: string; lead_id: string; sequence: number; scheduled_at: string; status: string; message_id: string | null; created_at: string }>(db, 'SELECT id, conversation_id, lead_id, sequence, scheduled_at, status, message_id, created_at FROM whatsapp_followups WHERE conversation_id = ? ORDER BY sequence ASC LIMIT ?', conversationId, Math.max(1, Math.min(limit, 200)))
  return rows.map((r) => ({ id: r.id, conversationId: r.conversation_id, leadId: r.lead_id, sequence: r.sequence, scheduledAt: r.scheduled_at, status: r.status, messageId: r.message_id, createdAt: r.created_at }))
}

export { toMessage, toConversation }
export type { MessageRow as WhatsAppMessageRow, ConversationRow as WhatsAppConversationRow, ContactRow as WhatsAppContactRow, ConnectionRow as WhatsAppConnectionRow }
