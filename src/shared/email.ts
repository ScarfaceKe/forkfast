// Shared email vocabulary. Type-only plus pure helpers, safe to import from
// both the Worker and the dashboard. The server remains the only place a
// message is approved or sent.

export const EMAIL_PROVIDERS = [
  { value: 'resend', label: 'Resend', live: true },
  { value: 'test', label: 'Simulation (no email leaves the server)', live: false },
] as const
export type EmailProviderId = (typeof EMAIL_PROVIDERS)[number]['value']

export const DOMAIN_STATUSES = [
  { value: 'not_configured', label: 'Not configured', tone: 'neutral' },
  { value: 'incomplete', label: 'Incomplete', tone: 'amber' },
  { value: 'awaiting_dns', label: 'Awaiting DNS verification', tone: 'amber' },
  { value: 'verified', label: 'Verified', tone: 'green' },
  { value: 'suspended', label: 'Suspended', tone: 'red' },
] as const
export type DomainStatus = (typeof DOMAIN_STATUSES)[number]['value']

export const CONVERSATION_STATUSES = [
  { value: 'open', label: 'Open', tone: 'blue' },
  { value: 'replied', label: 'Replied', tone: 'green' },
  { value: 'archived', label: 'Archived', tone: 'neutral' },
  { value: 'closed', label: 'Closed', tone: 'neutral' },
] as const
export type ConversationStatus = (typeof CONVERSATION_STATUSES)[number]['value']

export const MESSAGE_STATUSES = [
  { value: 'draft', label: 'Draft', tone: 'neutral' },
  { value: 'pending_approval', label: 'Awaiting approval', tone: 'amber' },
  { value: 'approved', label: 'Approved, not sent', tone: 'blue' },
  { value: 'rejected', label: 'Rejected', tone: 'red' },
  { value: 'queued', label: 'Queued to send', tone: 'amber' },
  { value: 'sending', label: 'Sending', tone: 'amber' },
  { value: 'accepted', label: 'Accepted by provider', tone: 'blue' },
  { value: 'delivered', label: 'Delivered', tone: 'green' },
  { value: 'bounced', label: 'Bounced', tone: 'red' },
  { value: 'complained', label: 'Complaint', tone: 'red' },
  { value: 'failed', label: 'Failed', tone: 'red' },
  { value: 'received', label: 'Received', tone: 'green' },
  { value: 'note', label: 'Internal note', tone: 'neutral' },
] as const
export type MessageStatus = (typeof MESSAGE_STATUSES)[number]['value']

export const MESSAGE_DIRECTIONS = ['outbound', 'inbound', 'note'] as const
export type MessageDirection = (typeof MESSAGE_DIRECTIONS)[number]

export const SUPPRESSION_REASONS = [
  { value: 'unsubscribe', label: 'Unsubscribed' },
  { value: 'opt_out', label: 'Asked not to be contacted' },
  { value: 'hard_bounce', label: 'Hard bounce' },
  { value: 'complaint', label: 'Spam complaint' },
  { value: 'manual', label: 'Added by an administrator' },
] as const
export type SuppressionReason = (typeof SUPPRESSION_REASONS)[number]['value']

export const FOLLOWUP_STATUSES = [
  { value: 'awaiting_approval', label: 'Awaiting approval', tone: 'amber' },
  { value: 'scheduled', label: 'Scheduled', tone: 'blue' },
  { value: 'paused', label: 'Paused', tone: 'amber' },
  { value: 'cancelled', label: 'Cancelled', tone: 'neutral' },
  { value: 'sent', label: 'Sent', tone: 'green' },
  { value: 'failed', label: 'Failed', tone: 'red' },
] as const
export type FollowupStatus = (typeof FOLLOWUP_STATUSES)[number]['value']

export const REPLY_CLASSIFICATIONS = [
  { value: 'interested', label: 'Interested' },
  { value: 'wants_demo', label: 'Wants a demonstration' },
  { value: 'pricing', label: 'Asks about pricing' },
  { value: 'more_info', label: 'Requests more information' },
  { value: 'meeting', label: 'Wants a meeting' },
  { value: 'not_interested', label: 'Not interested' },
  { value: 'not_now', label: 'Not now' },
  { value: 'wrong_contact', label: 'Wrong contact' },
  { value: 'opt_out', label: 'Opted out' },
  { value: 'unclear', label: 'Unclear' },
] as const
export type ReplyClassification = (typeof REPLY_CLASSIFICATIONS)[number]['value']

export interface EmailSettingsDto {
  provider: EmailProviderId
  fromName: string
  fromEmail: string
  replyTo: string
  sendingDomain: string
  inboundAddress: string
  signature: string
  defaultLanguage: string
  timezone: string
  domainStatus: DomainStatus
  domainVerifiedAt: string | null
  domainNote: string | null
  dailySendLimit: number
  followupEnabled: boolean
  followupFirstDays: number
  followupSecondDays: number
  minFollowupHours: number
  maxAttempts: number
  updatedAt: string | null
  updatedBy: string | null
}

export interface DnsRecordDto {
  purpose: 'spf' | 'dkim' | 'dmarc' | 'mx' | 'return_path'
  type: 'TXT' | 'CNAME' | 'MX'
  host: string
  value: string
  status: 'required' | 'configured' | 'verified'
  note: string
}

export interface EmailProviderState {
  provider: EmailProviderId
  label: string
  /** live sends through the provider API; simulation records only. */
  mode: 'live' | 'simulation' | 'unconfigured' | 'suspended'
  configured: boolean
  note: string
}

export interface SendCheck {
  key: string
  label: string
  ok: boolean
  detail: string
}

export interface SendEligibility {
  ok: boolean
  checks: SendCheck[]
  blockedBy: string | null
}

export interface EmailContactDto {
  id: string
  name: string
  email: string
  isPrimary: boolean
}

export interface EmailMessageDto {
  id: string
  conversationId: string
  direction: MessageDirection
  status: MessageStatus
  fromEmail: string
  toEmail: string
  ccEmail: string | null
  subject: string
  body: string
  html: string | null
  aiGenerated: boolean
  isTest: boolean
  authorAdminId: string | null
  approvedBy: string | null
  approvedAt: string | null
  providerMessageId: string | null
  internetMessageId: string | null
  error: string | null
  classification: ReplyClassification | null
  classificationConfidence: number | null
  classificationReviewed: boolean
  createdAt: string
  updatedAt: string
  sentAt: string | null
  deliveredAt: string | null
}

export interface EmailEventDto {
  id: string
  type: string
  occurredAt: string
  createdAt: string
  detail: string
}

export interface EmailConversationDto {
  id: string
  leadId: string
  leadName: string
  category: string | null
  contactId: string | null
  contactName: string | null
  contactEmail: string
  subject: string
  status: ConversationStatus
  assignedAdminId: string | null
  unread: boolean
  permissionStatus: string
  suppressed: boolean
  lastMessageAt: string | null
  lastInboundAt: string | null
  createdAt: string
  updatedAt: string
  messages?: EmailMessageDto[]
  events?: EmailEventDto[]
}

export interface EmailFollowupDto {
  id: string
  conversationId: string
  leadId: string
  leadName: string
  subject: string | null
  sequence: number
  scheduledAt: string
  status: FollowupStatus
  messageId: string | null
  note: string | null
  createdAt: string
  updatedAt: string
}

export interface EmailUnmatchedDto {
  id: string
  fromEmail: string
  subject: string
  body: string
  reason: string
  status: 'pending' | 'linked' | 'discarded'
  createdAt: string
}

export interface EmailUsageDto {
  sent: number
  accepted: number
  delivered: number
  failed: number
  hardBounces: number
  complaints: number
  replies: number
  unsubscribes: number
  pendingApprovals: number
  queuedFollowups: number
  suppressed: number
  unmatched: number
  /** Free-tier usage is not billed; any figure is an estimate. */
  estimatedCost: { amount: number; currency: string; basis: string }
}

export interface EmailSettingsResponse {
  settings: EmailSettingsDto
  provider: EmailProviderState
  dnsRecords: DnsRecordDto[]
  schedulerConfigured: boolean
  testRecipient: string | null
  usage: EmailUsageDto
  canSend: boolean
  blockedReason: string | null
}

export interface EmailConversationListResponse {
  conversations: EmailConversationDto[]
  usage: EmailUsageDto
}

export interface EmailMessageListResponse {
  messages: EmailMessageDto[]
}

export const domainStatusLabel = (value: string): string =>
  DOMAIN_STATUSES.find((entry) => entry.value === value)?.label ?? value
export const messageStatusLabel = (value: string): string =>
  MESSAGE_STATUSES.find((entry) => entry.value === value)?.label ?? value
export const followupStatusLabel = (value: string): string =>
  FOLLOWUP_STATUSES.find((entry) => entry.value === value)?.label ?? value
export const classificationLabel = (value: string | null): string =>
  REPLY_CLASSIFICATIONS.find((entry) => entry.value === value)?.label ?? 'Not classified'

/** Body text -> safe HTML. Everything is escaped; blank lines become paragraphs. */
export function emailTextToHtml(text: string): string {
  const escaped = text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
  const paragraphs = escaped
    .split(/\n{2,}/)
    .map((block) => `<p>${block.replace(/\n/g, '<br />')}</p>`)
    .join('')
  return `<!doctype html><html><body style="font-family: Arial, sans-serif; line-height: 1.55; color: #18181b;">${paragraphs}</body></html>`
}

/** Strips HTML a user may have pasted, so the message body stays plain text. */
export function plainTextFrom(input: string): string {
  return input
    .replace(/<[^>]*>/g, ' ')
    .replace(/\r\n/g, '\n')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{4,}/g, '\n\n\n')
    .trim()
}

/** Headers must never carry a newline: that is header injection. */
export function headerSafe(value: string): string {
  return value.replace(/[\r\n]+/g, ' ').trim()
}
