// Shared WhatsApp vocabulary. Type-only plus pure helpers, safe to import from
// both the Worker and the dashboard. The server remains the only place a
// message is approved or sent.
export const WHATSAPP_CONNECTION_STATUSES = [
  { value: 'not_connected', label: 'Not connected', tone: 'neutral' },
  { value: 'initialising', label: 'Initialising', tone: 'amber' },
  { value: 'qr_required', label: 'QR code required', tone: 'amber' },
  { value: 'awaiting_scan', label: 'Awaiting scan', tone: 'amber' },
  { value: 'connecting', label: 'Connecting', tone: 'amber' },
  { value: 'connected', label: 'Connected', tone: 'green' },
  { value: 'reconnecting', label: 'Reconnecting', tone: 'amber' },
  { value: 'disconnected', label: 'Disconnected', tone: 'red' },
  { value: 'logged_out', label: 'Logged out', tone: 'red' },
  { value: 'auth_failed', label: 'Authentication failed', tone: 'red' },
  { value: 'error', label: 'Connection error', tone: 'red' },
] as const
export type WhatsAppConnectionStatus = (typeof WHATSAPP_CONNECTION_STATUSES)[number]['value']

export const WHATSAPP_MESSAGE_STATUSES = [
  { value: 'draft', label: 'Draft', tone: 'neutral' },
  { value: 'pending_approval', label: 'Awaiting approval', tone: 'amber' },
  { value: 'approved', label: 'Approved, not sent', tone: 'blue' },
  { value: 'rejected', label: 'Rejected', tone: 'red' },
  { value: 'queued', label: 'Queued to send', tone: 'amber' },
  { value: 'sending', label: 'Sending', tone: 'amber' },
  { value: 'sent', label: 'Sent', tone: 'blue' },
  { value: 'delivered', label: 'Delivered', tone: 'green' },
  { value: 'read', label: 'Read', tone: 'green' },
  { value: 'failed', label: 'Failed', tone: 'red' },
  { value: 'received', label: 'Received', tone: 'green' },
  { value: 'note', label: 'Internal note', tone: 'neutral' },
] as const
export type WhatsAppMessageStatus = (typeof WHATSAPP_MESSAGE_STATUSES)[number]['value']

export const WHATSAPP_MESSAGE_TYPES = ['text', 'image', 'document', 'audio', 'video', 'sticker', 'location', 'contact', 'other'] as const
export type WhatsAppMessageType = (typeof WHATSAPP_MESSAGE_TYPES)[number]

export const WHATSAPP_CONVERSATION_STATUSES = ['open', 'replied', 'archived', 'closed'] as const
export type WhatsAppConversationStatus = (typeof WHATSAPP_CONVERSATION_STATUSES)[number]

export interface WhatsAppConnectionDto {
  status: WhatsAppConnectionStatus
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
  serviceConfigured: boolean
}

export interface WhatsAppContactDto {
  id: string
  leadId: string
  phone: string
  jid: string
  name: string
  isPrimary: boolean
}

export interface WhatsAppConversationDto {
  id: string
  leadId: string
  leadName: string
  category: string | null
  contactId: string | null
  contactName: string | null
  phone: string
  jid: string
  status: WhatsAppConversationStatus
  stage: string
  automationPaused: boolean
  assignedAdminId: string | null
  unread: boolean
  lastMessageAt: string | null
  lastInboundAt: string | null
  createdAt: string
  updatedAt: string
  messages?: WhatsAppMessageDto[]
}

export interface WhatsAppMessageDto {
  id: string
  conversationId: string
  direction: 'outbound' | 'inbound' | 'note'
  status: WhatsAppMessageStatus
  fromJid: string
  toJid: string
  body: string
  messageType: WhatsAppMessageType
  mediaId: string | null
  providerMessageId: string | null
  fromMe: boolean
  messageTimestamp: string | null
  aiGenerated: boolean
  isTest: boolean
  authorAdminId: string | null
  approvedBy: string | null
  approvedAt: string | null
  sentBy: string | null
  classification: string | null
  classificationConfidence: number | null
  classificationReviewed: boolean
  error: string | null
  createdAt: string
  updatedAt: string
  sentAt: string | null
  deliveredAt: string | null
  readAt: string | null
}

export interface WhatsAppUnmatchedDto {
  id: string
  fromJid: string
  fromPhone: string
  body: string
  messageType: WhatsAppMessageType
  reason: string
  status: 'pending' | 'linked' | 'discarded'
  createdAt: string
}

export interface WhatsAppUsageDto {
  conversations: number
  messages: number
  inbound: number
  outbound: number
  pendingApprovals: number
  unmatched: number
  suppressed: number
}

export function connectionStatusLabel(value: string): string {
  return WHATSAPP_CONNECTION_STATUSES.find((entry) => entry.value === value)?.label ?? value
}
export function messageStatusLabel(value: string): string {
  return WHATSAPP_MESSAGE_STATUSES.find((entry) => entry.value === value)?.label ?? value
}

/** Normalise a Kenyan phone to digits only, in 2547XXXXXXXX / 2541XXXXXXXX form. */
export function normalisePhone(value: string): string {
  let digits = (value ?? '').replace(/\D+/g, '')
  if (digits.length === 10 && digits.startsWith('0')) digits = `254${digits.slice(1)}`
  else if (digits.length === 9 && /^[17]/.test(digits)) digits = `254${digits}`
  return digits
}

/** Build a PN JID from a normalised phone (digits only). */
export function phoneToJid(phone: string): string {
  const digits = normalisePhone(phone)
  return digits ? `${digits}@s.whatsapp.net` : ''
}

/** Strip the JID suffix to get the user part. */
export function jidUser(jid: string): string {
  return (jid ?? '').split('@')[0]?.split(':')[0] ?? ''
}

export const WHATSAPP_OPT_OUT_PATTERNS =
  /\b(stop|unsubscribe|remove me|do not contact|don't contact|don't message me|opt out|opt-out|leave me alone|sitaki|usinitumie ujumbe|acha kutuma)\b/i
