import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

import { first } from '../src/server/db/client'
import { runMigrations } from '../src/server/db/migrator'
import {
  normaliseEvent,
  normaliseReceivedEmail,
  verifySvixSignature,
} from '../src/server/email/provider'
import { processEmailEvent } from '../src/server/email/service'
import { createAdminRoutes } from '../src/server/routes/admin'
import { emailWebhookRoutes } from '../src/server/routes/email-public'
import type { EmailMessageDto } from '../src/shared/email'
import { createTestEnv, executionContext, type TestEnv } from './helpers'

// Real Resend inbound shape: the email.received webhook is metadata only
// (email_id, from, to[], subject, message_id). The body and the thread headers
// must be fetched from GET /emails/receiving/{id}. These tests prove that path
// end to end with a stubbed fetch, and that a metadata-only event with a
// failing fetch is rejected as retryable instead of being silently dropped.

let context: TestEnv
const origin = 'https://sales.example'
const webhookSecret = 'whsec_' + btoa('email-webhook-secret-0123456789')
const apiKey = 're_test_api_key_for_inbound_fetch'
const outboundEmailId = '11111111-1111-4111-8111-111111111111'
const receivedId = '22222222-2222-4222-8222-222222222222'

const owner = {
  id: 'admin-resend-owner',
  authSubject: 'sub-resend-owner',
  email: 'owner@example.com',
  displayName: 'Resend Owner',
  role: 'owner' as const,
  status: 'active' as const,
  lastSeenAt: null,
}

const baseEnv = () => ({
  ...context.env,
  APP_ORIGIN: origin,
  EMAIL_API_KEY: apiKey,
  EMAIL_WEBHOOK_SECRET: webhookSecret,
  EMAIL_UNSUBSCRIBE_SECRET: webhookSecret,
  EMAIL_TEST_RECIPIENT: 'qa-internal@forkfast.example',
})

const routesFor = () =>
  createAdminRoutes({
    resolve: async () => ({ status: 'authorized', admin: owner }),
  })

const call = (path: string, init: RequestInit = {}) =>
  routesFor().fetch(new Request(`${origin}${path}`, init), baseEnv(), executionContext)

const json = (body: unknown, method = 'POST') => ({
  method,
  headers: { 'Content-Type': 'application/json', Origin: origin },
  body: JSON.stringify(body),
})

async function signSvix(body: string): Promise<{ id: string; timestamp: string; signature: string }> {
  const id = `msg_${crypto.randomUUID().replace(/-/g, '')}`
  const timestamp = String(Math.floor(Date.now() / 1000))
  const rawKey = webhookSecret.slice('whsec_'.length)
  const keyBytes = Uint8Array.from(atob(rawKey), (char) => char.charCodeAt(0))
  const key = await crypto.subtle.importKey('raw', keyBytes.buffer as ArrayBuffer, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  const digest = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`${id}.${timestamp}.${body}`))
  return { id, timestamp, signature: `v1,${btoa(String.fromCharCode(...new Uint8Array(digest)))}` }
}

async function svixWebhook(body: Record<string, unknown>) {
  const raw = JSON.stringify(body)
  const sig = await signSvix(raw)
  return emailWebhookRoutes.fetch(
    new Request(`${origin}/`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'svix-id': sig.id,
        'svix-timestamp': sig.timestamp,
        'svix-signature': sig.signature,
      },
      body: raw,
    }),
    baseEnv(),
    executionContext,
  )
}

/** A Resend GET /emails/receiving/{id} body, exactly as documented. */
function resendReceivedBody(overrides: Record<string, unknown> = {}) {
  return {
    object: 'email',
    id: receivedId,
    to: ['replies@inbound.forkfast.example'],
    from: 'chef@reply-pizza.example',
    created_at: new Date().toISOString(),
    subject: 'Re: Online ordering',
    html: '<p>Yes, please send the demo.</p>',
    text: 'Yes, please send the demo. When can we talk?',
    headers: {
      from: 'Reply Pizza Chef <chef@reply-pizza.example>',
      'in-reply-to': (lead.internetMessageId ?? '').replace(/^<|>$/g, ''),
      references: (lead.internetMessageId ?? '').replace(/^<|>$/g, ''),
      'message-id': '<reply-resend-1@reply-pizza.example>',
      'return-path': '<chef@reply-pizza.example>',
    },
    cc: [],
    bcc: [],
    reply_to: [],
    received_for: ['replies@inbound.forkfast.example'],
    message_id: '<reply-resend-1@reply-pizza.example>',
    attachments: [],
    ...overrides,
  }
}

let lead: { id: string; email: string; internetMessageId: string | null } = { id: '', email: '', internetMessageId: null }

async function seedLeadWithSentMessage() {
  const email = 'chef@reply-pizza.example'
  const created = await call(
    '/leads',
    json({
      businessName: 'Reply Pizza',
      category: 'pizza_restaurant',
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
  expect(created.status, await created.clone().text()).toBe(201)
  const id = ((await created.json()) as { data: { lead: { id: string } } }).data.lead.id

  const permission = await call(
    `/leads/${id}/permission`,
    json({
      status: 'email',
      channels: ['email'],
      obtainedAt: new Date().toISOString(),
      method: 'Physical visit',
      evidence: 'Owner agreed to email contact in person.',
      withdrawn: false,
    }),
  )
  expect(permission.status, await permission.clone().text()).toBe(200)

  const saved = await call(
    '/email/settings',
    json(
      {
        provider: 'resend',
        fromName: 'My Restaurant Sales',
        fromEmail: 'sales@forkfast.example',
        replyTo: 'sales@forkfast.example',
        sendingDomain: 'forkfast.example',
        inboundAddress: 'replies@inbound.forkfast.example',
        timezone: 'Africa/Nairobi',
        dailySendLimit: 50,
        followupEnabled: true,
      },
      'PUT',
    ),
  )
  expect(saved.status, await saved.clone().text()).toBe(200)
  await call('/email/settings/domain', json({ action: 'verify', note: 'QA.' }))

  const draftResponse = await call(
    '/email/messages',
    json({
      leadId: id,
      contactEmail: email,
      subject: 'Online ordering for Reply Pizza',
      body: 'Hello, I would like to show you a simple online ordering website for your pizza business.',
    }),
  )
  expect(draftResponse.status, await draftResponse.clone().text()).toBe(201)
  const draft = ((await draftResponse.json()) as { data: { message: EmailMessageDto } }).data.message

  expect((await call(`/email/messages/${draft.id}/approve`, json({}))).status).toBe(200)
  const queued = await call(`/email/messages/${draft.id}/send`, json({}))
  expect(queued.status, await queued.clone().text()).toBe(202)

  // The provider accepted the send. Record the Resend ids exactly as the
  // delivery job would after POST /emails returns an id.
  const internetMessageId = `<${draft.id}.abc12345@forkfast.example>`
  await context.env.DB!.prepare(
    "UPDATE email_messages SET status = 'accepted', provider = 'resend', provider_message_id = ?, internet_message_id = ?, sent_at = ? WHERE id = ?",
  )
    .bind(outboundEmailId, internetMessageId, new Date().toISOString(), draft.id)
    .run()
  lead = { id, email, internetMessageId }
}

beforeAll(async () => {
  context = await createTestEnv()
  await runMigrations(context.env.DB!)
  await seedLeadWithSentMessage()
})

afterAll(async () => {
  vi.unstubAllGlobals()
  await context.dispose()
})

describe('normaliseEvent: real Resend webhook shapes', () => {
  it('maps email.delivered data.email_id to the outbound email id (not the svix id)', () => {
    const event = normaliseEvent({
      type: 'email.delivered',
      created_at: '2026-12-15T10:00:00.000Z',
      data: {
        email_id: outboundEmailId,
        created_at: '2026-12-15T10:00:00.000Z',
        from: 'sales@forkfast.example',
        to: ['chef@reply-pizza.example'],
        subject: 'Online ordering',
        message_id: lead.internetMessageId,
      },
    })
    expect(event?.type).toBe('delivered')
    expect(event?.providerMessageId).toBe(outboundEmailId)
    expect(event?.emailId).toBe(outboundEmailId)
    expect(event?.receivedEmailId).toBeNull()
  })

  it('maps email.received metadata and exposes the received-email id to fetch', () => {
    const event = normaliseEvent({
      type: 'email.received',
      created_at: new Date().toISOString(),
      data: {
        email_id: receivedId,
        created_at: new Date().toISOString(),
        from: 'chef@reply-pizza.example',
        to: ['replies@inbound.forkfast.example'],
        cc: [],
        bcc: [],
        received_for: ['replies@inbound.forkfast.example'],
        message_id: '<reply-resend-1@reply-pizza.example>',
        subject: 'Re: Online ordering',
        attachments: [],
      },
    })
    expect(event?.type).toBe('inbound')
    expect(event?.receivedEmailId).toBe(receivedId)
    expect(event?.providerMessageId).toBe(receivedId)
    expect(event?.message?.from).toBe('chef@reply-pizza.example')
    expect(event?.message?.to).toBe('replies@inbound.forkfast.example')
    expect(event?.message?.internetMessageId).toBe('<reply-resend-1@reply-pizza.example>')
    expect(event?.message?.fetched).toBe(false)
    expect(event?.message?.text).toBe('')
  })

  it('reads thread headers from the fetched received email', () => {
    const fetched = normaliseReceivedEmail(resendReceivedBody())
    expect(fetched?.from).toBe('chef@reply-pizza.example')
    expect(fetched?.inReplyTo).toBe((lead.internetMessageId ?? '').replace(/^<|>$/g, ''))
    expect(fetched?.references).toBe((lead.internetMessageId ?? '').replace(/^<|>$/g, ''))
    expect(fetched?.internetMessageId).toBe('<reply-resend-1@reply-pizza.example>')
    expect(fetched?.text).toContain('please send the demo')
    expect(fetched?.fetched).toBe(true)
  })

  it('falls back to text derived from HTML-only mail', () => {
    const fetched = normaliseReceivedEmail(resendReceivedBody({ text: null, html: '<p>Yes, <b>please</b> send it.</p>' }))
    expect(fetched?.text).toContain('Yes, please send it.')
  })
})

describe('email.received end to end: webhook -> fetch -> inbox', () => {
  it('fetches the received email, matches by thread headers and stores the reply', async () => {
    const calls: { url: string; auth: string | null }[] = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: unknown, init?: RequestInit) => {
        const url = String((input as { url?: string })?.url ?? input)
        calls.push({ url, auth: new Headers(init?.headers).get('Authorization') })
        expect(url).toBe(`https://api.resend.com/emails/receiving/${receivedId}`)
        return new Response(JSON.stringify(resendReceivedBody()), { status: 200, headers: { 'Content-Type': 'application/json' } })
      }),
    )

    try {
      const response = await svixWebhook({
        type: 'email.received',
        created_at: new Date().toISOString(),
        data: {
          email_id: receivedId,
          created_at: new Date().toISOString(),
          from: 'chef@reply-pizza.example',
          to: ['replies@inbound.forkfast.example'],
          cc: [],
          bcc: [],
          received_for: ['replies@inbound.forkfast.example'],
          message_id: '<reply-resend-1@reply-pizza.example>',
          subject: 'Re: Online ordering',
          attachments: [],
        },
      })
      expect(response.status, await response.clone().text()).toBe(202)
      const body = (await response.json()) as { data: { action: string; processed: boolean } }
      expect(body.data.processed).toBe(true)
      expect(body.data.action).toBe('stored_and_cancelled_followups')
      expect(calls).toHaveLength(1)
      expect(calls[0].auth).toBe(`Bearer ${apiKey}`)
    } finally {
      vi.unstubAllGlobals()
    }

    const inbound = await first<{ id: string; subject: string; classification: string; provider_message_id: string }>(
      context.env.DB!,
      "SELECT id, subject, classification, provider_message_id FROM email_messages WHERE direction = 'inbound' AND provider_message_id = ?",
      receivedId,
    )
    expect(inbound?.subject).toBe('Re: Online ordering')
    expect(['wants_demo', 'pricing', 'interested']).toContain(inbound?.classification)

    const conversation = await first<{ status: string; unread: number }>(
      context.env.DB!,
      'SELECT status, unread FROM email_conversations WHERE lead_id = ?',
      lead.id,
    )
    expect(conversation?.status).toBe('replied')
    expect(conversation?.unread).toBe(1)
  })

  it('returns retryable 503 with no stored event when the API key is missing', async () => {
    const envNoKey = { ...baseEnv(), EMAIL_API_KEY: '' }
    const body = {
      type: 'email.received',
      created_at: new Date().toISOString(),
      data: {
        email_id: '33333333-3333-4333-8333-333333333333',
        created_at: new Date().toISOString(),
        from: 'chef@reply-pizza.example',
        to: ['replies@inbound.forkfast.example'],
        message_id: '<reply-resend-nokey@example>',
        subject: 'Re: Online ordering',
        attachments: [],
      },
    }
    const raw = JSON.stringify(body)
    const sig = await signSvix(raw)
    const response = await emailWebhookRoutes.fetch(
      new Request(`${origin}/`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'svix-id': sig.id, 'svix-timestamp': sig.timestamp, 'svix-signature': sig.signature },
        body: raw,
      }),
      envNoKey,
      executionContext,
    )
    expect(response.status).toBe(503)
    const events = await first<{ n: number }>(
      context.env.DB!,
      "SELECT COUNT(*) AS n FROM email_events WHERE provider_event_id LIKE 'resend-received:%33333333%'",
    )
    expect(events?.n ?? 0).toBe(0)
    const stored = await first<{ n: number }>(context.env.DB!, "SELECT COUNT(*) AS n FROM email_messages WHERE provider_message_id = '33333333-3333-4333-8333-333333333333'")
    expect(stored?.n).toBe(0)
  })

  it('returns retryable 502 when the fetch returns no readable body', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(JSON.stringify(resendReceivedBody({ text: '', html: '' })), { status: 200, headers: { 'Content-Type': 'application/json' } })),
    )
    try {
      const result = await processEmailEvent(baseEnv() as never, context.env.DB!, 'resend', {
        type: 'email.received',
        created_at: new Date().toISOString(),
        data: {
          email_id: '44444444-4444-4444-8444-444444444444',
          created_at: new Date().toISOString(),
          from: 'chef@reply-pizza.example',
          to: ['replies@inbound.forkfast.example'],
          message_id: '<reply-resend-empty@example>',
          subject: 'Re: Online ordering',
          attachments: [],
        },
      }).catch((error: unknown) => error)
      expect(result).toBeInstanceOf(Error)
      expect((result as { status?: number }).status).toBe(502)
    } finally {
      vi.unstubAllGlobals()
    }
    const stored = await first<{ n: number }>(context.env.DB!, "SELECT COUNT(*) AS n FROM email_messages WHERE provider_message_id = '44444444-4444-4444-8444-444444444444'")
    expect(stored?.n).toBe(0)
  })

  it('verifies a real Svix signature and rejects a tampered one', async () => {
    const raw = JSON.stringify({ type: 'email.delivered', created_at: new Date().toISOString(), data: { email_id: outboundEmailId } })
    const sig = await signSvix(raw)
    expect(
      await verifySvixSignature(baseEnv() as never, raw, { id: sig.id, timestamp: sig.timestamp, signature: sig.signature }),
    ).toBe(true)
    expect(
      await verifySvixSignature(baseEnv() as never, `${raw} `, { id: sig.id, timestamp: sig.timestamp, signature: sig.signature }),
    ).toBe(false)
  })
})
