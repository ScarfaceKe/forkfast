// Public email endpoints: the provider webhook and one-click unsubscribe.
// Neither is behind the admin session, so both verify their own credentials.
import { Hono } from 'hono'

import { requireDb } from '../db/client'
import type { Env } from '../env'
import { processEmailEvent, unsubscribe } from '../email/service'
import { readEmailSettings } from '../email/settings'
import { verifyGenericSignature, verifySvixSignature } from '../email/provider'
import { ApiError, handleApiError } from '../http/errors'
import { jsonError, jsonOk } from '../http/responses'

/**
 * Provider webhook. Resend signs with Svix; the simulation adapter signs the
 * raw body with the same shared secret. The signature is checked against the
 * exact bytes before the JSON is parsed, and duplicate event ids are ignored.
 */
export const emailWebhookRoutes = new Hono<{ Bindings: Env }>()

emailWebhookRoutes.post('/', async (c) => {
  try {
    const raw = await c.req.text()
    const svixOk = await verifySvixSignature(c.env, raw, {
      id: c.req.header('svix-id') ?? null,
      timestamp: c.req.header('svix-timestamp') ?? null,
      signature: c.req.header('svix-signature') ?? null,
    })
    const genericOk = await verifyGenericSignature(
      c.env,
      raw,
      c.req.header('x-my-restaurant-signature') ?? c.req.header('x-forkfast-signature') ?? c.req.header('x-webhook-signature') ?? '',
    )
    if (!svixOk && !genericOk) {
      return jsonError(401, 'invalid_signature', 'The webhook signature could not be verified.')
    }
    let body: unknown
    try {
      body = JSON.parse(raw)
    } catch {
      return jsonError(400, 'invalid_json', 'The webhook body is not JSON.')
    }
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      return jsonError(400, 'invalid_json', 'The webhook body must be a JSON object.')
    }
    const db = requireDb(c.env)
    const provider = (await readEmailSettings(db)).provider
    // Resend events do not carry an event id of their own; Svix's delivery id
    // is unique per event and is the correct idempotency key.
    const event = body as Record<string, unknown>
    const svixId = c.req.header('svix-id')
    if (!event.eventId && svixId) event.eventId = svixId
    const result = await processEmailEvent(c.env, db, provider, event)
    // A duplicate delivery is acknowledged, not reprocessed.
    return jsonOk(result, { status: result.duplicate ? 200 : 202 })
  } catch (error) {
    if (error instanceof ApiError) return handleApiError(error)
    if (error instanceof Error && error.message.includes('not configured')) return handleApiError(error)
    return handleApiError(error)
  }
})

emailWebhookRoutes.all('*', () => jsonError(404, 'not_found', 'Unknown webhook endpoint.'))

const escapeHtml = (value: string): string =>
  value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;')

const page = (title: string, body: string, status = 200): Response =>
  new Response(
    `<!doctype html><html lang="en"><head><meta charset="utf-8" /><meta name="viewport" content="width=device-width, initial-scale=1" />
     <title>${escapeHtml(title)}</title></head>
     <body style="font-family: Arial, sans-serif; max-width: 560px; margin: 12vh auto; padding: 0 24px; color: #18181b; line-height: 1.6;">
     <h1 style="font-size: 24px;">${escapeHtml(title)}</h1>${body}</body></html>`,
    { status, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' } },
  )

/** One click, no account and no sign-in. The signed link is the credential. */
export const unsubscribeRoutes = new Hono<{ Bindings: Env }>()

unsubscribeRoutes.get('/', async (c) => {
  const email = c.req.query('email') ?? ''
  const token = c.req.query('token') ?? ''
  if (!email || !token) return page('Unsubscribe link incomplete', '<p>This link is missing its address or token.</p>', 400)
  try {
    const confirmed = await unsubscribe(c.env, requireDb(c.env), email, token)
    return page(
      'You have been unsubscribed',
      `<p>${escapeHtml(confirmed)} will no longer receive marketing email from us.</p><p>You can close this page.</p>`,
    )
  } catch (error) {
    if (error instanceof ApiError && error.status === 400) {
      return page('This link is not valid', '<p>The unsubscribe link is invalid or has expired. Reply STOP to any email from us instead.</p>', 400)
    }
    return page('We could not complete that', '<p>Something went wrong. Please reply STOP to any email from us.</p>', 500)
  }
})
