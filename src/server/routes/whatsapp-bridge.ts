import { Hono } from 'hono'

import { ApiError, handleApiError } from '../http/errors'
import { jsonOk } from '../http/responses'
import { requireDb, all, first, run } from '../db/client'
import { updateConnectionFromService, processInbound, updateMessageStatus } from '../whatsapp/service'
import { nowIso } from '../db/client'
import type { Env } from '../env'

async function verify(request: Request, env: Env): Promise<void> {
  const secret = (env.WHATSAPP_SERVICE_SECRET ?? '').trim()
  if (!secret) throw new ApiError(503, 'service_not_configured', 'WHATSAPP_SERVICE_SECRET is not configured.')
  const auth = request.headers.get('Authorization') ?? ''
  if (auth !== `Bearer ${secret}`) throw new ApiError(401, 'unauthorized', 'Invalid service credentials.')
  const signature = request.headers.get('X-My-Restaurant-Signature') ?? ''
  const body = await request.clone().text()
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['verify'])
  const sigBytes = new Uint8Array(signature.match(/.{1,2}/g)?.map((b) => parseInt(b, 16)) ?? [])
  const ok = await crypto.subtle.verify('HMAC', key, sigBytes, new TextEncoder().encode(body))
  if (!ok) throw new ApiError(401, 'bad_signature', 'Invalid request signature.')
  // replay window
  const ts = request.headers.get('X-My-Restaurant-Timestamp')
  if (ts) {
    const age = Math.abs(Date.now() - Number(ts))
    if (!Number.isFinite(age) || age > 5 * 60 * 1000) throw new ApiError(401, 'stale_request', 'Request timestamp outside the allowed window.')
  }
}

export const whatsappBridgeRoutes = new Hono<{ Bindings: Env }>()

whatsappBridgeRoutes.post('/connection', async (c) => {
  await verify(c.req.raw, c.env)
  const db = requireDb(c.env)
  const body = await c.req.json().catch(() => null) as Record<string, unknown> | null
  if (!body) throw new ApiError(400, 'bad_request', 'Send a JSON object.')
  await updateConnectionFromService(db, {
    status: String(body.status ?? 'disconnected') as any,
    phoneNumber: (body.phoneNumber as string | null) ?? null,
    displayName: (body.displayName as string | null) ?? null,
    qrCode: (body.qrCode as string | null) ?? null,
    qrExpiresAt: (body.qrExpiresAt as string | null) ?? null,
    pairingCode: (body.pairingCode as string | null) ?? null,
    pairingCodeExpiresAt: (body.pairingCodeExpiresAt as string | null) ?? null,
    lastError: (body.lastError as string | null) ?? null,
    reconnectAttempts: typeof body.reconnectAttempts === 'number' ? body.reconnectAttempts : undefined,
    lastConnectedAt: (body.lastConnectedAt as string | null) ?? null,
    serviceUrl: typeof body.serviceUrl === 'string' && body.serviceUrl.trim()
      ? body.serviceUrl.trim()
      : (c.env.WHATSAPP_SERVICE_URL?.trim() || null),
  })
  return jsonOk({ ok: true, receivedAt: nowIso() })
})

whatsappBridgeRoutes.post('/inbound', async (c) => {
  await verify(c.req.raw, c.env)
  const db = requireDb(c.env)
  const body = await c.req.json().catch(() => null) as Record<string, unknown> | null
  if (!body) throw new ApiError(400, 'bad_request', 'Send a JSON object.')
  const result = await processInbound(c.env, db, {
    providerMessageId: String(body.providerMessageId ?? ''),
    fromJid: String(body.fromJid ?? ''),
    fromPhone: String(body.fromPhone ?? ''),
    toJid: body.toJid ? String(body.toJid) : undefined,
    body: String(body.body ?? ''),
    messageType: (body.messageType as any) ?? 'text',
    mediaStorageKey: body.mediaStorageKey ? String(body.mediaStorageKey) : null,
    mediaFileName: body.mediaFileName ? String(body.mediaFileName) : null,
    mediaContentType: body.mediaContentType ? String(body.mediaContentType) : null,
    mediaSizeBytes: typeof body.mediaSizeBytes === 'number' ? body.mediaSizeBytes : null,
    messageTimestamp: body.messageTimestamp ? String(body.messageTimestamp) : undefined,
    fromMe: Boolean(body.fromMe),
  })
  return jsonOk({ ok: true, ...result })
})

whatsappBridgeRoutes.post('/status-update', async (c) => {
  await verify(c.req.raw, c.env)
  const db = requireDb(c.env)
  const body = await c.req.json().catch(() => null) as Record<string, unknown> | null
  if (!body) throw new ApiError(400, 'bad_request', 'Send a JSON object.')
  await updateMessageStatus(db, String(body.providerMessageId ?? ''), String(body.status ?? 'sent') as any, body.timestamp ? String(body.timestamp) : undefined)
  return jsonOk({ ok: true })
})

whatsappBridgeRoutes.post('/auth/get', async (c) => {
  await verify(c.req.raw, c.env)
  const db = requireDb(c.env)
  const body = await c.req.json().catch(() => null) as Record<string, unknown> | null
  if (!body || typeof body.key !== 'string' || !body.key) throw new ApiError(400, 'bad_request', 'key is required.')
  const row = await first<{ value: string }>(db, 'SELECT value FROM whatsapp_auth_state WHERE key = ?', body.key)
  return jsonOk({ value: row?.value ?? null })
})

whatsappBridgeRoutes.post('/auth/set', async (c) => {
  await verify(c.req.raw, c.env)
  const db = requireDb(c.env)
  const body = await c.req.json().catch(() => null) as Record<string, unknown> | null
  if (!body || typeof body.key !== 'string' || !body.key) throw new ApiError(400, 'bad_request', 'key is required.')
  if (typeof body.value !== 'string') throw new ApiError(400, 'bad_request', 'value is required.')
  const now = nowIso()
  await run(db, 'INSERT INTO whatsapp_auth_state (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at', body.key, body.value, now)
  return jsonOk({ ok: true })
})

whatsappBridgeRoutes.post('/auth/delete', async (c) => {
  await verify(c.req.raw, c.env)
  const db = requireDb(c.env)
  const body = await c.req.json().catch(() => null) as Record<string, unknown> | null
  if (!body || typeof body.key !== 'string' || !body.key) throw new ApiError(400, 'bad_request', 'key is required.')
  await run(db, 'DELETE FROM whatsapp_auth_state WHERE key = ?', body.key)
  return jsonOk({ ok: true })
})

whatsappBridgeRoutes.post('/auth/set-batch', async (c) => {
  await verify(c.req.raw, c.env)
  const db = requireDb(c.env)
  const body = await c.req.json().catch(() => null) as { items?: unknown } | null
  const items = (Array.isArray(body?.items) ? body.items : [])
    .filter((item): item is { key: string; value: string } =>
      !!item && typeof (item as any).key === 'string' && (item as any).key !== '' && typeof (item as any).value === 'string',
    )
    .slice(0, 2000)
  if (!items.length) return jsonOk({ ok: true, written: 0 })
  const now = nowIso()
  const statement = db.prepare(
    'INSERT INTO whatsapp_auth_state (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at',
  )
  for (let i = 0; i < items.length; i += 100) {
    await db.batch(items.slice(i, i + 100).map((item) => statement.bind(item.key, item.value, now)))
  }
  return jsonOk({ ok: true, written: items.length })
})

// Deletes a bounded number of auth rows from older epochs. Clearing the auth
// state switches the epoch instead of deleting every row at once.
whatsappBridgeRoutes.post('/auth/sweep', async (c) => {
  await verify(c.req.raw, c.env)
  const db = requireDb(c.env)
  const body = await c.req.json().catch(() => null) as { epoch?: unknown } | null
  const epoch = typeof body?.epoch === 'string' ? body.epoch : ''
  if (!epoch) return jsonOk({ ok: true, deleted: 0 })
  const rows = await all<{ key: string }>(
    db,
    "SELECT key FROM whatsapp_auth_state WHERE key <> '__epoch__' AND key NOT LIKE ? LIMIT 400",
    `${epoch}|%`,
  )
  const statement = db.prepare('DELETE FROM whatsapp_auth_state WHERE key = ?')
  for (let i = 0; i < rows.length; i += 100) {
    await db.batch(rows.slice(i, i + 100).map((row) => statement.bind(row.key)))
  }
  return jsonOk({ ok: true, deleted: rows.length })
})

whatsappBridgeRoutes.post('/auth/clear', async (c) => {
  await verify(c.req.raw, c.env)
  const db = requireDb(c.env)
  await run(db, 'DELETE FROM whatsapp_auth_state')
  return jsonOk({ ok: true })
})

whatsappBridgeRoutes.onError((error) => handleApiError(error))
export default whatsappBridgeRoutes