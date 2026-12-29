import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

import { first } from '../src/server/db/client'
import { runMigrations } from '../src/server/db/migrator'
import { unsubscribeUrl } from '../src/server/email/service'
import { createAdminRoutes } from '../src/server/routes/admin'
import { emailWebhookRoutes, unsubscribeRoutes } from '../src/server/routes/email-public'
import { internalRoutes } from '../src/server/routes/internal'
import type { EmailMessageDto, EmailSettingsResponse, SendEligibility } from '../src/shared/email'
import { createTestEnv, executionContext, type TestEnv } from './helpers'

// Email communication: permission gates, approval, provider acceptance vs
// delivery, inbound matching, suppression, follow-ups, idempotency and audit.
// The provider is the explicit simulation adapter: no email leaves the machine,
// so these tests prove the application logic, not real delivery.

let context: TestEnv
const origin = 'https://sales.example'
const tickSecret = 'email-tick-secret'
const webhookSecret = 'email-webhook-secret'
const internalAddress = 'qa-internal@forkfast.example'
const sender = 'sales@forkfast.example'

const owner = {
  id: 'admin-email-owner',
  authSubject: 'sub-email-owner',
  email: 'owner@example.com',
  displayName: 'Email Owner',
  role: 'owner' as const,
  status: 'active' as const,
  lastSeenAt: null,
}
const viewer = { ...owner, id: 'admin-email-viewer', role: 'viewer' as const }

const baseEnv = () => ({
  ...context.env,
  APP_ORIGIN: origin,
  JOBS_TICK_SECRET: tickSecret,
  EMAIL_WEBHOOK_SECRET: webhookSecret,
  EMAIL_UNSUBSCRIBE_SECRET: webhookSecret,
  EMAIL_TEST_RECIPIENT: internalAddress,
})

const routesFor = (access: 'owner' | 'viewer' | 'anonymous') =>
  createAdminRoutes({
    resolve: async () => {
      if (access === 'anonymous') return { status: 'anonymous' }
      return { status: 'authorized', admin: access === 'viewer' ? viewer : owner }
    },
  })

const call = (access: 'owner' | 'viewer' | 'anonymous', path: string, init: RequestInit = {}, overrides: Record<string, unknown> = {}) =>
  routesFor(access).fetch(new Request(`${origin}${path}`, init), { ...baseEnv(), ...overrides }, executionContext)

const json = (body: unknown, method = 'POST', requestOrigin: string | null = origin) => ({
  method,
  headers: { 'Content-Type': 'application/json', ...(requestOrigin === null ? {} : { Origin: requestOrigin }) },
  body: JSON.stringify(body),
})

const tick = (overrides: Record<string, unknown> = {}) =>
  internalRoutes.fetch(
    new Request(`${origin}/tick`, { method: 'POST', headers: { Authorization: `Bearer ${tickSecret}` } }),
    { ...baseEnv(), ...overrides },
    executionContext,
  )

const toHex = (buffer: ArrayBuffer): string =>
  Array.from(new Uint8Array(buffer), (byte) => byte.toString(16).padStart(2, '0')).join('')

async function sign(body: string): Promise<string> {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(webhookSecret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  return toHex(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(body)))
}

async function webhook(body: Record<string, unknown>, overrides: Record<string, unknown> = {}) {
  const raw = JSON.stringify(body)
  return emailWebhookRoutes.fetch(
    new Request(`${origin}/`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-My-Restaurant-Signature': await sign(raw) },
      body: raw,
    }),
    { ...baseEnv(), ...overrides },
    executionContext,
  )
}

let counter = 0
async function createLead(
  name: string,
  options: { email?: string; permission?: boolean; category?: string } = {},
): Promise<{ id: string; email: string }> {
  counter += 1
  const email = options.email ?? `contact${counter}@${name.toLowerCase().replace(/[^a-z0-9]+/g, '')}.example`
  const response = await call(
    'owner',
    '/leads',
    json({
      businessName: name,
      category: options.category ?? 'pizza_restaurant',
      location: 'Nairobi',
      town: 'Nairobi',
      county: 'Nairobi',
      businessModel: 'ready_made',
      offerings: [],
      channels: [{ kind: 'email', value: email, verified: true }],
      sources: ['Physical visit'],
      verification: 'personally_verified',
      status: 'new',
    }),
  )
  expect(response.status, await response.clone().text()).toBe(201)
  const id = ((await response.json()) as { data: { lead: { id: string } } }).data.lead.id
  if (options.permission !== false) {
    const permission = await call(
      'owner',
      `/leads/${id}/permission`,
      json({
        status: 'email',
        channels: ['email'],
        obtainedAt: new Date().toISOString(),
        method: 'Physical visit',
        evidence: 'Owner agreed to an email about the website in person.',
        withdrawn: false,
      }),
    )
    expect(permission.status, await permission.clone().text()).toBe(200)
  }
  return { id, email }
}

async function settings(patch: Record<string, unknown> = {}, overrides: Record<string, unknown> = {}): Promise<EmailSettingsResponse> {
  const response = await call(
    'owner',
    '/email/settings',
    json(
      {
        provider: 'test',
        fromName: 'My Restaurant Sales',
        fromEmail: sender,
        replyTo: sender,
        sendingDomain: 'forkfast.example',
        inboundAddress: `replies@inbound.forkfast.example`,
        timezone: 'Africa/Nairobi',
        dailySendLimit: 50,
        followupEnabled: true,
        ...patch,
      },
      'PUT',
    ),
    overrides,
  )
  expect(response.status, await response.clone().text()).toBe(200)
  return ((await response.json()) as { data: EmailSettingsResponse }).data
}

async function verifyDomain() {
  const response = await call('owner', '/email/settings/domain', json({ action: 'verify', note: 'QA: test mode.' }))
  expect(response.status, await response.clone().text()).toBe(200)
}

async function createDraft(
  lead: { id: string; email: string },
  overrides: Record<string, unknown> = {},
): Promise<EmailMessageDto> {
  const response = await call(
    'owner',
    '/email/messages',
    json({
      leadId: lead.id,
      contactEmail: lead.email,
      subject: 'Online ordering for your business',
      body: 'Hello, I would like to show you a simple online ordering website for your business. It is a short, practical demo.',
      ...overrides,
    }),
  )
  expect(response.status, await response.clone().text()).toBe(201)
  return ((await response.json()) as { data: { message: EmailMessageDto } }).data.message
}

async function approveAndQueue(messageId: string) {
  const approved = await call('owner', `/email/messages/${messageId}/approve`, json({}))
  expect(approved.status, await approved.clone().text()).toBe(200)
  return call('owner', `/email/messages/${messageId}/send`, json({}))
}

async function messageRow(id: string) {
  return first<{
    status: string
    provider_message_id: string | null
    internet_message_id: string | null
    to_email: string
    is_test: number
    sent_at: string | null
  }>(context.env.DB!, 'SELECT * FROM email_messages WHERE id = ?', id)
}

beforeAll(async () => {
  context = await createTestEnv()
  await runMigrations(context.env.DB!)
  await context.env.DB!.prepare('DELETE FROM jobs').run()
})

afterAll(async () => {
  await context.dispose()
})

describe('email settings, authorization and domain state', () => {
  it('starts not configured, refuses anonymous/read-only accounts and cross-site writes', async () => {
    const initial = await call('owner', '/email')
    expect(initial.status, await initial.clone().text()).toBe(200)
    const state = ((await initial.json()) as { data: EmailSettingsResponse }).data
    expect(state.settings.domainStatus).toBe('not_configured')
    expect(state.canSend).toBe(false)
    expect(state.provider.mode).toBe('unconfigured')

    expect((await call('anonymous', '/email')).status).toBe(401)
    const viewerWrite = await call('viewer', '/email/settings', json({ fromEmail: 'x@y.example' }, 'PUT'))
    expect(viewerWrite.status).toBe(403)
    const crossSite = await call('owner', '/email/settings', json({ fromEmail: 'x@y.example' }, 'PUT', 'https://evil.example'))
    expect(crossSite.status).toBe(403)
  })

  it('derives domain state and needs an explicit verification before sending', async () => {
    const state = await settings()
    expect(state.settings.domainStatus).toBe('awaiting_dns')
    expect(state.canSend).toBe(false)
    expect(state.dnsRecords.some((record) => record.purpose === 'dkim')).toBe(true)

    await verifyDomain()
    const verified = ((await (await call('owner', '/email')).json()) as { data: EmailSettingsResponse }).data
    expect(verified.settings.domainStatus).toBe('verified')
    expect(verified.canSend).toBe(true)
  })
})

describe('drafting, approval and sending gates', () => {
  it('creates, edits, previews, approves and rejects a manual draft without AI', async () => {
    const lead = await createLead('Manual Draft Pizza')
    const draft = await createDraft(lead)
    expect(draft.status).toBe('draft')
    expect(draft.aiGenerated).toBe(false)

    const edited = await call(
      'owner',
      `/email/messages/${draft.id}`,
      json({ subject: 'A short demo for your pizza orders', body: 'Hello, here is a specific message about browsing pizzas, choosing toppings and ordering online.' }, 'PUT'),
    )
    expect(edited.status, await edited.clone().text()).toBe(200)
    expect(((await edited.json()) as { data: { message: EmailMessageDto } }).data.message.body).toContain('toppings')

    const preview = await call('owner', `/email/messages/${draft.id}/preview`)
    const previewBody = ((await preview.json()) as { data: { html: string; eligibility: SendEligibility } }).data
    expect(previewBody.html).toContain('<p>')
    expect(previewBody.eligibility.ok).toBe(false)
    expect(previewBody.eligibility.blockedBy).toBe('approval')

    const approved = await call('owner', `/email/messages/${draft.id}/approve`, json({}))
    expect(approved.status, await approved.clone().text()).toBe(200)

    const secondLead = await createLead('Rejected Draft Bakery', { category: 'bakery' })
    const rejectedDraft = await createDraft(secondLead)
    const rejected = await call('owner', `/email/messages/${rejectedDraft.id}/reject`, json({ reason: 'Wrong tone for this bakery.' }))
    expect(rejected.status, await rejected.clone().text()).toBe(200)
    expect(((await rejected.json()) as { data: { message: EmailMessageDto } }).data.message.status).toBe('rejected')
  })

  it('refuses a recipient that is not recorded for the business', async () => {
    const lead = await createLead('Recipient Guard Cafe', { category: 'cafe' })
    const response = await call(
      'owner',
      '/email/messages',
      json({
        leadId: lead.id,
        contactEmail: 'someone-else@other-business.example',
        subject: 'Hello there',
        body: 'This message is long enough to be accepted by validation.',
      }),
    )
    expect(response.status).toBe(422)
    expect(((await response.json()) as { error: { code: string } }).error.code).toBe('recipient_not_linked')
  })

  it('blocks sending without documented permission and never trusts the browser', async () => {
    const lead = await createLead('No Permission Shawarma', { permission: false, category: 'shawarma' })
    const draft = await createDraft(lead)
    const response = await approveAndQueue(draft.id)
    expect(response.status).toBe(409)
    const body = (await response.json()) as { error: { code: string; details?: { checks?: SendEligibility['checks'] } } }
    expect(body.error.code).toBe('permission_required')
    const permissionCheck = body.error.details?.checks?.find((check) => check.key === 'permission')
    expect(permissionCheck?.ok).toBe(false)
    expect((await messageRow(draft.id))?.status).toBe('approved')
  })

  it('blocks a suppressed recipient', async () => {
    const lead = await createLead('Suppressed Cake Studio', { category: 'cake_studio' })
    const suppressed = await call('owner', '/email/suppressions', json({ email: lead.email }))
    expect(suppressed.status).toBe(201)
    const draft = await createDraft(lead)
    const response = await approveAndQueue(draft.id)
    expect(response.status).toBe(409)
    const body = (await response.json()) as { error: { details?: { checks?: SendEligibility['checks'] } } }
    expect(body.error.details?.checks?.find((check) => check.key === 'suppression')?.ok).toBe(false)
  })

  it('blocks sending while the sender domain is unverified', async () => {
    await call('owner', '/email/settings/domain', json({ action: 'reset' }))
    const lead = await createLead('Domain Guard Bakery', { category: 'bakery' })
    const draft = await createDraft(lead)
    const response = await approveAndQueue(draft.id)
    expect(response.status).toBe(409)
    const body = (await response.json()) as { error: { details?: { checks?: SendEligibility['checks'] } } }
    expect(body.error.details?.checks?.find((check) => check.key === 'domain')?.ok).toBe(false)
    await verifyDomain()
  })

  it('sends a test copy only to the configured internal address', async () => {
    const lead = await createLead('Test Copy Doughnuts', { category: 'doughnuts' })
    const draft = await createDraft(lead)
    const response = await call('owner', `/email/messages/${draft.id}/test-send`, json({}))
    expect(response.status, await response.clone().text()).toBe(200)
    const testMessage = ((await response.json()) as { data: { message: EmailMessageDto } }).data.message
    expect(testMessage.isTest).toBe(true)
    expect(testMessage.toEmail).toBe(internalAddress)
    expect(testMessage.status).toBe('accepted')
    // The real draft is untouched.
    expect((await messageRow(draft.id))?.status).toBe('draft')
    expect((await messageRow(draft.id))?.to_email).toBe(lead.email)

    const disabled = await call('owner', `/email/messages/${draft.id}/test-send`, json({}), { EMAIL_TEST_RECIPIENT: '' })
    expect(disabled.status).toBe(409)
  })
})

describe('provider events, delivery and idempotency', () => {
  let lead: { id: string; email: string }
  let message: EmailMessageDto
  let providerMessageId = ''

  it('queues an approved email, records provider acceptance and does not claim delivery', async () => {
    lead = await createLead('Delivery Pizza')
    const draft = await createDraft(lead)
    const queued = await approveAndQueue(draft.id)
    expect(queued.status, await queued.clone().text()).toBe(202)
    const queuedBody = ((await queued.json()) as { data: { queued: boolean } }).data
    expect(queuedBody.queued).toBe(true)
    expect((await messageRow(draft.id))?.status).toBe('queued')

    expect((await tick()).status).toBe(200)
    const row = await messageRow(draft.id)
    expect(row?.status).toBe('accepted')
    expect(row?.sent_at).toBeTruthy()
    expect(row?.provider_message_id).toBeTruthy()
    providerMessageId = row!.provider_message_id!
    message = { ...draft, id: draft.id }

    // Running the tick again must not send this message twice.
    await tick()
    const count = await first<{ n: number }>(context.env.DB!, 'SELECT COUNT(*) AS n FROM email_messages WHERE provider_message_id = ?', providerMessageId)
    expect(count?.n).toBe(1)
  })

  it('marks delivered only when a signed delivery event arrives', async () => {
    const response = await webhook({ eventId: 'evt-delivered-1', type: 'delivered', providerMessageId, occurredAt: new Date().toISOString() })
    expect(response.status, await response.clone().text()).toBe(202)
    const body = (await response.json()) as { data: { action: string } }
    expect(body.data.action).toBe('marked_delivered')
    expect((await messageRow(message.id))?.status).toBe('delivered')
  })

  it('rejects an unsigned webhook and ignores a duplicate event', async () => {
    const raw = JSON.stringify({ eventId: 'evt-unsigned', type: 'delivered', providerMessageId })
    const unsigned = await emailWebhookRoutes.fetch(
      new Request(`${origin}/`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: raw }),
      baseEnv(),
      executionContext,
    )
    expect(unsigned.status).toBe(401)

    const duplicate = await webhook({ eventId: 'evt-delivered-1', type: 'delivered', providerMessageId })
    const body = (await duplicate.json()) as { data: { duplicate: boolean; processed: boolean } }
    expect(body.data.duplicate).toBe(true)
    expect(body.data.processed).toBe(false)
    const events = await first<{ n: number }>(context.env.DB!, "SELECT COUNT(*) AS n FROM email_events WHERE provider_event_id = 'evt-delivered-1'")
    expect(events?.n).toBe(1)
  })

  it('records a hard bounce, suppresses the address and cancels follow-ups', async () => {
    const bounceLead = await createLead('Bounce Burger', { category: 'burger_restaurant' })
    const draft = await createDraft(bounceLead)
    const queued = await approveAndQueue(draft.id)
    expect(queued.status).toBe(202)
    await tick()
    const row = await messageRow(draft.id)
    const id = row?.provider_message_id
    expect(id).toBeTruthy()

    // A follow-up exists and must be cancelled by the bounce.
    const conversation = await first<{ id: string }>(context.env.DB!, 'SELECT id FROM email_conversations WHERE lead_id = ?', bounceLead.id)
    const followup = await call(
      'owner',
      `/email/conversations/${conversation!.id}/followups`,
      json({ body: 'A short follow-up about the ordering website for your burger restaurant.' }),
    )
    expect(followup.status, await followup.clone().text()).toBe(201)

    const response = await webhook({ eventId: 'evt-bounce-1', type: 'hard_bounce', providerMessageId: id, occurredAt: new Date().toISOString() })
    expect(response.status).toBe(202)
    expect((await messageRow(draft.id))?.status).toBe('bounced')
    const suppression = await first<{ reason: string }>(context.env.DB!, 'SELECT reason FROM email_suppressions WHERE normalized = ?', bounceLead.email)
    expect(suppression?.reason).toBe('hard_bounce')
    const cancelled = await first<{ status: string }>(context.env.DB!, 'SELECT status FROM email_followups WHERE conversation_id = ?', conversation!.id)
    expect(cancelled?.status).toBe('cancelled')
  })

  it('records a complaint and suppresses the address', async () => {
    const leadComplaint = await createLead('Complaint Cupcakes', { category: 'cupcakes' })
    const draft = await createDraft(leadComplaint)
    expect((await approveAndQueue(draft.id)).status).toBe(202)
    await tick()
    const row = await messageRow(draft.id)
    const response = await webhook({
      eventId: 'evt-complaint-1',
      type: 'complaint',
      providerMessageId: row?.provider_message_id,
      occurredAt: new Date().toISOString(),
    })
    expect(response.status).toBe(202)
    expect((await messageRow(draft.id))?.status).toBe('complained')
    const suppression = await first<{ reason: string }>(context.env.DB!, 'SELECT reason FROM email_suppressions WHERE normalized = ?', leadComplaint.email)
    expect(suppression?.reason).toBe('complaint')
  })

  it('enforces the daily sending limit', async () => {
    await settings({ dailySendLimit: 1 })
    const leadLimit = await createLead('Limit Pastry', { category: 'pastry' })
    const draft = await createDraft(leadLimit)
    const response = await approveAndQueue(draft.id)
    expect(response.status).toBe(409)
    const body = (await response.json()) as { error: { details?: { checks?: SendEligibility['checks'] } } }
    expect(body.error.details?.checks?.find((check) => check.key === 'daily_limit')?.ok).toBe(false)
    await settings({ dailySendLimit: 50 })
  })

  it('records the send and approval in the append-only audit log', async () => {
    const rows = await first<{ n: number }>(
      context.env.DB!,
      "SELECT COUNT(*) AS n FROM audit_log WHERE action IN ('email.draft_created', 'email.draft_approved', 'email.accepted', 'email.queued')",
    )
    expect(rows?.n ?? 0).toBeGreaterThan(3)
  })
})

describe('inbound replies, matching and opt-out', () => {
  it('stores a matched reply by thread headers, marks the conversation and cancels follow-ups', async () => {
    const lead = await createLead('Reply Pizza')
    const draft = await createDraft(lead)
    expect((await approveAndQueue(draft.id)).status).toBe(202)
    await tick()
    const sent = await messageRow(draft.id)
    const conversation = await first<{ id: string }>(context.env.DB!, 'SELECT id FROM email_conversations WHERE lead_id = ?', lead.id)
    expect(conversation).toBeTruthy()
    const followup = await call(
      'owner',
      `/email/conversations/${conversation!.id}/followups`,
      json({ body: 'Following up on the online ordering website I mentioned for your pizza business.' }),
    )
    expect(followup.status, await followup.clone().text()).toBe(201)

    const response = await webhook({
      eventId: 'evt-inbound-1',
      type: 'inbound',
      providerMessageId: 'inbound-provider-1',
      occurredAt: new Date().toISOString(),
      message: {
        from: lead.email,
        to: `replies@inbound.forkfast.example`,
        subject: 'Re: Online ordering',
        text: 'This sounds interesting. How much does it cost, and can I see a demo?',
        internetMessageId: '<reply-1@customer.example>',
        inReplyTo: sent?.internet_message_id,
        references: sent?.internet_message_id,
      },
    })
    expect(response.status, await response.clone().text()).toBe(202)
    const body = (await response.json()) as { data: { action: string } }
    expect(body.data.action).toBe('stored_and_cancelled_followups')

    const inbound = await first<{ id: string; direction: string; status: string; classification: string; classification_confidence: number }>(
      context.env.DB!,
      "SELECT id, direction, status, classification, classification_confidence FROM email_messages WHERE direction = 'inbound' ORDER BY created_at DESC LIMIT 1",
    )
    expect(inbound?.status).toBe('received')
    expect(['pricing', 'wants_demo', 'interested', 'more_info', 'unclear']).toContain(inbound?.classification)
    expect(inbound?.classification_confidence).toBeGreaterThan(0)

    const conversationRow = await first<{ status: string; unread: number }>(context.env.DB!, 'SELECT status, unread FROM email_conversations WHERE id = ?', conversation!.id)
    expect(conversationRow?.status).toBe('replied')
    expect(conversationRow?.unread).toBe(1)
    const followupRow = await first<{ status: string }>(context.env.DB!, 'SELECT status FROM email_followups WHERE conversation_id = ?', conversation!.id)
    expect(followupRow?.status).toBe('cancelled')
  })

  it('queues an unknown sender as unmatched instead of guessing a business', async () => {
    const response = await webhook({
      eventId: 'evt-inbound-unknown',
      type: 'inbound',
      providerMessageId: 'inbound-provider-unknown',
      occurredAt: new Date().toISOString(),
      message: {
        from: 'stranger@nowhere.example',
        to: 'replies@inbound.forkfast.example',
        subject: 'Hello?',
        text: 'I received an email but I am not sure who you are.',
        internetMessageId: '<unknown-1@nowhere.example>',
      },
    })
    expect(response.status).toBe(202)
    const body = (await response.json()) as { data: { action: string } }
    expect(body.data.action).toBe('queued_unmatched')
    const unmatched = await first<{ reason: string; status: string }>(context.env.DB!, "SELECT reason, status FROM email_unmatched WHERE provider_message_id = 'inbound-provider-unknown'")
    expect(unmatched?.reason).toBe('unknown_sender')
    expect(unmatched?.status).toBe('pending')
  })

  it('treats an unsubscribe reply as an opt-out and cancels follow-ups', async () => {
    const lead = await createLead('Opt Out Dessert', { category: 'dessert' })
    const draft = await createDraft(lead)
    expect((await approveAndQueue(draft.id)).status).toBe(202)
    await tick()
    const sent = await messageRow(draft.id)
    const conversation = await first<{ id: string }>(context.env.DB!, 'SELECT id FROM email_conversations WHERE lead_id = ?', lead.id)
    await call('owner', `/email/conversations/${conversation!.id}/followups`, json({ body: 'A short follow-up about the ordering website for your dessert shop.' }))

    const response = await webhook({
      eventId: 'evt-inbound-optout',
      type: 'inbound',
      providerMessageId: 'inbound-provider-optout',
      occurredAt: new Date().toISOString(),
      message: {
        from: lead.email,
        to: 'replies@inbound.forkfast.example',
        subject: 'Re: Online ordering',
        text: 'Please UNSUBSCRIBE and do not contact me again.',
        internetMessageId: '<optout-1@customer.example>',
        inReplyTo: sent?.internet_message_id,
      },
    })
    expect(response.status).toBe(202)
    const suppression = await first<{ reason: string }>(context.env.DB!, 'SELECT reason FROM email_suppressions WHERE normalized = ?', lead.email)
    expect(suppression?.reason).toBe('unsubscribe')
    const followupRow = await first<{ status: string }>(context.env.DB!, 'SELECT status FROM email_followups WHERE conversation_id = ?', conversation!.id)
    expect(followupRow?.status).toBe('cancelled')
  })

  it('unsubscribes from a signed one-click link without an account', async () => {
    const lead = await createLead('Link Unsubscribe Cafe', { category: 'cafe' })
    const draft = await createDraft(lead)
    expect((await approveAndQueue(draft.id)).status).toBe(202)
    await tick()
    const url = await unsubscribeUrl(baseEnv(), lead.email)
    expect(url).toBeTruthy()
    const parsed = new URL(url!)
    const response = await unsubscribeRoutes.fetch(
      new Request(`${origin}/${parsed.search}`),
      baseEnv(),
      executionContext,
    )
    expect(response.status).toBe(200)
    expect(await response.text()).toContain('unsubscribed')
    const suppression = await first<{ reason: string }>(context.env.DB!, 'SELECT reason FROM email_suppressions WHERE normalized = ?', lead.email)
    expect(suppression?.reason).toBe('unsubscribe')

    const tampered = await unsubscribeRoutes.fetch(
      new Request(`${origin}/?email=${parsed.searchParams.get('email')}&token=deadbeef`),
      baseEnv(),
      executionContext,
    )
    expect(tampered.status).toBe(400)
  })
})

describe('follow-ups', () => {
  it('creates a follow-up draft, requires approval, and sends it through the durable job', async () => {
    const lead = await createLead('Follow Up Bakery', { category: 'bakery' })
    const draft = await createDraft(lead)
    expect((await approveAndQueue(draft.id)).status).toBe(202)
    await tick()
    const conversation = await first<{ id: string }>(context.env.DB!, 'SELECT id FROM email_conversations WHERE lead_id = ?', lead.id)

    const created = await call(
      'owner',
      `/email/conversations/${conversation!.id}/followups`,
      json({ body: 'Just following up on the online ordering website for your bakery. Happy to show a short demo.' }),
    )
    expect(created.status, await created.clone().text()).toBe(201)
    const createdBody = ((await created.json()) as { data: { followupId: string; messageId: string } }).data
    const queuedJob = await first<{ n: number }>(context.env.DB!, 'SELECT COUNT(*) AS n FROM jobs WHERE type = ?', 'email.followup')
    expect(queuedJob?.n).toBe(0)

    const approved = await call('owner', `/email/followups/${createdBody.followupId}/approve`, json({}))
    expect(approved.status, await approved.clone().text()).toBe(200)

    // Make it due inside a Thursday 10:30 East Africa Time window. The clock is
    // pinned only for this tick so the working-hours rule stays deterministic.
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-12-03T07:30:00.000Z'))
    try {
      await context.env.DB!
        .prepare('UPDATE email_followups SET scheduled_at = ? WHERE id = ?')
        .bind('2026-12-03T07:00:00.000Z', createdBody.followupId)
        .run()
      await context.env.DB!
        .prepare('UPDATE jobs SET run_at = ? WHERE idempotency_key = ?')
        .bind('2026-12-03T07:00:00.000Z', `email.followup:${createdBody.followupId}`)
        .run()
      expect((await tick()).status).toBe(200)
    } finally {
      vi.useRealTimers()
    }
    const followup = await first<{ status: string }>(context.env.DB!, 'SELECT status FROM email_followups WHERE id = ?', createdBody.followupId)
    expect(followup?.status).toBe('sent')
    const sent = await first<{ status: string; sent_at: string | null }>(context.env.DB!, 'SELECT status, sent_at FROM email_messages WHERE id = ?', createdBody.messageId)
    expect(sent?.status).toBe('accepted')
    expect(sent?.sent_at).toBeTruthy()
  })

  it('will not schedule a follow-up after the business has replied', async () => {
    const lead = await createLead('Replied Followup Pizza')
    const draft = await createDraft(lead)
    expect((await approveAndQueue(draft.id)).status).toBe(202)
    await tick()
    const sent = await messageRow(draft.id)
    const conversation = await first<{ id: string }>(context.env.DB!, 'SELECT id FROM email_conversations WHERE lead_id = ?', lead.id)
    const created = await call(
      'owner',
      `/email/conversations/${conversation!.id}/followups`,
      json({ body: 'A follow-up message that should never be sent after a reply.' }),
    )
    const createdBody = ((await created.clone().json()) as { data: { followupId: string } }).data

    await webhook({
      eventId: 'evt-inbound-before-followup',
      type: 'inbound',
      providerMessageId: 'inbound-provider-before-followup',
      occurredAt: new Date().toISOString(),
      message: {
        from: lead.email,
        to: 'replies@inbound.forkfast.example',
        subject: 'Re: Online ordering',
        text: 'Thanks, we are not interested right now.',
        internetMessageId: '<reply-before-followup@customer.example>',
        inReplyTo: sent?.internet_message_id,
      },
    })

    const approved = await call('owner', `/email/followups/${createdBody.followupId}/approve`, json({}))
    expect(approved.status).toBe(409)
    // The reply already cancelled the pending follow-up; it can never be approved.
    const followup = await first<{ status: string }>(context.env.DB!, 'SELECT status FROM email_followups WHERE id = ?', createdBody.followupId)
    expect(followup?.status).toBe('cancelled')
  })
})

describe('research integration and regression safety', () => {
  it('prepares a draft from an approved research report and falls back to manual drafting without one', async () => {
    const lead = await createLead('Research Assisted Pizza')
    const conversation = await first<{ id: string }>(context.env.DB!, 'SELECT id FROM email_conversations WHERE lead_id = ?', lead.id)
    void conversation

    const missing = await call('owner', '/email/drafts/from-research', json({ leadId: lead.id, contactEmail: lead.email }))
    expect(missing.status).toBe(409)
    expect(((await missing.json()) as { error: { code: string } }).error.code).toBe('research_required')

    const jobId = crypto.randomUUID()
    const reportId = crypto.randomUUID()
    const now = new Date().toISOString()
    await context.env.DB!
      .prepare(
        `INSERT INTO research_jobs (id, lead_id, status, request_kind, progress_stage, requested_by, created_at, updated_at)
         VALUES (?, ?, 'approved', 'initial', 'done', ?, ?, ?)`,
      )
      .bind(jobId, lead.id, owner.id, now, now)
      .run()
    await context.env.DB!
      .prepare(
        `INSERT INTO research_reports (id, job_id, lead_id, version, status, engine, provider, sections, created_at, approved_at, approved_by)
         VALUES (?, ?, ?, 1, 'approved', 'rules', 'rules', ?, ?, ?, ?)`,
      )
      .bind(
        reportId,
        jobId,
        lead.id,
        JSON.stringify({ businessOverview: { name: 'Research Assisted Pizza', location: 'Nairobi', products: ['Pizza'] } }),
        now,
        now,
        owner.id,
      )
      .run()
    await context.env.DB!
      .prepare(
        `INSERT INTO research_drafts (id, report_id, channel, language, body, status, permission_required, permission_note, created_at)
         VALUES (?, ?, 'email', 'en', ?, 'approved', 0, 'Permission recorded.', ?)`,
      )
      .bind(crypto.randomUUID(), reportId, 'Hello, we prepared a pizza ordering demo that lets customers choose toppings and order online.', now)
      .run()

    const response = await call('owner', '/email/drafts/from-research', json({ leadId: lead.id, contactEmail: lead.email }))
    expect(response.status, await response.clone().text()).toBe(201)
    const message = ((await response.json()) as { data: { message: EmailMessageDto } }).data.message
    expect(message.aiGenerated).toBe(true)
    expect(message.body).toContain('choose toppings')
    expect(message.status).toBe('draft')
  })

  it('keeps storefront endpoints unchanged', async () => {
    const { default: worker } = await import('../src/worker/index')
    const health = await worker.fetch(new Request(`${origin}/api/health`), { ...baseEnv(), ASSETS: { fetch: async () => new Response('asset') } } as never, executionContext)
    expect(health.status).toBe(200)
    expect(await health.json()).toEqual({ ok: true })
  })
})
