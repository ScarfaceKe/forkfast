import type { WhatsAppConnectionStatus, WhatsAppMessageType } from '../../shared/whatsapp'
import { normalisePhone, phoneToJid, WHATSAPP_OPT_OUT_PATTERNS } from '../../shared/whatsapp'
import { classifyReply } from '../email/service'
import { recordAudit } from '../audit/log'
import { getLead } from '../leads/repository'
import { getApprovedPreviewForLead } from '../demo/service'
import { ApiError } from '../http/errors'
import { enqueueJob } from '../jobs/queue'
import { all, first, isoIn, nowIso, run } from '../db/client'
import type { Env } from '../env'
import { isAiProvidersUnavailable, runAiTask } from '../ai'
import * as repo from './repository'


export const WHATSAPP_BODY_MAX = 4_000

// Automatic retry delays when the link preview photo cannot be made. The
// message stays queued and is tried again later. Nothing is sent without the
// photo. After the last retry it stays failed for a person to check.
export const PHOTO_RETRY_DELAYS_SECONDS = [60, 120, 300, 600]

export async function previewUrlForLead(env: Env, db: D1Database, leadId: string, phone?: string | null): Promise<string> {
  const origin = (env.APP_ORIGIN ?? '').trim().replace(/\/+$/, '') || 'https://myrestaurant.cc.cd'
  try {
    // A shop with its own phone number can have its own preview link.
    const normalized = phone ? normalisePhone(phone) : ''
    if (normalized) {
      const contact = await first<{ preview_id: string | null }>(
        db,
        'SELECT preview_id FROM whatsapp_contacts WHERE lead_id = ? AND phone = ?',
        leadId,
        normalized,
      )
      if (contact?.preview_id) {
        const own = await first<{ id: string }>(
          db,
          "SELECT id FROM demo_previews WHERE id = ? AND lead_id = ? AND status IN ('approved', 'shared')",
          contact.preview_id,
          leadId,
        )
        if (own) return `${origin}/demo/${own.id}`
      }
    }
    const approved = await getApprovedPreviewForLead(db, leadId)
    if (approved) return `${origin}/demo/${approved.id}`
  } catch {
    // Fall back to the generic preview if demo lookup fails.
  }
  return `${origin}/preview/${leadId}`
}

export async function whatsappPermission(db: D1Database, leadId: string): Promise<{ ok: boolean; detail: string }> {
  const row = await first<{ status: string; channels: string; withdrawn_at: string | null }>(db, 'SELECT status, channels, withdrawn_at FROM lead_permissions WHERE lead_id = ?', leadId)
  if (!row) return { ok: false, detail: 'No communication permission is recorded for this business.' }
  let channels: string[] = []
  try { channels = JSON.parse(row.channels) as string[] } catch { channels = [] }
  if (row.withdrawn_at) return { ok: false, detail: 'Communication permission was withdrawn.' }
  if (row.status === 'do_not_contact') return { ok: false, detail: 'The business is marked do-not-contact.' }
  if (row.status !== 'whatsapp' && row.status !== 'multiple') return { ok: false, detail: 'WhatsApp contact permission is not recorded.' }
  if (!channels.includes('whatsapp')) return { ok: false, detail: 'Permission does not include WhatsApp.' }
  return { ok: true, detail: 'WhatsApp contact permission is recorded.' }
}

export async function connectionStatus(db: D1Database): Promise<repo.ConnectionRow> {
  return repo.getConnection(db)
}

export async function updateConnection(db: D1Database, patch: Parameters<typeof repo.updateConnection>[1]): Promise<void> {
  await repo.updateConnection(db, patch)
}

export async function ensureContact(db: D1Database, leadId: string, phone: string, jid: string, name = ''): Promise<repo.ContactRow> {
  const lead = await getLead(db, leadId)
  if (!lead) throw new ApiError(404, 'not_found', 'That lead does not exist.')
  return repo.ensureContact(db, leadId, phone, jid, name)
}

export async function ensureConversation(db: D1Database, leadId: string, phone: string, jid: string): Promise<repo.ConversationRow> {
  const contacts = await repo.contactsForLead(db, leadId)
  let contact = contacts.find((c) => c.phone === normalisePhone(phone))
  if (!contact) contact = await repo.ensureContact(db, leadId, phone, jid, '')
  const existing = await first<{ id: string }>(db, 'SELECT id FROM whatsapp_conversations WHERE lead_id = ? AND contact_id = ? ORDER BY updated_at DESC LIMIT 1', leadId, contact.id)
  if (existing) {
    const row = await repo.getConversationRow(db, existing.id)
    if (row) return row
  }
  return repo.createConversation(db, { leadId, contactId: contact.id, jid })
}

export async function createDraft(db: D1Database, adminId: string, input: { leadId: string; phone: string; body: string; aiGenerated?: boolean }): Promise<repo.MessageRow> {
  const lead = await getLead(db, input.leadId)
  if (!lead) throw new ApiError(404, 'not_found', 'That lead does not exist.')
  if (lead.archivedAt) throw new ApiError(409, 'lead_archived', 'Restore the lead before messaging it.')
  const phone = normalisePhone(input.phone)
  if (!phone) throw new ApiError(422, 'invalid_phone', 'A valid phone number is required.')
  const body = (input.body ?? '').trim()
  if (body.length < 1) throw new ApiError(422, 'validation_failed', 'Write a message before saving.')
  if (body.length > WHATSAPP_BODY_MAX) throw new ApiError(422, 'validation_failed', `Keep the message under ${WHATSAPP_BODY_MAX} characters.`)
  const permission = await whatsappPermission(db, lead.id)
  if (!permission.ok) throw new ApiError(409, 'permission_required', permission.detail)
  const suppressed = await repo.findSuppression(db, phone)
  if (suppressed) throw new ApiError(409, 'suppressed', 'This number is suppressed, so it cannot be messaged.')
  const contacts = await repo.contactsForLead(db, lead.id)
  const contact = contacts.find((c) => c.phone === phone)
  const jid = contact?.jid || phoneToJid(phone)
  const conversation = await ensureConversation(db, lead.id, phone, jid)
  const message = await repo.insertMessage(db, {
    conversationId: conversation.id,
    direction: 'outbound',
    status: 'draft',
    fromJid: '',
    toJid: jid,
    bodyText: body,
    aiGenerated: Boolean(input.aiGenerated),
    authorAdminId: adminId,
  })
  await repo.touchConversation(db, conversation.id, { lastMessageAt: nowIso() })
  return message
}

export async function approveMessage(db: D1Database, adminId: string, messageId: string): Promise<repo.MessageRow> {
  const message = await repo.getMessageRow(db, messageId)
  if (!message) throw new ApiError(404, 'not_found', 'That message does not exist.')
  if (message.direction !== 'outbound') throw new ApiError(409, 'not_approvable', 'Only an outgoing message can be approved.')
  if (!['draft', 'pending_approval', 'rejected'].includes(message.status)) throw new ApiError(409, 'not_approvable', 'This message has already been approved or sent.')
  await repo.updateMessageFields(db, messageId, { status: 'approved', approvedBy: adminId, approvedAt: nowIso() })
  const updated = await repo.getMessageRow(db, messageId)
  if (!updated) throw new ApiError(404, 'not_found', 'That message does not exist.')
  return updated
}

export async function queueMessageSend(db: D1Database, adminId: string, messageId: string): Promise<{ message: repo.MessageRow; queued: boolean }> {
  const message = await repo.getMessageRow(db, messageId)
  if (!message) throw new ApiError(404, 'not_found', 'That message does not exist.')
  if (message.direction !== 'outbound') throw new ApiError(409, 'not_sendable', 'Only an outgoing message can be sent.')
  if (['sent', 'delivered', 'read', 'queued', 'sending'].includes(message.status)) throw new ApiError(409, 'already_queued', 'This message is already queued or has been sent.')
  const conversation = await repo.getConversationRow(db, message.conversation_id)
  if (!conversation) throw new ApiError(404, 'not_found', 'The conversation is missing.')
  const lead = await getLead(db, conversation.lead_id)
  if (!lead) throw new ApiError(404, 'not_found', 'The linked business no longer exists.')
  const permission = await whatsappPermission(db, lead.id)
  if (!permission.ok) throw new ApiError(409, 'permission_required', permission.detail)
  const suppressed = await repo.findSuppression(db, normalisePhone(conversation.contact_phone ?? ''))
  if (suppressed) throw new ApiError(409, 'suppressed', 'This number is suppressed, so it cannot be messaged.')
  const conn = await repo.getConnection(db)
  if (conn.status !== 'connected') throw new ApiError(409, 'not_connected', 'WhatsApp is not connected. Connect it first.')
  await repo.updateMessageFields(db, messageId, { status: 'queued', error: null })
  // A fresh key for every queue action: an earlier failed job must not stop a
  // deliberate resend (the status check above already blocks double clicks).
  await enqueueJob(db, { type: 'whatsapp.send', payload: { messageId }, idempotencyKey: `whatsapp.send:${messageId}:${crypto.randomUUID()}`, maxAttempts: 3, priority: 40, createdBy: adminId })
  const queued = await repo.getMessageRow(db, messageId)
  if (!queued) throw new ApiError(404, 'not_found', 'That message does not exist.')
  await recordAudit(db, { action: 'whatsapp.queued', actor: { id: adminId, email: null }, entityType: 'whatsapp_message', entityId: messageId, metadata: { conversationId: message.conversation_id } })
  return { message: queued, queued: true }
}

export async function deliverMessage(env: Env, db: D1Database, messageId: string, options: { photoRetry?: number; photoRetryChainId?: string } = {}): Promise<repo.MessageRow> {
  const message = await repo.getMessageRow(db, messageId)
  if (!message) throw new ApiError(404, 'not_found', 'That message does not exist.')
  if (['sent', 'delivered', 'read'].includes(message.status)) return message
  // A message left in 'sending' means an earlier attempt reached WhatsApp but
  // no delivery confirmation came back. Sending it again would duplicate it in
  // the customer's chat, so stop here and let a person check the chat first.
  if (message.status === 'sending') {
    await repo.updateMessageFields(db, messageId, { status: 'failed', error: 'The send was not confirmed. Check the chat before you resend.' })
    return (await repo.getMessageRow(db, messageId)) ?? message
  }
  if (!['queued', 'approved'].includes(message.status)) throw new ApiError(409, 'not_sendable', `A message with status ${message.status} cannot be sent.`)
  const conversation = await repo.getConversationRow(db, message.conversation_id)
  if (!conversation) throw new ApiError(404, 'not_found', 'The conversation is missing.')
  // Re-check permission and opt-out immediately before sending. A queued
  // message must not go out after permission is withdrawn or a contact opts out.
  const permission = await whatsappPermission(db, conversation.lead_id)
  if (!permission.ok) {
    await repo.updateMessageFields(db, messageId, { status: 'failed', error: permission.detail.slice(0, 500) })
    throw new ApiError(409, 'permission_required', permission.detail)
  }
  const suppressed = await repo.findSuppression(db, normalisePhone(conversation.contact_phone ?? ''))
  if (suppressed) {
    await repo.updateMessageFields(db, messageId, { status: 'failed', error: 'This number is suppressed.' })
    throw new ApiError(409, 'suppressed', 'This number is suppressed, so it cannot be messaged.')
  }
  const conn = await repo.getConnection(db)
  if (conn.status !== 'connected' || !conn.service_url) throw new ApiError(409, 'not_connected', 'WhatsApp is not connected.')
  await repo.updateMessageFields(db, messageId, { status: 'sending' })
  const secret = (env.WHATSAPP_SERVICE_SECRET ?? '').trim()
  if (!secret) throw new ApiError(503, 'service_not_configured', 'WHATSAPP_SERVICE_SECRET is not configured.')
  const url = `${conn.service_url.replace(/\/+$/, '')}/send`
  const payload = { messageId, toJid: message.to_jid, text: message.body_text }
  const signature = await sign(secret, JSON.stringify(payload))
  const response = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${secret}`, 'X-My-Restaurant-Signature': signature }, body: JSON.stringify(payload) })
  const body = (await response.json().catch(() => null)) as { providerMessageId?: string; error?: string } | null
  if (!response.ok || !body?.providerMessageId) {
    const errorText = body?.error ?? `Service rejected the message (${response.status}).`
    // A missing link photo is temporary. Keep the message queued and try again
    // later. The message is never sent without the photo.
    const photoFailed = response.status === 502 && /link preview/i.test(errorText) && /photo/i.test(errorText)
    const retryIndex = Math.max(0, Math.floor(options.photoRetry ?? 0))
    if (photoFailed && retryIndex < PHOTO_RETRY_DELAYS_SECONDS.length) {
      const delaySeconds = PHOTO_RETRY_DELAYS_SECONDS[retryIndex]
      const minutes = Math.max(1, Math.round(delaySeconds / 60))
      const note = `${errorText} Automatic retry ${retryIndex + 1} of ${PHOTO_RETRY_DELAYS_SECONDS.length} in ${minutes} minute${minutes === 1 ? '' : 's'}.`
      await repo.updateMessageFields(db, messageId, { status: 'queued', error: note.slice(0, 500) })
      // Each retry chain gets its own id, so a manual requeue starts a new chain
      // with fresh keys. Inside one chain there is one retry job per step, so a
      // repeated call cannot make a second job for the same message.
      const chainId = (options.photoRetryChainId ?? '').trim() || crypto.randomUUID()
      await enqueueJob(db, {
        type: 'whatsapp.send',
        payload: { messageId, photoRetry: retryIndex + 1, photoRetryChainId: chainId },
        idempotencyKey: `whatsapp.send:${messageId}:photo-retry:${chainId}:${retryIndex + 1}`,
        runAt: isoIn(delaySeconds),
        maxAttempts: 3,
        priority: 40,
        createdBy: null,
      })
      await recordAudit(db, { action: 'whatsapp.photo_retry_scheduled', actor: { id: null, email: null }, entityType: 'whatsapp_message', entityId: messageId, metadata: { retry: retryIndex + 1, chainId, delaySeconds, error: errorText.slice(0, 300) } })
      return (await repo.getMessageRow(db, messageId)) ?? message
    }
    await repo.updateMessageFields(db, messageId, { status: 'failed', error: errorText.slice(0, 500) })
    throw new ApiError(502, 'service_rejected', body?.error ?? 'The WhatsApp service rejected the message.')
  }
  await repo.updateMessageFields(db, messageId, { status: 'sent', providerMessageId: body.providerMessageId, sentAt: nowIso(), error: null })
  await repo.touchConversation(db, message.conversation_id, { lastMessageAt: nowIso() })
  await repo.updateConnection(db, { lastOutgoingAt: nowIso() })
  await run(
    db,
    "UPDATE lead_sales_intelligence SET outreach_status = 'sent', updated_at = ? WHERE lead_id = ? AND outreach_status IN ('queued', 'draft_created', 'not_prepared')",
    nowIso(),
    conversation.lead_id,
  )
  await recordAudit(db, { action: 'whatsapp.sent', actor: { id: null, email: null }, entityType: 'whatsapp_message', entityId: messageId, metadata: { providerMessageId: body.providerMessageId } })
  const updated = await repo.getMessageRow(db, messageId)
  if (!updated) throw new ApiError(404, 'not_found', 'That message does not exist.')
  return updated
}

async function sign(secret: string, body: string): Promise<string> {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  const digest = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(body))
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('')
}

export function humanizeReply(text: string): string {
  const t = (text ?? '').trim()
  if (!t) return t
  // Occasionally drop the trailing full stop so the message reads like a
  // real person typing on WhatsApp rather than an AI.
  if (t.endsWith('.') && !t.endsWith('..')) {
    const code = t.split('').reduce((sum, ch) => sum + ch.charCodeAt(0), 0)
    if (code % 3 === 0) return t.slice(0, -1)
  }
  return t
}

const INBOUND_GREETING_RE = /\b(hi|hello|hey|hiya|jambo|habari|sasa|niaje|mambo)\b|\bgood\s+(morning|afternoon|evening)\b/i

// A message that only says thanks, bye, ok or an emoji is closing the chat.
// Answer it in a few words, or not at all if we already said goodbye.
export function isClosingOnly(text: string): boolean {
  const cleaned = (text ?? '')
    .replace(/[\p{Extended_Pictographic}\uFE0F\u200D]/gu, ' ')
    .replace(/[!.,?~'"-]/g, ' ')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim()
  if (!cleaned) return true
  if (cleaned.length > 40) return false
  // A plain greeting is not a goodbye. It must get a normal reply.
  if (/^(?:hi|hello|hey|hiya|jambo|habari|sasa|niaje|mambo|good\s+(?:morning|afternoon|evening|day))(?:\s+(?:there|dear|team|all|good\s+(?:morning|afternoon|evening)))*$/.test(cleaned)) return false
  return /^(?:(?:thank|thanks|thanx|you|u|so|much|a|lot|very|too|same|to|ok|okay|alright|noted|welcome|dear|my|friend|have|lovely|great|good|nice|day|week|and|blessings|asante|sana|karibu|cheers|bye|take|care)(?:\s+|$))+$/.test(cleaned)
}

// A plain greeting with no question or content. It must get a normal reply.
export function isPlainGreeting(text: string): boolean {
  const cleaned = (text ?? '')
    .replace(/[\p{Extended_Pictographic}\uFE0F\u200D]/gu, ' ')
    .replace(/[!.,?~'"-]/g, ' ')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim()
  return /^(?:hi|hello|hey|hiya|jambo|habari|sasa|niaje|mambo|good\s+(?:morning|afternoon|evening|day))(?:\s+(?:there|dear|team|all|good\s+(?:morning|afternoon|evening)))*$/.test(cleaned)
}

// Replies should match the customer's energy. When the customer does not greet
// us, the reply must not open with a greeting.
export function matchCustomerGreeting(reply: string, inboundText: string): string {
  const text = reply.trim()
  if (!text || INBOUND_GREETING_RE.test(inboundText ?? '')) return text
  const stripped = text
    .replace(/^(hi|hello|hey|hiya|jambo|habari|good\s+(morning|afternoon|evening))(\s+[A-Z][\w'-]*)?[\s,!.]*/i, '')
    .replace(/^thank you[\s,!.]*/i, '')
  if (!stripped || stripped === text) return text
  return stripped.charAt(0).toUpperCase() + stripped.slice(1)
}

export function generateReplyCandidates(input: {
  inboundText: string
  history: repo.MessageRow[]
  leadName: string
  category: string | null
  previewUrl: string
  stage: string
  classification: string
  shopLabel?: string | null
  hasMedia?: boolean
}): { candidates: string[]; selectedIndex: number; reasoning: string; risk: 'low' | 'high' } {
  const text = (input.inboundText ?? '').trim()
  const name = input.leadName || 'there'
  const shop = (input.shopLabel ?? '').trim()
  const preview = input.previewUrl
  const said = (input.history ?? []).map((m) => m.body_text ?? '').join('\n')
  const linkAlreadySent = Boolean(preview) && said.includes(preview)
  const priceAlreadySent = /(?:k\s?sh|kes)\s*5,?000/i.test(said)
  const websiteOwner = /\b(?:i|we)\s+(?:already\s+)?(?:have|got|built|made|own|run|use)\b[^.!?\n]{0,20}\b(?:website|web site|site|webpage|web page|online shop|online store)\b|\bmy\s+(?:own\s+)?(?:website|web site|site|webpage|web page)\b|\balready\s+(?:have|got|built|made)\b[^.!?\n]{0,20}\b(?:website|web site|site)\b|\bwe\s+do\s+have\b[^.!?\n]{0,15}\b(?:website|site)\b/i.test(text)
  const websiteLine = linkAlreadySent || !preview ? '' : ` Here is the website I built for you: ${preview}`
  const candidates: string[] = []
  let risk: 'low' | 'high' = 'low'
  let reasoning = 'Routine sales question; safe to answer automatically.'
  const push = (s: string) => { if (s && !candidates.includes(s)) candidates.push(s) }

  const photoOnly = Boolean(input.hasMedia) && !text
  if (photoOnly) {
    // The customer sent food photos with no caption. Say we got them, then ask
    // for the prices so the menu can go live.
    push('Got the photos, thank you 😊 Send me the prices for each item too, and I will put them on the menu so the site can go live.')
    push('Nice, I got the photos. Now send me the price for each item so I can finish the menu and take the website live.')
    push('Thanks, I see the photos. What are the prices? I need them for the menu before the site goes live.')
    risk = 'low'
    reasoning = 'Customer sent photos without a caption; ask for prices so the menu can go live.'
  } else if (isPlainGreeting(text)) {
    // A plain greeting is not a goodbye. Greet back lightly and move forward.
    const back = /good\s+morning/i.test(text) ? 'Good morning 😊' : /good\s+afternoon/i.test(text) ? 'Good afternoon 😊' : /good\s+evening/i.test(text) ? 'Good evening 😊' : 'Hey 😊'
    const next = linkAlreadySent
      ? 'Did you get a chance to look at the website I sent?'
      : `I made a website for your business with an example menu and online ordering that takes M-Pesa: ${preview}`
    push(`${back} ${next}`)
    push(`${back} Hope you are well. ${next}`)
    push(`${back} ${linkAlreadySent ? 'Have you seen the website I made for you?' : `I built a website for you with an example menu and M-Pesa ordering: ${preview}`}`)
    risk = 'low'
    reasoning = 'Customer sent a plain greeting; greet back and ask about the website.'
  } else if (isClosingOnly(text)) {
    // The customer is only saying thanks or bye. Keep it very short.
    push('😊')
    push('Anytime 😊')
    push('Take care 😊')
    risk = 'low'
    reasoning = 'Customer is closing the chat; reply very short.'
  } else if (websiteOwner) {
    // The customer already has a website. Do not argue or put their site down.
    // Be warm, find the gap (ordering and M-Pesa) and invite them to compare.
    const look = linkAlreadySent ? 'Take a look at the one I sent and tell me if your current site does that.' : `Here is the website I made: ${preview}`
    push(`That is great to hear, ${name}. Quick question, can your customers order and pay with M-Pesa right on the site? That is the part we add. The one I made is simple: menu, order, pay, and the order comes straight to you. ${look}`)
    push(`Nice, good to know. I am not saying your site is bad at all. What is different is the ordering: your customer picks from the menu and pays with M-Pesa in a few taps. ${linkAlreadySent ? 'Have a look at the one I sent and tell me what you think.' : `Here is the website I made: ${preview}`}`)
    push(`Glad you already have one. Most sites only show photos and a phone number. Ours takes the order and the M-Pesa payment right there, so you do not have to follow up. Tell me what yours can do and I will tell you the difference.`)
    risk = 'low'
    reasoning = 'Customer already has a website; reply warmly and show the difference.'
  } else if (/\b(price|cost|how much|charges?|fee|pay)\b/i.test(text) && !/\b(mpesa|m-pesa)\b/i.test(text)) {
    if (priceAlreadySent) {
      push(`It is the same price I shared earlier, ${name}. Nothing has changed. Tell me if you want to go ahead and I will start with your menu`)
      push(`Same as I said earlier, ${name}. Setup and monthly stay the same. Let me know if you are ready to start`)
      push(`The price has not changed, ${name}. Say the word and I will get the website ready`)
    } else {
      push(`Sure, ${name}. Setup is KSh 5,000 and it is KSh 5,000 a month after that, so KSh 10,000 to start (setup plus the first month). That covers the website, an example menu and online ordering with M-Pesa.${websiteLine}`)
      push(`Setup is KSh 5,000, then KSh 5,000 a month after that. You pay KSh 10,000 to start (setup plus the first month) for the website with online ordering and M-Pesa.${websiteLine}`)
      push(`It costs KSh 5,000 to set up and KSh 5,000 a month after that. The website includes an example menu, online ordering and M-Pesa.${websiteLine}`)
    }
  } else if (/\b(mpesa|m-pesa|payment)\b/i.test(text)) {
    push(`Yes, M-Pesa is part of the online ordering on the website, ${name}. Customers pay when they order and you receive the money directly.${websiteLine}`)
    push(`M-Pesa payments are built into the website, ${name}. Customers order and pay on the site.${websiteLine}`)
    push(`The website takes orders and M-Pesa payments from your customers, ${name}.${websiteLine}`)
  } else if (/\b(interested|i like|like it|like the website|looks good|sounds good|love it|yes|great|nice)\b/i.test(text)) {
    push(`Glad you like it, ${name}. To go live, just send me your menu with prices and a few photos of your food. I will set up the rest.`)
    push(`Nice, ${name}. Send your menu with prices and some food photos here, and I will get the website ready to go live.`)
    push(`Great to hear, ${name}. The next step is simple: send your menu and a few food photos. I will handle the rest.`)
  } else if (shop && /\b(where|location|address|directions|visit|shop|branch|directions)\b/i.test(text)) {
    push(`The website is for your ${shop}, ${name}. Customers can order from it and pay with M-Pesa.${websiteLine}`)
    push(`Yes, this is for the ${shop}, ${name}. The website shows the example menu and takes M-Pesa orders.${websiteLine}`)
    push(`This chat is for the ${shop}, ${name}. The website is set up for that shop.${websiteLine}`)
  } else if (/\b(design|change|colour|color|brand|logo|photo|photos)\b/i.test(text)) {
    push(`We use your branding, colours and food photos, ${name}, so the website feels like your business. You can ask for changes before it goes live.${websiteLine}`)
    push(`Your logo, colours and menu photos go on the website, ${name}. Changes are possible before launch.${websiteLine}`)
    push(`The website carries your brand and food photos, ${name}. We adjust the design before launch.${websiteLine}`)
  } else if (/\b(example|demo|see|show|look|link|website)\b/i.test(text)) {
    push(linkAlreadySent ? `The website is the same one I sent earlier, ${name}. Take your time and tell me what you think.` : `Here is the website I built for your business, ${name}: ${preview}. Take a look and tell me what you think.`)
    push(linkAlreadySent ? `It is the same website from my earlier message, ${name}. I am happy to adjust anything you want.` : `Have a look at the website here, ${name}: ${preview}. I can adjust it if needed.`)
    push(linkAlreadySent ? `Same website as before, ${name}. Let me know what you think.` : `This is the website I put together for you, ${name}: ${preview}. Let me know your thoughts.`)
  } else if (/\b(how (does|do|it) work|how work)\b/i.test(text)) {
    push(`Customers open your website, pick items from the menu and pay with M-Pesa. You get the order and prepare it, ${name}.${websiteLine}`)
    push(`It is a website with a menu and online ordering, ${name}. The menu is an example for now, and we replace it with your real menu when you send it. Customers choose their food, pay with M-Pesa and you receive the order.${websiteLine}`)
    push(`Simple: the website shows the menu, customers order and pay with M-Pesa, and you confirm the order, ${name}.${websiteLine}`)
  } else if (/\b(not interested|no thanks|no thank you|don't want|do not want)\b/i.test(text)) {
    push(`No problem at all, ${name}. Thanks for your time. I will not message again.`)
    push(`Understood, ${name}. No worries, and I will stop messaging.`)
    push(`Fair enough, ${name}. Wishing you well.`)
  } else if (/\b(call me|phone me|ring me)\b/i.test(text)) {
    push(`Of course, ${name}. What time works best for a quick call?`)
    push(`Happy to call, ${name}. Share a good time and number.`)
    push(`Sure, ${name}. When is convenient for a call?`)
  } else if (/\b(more info|more information|details|send more)\b/i.test(text)) {
    push(`Happy to share more, ${name}.${websiteLine || ' Ask me anything about the website.'}`)
    push(`Sure, ${name}. Ask me anything about the website.${websiteLine}`)
    push(`I can explain more, ${name}.${websiteLine}`)
  } else if (/\b(think|later|will get back|consider)\b/i.test(text)) {
    push(`No rush, ${name}. Take your time.${websiteLine} Let me know when you are ready.`)
    push(`Sure, ${name}. No pressure at all. Tell me when you are ready.${websiteLine}`)
    push(`Take your time, ${name}. I will check in later.${websiteLine}`)
  } else if (/\b(bakery|cake|pizza|restaurant|cafe|hotel|kibanda|choma|nyama)\b/i.test(text)) {
    push(`Yes, we build websites like this for food businesses, ${name}.${websiteLine}`)
    push(`We do, ${name}.${websiteLine}`)
    push(`Absolutely, ${name}.${websiteLine}`)
  } else {
    push(`Thanks for your reply, ${name}.${websiteLine} What would you like to know?`)
    push(`Got it, ${name}.${websiteLine} Happy to answer any questions.`)
    push(`Noted, ${name}.${websiteLine}`)
    risk = 'high'
    reasoning = 'Unclear intent; flagged for review.'
  }

  // Ready to proceed / negotiation / legal -> high risk
  if (/\b(ready|proceed|contract|legal|complain|refund|discount|negotiate)\b/i.test(text)) {
    risk = 'high'
    reasoning = 'May need human attention (commitment/negotiation).'
  }
  if (input.classification === 'unclear' && !websiteOwner && !isPlainGreeting(text)) {
    risk = 'high'
    reasoning = 'Unclear intent; flagged for review.'
  }

  // Ensure 3-4 candidates
  while (candidates.length < 3) push(`Thanks, ${name}.${websiteLine}`)
  const trimmed = candidates.slice(0, 4)
  const humanized = trimmed.map((entry) => matchCustomerGreeting(humanizeReply(entry), text))
  const selectedIndex = 0
  return { candidates: humanized, selectedIndex, reasoning, risk }
}

const WHATSAPP_REPLY_SCHEMA = {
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

export async function generateReplyCandidatesWithAi(
  env: Env,
  db: D1Database,
  input: {
    inboundText: string
    history: repo.MessageRow[]
    leadName: string
    category: string | null
    previewUrl: string
    stage: string
    classification: string
    businessFacts?: string[]
    products?: { name: string; price?: string }[]
    shopLabel?: string | null
    hasMedia?: boolean
  },
): Promise<{ candidates: string[]; selectedIndex: number; reasoning: string; risk: 'low' | 'high'; aiUsed: boolean; fallbackUsed: boolean }> {
  const deterministic = generateReplyCandidates(input)
  const photoOnly = Boolean(input.hasMedia) && !(input.inboundText ?? '').trim()
  if (photoOnly) {
    return {
      candidates: deterministic.candidates,
      selectedIndex: 0,
      reasoning: deterministic.reasoning,
      risk: 'low',
      aiUsed: false,
      fallbackUsed: false,
    }
  }
  if (isPlainGreeting(input.inboundText ?? '')) {
    return {
      candidates: deterministic.candidates,
      selectedIndex: 0,
      reasoning: deterministic.reasoning,
      risk: 'low',
      aiUsed: false,
      fallbackUsed: false,
    }
  }
  const closingOnly = isClosingOnly(input.inboundText ?? '')
  if (closingOnly) {
    // One short closing reply is enough. If the customer keeps thanking us,
    // stop the loop and leave it for a person.
    const closingInbound = (input.history ?? []).filter((m) => m.direction === 'inbound' && isClosingOnly(m.body_text ?? '')).length
    const repeated = closingInbound >= 2
    return {
      candidates: deterministic.candidates,
      selectedIndex: 0,
      reasoning: repeated ? 'Customer already thanked us; no more replies needed.' : 'Customer is closing the chat; reply very short.',
      risk: repeated ? 'high' : 'low',
      aiUsed: false,
      fallbackUsed: false,
    }
  }
  // Safety: never call providers if not configured/available; fall back silently.
  try {
    const facts = (input.businessFacts ?? []).slice(0, 20)
    const products = (input.products ?? []).slice(0, 20).map((entry) => `${entry.name}${entry.price ? ` (${entry.price})` : ''}`)
    const transcript = (input.history ?? [])
      .slice(-12)
      .map((m) => `${m.direction === 'inbound' ? 'Customer' : 'My Restaurant'}: ${(m.body_text ?? '').replace(/\s+/g, ' ').trim()}`)
      .join('\n')
    const result = await runAiTask(env, db, {
      task: 'customer_reply',
      system:
        'You write short WhatsApp reply candidates for My Restaurant, which builds websites with online ordering for food businesses in Kenya. ' +
        'My Restaurant messaged this business first as a sales lead. Never write as if the customer contacted us first. ' +
        'Some leads have more than one shop, each with its own phone number. A shop label may be shown for this chat. This chat belongs to that shop only. Never mix up shops or branches of the same business, and use the shop label when you mention the shop or location. ' +
        'Never call it a demo or a preview. Always call it a website. ' +
        'The website has an example menu for now, not the customer\'s real menu. Never say the website has their menu. Say example menu. Ask them to send their menu with prices so the real menu can replace it. ' +
        'Pricing is always: setup fee KSh 5,000, then KSh 5,000 monthly, so KSh 10,000 to start (setup plus the first month). The website includes online ordering with M-Pesa. ' +
        'Share the price only when the customer asks about cost or when it has not been shared yet. Never ask the customer for the price again. ' +
        'Never repeat a price, link, question or fact that is already in the conversation history unless the customer asks for it again. ' +
        'If the customer says they like the website, do not resend the link and do not repeat the price. Move forward: ask for their menu with prices and a few food photos so the website can go live. ' +
        'Use only the verified business information, real prices and real product details supplied. ' +
        'Never invent availability, discounts, delivery promises or commercial commitments. ' +
        'Keep replies concise, natural and relevant. Avoid repetitive sales pitches. ' +
        'Gently win the customer over like a friendly salesperson. Be warm and human. Use their name, give a small honest compliment when it fits, and end with one simple question. Do not argue, pressure or put down their current website. ' +
        'If the customer raises a doubt, find the real concern, answer it warmly and simply, and show the value in one or two short lines. ' +
        'If the customer says they already have a website, say that is great. Ask if their site takes orders and M-Pesa payments. Explain what is different in one or two simple lines: a simple menu, customers order and pay with M-Pesa in a few taps, the order comes straight to them, and it is easy to update. Do not repeat the link if it was already sent, and do not repeat the price unless they ask. Set risk to low. ' +
        'Write like a real person texting on WhatsApp: short sentences, casual tone, sometimes skip the final full stop, no perfect punctuation every time, no AI disclaimer, no robotic phrases. ' +
        'Never open with Hi, Hello or Hey unless the customer greeted you in their latest message. If they did greet you, keep the greeting light and short. ' +
        'Match the customer\'s energy: if they send one or two words, answer in one or two short lines. A short answer like "Alright" gets a short, warm next step, not a paragraph. ' +
        'Never use stiff or formal lines like "That is wonderful to hear", "I will leave you to it" or "It sounds like you have a great setup". Do not put their name in every message. ' +
        'Escalate complaints, negotiations, uncertain questions and sensitive situations by setting risk to high. ' +
        'Return JSON only.',
      prompt:
        `Conversation so far:\n${transcript || 'No earlier messages. My Restaurant started this chat.'}\n` +
        `Latest inbound message: ${input.inboundText}\n` +
        `Lead: ${input.leadName}\nCategory: ${input.category ?? ''}\nShop for this chat: ${(input.shopLabel ?? '').trim() || 'not specified'}\nStage: ${input.stage}\nClassification: ${input.classification}\n` +
        `Website link: ${input.previewUrl}\n` +
        'Pricing (use these exact figures): setup KSh 5,000, monthly KSh 5,000, KSh 10,000 to start (setup plus first month). Includes online ordering with M-Pesa.\n' +
        `Verified facts: ${JSON.stringify(facts)}\n` +
        `Verified products/prices: ${JSON.stringify(products)}\n` +
        'Generate 3 or 4 candidate replies. Select the most appropriate for a routine, clearly understood question. ' +
        'Return JSON with candidates, selectedIndex, reasoning, risk.',
      jsonSchema: WHATSAPP_REPLY_SCHEMA as unknown as Record<string, unknown>,
      schemaName: 'forkfast_whatsapp_reply',
      maxOutputTokens: 600,
      temperature: 0.4,
    })
    const parsed = (result.json && typeof result.json === 'object' ? result.json : {}) as Record<string, unknown>
    const candidatesRaw = Array.isArray(parsed.candidates) ? parsed.candidates.filter((entry): entry is string => typeof entry === 'string' && entry.trim().length > 0) : []
    const candidates = [...new Set(candidatesRaw.map((entry) => matchCustomerGreeting(humanizeReply(entry.trim()), input.inboundText ?? '')))].slice(0, 4)
    const selectedIndex = typeof parsed.selectedIndex === 'number' ? Math.max(0, Math.min(candidates.length - 1, Math.floor(parsed.selectedIndex))) : 0
    const reasoning = typeof parsed.reasoning === 'string' ? parsed.reasoning.slice(0, 500) : deterministic.reasoning
    const risk = (parsed.risk === 'high' ? 'high' : 'low') as 'low' | 'high'
    if (candidates.length < 1) throw new Error('No AI candidates')
    // High-risk detection from inbound text overrides AI optimism.
    const text = input.inboundText ?? ''
    let finalRisk = risk
    if (/\b(complain|refund|discount|negotiate|legal|contract)\b/i.test(text)) finalRisk = 'high'
    const websiteOwner = /\b(?:i|we)\s+(?:already\s+)?(?:have|got|built|made|own|run|use)\b[^.!?\n]{0,20}\b(?:website|web site|site|webpage|web page|online shop|online store)\b|\bmy\s+(?:own\s+)?(?:website|web site|site|webpage|web page)\b|\balready\s+(?:have|got|built|made)\b[^.!?\n]{0,20}\b(?:website|web site|site)\b/i.test(text)
    if (websiteOwner && !/\b(complain|refund|discount|negotiate|legal|contract)\b/i.test(text)) finalRisk = 'low'
    return { candidates, selectedIndex, reasoning, risk: finalRisk, aiUsed: true, fallbackUsed: false }
  } catch (error) {
    if (isAiProvidersUnavailable(error)) {
      // providers unavailable: deterministic fallback, no delay
    }
    return { ...deterministic, aiUsed: false, fallbackUsed: true }
  }
}

export async function processInbound(env: Env, db: D1Database, input: {
  providerMessageId: string
  fromJid: string
  fromPhone: string
  toJid?: string
  body: string
  messageType: WhatsAppMessageType
  mediaStorageKey?: string | null
  mediaFileName?: string | null
  mediaContentType?: string | null
  mediaSizeBytes?: number | null
  messageTimestamp?: string | null
  fromMe?: boolean
}): Promise<{ action: string; conversationId?: string; unmatchedId?: string }> {
  const phone = normalisePhone(input.fromPhone || input.fromJid)
  const existing = await repo.findMessageByProviderId(db, input.providerMessageId)
  if (existing) return { action: 'duplicate' }

  const suppressed = await repo.findSuppression(db, phone)
  if (suppressed) {
    await recordAudit(db, { action: 'whatsapp.inbound_suppressed', entityType: 'whatsapp_message', entityId: null, metadata: { phone } })
    return { action: 'suppressed' }
  }

  const contact = await repo.contactByPhone(db, phone)
  let leadId: string | null = null
  let conversation: repo.ConversationRow | null = null
  if (contact) {
    leadId = contact.lead_id
    const convs = await repo.conversationsForPhone(db, phone)
    if (convs.length === 1) conversation = convs[0]
    else if (convs.length === 0) conversation = await repo.createConversation(db, { leadId, contactId: contact.id, jid: input.fromJid })
    else {
      const unmatchedId = await repo.insertUnmatched(db, { fromJid: input.fromJid, fromPhone: phone, body: input.body, messageType: input.messageType, reason: 'ambiguous_contact' })
      return { action: 'unmatched', unmatchedId }
    }
  }

  if (!conversation || !leadId) {
    const unmatchedId = await repo.insertUnmatched(db, { fromJid: input.fromJid, fromPhone: phone, body: input.body, messageType: input.messageType, reason: 'unknown_sender' })
    return { action: 'unmatched', unmatchedId }
  }

  let mediaId: string | null = null
  if (input.mediaStorageKey) {
    mediaId = await repo.insertMedia(db, { messageId: null, fileName: input.mediaFileName ?? 'media', contentType: input.mediaContentType ?? 'application/octet-stream', sizeBytes: input.mediaSizeBytes ?? 0, storageKey: input.mediaStorageKey })
  }

  const classifier = classifyReply(input.body ?? '')
  const isOptOut = WHATSAPP_OPT_OUT_PATTERNS.test(input.body ?? '') || classifier.classification === 'opt_out'

  const message = await repo.insertMessage(db, {
    conversationId: conversation.id,
    direction: 'inbound',
    status: 'received',
    fromJid: input.fromJid,
    toJid: input.toJid ?? '',
    bodyText: input.body ?? '',
    messageType: input.messageType,
    mediaId,
    providerMessageId: input.providerMessageId,
    fromMe: Boolean(input.fromMe),
    messageTimestamp: input.messageTimestamp ?? nowIso(),
    classification: classifier.classification,
  })
  await repo.updateMessageFields(db, message.id, { classificationConfidence: classifier.confidence })
  if (mediaId) await run(db, 'UPDATE whatsapp_media SET message_id = ? WHERE id = ?', message.id, mediaId)

  const stage = isOptOut ? 'opted_out' : classifier.classification === 'not_interested' ? 'not_interested' : classifier.classification === 'pricing' ? 'asking_price' : classifier.classification === 'wants_demo' || classifier.classification === 'more_info' || classifier.classification === 'interested' ? 'interested' : classifier.classification === 'meeting' ? 'ready_to_proceed' : classifier.classification === 'wrong_contact' || classifier.classification === 'unclear' ? 'needs_human' : 'awaiting_response'
  await repo.touchConversation(db, conversation.id, { status: isOptOut ? 'closed' : 'replied', stage, unread: 1, lastMessageAt: nowIso(), lastInboundAt: nowIso() })

  // Cancel follow-ups on reply
  await run(db, "UPDATE whatsapp_followups SET status = 'cancelled', note = ?, updated_at = ? WHERE conversation_id = ? AND status IN ('awaiting_approval', 'scheduled', 'paused')", 'Cancelled because the business replied.', nowIso(), conversation.id)

  if (isOptOut) {
    await repo.addSuppression(db, phone, 'opt_out', { source: 'whatsapp:inbound', note: 'Opt-out reply.' })
    await recordAudit(db, { action: 'whatsapp.opt_out', entityType: 'whatsapp_message', entityId: message.id, metadata: { phone, leadId } })
  }

  // Sales conversion state is updated only for the lead that owns this conversation.
  const conversionStatus = isOptOut
    ? 'opted_out'
    : classifier.classification === 'not_interested'
      ? 'not_interested'
      : classifier.classification === 'wants_demo' || classifier.classification === 'interested' || classifier.classification === 'pricing' || classifier.classification === 'more_info' || classifier.classification === 'meeting'
        ? 'interested'
        : 'replied'
  await run(
    db,
    "UPDATE lead_sales_intelligence SET conversion_status = ?, outreach_status = ?, updated_at = ? WHERE lead_id = ?",
    conversionStatus,
    isOptOut ? 'blocked_opted_out' : 'replied',
    nowIso(),
    leadId,
  )

  // Candidate generation + auto-reply
  const settings = await repo.getAutomationSettings(db)
  const lead = await getLead(db, leadId)
  const previewUrl = await previewUrlForLead(env, db, leadId, phone)

  // Gather verified business facts and real product details from the lead and
  // any approved research report. Only recorded facts are passed; nothing is
  // invented. Prices are included only when a report records them.
  const verifiedFacts: string[] = []
  if (lead?.businessName) verifiedFacts.push(`Business name: ${lead.businessName}`)
  if (lead?.category) verifiedFacts.push(`Category: ${lead.category}`)
  const shopLabel = (contact?.branch ?? '').trim() || null
  if (shopLabel) verifiedFacts.push(`Shop for this chat: ${shopLabel}. This chat belongs to the ${shopLabel} only. Never mix it up with another shop of this business.`)
  if (lead?.location) verifiedFacts.push(`Location: ${lead.location}`)
  if (lead?.town) verifiedFacts.push(`Town: ${lead.town}`)
  if (lead?.county) verifiedFacts.push(`County: ${lead.county}`)
  if (lead?.websiteUrl) verifiedFacts.push(`Website: ${lead.websiteUrl}`)
  else verifiedFacts.push('Website: none yet. My Restaurant built one for this business with an example menu.')
  if (lead?.offeringLabels?.length) verifiedFacts.push(`Products/services: ${lead.offeringLabels.join(', ')}`)
  verifiedFacts.push('Pricing: setup fee KSh 5,000, monthly KSh 5,000, KSh 10,000 to start (setup plus first month). Includes online ordering with M-Pesa.')
  const verifiedProducts: { name: string; price?: string }[] = (lead?.offeringLabels ?? []).map((name) => ({ name }))
  const approvedReport = await first<{ sections: string }>(db, "SELECT sections FROM research_reports WHERE lead_id = ? AND status = 'approved' ORDER BY version DESC LIMIT 1", leadId)
  if (approvedReport?.sections) {
    try {
      const sections = JSON.parse(approvedReport.sections) as { businessOverview?: { name?: string; location?: string; products?: string[] } }
      const overview = sections.businessOverview ?? {}
      if (overview.name) verifiedFacts.push(`Verified business name: ${overview.name}`)
      if (overview.location) verifiedFacts.push(`Verified location: ${overview.location}`)
      for (const product of overview.products ?? []) {
        if (product && !verifiedProducts.some((entry) => entry.name === product)) {
          verifiedProducts.push({ name: product })
        }
        if (product && !verifiedFacts.includes(`Product: ${product}`)) verifiedFacts.push(`Product: ${product}`)
      }
    } catch {
      // Ignore malformed report; deterministic fallback still applies.
    }
  }

  const candidates = await generateReplyCandidatesWithAi(env, db, {
    inboundText: input.body ?? '',
    history: await repo.messagesForConversation(db, conversation.id),
    leadName: lead?.businessName ?? '',
    category: lead?.category ?? null,
    previewUrl,
    stage,
    classification: classifier.classification,
    businessFacts: verifiedFacts,
    products: verifiedProducts,
    shopLabel,
    hasMedia: Boolean(input.mediaStorageKey) || ['image', 'video', 'document', 'sticker'].includes(input.messageType),
  })
  await repo.insertReplyCandidates(db, message.id, candidates.candidates, candidates.selectedIndex, candidates.candidates[candidates.selectedIndex], candidates.reasoning, false)

  const convRow = await repo.getConversationRow(db, conversation.id)
  const autoAllowed = !isOptOut && settings.autoReplyEnabled && !settings.pauseAll && !(convRow?.automation_paused === 1) && candidates.risk === 'low' && settings.allowedAutoTypes.includes('text')
  let autoSent = false
  if (autoAllowed) {
    const selected = candidates.candidates[candidates.selectedIndex]
    const outbound = await repo.insertMessage(db, {
      conversationId: conversation.id,
      direction: 'outbound',
      status: 'approved',
      fromJid: '',
      toJid: input.fromJid,
      bodyText: selected,
      messageType: 'text',
      aiGenerated: true,
      authorAdminId: null,
    })
    await repo.updateMessageFields(db, outbound.id, { approvedBy: 'system', approvedAt: nowIso() })
    await repo.touchConversation(db, conversation.id, { lastMessageAt: nowIso() })
    const conn = await repo.getConnection(db)
    if (conn.status === 'connected' && conn.service_url) {
      await repo.updateMessageFields(db, outbound.id, { status: 'queued' })
      await enqueueJob(db, { type: 'whatsapp.send', payload: { messageId: outbound.id }, idempotencyKey: `whatsapp.send:${outbound.id}`, maxAttempts: 3, priority: 40, createdBy: null })
      autoSent = true
    }
    await repo.insertReplyCandidates(db, message.id, candidates.candidates, candidates.selectedIndex, selected, candidates.reasoning, autoSent)
  }

  await repo.updateConnection(db, { lastIncomingAt: nowIso() })
  await recordAudit(db, { action: 'whatsapp.inbound', entityType: 'whatsapp_message', entityId: message.id, metadata: { conversationId: conversation.id, classification: classifier.classification, autoSent } })

  return { action: isOptOut ? 'stored_and_suppressed' : (autoSent ? 'stored_and_replied' : 'stored'), conversationId: conversation.id }
}

export async function updateMessageStatus(db: D1Database, providerMessageId: string, status: 'sent' | 'delivered' | 'read' | 'failed', timestamp?: string): Promise<void> {
  const message = await repo.findMessageByProviderId(db, providerMessageId)
  if (!message) return
  const patch: Record<string, unknown> = { status }
  if (status === 'sent') patch.sentAt = timestamp ?? nowIso()
  if (status === 'delivered') patch.deliveredAt = timestamp ?? nowIso()
  if (status === 'read') patch.readAt = timestamp ?? nowIso()
  await repo.updateMessageFields(db, message.id, patch as any)
}

export async function updateConnectionFromService(db: D1Database, payload: { status: WhatsAppConnectionStatus; phoneNumber?: string | null; displayName?: string | null; qrCode?: string | null; qrExpiresAt?: string | null; pairingCode?: string | null; pairingCodeExpiresAt?: string | null; lastError?: string | null; reconnectAttempts?: number; lastConnectedAt?: string | null; serviceUrl?: string | null }): Promise<void> {
  await repo.updateConnection(db, {
    status: payload.status,
    phoneNumber: payload.phoneNumber ?? null,
    displayName: payload.displayName ?? null,
    qrCode: payload.qrCode ?? null,
    qrExpiresAt: payload.qrExpiresAt ?? null,
    pairingCode: payload.pairingCode ?? null,
    pairingCodeExpiresAt: payload.pairingCodeExpiresAt ?? null,
    lastError: payload.lastError ?? null,
    reconnectAttempts: payload.reconnectAttempts ?? undefined,
    lastConnectedAt: payload.lastConnectedAt ?? null,
    serviceUrl: payload.serviceUrl ?? undefined,
  })
}

// Follow-ups
export async function scheduleFollowupSequence(db: D1Database, adminId: string, conversationId: string, leadId: string): Promise<string[]> {
  const settings = await repo.getAutomationSettings(db)
  if (!settings.autoFollowupEnabled) return []
  const conv = await repo.getConversationRow(db, conversationId)
  if (conv?.automation_paused) return []
  const ids: string[] = []
  const now = new Date()
  const firstDays = settings.followupFirstDays
  const secondDays = settings.followupFirstDays + settings.followupSecondDays
  for (const [seq, days] of [[1, firstDays], [2, secondDays]] as [number, number][]) {
    if (seq > settings.maxFollowups) break
    const scheduled = new Date(now.getTime() + days * 24 * 60 * 60 * 1000)
    const id = (await import('../db/client')).newId()
    await (await import('../db/client')).run(db, `INSERT INTO whatsapp_followups (id, conversation_id, lead_id, sequence, scheduled_at, status, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 'awaiting_approval', ?, ?, ?)`,
      id, conversationId, leadId, seq, scheduled.toISOString(), adminId, nowIso(), nowIso())
    ids.push(id)
  }
  return ids
}

export async function processFollowup(env: Env, db: D1Database, followupId: string): Promise<unknown> {
  const row = await first<{ id: string; conversation_id: string; lead_id: string; sequence: number; status: string; scheduled_at: string }>(db, 'SELECT * FROM whatsapp_followups WHERE id = ?', followupId)
  if (!row) throw new ApiError(404, 'not_found', 'Follow-up not found.')
  if (row.status !== 'scheduled' && row.status !== 'awaiting_approval') return { skipped: true, reason: 'not_due' }
  const conversation = await repo.getConversationRow(db, row.conversation_id)
  if (!conversation) return { skipped: true, reason: 'no_conversation' }
  if (conversation.automation_paused) return { skipped: true, reason: 'paused' }
  // reply check
  // cancel if replied
  // heuristic: if inbound count >= 1 and last message is inbound, cancel
  const lastMsg = await first<{ direction: string }>(db, "SELECT direction FROM whatsapp_messages WHERE conversation_id = ? ORDER BY created_at DESC LIMIT 1", row.conversation_id)
  if (lastMsg?.direction === 'inbound') {
    await run(db, "UPDATE whatsapp_followups SET status = 'cancelled', note = ?, updated_at = ? WHERE id = ?", 'Cancelled because the business replied.', nowIso(), followupId)
    return { skipped: true, reason: 'replied' }
  }
  const permission = await whatsappPermission(db, row.lead_id)
  if (!permission.ok) {
    await run(db, "UPDATE whatsapp_followups SET status = 'cancelled', note = ?, updated_at = ? WHERE id = ?", permission.detail, nowIso(), followupId)
    return { skipped: true, reason: 'no_permission' }
  }
  const suppressed = await repo.findSuppression(db, normalisePhone(conversation.contact_phone ?? ''))
  if (suppressed) {
    await run(db, "UPDATE whatsapp_followups SET status = 'cancelled', note = ?, updated_at = ? WHERE id = ?", 'Suppressed.', nowIso(), followupId)
    return { skipped: true, reason: 'suppressed' }
  }
  const conn = await repo.getConnection(db)
  if (conn.status !== 'connected') {
    await run(db, "UPDATE whatsapp_followups SET status = 'failed', note = ?, updated_at = ? WHERE id = ?", 'WhatsApp not connected.', nowIso(), followupId)
    return { skipped: true, reason: 'not_connected' }
  }
  const settings = await repo.getAutomationSettings(db)
  if (!settings.autoFollowupEnabled || settings.pauseAll) {
    await run(db, "UPDATE whatsapp_followups SET status = 'paused', note = ?, updated_at = ? WHERE id = ?", 'Automation paused.', nowIso(), followupId)
    return { skipped: true, reason: 'paused' }
  }
  // business hours check (avoid lunch window 12:00-14:00)
  const hour = new Date().getHours()
  const inLunch = hour >= 12 && hour < 14
  if (hour < settings.businessHoursStart || hour >= settings.businessHoursEnd || inLunch) {
    // reschedule +1 hour
    const next = new Date(Date.now() + 60 * 60 * 1000).toISOString()
    await run(db, "UPDATE whatsapp_followups SET scheduled_at = ?, updated_at = ? WHERE id = ?", next, nowIso(), followupId)
    return { skipped: true, reason: inLunch ? 'lunch_window' : 'outside_business_hours' }
  }
  const lead = await getLead(db, row.lead_id)
  const previewUrl = await previewUrlForLead(env, db, row.lead_id, conversation.contact_phone ?? null)
  const body = row.sequence === 1
    ? `Hi ${lead?.businessName ?? ''}, just checking if you had a chance to look at the website I built for you: ${previewUrl}. Happy to answer any questions.`
    : `One last follow-up from my side, ${lead?.businessName ?? ''}. If you would like the website live with online ordering and M-Pesa, just reply here. No pressure at all.`
  const message = await repo.insertMessage(db, {
    conversationId: row.conversation_id,
    direction: 'outbound',
    status: 'approved',
    fromJid: '',
    toJid: conversation.jid,
    bodyText: body,
    aiGenerated: true,
    authorAdminId: null,
  })
  await repo.updateMessageFields(db, message.id, { approvedBy: 'system', approvedAt: nowIso() })
  await run(db, "UPDATE whatsapp_followups SET message_id = ?, status = 'scheduled', updated_at = ? WHERE id = ?", message.id, nowIso(), followupId)
  await repo.updateMessageFields(db, message.id, { status: 'queued' })
  await enqueueJob(db, { type: 'whatsapp.send', payload: { messageId: message.id }, idempotencyKey: `whatsapp.send:${message.id}`, maxAttempts: 3, priority: 40, createdBy: null })
  await run(db, "UPDATE whatsapp_followups SET status = 'sent', updated_at = ? WHERE id = ?", nowIso(), followupId)
  return { sent: true, messageId: message.id }
}

export async function sendFirstContact(env: Env, db: D1Database, adminId: string, leadId: string, phone: string, options: { place?: string | null; branch?: string | null; body?: string | null } = {}): Promise<{ messageId: string; followups: string[]; variant: number }> {
  const lead = await getLead(db, leadId)
  if (!lead) throw new ApiError(404, 'not_found', 'That lead does not exist.')
  const permission = await whatsappPermission(db, leadId)
  if (!permission.ok) throw new ApiError(409, 'permission_required', permission.detail)
  const previewUrl = await previewUrlForLead(env, db, leadId, phone)
  const place = options.place !== undefined ? (options.place ?? '') : lead.town || lead.location || ''
  const where = place ? ` in ${place}` : ''
  const categoryRow = lead.category
    ? await first<{ label: string }>(db, "SELECT label FROM lead_categories WHERE kind = 'category' AND slug = ?", lead.category)
    : null
  const rawKind = (categoryRow?.label ?? (lead.category ?? '').replace(/[_-]+/g, ' ')).trim().toLowerCase()
  const label = !rawKind || rawKind === 'other food business'
    ? 'food business'
    : /restaurant|shop|studio|bakery|caf|business|cupcakes|cakes|pastry|doughnuts|dessert|takeaway|food/.test(rawKind)
      ? rawKind
      : `${rawKind} restaurant`
  const noSite = lead.websiteStatus === 'none' || !lead.websiteUrl
  const intro = noSite
    ? `I came across your ${label}${where} and saw you do not have a website yet. I built one for you with an example menu and online ordering that takes M-Pesa`
    : `I came across your ${label}${where} and built a website for you with an example menu and online ordering that takes M-Pesa`
  const variants = [
    `Hi ${lead.businessName}, this is My Restaurant. ${intro}: ${previewUrl}. Setup is KSh 5,000 and it is KSh 5,000 a month after that. The first payment is KSh 10,000 (setup plus the first month). Have a look and tell me what you think.`,
    `Hi ${lead.businessName}, this is My Restaurant. ${intro}: ${previewUrl}. It costs KSh 5,000 to set up and KSh 5,000 a month after that. Take a look and let me know what you think.`,
    `Hi ${lead.businessName}, this is My Restaurant. ${intro}: ${previewUrl}. It is KSh 5,000 to set up and KSh 5,000 a month. KSh 10,000 starts it (setup plus the first month). Does it look like what you need?`,
  ]
  // An admin can write a text for this shop. It must still follow the first
  // message rules: a website with an example menu, M-Pesa ordering, the price
  // and the right website line. The words demo and preview are never used.
  const customBody = (options.body ?? '').trim()
  if (customBody) {
    if (customBody.length > WHATSAPP_BODY_MAX) throw new ApiError(422, 'validation_failed', `Keep the message under ${WHATSAPP_BODY_MAX} characters.`)
    const wordsOnly = customBody.split(previewUrl || '\u0000').join(' ').replace(/https?:\/\/\S+/gi, ' ')
    if (/\b(demo|preview)\b/i.test(wordsOnly)) throw new ApiError(422, 'validation_failed', 'Do not use the words demo or preview in the first message.')
    if (!/\bwebsite\b/i.test(customBody)) throw new ApiError(422, 'validation_failed', 'The first message must say website.')
    if (!/\bexample menu\b/i.test(customBody)) throw new ApiError(422, 'validation_failed', 'The first message must say example menu.')
    if (!/m-?pesa/i.test(customBody)) throw new ApiError(422, 'validation_failed', 'The first message must say that online ordering takes M-Pesa.')
    if (!/k\s?sh\s*5,?000/i.test(customBody) || !/k\s?sh\s*10,?000/i.test(customBody)) throw new ApiError(422, 'validation_failed', 'The first message must include the KSh 5,000 setup, KSh 5,000 monthly and KSh 10,000 to start.')
    if (!previewUrl || !customBody.includes(previewUrl)) throw new ApiError(422, 'validation_failed', 'The first message must include the website link for this shop.')
    const saysNoSite = /no website|not have a website|does not have a website|without a website/i.test(customBody)
    if (noSite && !saysNoSite) throw new ApiError(422, 'validation_failed', 'This business has no website, so the first message must say it does not have a website yet.')
    if (!noSite && saysNoSite) throw new ApiError(422, 'validation_failed', 'This business already has a website, so the first message must not say it has none.')
  }
  const variantIndex = customBody ? -1 : (lead.id ?? '').split('').reduce((sum, ch) => sum + ch.charCodeAt(0), 0) % variants.length
  const body = customBody || variants[variantIndex]
  // One intro per shop phone. Never send a second first-contact to a shop that
  // already has an outgoing message in its chat.
  const contacts = await repo.contactsForLead(db, leadId)
  const existingContact = contacts.find((contact) => contact.phone === normalisePhone(phone))
  if (existingContact) {
    const prior = await first<{ id: string }>(
      db,
      `SELECT m.id FROM whatsapp_messages m
         JOIN whatsapp_conversations c ON c.id = m.conversation_id
        WHERE c.lead_id = ? AND c.contact_id = ? AND m.direction = 'outbound'
          AND m.status NOT IN ('draft', 'cancelled')
        LIMIT 1`,
      leadId,
      existingContact.id,
    )
    if (prior) throw new ApiError(409, 'already_contacted', 'This shop already has a first message. Reply in that chat instead of sending a new intro.')
  }
  const branchLabel = (options.branch ?? options.place ?? '').trim()
  if (branchLabel) {
    await repo.ensureContact(db, leadId, phone, phoneToJid(normalisePhone(phone)), '', branchLabel)
  }
  const message = await createDraft(db, adminId, { leadId, phone, body, aiGenerated: true })
  const approved = await approveMessage(db, adminId, message.id)
  await queueMessageSend(db, adminId, approved.id)
  const conversation = await ensureConversation(db, leadId, phone, phoneToJid(phone))
  const followups = await scheduleFollowupSequence(db, adminId, conversation.id, leadId)
  return { messageId: approved.id, followups, variant: variantIndex }
}

export async function firstContactVariantStats(db: D1Database): Promise<{ variant: number; sent: number; replied: number; replyRate: number }[]> {
  const rows = await all<{ variant: number; sent: number; replied: number }>(
    db,
    `SELECT CAST(json_extract(a.metadata, '$.variant') AS INTEGER) AS variant,
            COUNT(*) AS sent,
            SUM(CASE WHEN EXISTS (
              SELECT 1 FROM whatsapp_messages m2
              JOIN whatsapp_conversations c2 ON c2.id = m2.conversation_id
              WHERE c2.lead_id = conv.lead_id
                AND m2.direction = 'inbound'
                AND m2.created_at >= m.created_at
            ) THEN 1 ELSE 0 END) AS replied
       FROM audit_log a
       JOIN whatsapp_messages m ON m.id = a.entity_id
       JOIN whatsapp_conversations conv ON conv.id = m.conversation_id
      WHERE a.action = 'whatsapp.first_contact'
        AND json_extract(a.metadata, '$.variant') IS NOT NULL
      GROUP BY CAST(json_extract(a.metadata, '$.variant') AS INTEGER)
      ORDER BY variant ASC`,
  )
  return rows.map((row) => ({
    variant: Number(row.variant),
    sent: Number(row.sent),
    replied: Number(row.replied ?? 0),
    replyRate: row.sent > 0 ? Number(row.replied ?? 0) / Number(row.sent) : 0,
  }))
}

export { toMessage } from './repository'
