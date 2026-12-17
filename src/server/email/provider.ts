// Provider-neutral email transport. Exactly one live adapter is implemented
// (Resend) plus an explicit simulation adapter. Adding another provider means
// adding an adapter here; the rest of the system never imports a provider SDK.
//
// Secrets come from Worker secrets, never the database or the browser.
import type { EmailProviderState, EmailSettingsDto } from '../../shared/email'
import type { Env } from '../env'
import { ApiError } from '../http/errors'

export interface OutboundEmail {
  fromName: string
  fromEmail: string
  replyTo: string | null
  to: string
  cc: string | null
  subject: string
  text: string
  html: string
  inReplyTo: string | null
  references: string | null
}

export interface ProviderSendResult {
  accepted: true
  providerMessageId: string
}

export const emailProviderState = (env: Env, settings: EmailSettingsDto): EmailProviderState => {
  if (settings.domainStatus === 'suspended') {
    return {
      provider: settings.provider,
      label: settings.provider === 'resend' ? 'Resend' : 'Simulation',
      mode: 'suspended',
      configured: false,
      note: 'Sending is suspended in the email settings.',
    }
  }
  if (settings.provider === 'test') {
    return {
      provider: 'test',
      label: 'Simulation',
      mode: 'simulation',
      configured: true,
      note: 'Simulation mode: the provider accepts the message in the database, but no email leaves the server and no delivery is ever reported.',
    }
  }
  const key = (env.EMAIL_API_KEY ?? '').trim()
  return {
    provider: 'resend',
    label: 'Resend',
    mode: key ? 'live' : 'unconfigured',
    configured: Boolean(key),
    note: key
      ? 'Resend is configured. Only messages the provider accepts are marked accepted; delivery requires a provider webhook event.'
      : 'EMAIL_API_KEY is missing, so Resend cannot send. Sending stays blocked until the key is added as a Worker secret.',
  }
}

const headerSafe = (value: string): string => value.replace(/[\r\n]+/g, ' ').trim()

/** Local QA only. The override is ignored outside development. */
const resendBaseUrl = (env: Env): string =>
  env.APP_ENV === 'development' ? (env.EMAIL_API_BASE_URL ?? '').trim().replace(/\/+$/, '') || 'https://api.resend.com' : 'https://api.resend.com'

async function sendWithResend(env: Env, email: OutboundEmail): Promise<ProviderSendResult> {
  const key = (env.EMAIL_API_KEY ?? '').trim()
  if (!key) throw new ApiError(503, 'provider_not_configured', 'EMAIL_API_KEY is not configured, so email cannot be sent.')
  const headers: Record<string, string> = {}
  if (email.inReplyTo) headers['In-Reply-To'] = headerSafe(email.inReplyTo)
  if (email.references) headers['References'] = headerSafe(email.references)
  const response = await fetch(`${resendBaseUrl(env)}/emails`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      from: `${headerSafe(email.fromName)} <${headerSafe(email.fromEmail)}>`,
      to: [headerSafe(email.to)],
      ...(email.cc ? { cc: [headerSafe(email.cc)] } : {}),
      ...(email.replyTo ? { reply_to: headerSafe(email.replyTo) } : {}),
      subject: headerSafe(email.subject),
      text: email.text,
      html: email.html,
      ...(Object.keys(headers).length ? { headers } : {}),
    }),
  })
  const body = (await response.json().catch(() => null)) as { id?: string; message?: string } | null
  if (!response.ok || !body?.id) {
    // Never surface the API key or the raw provider body to the browser.
    throw new ApiError(502, 'provider_rejected', `The email provider rejected the message (${response.status}).`)
  }
  return { accepted: true, providerMessageId: body.id }
}

/**
 * Sends through the configured adapter. `test` is a simulation: it records an
 * acceptance id and nothing else. Anything that throws must leave the message
 * unsent and retryable.
 */
export async function sendViaProvider(env: Env, settings: EmailSettingsDto, email: OutboundEmail): Promise<ProviderSendResult> {
  if (!settings.fromEmail || !settings.fromName) {
    throw new ApiError(409, 'sender_incomplete', 'Configure the sender name and email before sending.')
  }
  if (settings.provider === 'test') {
    return { accepted: true, providerMessageId: `sim-${crypto.randomUUID()}` }
  }
  if (settings.provider === 'resend') return sendWithResend(env, email)
  throw new ApiError(503, 'provider_not_configured', 'No email provider is configured for sending.')
}

// --- Webhook verification -------------------------------------------------

const encoder = new TextEncoder()

const toHex = (bytes: ArrayBuffer): string =>
  Array.from(new Uint8Array(bytes), (byte) => byte.toString(16).padStart(2, '0')).join('')

async function hmac(secret: string, payload: string): Promise<ArrayBuffer> {
  const key = await crypto.subtle.importKey('raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  return crypto.subtle.sign('HMAC', key, encoder.encode(payload))
}

function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false
  let diff = 0
  for (let i = 0; i < a.length; i += 1) diff |= a.charCodeAt(i) ^ b.charCodeAt(i)
  return diff === 0
}

const secrets = (env: Env): string[] =>
  [env.EMAIL_WEBHOOK_SECRET, env.EMAIL_UNSUBSCRIBE_SECRET].map((value) => (value ?? '').trim()).filter(Boolean)

/** Generic HMAC over the exact raw body, used by the simulation adapter. */
export async function verifyGenericSignature(env: Env, rawBody: string, signature: string): Promise<boolean> {
  if (!signature) return false
  for (const secret of secrets(env)) {
    const expected = toHex(await hmac(secret, rawBody))
    if (timingSafeEqual(signature.replace(/^sha256=/i, '').toLowerCase(), expected)) return true
  }
  return false
}

/** Resend signs webhooks with Svix: whsec_<base64>, HMAC-SHA256 over id.timestamp.body. */
export async function verifySvixSignature(
  env: Env,
  rawBody: string,
  headers: { id: string | null; timestamp: string | null; signature: string | null },
): Promise<boolean> {
  const secret = (env.EMAIL_WEBHOOK_SECRET ?? '').trim()
  if (!secret || !headers.id || !headers.timestamp || !headers.signature) return false
  const timestamp = Number(headers.timestamp)
  // Reject a replayed old delivery (Svix recommends five minutes).
  if (!Number.isFinite(timestamp) || Math.abs(Date.now() / 1000 - timestamp) > 300) return false
  const rawKey = secret.startsWith('whsec_') ? secret.slice(6) : secret
  let keyBytes: Uint8Array
  try {
    keyBytes = Uint8Array.from(atob(rawKey), (char) => char.charCodeAt(0))
  } catch {
    keyBytes = encoder.encode(rawKey)
  }
  const keyData = new Uint8Array(keyBytes).buffer as ArrayBuffer
  const key = await crypto.subtle.importKey('raw', keyData, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  const digest = await crypto.subtle.sign('HMAC', key, encoder.encode(`${headers.id}.${headers.timestamp}.${rawBody}`))
  const expected = btoa(String.fromCharCode(...new Uint8Array(digest)))
  return headers.signature
    .split(' ')
    .some((part) => part.startsWith('v1,') && timingSafeEqual(part.slice(3), expected))
}

// --- Normalised event shape ----------------------------------------------

export type NormalisedEventType =
  | 'accepted'
  | 'sent'
  | 'delivered'
  | 'deferred'
  | 'soft_bounce'
  | 'hard_bounce'
  | 'complaint'
  | 'rejected'
  | 'failed'
  | 'inbound'
  | 'unsubscribe'

export interface NormalisedEvent {
  eventId: string
  type: NormalisedEventType
  providerMessageId: string | null
  /**
   * Resend received-email ID (data.email_id on email.received). The webhook
   * carries only metadata; the body and thread headers must be fetched from
   * GET /emails/receiving/{id} with the API key.
   */
  receivedEmailId: string | null
  /** Resend outbound email ID (data.email_id on email.delivered/bounced/complained). */
  emailId: string | null
  occurredAt: string
  message: {
    from: string
    to: string
    subject: string
    text: string
    /** HTML body when the provider fetch returned one. Stored as-is (escaped on render). */
    html: string
    internetMessageId: string | null
    inReplyTo: string | null
    references: string | null
    /** True when the body/headers came from the provider API, not the webhook metadata. */
    fetched: boolean
  } | null
}

const TYPE_MAP: Record<string, NormalisedEventType> = {
  accepted: 'accepted',
  sent: 'sent',
  delivered: 'delivered',
  'email.delivered': 'delivered',
  'email.sent': 'sent',
  'email.delivery_delayed': 'deferred',
  deferred: 'deferred',
  soft_bounce: 'soft_bounce',
  'email.bounced': 'hard_bounce',
  'email.complained': 'complaint',
  'email.failed': 'failed',
  'email.received': 'inbound',
  hard_bounce: 'hard_bounce',
  complaint: 'complaint',
  rejected: 'rejected',
  failed: 'failed',
  inbound: 'inbound',
  unsubscribe: 'unsubscribe',
}

/**
 * Maps a provider payload to the internal event. Unknown event names are
 * refused rather than guessed, so they can be inspected and the adapter fixed.
 */
/** Resend sends address fields as arrays; the simulation sent plain strings. Accept both. */
const headerString = (value: unknown): string => {
  if (typeof value === 'string') return value
  if (Array.isArray(value)) return value.map((entry) => (typeof entry === 'string' ? entry : '')).filter(Boolean).join(', ')
  return ''
}

/** Address inside `Name <addr>` (or a bare address). Never trusts the display name. */
export const addressOnly = (value: string): string => {
  const match = value.match(/<([^<>]+)>\s*$/)
  return (match ? match[1] : value).trim().toLowerCase()
}

/**
 * Fetches one received email from Resend and shapes it like the simulation's
 * webhook message. Throws ApiError 503 when no key is set, 502 on a provider
 * failure or an empty body, so the webhook caller can ask Resend to retry
 * instead of silently dropping the reply. No secret is ever put in the error.
 */
export async function fetchReceivedEmail(env: Env, receivedEmailId: string): Promise<NonNullable<NormalisedEvent['message']>> {
  const key = (env.EMAIL_API_KEY ?? '').trim()
  if (!key) throw new ApiError(503, 'provider_not_configured', 'EMAIL_API_KEY is not configured, so inbound email cannot be fetched.')
  const response = await fetch(`${resendBaseUrl(env)}/emails/receiving/${encodeURIComponent(receivedEmailId)}`, {
    method: 'GET',
    headers: { Authorization: `Bearer ${key}` },
  })
  if (!response.ok) {
    throw new ApiError(502, 'provider_rejected', `The email provider could not return the received email (${response.status}).`)
  }
  const body = (await response.json().catch(() => null)) as Record<string, unknown> | null
  if (!body || (typeof body !== 'object' && !Array.isArray(body))) {
    throw new ApiError(502, 'provider_rejected', 'The email provider returned an unreadable received email.')
  }
  const fetched = normaliseReceivedEmail(body)
  if (!fetched || (!fetched.text.trim() && !fetched.html.trim())) {
    throw new ApiError(502, 'provider_rejected', 'The email provider returned a received email with no readable body.')
  }
  return fetched
}

/**
 * Maps a Resend GET /emails/receiving/{id} body to the internal message shape.
 * Thread headers live in `headers` (lowercase keys); the RFC Message-ID is
 * `message_id`. `text` may be null when the mail carried HTML only.
 */
export function normaliseReceivedEmail(body: Record<string, unknown>): NonNullable<NormalisedEvent['message']> | null {
  const str = (value: unknown): string => (typeof value === 'string' ? value : '')
  const headers = (body.headers && typeof body.headers === 'object' ? body.headers : {}) as Record<string, unknown>
  const header = (name: string): string => headerString(headers[name])
  const from = addressOnly(header('from') || headerString(body.from))
  const to = addressOnly(headerString(body.to) || headerString(body.received_for))
  if (!from) return null
  const html = str(body.html)
  const text = str(body.text)
  return {
    from,
    to,
    subject: str(body.subject),
    text: text.trim() ? text : htmlToText(html),
    html,
    internetMessageId: str(body.message_id) || header('message-id') || null,
    inReplyTo: header('in-reply-to') || null,
    references: header('references') || null,
    fetched: true,
  }
}

/** Small, dependency-free HTML-to-text for HTML-only inbound mail. */
function htmlToText(html: string): string {
  if (!html) return ''
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|tr|h[1-6])>/gi, '\n\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .replace(/[ \t]{2,}/g, ' ')
    .trim()
}

export function normaliseEvent(body: Record<string, unknown>): NormalisedEvent | null {
  const rawType = typeof body.type === 'string' ? body.type : ''
  const type = TYPE_MAP[rawType]
  if (!type) return null
  const data = (body.data && typeof body.data === 'object' ? body.data : body) as Record<string, unknown>
  const str = (value: unknown): string => (typeof value === 'string' ? value : '')
  const svix = typeof body.eventId === 'string' ? body.eventId : ''
  const resendEmailId = str(data.email_id) || str(data.id) || str(data.emailId) || ''
  const eventId = svix || str(body.id) || str(data.event_id) || (type === 'inbound' ? `resend-received:${resendEmailId}` : resendEmailId) || ''
  if (!eventId) return null
  const providerMessageId = str(body.providerMessageId) || resendEmailId || null
  const receivedEmailId = type === 'inbound' ? resendEmailId || null : null
  const rawMessage = (body.message && typeof body.message === 'object' ? body.message : data.message) as
    | Record<string, unknown>
    | undefined
  // A Resend email.received webhook has no nested message: the metadata sits on
  // `data` itself (from/to/subject/message_id). Accept that shape too, but mark
  // it NOT fetched so the caller knows the body still has to be downloaded.
  const metadata = !rawMessage && (typeof data.from === 'string' || Array.isArray(data.to))
    ? (data as Record<string, unknown>)
    : rawMessage
  const headers = (metadata && typeof metadata.headers === 'object' && metadata.headers ? metadata.headers : {}) as Record<string, unknown>
  const headerOf = (name: string): string => headerString(headers[name])
  const message = metadata
    ? {
        from: addressOnly(str(metadata.from) || headerOf('from')),
        to: addressOnly(headerString(metadata.to) || headerString(metadata.received_for)),
        subject: str(metadata.subject),
        text: str(metadata.text),
        html: str(metadata.html),
        internetMessageId:
          str(metadata.internetMessageId) || str(metadata.messageId) || str(metadata.message_id) || headerOf('message-id') || null,
        inReplyTo: str(metadata.inReplyTo) || headerOf('in-reply-to') || null,
        references: str(metadata.references) || headerOf('references') || null,
        fetched: false,
      }
    : null
  return {
    eventId,
    type,
    providerMessageId,
    receivedEmailId,
    emailId: type === 'inbound' ? null : resendEmailId || null,
    occurredAt: str(body.occurredAt) || str(body.created_at) || str(data.created_at) || new Date().toISOString(),
    message,
  }
}
