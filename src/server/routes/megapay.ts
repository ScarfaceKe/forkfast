import { Hono } from 'hono'
import { requireDb, nowIso } from '../db/client'
import { ApiError, handleApiError } from '../http/errors'
import { jsonOk } from '../http/responses'
import { requireWrite } from '../auth/guard'
import type { Env } from '../env'
import * as megapayService from '../megapay/service'
import { initiateStkPush, parseWebhookPayload } from '../megapay/adapter'
import { recordAudit } from '../audit/log'
import { recordSecurityEvent, reportIncident } from '../ops/monitor'
import { clientAddress, consumeRateLimit } from '../auth/rate-limit'
import { getCustomerBySessionToken } from '../customers/repository'

const encoder = new TextEncoder()

function secret(c: { env: Env }): string {
  try {
    return megapayService.megapaySecret(c.env)
  } catch (error) {
    throw new ApiError(503, 'megapay_key_missing', error instanceof Error ? error.message : 'MegaPay encryption key is missing.')
  }
}

async function hmacHex(value: string, key: string): Promise<string> {
  const imported = await crypto.subtle.importKey('raw', encoder.encode(key), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  const signature = await crypto.subtle.sign('HMAC', imported, encoder.encode(value))
  return Array.from(new Uint8Array(signature), (b) => b.toString(16).padStart(2, '0')).join('')
}

async function constantEqual(left: string, right: string): Promise<boolean> {
  if (left.length !== right.length) return false
  let diff = 0
  for (let index = 0; index < left.length; index += 1) diff |= left.charCodeAt(index) ^ right.charCodeAt(index)
  return diff === 0
}

/** Verifies the raw webhook body when MEGAPAY_WEBHOOK_SECRET is configured. */
async function webhookAuthentic(c: { env: Env; req: { header: (name: string) => string | undefined } }, rawBody: string): Promise<boolean> {
  const configured = (c.env.MEGAPAY_WEBHOOK_SECRET ?? '').trim()
  // Fail closed: an unsigned webhook must never be accepted, even when no
  // secret is configured. Operators must set MEGAPAY_WEBHOOK_SECRET.
  if (!configured) return false
  const provided = (c.req.header('x-megapay-signature') ?? '').trim().toLowerCase().replace(/^sha256=/, '')
  if (!provided) return false
  return constantEqual(await hmacHex(rawBody, configured), provided)
}

async function processWebhook(db: D1Database, env: Env, rawBody: string, request: Request): Promise<void> {
  let body: unknown = null
  try {
    body = JSON.parse(rawBody)
  } catch {
    return
  }
  const payload = parseWebhookPayload(body)
  if (!payload) return

  const now = nowIso()
  let tx: any = null
  if (payload.TransactionReference) {
    tx = await db.prepare('SELECT * FROM megapay_transactions WHERE reference = ?').bind(payload.TransactionReference).first<any>()
  }
  if (!tx && payload.CheckoutRequestID) {
    tx = await db.prepare('SELECT * FROM megapay_transactions WHERE transaction_request_id = ?').bind(payload.CheckoutRequestID).first<any>()
  }
  if (!tx) {
    await recordSecurityEvent(db, { kind: 'payment', severity: 'warning', summary: 'Webhook referenced an unknown transaction', detail: { reference: payload.TransactionReference ?? null } })
    return
  }
  if (tx.status === 'completed') return

  let key = ''
  try {
    key = megapayService.megapaySecret(env)
  } catch {
    key = ''
  }
  if (!key) {
    await reportIncident(db, { fingerprint: `payment.encryption_key_missing`, severity: 'critical', title: 'MegaPay encryption key is missing during webhook verification', detail: { txId: tx.id }, request })
    return
  }

  const verification = await megapayService.verifyTransactionViaApi(db, key, tx)
  if (verification.verified) {
    const receipt = verification.transactionReceipt || payload.TransactionReceipt || null
    const result = await db
      .prepare(
        `UPDATE megapay_transactions SET status = 'completed', transaction_id = ?, transaction_receipt = COALESCE(?, transaction_receipt),
                result_code = ?, result_desc = ?, webhook_received_at = ?, verified_at = ?, updated_at = ?
          WHERE id = ? AND status <> 'completed'`,
      )
      .bind(verification.transactionId || tx.transaction_id, receipt, verification.resultCode || String(payload.ResponseCode), verification.resultDesc || payload.ResponseDescription, now, now, now, tx.id)
      .run()
    if ((result.meta?.changes ?? 0) > 0) {
      const { markOrderPaid } = await import('../orders/service')
      const { confirmSubscriptionInvoice } = await import('../commercial/renewals')
      if (tx.order_type === 'food_order' && tx.order_id) {
        await markOrderPaid(db, tx.order_id, receipt).catch(() => undefined)
      }
      if (tx.order_type === 'subscription' && tx.order_id) {
        const invoice = await db.prepare('SELECT * FROM subscription_invoices WHERE id = ?').bind(tx.order_id).first<any>()
        if (invoice) await confirmSubscriptionInvoice(db, invoice, receipt).catch(() => undefined)
      }
    }
    if ((result.meta?.changes ?? 0) > 0 && receipt) {
      await db
        .prepare(
          `INSERT OR IGNORE INTO payment_receipts (id, transaction_id, receipt_number, amount_minor, currency, paid_at, created_at)
           VALUES (?, ?, ?, ?, 'KES', ?, ?)`,
        )
        .bind(crypto.randomUUID(), tx.id, receipt, tx.amount_minor, payload.TransactionDate || now, now)
        .run()
      await recordAudit(db, {
        action: 'payment.verified',
        entityType: 'megapay_transaction',
        entityId: tx.id,
        metadata: { reference: tx.reference, amountMinor: tx.amount_minor, receipt },
        request,
      })
    }
  } else {
    await db
      .prepare(
        `UPDATE megapay_transactions SET status = ?, result_code = ?, result_desc = ?, webhook_received_at = ?, updated_at = ?
          WHERE id = ? AND status <> 'completed'`,
      )
      .bind(verification.status, verification.resultCode, verification.resultDesc, now, now, tx.id)
      .run()
    if (tx.order_type === 'food_order' && tx.order_id) {
      const { markOrderPaymentFailed } = await import('../orders/service')
      await markOrderPaymentFailed(db, tx.order_id).catch(() => undefined)
    }
    await reportIncident(db, {
      fingerprint: `payment.verification_failed:${tx.id}`,
      severity: 'high',
      title: 'MegaPay payment verification failed',
      detail: { transactionId: tx.id, reference: tx.reference, reason: verification.resultDesc ?? 'verification_failed' },
      request,
    })
    await recordSecurityEvent(db, {
      kind: 'payment',
      severity: 'high',
      summary: 'Payment verification failed',
      detail: { transactionId: tx.id, reason: verification.resultDesc ?? 'verification_failed' },
    })
  }
}

// Admin MegaPay routes (platform account)
export function createAdminMegaPayRoutes() {
  const routes = new Hono<{ Bindings: Env }>()

  routes.get('/connection', async (c) => {
    const db = requireDb(c.env)
    const conn = await megapayService.getConnection(db, 'platform', 'forkfast')
    if (!conn) return jsonOk({ connected: false, connection: null })
    return jsonOk({
      connected: conn.connectionStatus !== 'disconnected',
      connection: {
        id: conn.id,
        email: conn.megapayEmail,
        accountLabel: conn.accountLabel,
        linkedDestination: conn.linkedDestination,
        connectionStatus: conn.connectionStatus,
        verificationStatus: conn.verificationStatus,
        connectedAt: conn.connectedAt,
        lastTestAt: conn.lastTestAt,
        lastTestResult: conn.lastTestResult,
        lastPaymentAt: conn.lastPaymentAt,
      },
    })
  })

  routes.post('/connection', requireWrite, async (c) => {
    const db = requireDb(c.env)
    const admin = c.get('admin')
    const body = (await c.req.json().catch(() => null)) as Record<string, unknown> | null
    if (!body) throw new ApiError(400, 'bad_request', 'Send a JSON object.')
    const email = typeof body.email === 'string' ? body.email.trim() : ''
    const apiKey = typeof body.apiKey === 'string' ? body.apiKey.trim() : ''
    if (!email || !apiKey) throw new ApiError(422, 'validation_failed', 'Email and API key are required.')

    const conn = await megapayService.upsertConnection(db, secret(c), 'platform', 'forkfast', email, apiKey, typeof body.accountLabel === 'string' ? body.accountLabel : undefined)
    await recordAudit(db, {
      action: 'payment.platform_credentials_updated',
      actor: { id: admin.id, email: admin.email },
      entityType: 'merchant_payment_connection',
      entityId: conn.id,
      metadata: { emailStatus: 'connected' },
      request: c.req.raw,
    })
    return jsonOk({ ok: true, connectionId: conn.id })
  })

  routes.post('/connection/test', requireWrite, async (c) => {
    const db = requireDb(c.env)
    const admin = c.get('admin')
    const result = await megapayService.testConnection(db, secret(c), 'platform', 'forkfast')
    await recordAudit(db, {
      action: 'payment.platform_connection_tested',
      actor: { id: admin.id, email: admin.email },
      entityType: 'merchant_payment_connection',
      entityId: 'forkfast',
      metadata: { success: result.success },
      request: c.req.raw,
    })
    return jsonOk(result)
  })

  routes.post('/connection/disconnect', requireWrite, async (c) => {
    const db = requireDb(c.env)
    const admin = c.get('admin')
    await megapayService.disconnectConnection(db, 'platform', 'forkfast')
    await recordAudit(db, {
      action: 'payment.platform_credentials_disconnected',
      actor: { id: admin.id, email: admin.email },
      entityType: 'merchant_payment_connection',
      entityId: 'forkfast',
      request: c.req.raw,
    })
    return jsonOk({ ok: true })
  })

  // Reconciliation only: verify an existing platform transaction. This route
  // never initiates a charge. Platform payments are started only by the
  // customer's own checkout action through the purchase flow.
  routes.post('/verify-transaction', requireWrite, async (c) => {
    const db = requireDb(c.env)
    const body = (await c.req.json().catch(() => null)) as Record<string, unknown> | null
    if (!body) throw new ApiError(400, 'bad_request', 'Send a JSON object.')
    const requestId = typeof body.transactionRequestId === 'string' ? body.transactionRequestId : ''
    if (!requestId) throw new ApiError(422, 'validation_failed', 'Transaction request ID is required.')

    const tx = await db.prepare('SELECT * FROM megapay_transactions WHERE transaction_request_id = ? AND owner_type = ?').bind(requestId, 'platform').first<any>()
    if (!tx) throw new ApiError(404, 'not_found', 'Transaction not found.')
    const result = await megapayService.verifyTransactionViaApi(db, secret(c), tx)
    const now = nowIso()
    await db
      .prepare(
        `UPDATE megapay_transactions SET status = ?, transaction_id = ?, transaction_receipt = ?, result_code = ?, result_desc = ?, verified_at = ?, updated_at = ?
          WHERE id = ? AND status <> 'completed'`,
      )
      .bind(result.verified ? 'completed' : result.status, result.transactionId, result.transactionReceipt, result.resultCode, result.resultDesc, now, now, tx.id)
      .run()
    if (result.verified && result.transactionReceipt) {
      await db
        .prepare(`INSERT OR IGNORE INTO payment_receipts (id, transaction_id, receipt_number, amount_minor, currency, paid_at, created_at) VALUES (?, ?, ?, ?, 'KES', ?, ?)`)
        .bind(crypto.randomUUID(), tx.id, result.transactionReceipt, tx.amount_minor, now, now)
        .run()
    }
    if (result.verified) {
      const { markOrderPaid } = await import('../orders/service')
      const { confirmSubscriptionInvoice } = await import('../commercial/renewals')
      if (tx.order_type === 'food_order' && tx.order_id) await markOrderPaid(db, tx.order_id, result.transactionReceipt).catch(() => undefined)
      if (tx.order_type === 'subscription' && tx.order_id) {
        const invoice = await db.prepare('SELECT * FROM subscription_invoices WHERE id = ?').bind(tx.order_id).first<any>()
        if (invoice) await confirmSubscriptionInvoice(db, invoice, result.transactionReceipt).catch(() => undefined)
      }
    }
    return jsonOk({
      resultCode: result.resultCode,
      resultDesc: result.resultDesc,
      transactionStatus: result.status,
      transactionId: result.transactionId,
      transactionReceipt: result.transactionReceipt,
      transactionAmount: result.amount,
      verified: result.verified,
    })
  })

  // The public webhook lives under /api/public/megapay/webhook. This alias is
  // kept only for admins testing callbacks with a valid admin session.
  routes.post('/webhook', async (c) => {
    const raw = await c.req.text()
    if (!(await webhookAuthentic(c, raw))) {
      await recordSecurityEvent(requireDb(c.env), { kind: 'payment', severity: 'high', summary: 'Rejected MegaPay webhook with invalid signature' })
      throw new ApiError(401, 'invalid_signature', 'Invalid webhook signature.')
    }
    await processWebhook(requireDb(c.env), c.env, raw, c.req.raw)
    return c.json({ ok: true }, 200)
  })

  routes.all('*', () => { throw new ApiError(404, 'not_found', 'Unknown MegaPay endpoint.') })
  routes.onError((error) => handleApiError(error))
  return routes
}

// Public MegaPay routes (restaurant connections + order payment initiation)
export function createPublicMegaPayRoutes() {
  const routes = new Hono<{ Bindings: Env }>()

  async function customerFromSession(c: any) {
    const db = requireDb(c.env)
    const token = c.req.header('Authorization')?.replace('Bearer ', '') || c.req.query('token')
    if (!token) throw new ApiError(401, 'unauthorized', 'Session token required.')
    const customer = await getCustomerBySessionToken(db, token)
    if (!customer) throw new ApiError(401, 'unauthorized', 'Invalid or expired session.')
    return { db, customer }
  }

  // The restaurant's MegaPay connection is always resolved from the
  // authenticated customer's own website. Query/body ids never select another
  // tenant's connection.
  async function ownedWebsite(db: D1Database, customerId: string, requestedId?: string) {
    if (requestedId) {
      const owned = await db.prepare('SELECT id FROM customer_websites WHERE id = ? AND customer_id = ?').bind(requestedId, customerId).first<{ id: string }>()
      if (!owned) throw new ApiError(403, 'forbidden', 'Access denied.')
      return owned.id
    }
    const firstWebsite = await db.prepare('SELECT id FROM customer_websites WHERE customer_id = ? ORDER BY created_at ASC LIMIT 1').bind(customerId).first<{ id: string }>()
    if (!firstWebsite) throw new ApiError(404, 'not_found', 'No website found for customer.')
    return firstWebsite.id
  }

  routes.get('/connection', async (c) => {
    const { db, customer } = await customerFromSession(c)
    const websiteId = await ownedWebsite(db, customer.id)
    const conn = await megapayService.getConnection(db, 'restaurant', websiteId)
    if (!conn) return jsonOk({ connected: false, connection: null })
    return jsonOk({
      connected: conn.connectionStatus !== 'disconnected',
      connection: {
        id: conn.id,
        email: conn.megapayEmail,
        accountLabel: conn.accountLabel,
        linkedDestination: conn.linkedDestination,
        connectionStatus: conn.connectionStatus,
        verificationStatus: conn.verificationStatus,
        connectedAt: conn.connectedAt,
        lastTestAt: conn.lastTestAt,
        lastTestResult: conn.lastTestResult,
        lastPaymentAt: conn.lastPaymentAt,
      },
    })
  })

  routes.post('/connection', async (c) => {
    const { db, customer } = await customerFromSession(c)
    const body = (await c.req.json().catch(() => null)) as Record<string, unknown> | null
    if (!body) throw new ApiError(400, 'bad_request', 'Send a JSON object.')
    const email = typeof body.email === 'string' ? body.email.trim() : ''
    const apiKey = typeof body.apiKey === 'string' ? body.apiKey.trim() : ''
    if (!email || !apiKey) throw new ApiError(422, 'validation_failed', 'Email and API key are required.')

    const websiteId = await ownedWebsite(db, customer.id, typeof body.websiteId === 'string' ? body.websiteId : undefined)
    const conn = await megapayService.upsertConnection(db, secret(c), 'restaurant', websiteId, email, apiKey, typeof body.accountLabel === 'string' ? body.accountLabel : undefined)
    await recordAudit(db, {
      action: 'payment.restaurant_credentials_updated',
      actor: { id: customer.id, email: customer.email },
      entityType: 'merchant_payment_connection',
      entityId: conn.id,
      metadata: { websiteId },
      request: c.req.raw,
    })
    return jsonOk({ ok: true, connectionId: conn.id })
  })

  routes.post('/connection/test', async (c) => {
    const { db, customer } = await customerFromSession(c)
    const websiteId = await ownedWebsite(db, customer.id)
    const result = await megapayService.testConnection(db, secret(c), 'restaurant', websiteId)
    await recordAudit(db, {
      action: 'payment.restaurant_connection_tested',
      actor: { id: customer.id, email: customer.email },
      entityType: 'merchant_payment_connection',
      entityId: websiteId,
      metadata: { success: result.success },
      request: c.req.raw,
    })
    return jsonOk(result)
  })

  routes.post('/connection/disconnect', async (c) => {
    const { db, customer } = await customerFromSession(c)
    const websiteId = await ownedWebsite(db, customer.id)
    await megapayService.disconnectConnection(db, 'restaurant', websiteId)
    await recordAudit(db, {
      action: 'payment.restaurant_credentials_disconnected',
      actor: { id: customer.id, email: customer.email },
      entityType: 'merchant_payment_connection',
      entityId: websiteId,
      request: c.req.raw,
    })
    return jsonOk({ ok: true })
  })

  // Customer-initiated STK Push for a restaurant order. Only an authenticated
  // owner of the website can call it, it uses that restaurant's own MegaPay
  // account, and it runs only from this explicit request (never a job/webhook).
  routes.post('/stk-push', async (c) => {
    const { db, customer } = await customerFromSession(c)
    const limit = await consumeRateLimit(db, `megapay-stk:${customer.id}:${clientAddress(c.req.raw)}`, { limit: 10, windowSeconds: 60 })
    if (!limit.allowed) throw new ApiError(429, 'too_many_attempts', 'Too many payment requests. Wait a minute and try again.')

    const body = (await c.req.json().catch(() => null)) as Record<string, unknown> | null
    if (!body) throw new ApiError(400, 'bad_request', 'Send a JSON object.')

    const websiteIdInput = typeof body.websiteId === 'string' ? body.websiteId : ''
    if (!websiteIdInput) throw new ApiError(422, 'validation_failed', 'Website ID is required.')
    const websiteId = await ownedWebsite(db, customer.id, websiteIdInput)
    const amount = typeof body.amount === 'number' ? body.amount : Number(body.amount)
    const msisdn = typeof body.msisdn === 'string' ? body.msisdn.trim() : ''
    const reference = typeof body.reference === 'string' ? body.reference.trim() : `ORD-${Date.now()}`
    const orderId = typeof body.orderId === 'string' ? body.orderId : null

    if (!Number.isFinite(amount) || amount <= 0) throw new ApiError(422, 'validation_failed', 'Amount must be positive.')
    if (!/^(\+?254|0)?[17]\d{8}$/.test(msisdn.replace(/\s/g, ''))) throw new ApiError(422, 'validation_failed', 'Phone number is required.')
    if (!/^[A-Za-z0-9._-]{1,64}$/.test(reference)) throw new ApiError(422, 'validation_failed', 'Reference contains unsupported characters.')

    const creds = await megapayService.getCredentials(db, secret(c), 'restaurant', websiteId)
    if (!creds) throw new ApiError(409, 'not_connected', 'This restaurant has not connected a MegaPay account. M-Pesa checkout is unavailable.')

    const conn = await megapayService.getConnection(db, 'restaurant', websiteId)
    const result = await initiateStkPush(creds, amount, msisdn, reference)

    if (result.success && result.transactionRequestId) {
      const txId = crypto.randomUUID()
      const now = nowIso()
      await db
        .prepare(
          `INSERT INTO megapay_transactions (id, connection_id, owner_type, owner_id, order_type, order_id, reference, transaction_request_id, amount_minor, currency, msisdn, status, created_at, updated_at)
           VALUES (?, ?, 'restaurant', ?, 'food_order', ?, ?, ?, ?, 'KES', ?, 'pending', ?, ?)`,
        )
        .bind(txId, conn!.id, websiteId, orderId, reference, result.transactionRequestId, Math.round(amount * 100), msisdn, now, now)
        .run()
      await db.prepare('UPDATE merchant_payment_connections SET last_payment_at = ? WHERE id = ?').bind(now, conn!.id).run()
      await recordAudit(db, {
        action: 'payment.stk_requested',
        actor: { id: customer.id, email: customer.email },
        entityType: 'megapay_transaction',
        entityId: txId,
        metadata: { websiteId, amountMinor: Math.round(amount * 100), orderId },
        request: c.req.raw,
      })
    } else {
      await recordSecurityEvent(db, { kind: 'payment', severity: 'warning', summary: 'Restaurant STK Push was not accepted', detail: { websiteId, message: result.message } })
    }

    return jsonOk({
      success: result.success,
      transactionRequestId: result.transactionRequestId,
      message: result.message,
    })
  })

  // Verify one transaction owned by the authenticated customer's website.
  routes.post('/verify-transaction', async (c) => {
    const { db, customer } = await customerFromSession(c)
    const body = (await c.req.json().catch(() => null)) as Record<string, unknown> | null
    if (!body) throw new ApiError(400, 'bad_request', 'Send a JSON object.')
    const requestId = typeof body.transactionRequestId === 'string' ? body.transactionRequestId : ''
    if (!requestId) throw new ApiError(422, 'validation_failed', 'Transaction request ID is required.')

    const tx = await db.prepare('SELECT * FROM megapay_transactions WHERE transaction_request_id = ?').bind(requestId).first<any>()
    if (!tx) throw new ApiError(404, 'not_found', 'Transaction not found.')
    if (tx.owner_type !== 'restaurant') throw new ApiError(403, 'forbidden', 'Access denied.')
    const owned = await db.prepare('SELECT id FROM customer_websites WHERE id = ? AND customer_id = ?').bind(tx.owner_id, customer.id).first<{ id: string }>()
    if (!owned) throw new ApiError(403, 'forbidden', 'Access denied.')

    const result = await megapayService.verifyTransactionViaApi(db, secret(c), tx)
    const status = result.verified ? 'completed' : result.status
    const now = nowIso()
    await db
      .prepare(
        `UPDATE megapay_transactions SET status = ?, transaction_id = ?, transaction_receipt = ?, result_code = ?, result_desc = ?, verified_at = ?, updated_at = ?
          WHERE id = ? AND status <> 'completed'`,
      )
      .bind(status, result.transactionId, result.transactionReceipt, result.resultCode, result.resultDesc, now, now, tx.id)
      .run()
    if (result.verified && result.transactionReceipt) {
      await db
        .prepare(`INSERT OR IGNORE INTO payment_receipts (id, transaction_id, receipt_number, amount_minor, currency, paid_at, created_at) VALUES (?, ?, ?, ?, 'KES', ?, ?)`)
        .bind(crypto.randomUUID(), tx.id, result.transactionReceipt, tx.amount_minor, now, now)
        .run()
    }
    if (result.verified) {
      const { markOrderPaid } = await import('../orders/service')
      const { confirmSubscriptionInvoice } = await import('../commercial/renewals')
      if (tx.order_type === 'food_order' && tx.order_id) await markOrderPaid(db, tx.order_id, result.transactionReceipt).catch(() => undefined)
      if (tx.order_type === 'subscription' && tx.order_id) {
        const invoice = await db.prepare('SELECT * FROM subscription_invoices WHERE id = ?').bind(tx.order_id).first<any>()
        if (invoice) await confirmSubscriptionInvoice(db, invoice, result.transactionReceipt).catch(() => undefined)
      }
    } else if (!result.verified) {
      await reportIncident(db, {
        fingerprint: `payment.verification_failed:${tx.id}`,
        severity: 'high',
        title: 'Payment amount or status did not verify',
        detail: { transactionId: tx.id, reference: tx.reference },
        request: c.req.raw,
      })
    }
    return jsonOk({
      resultCode: result.resultCode,
      resultDesc: result.resultDesc,
      transactionStatus: result.status,
      transactionId: result.transactionId,
      transactionReceipt: result.transactionReceipt,
      transactionAmount: result.amount,
      verified: result.verified,
    })
  })

  routes.post('/webhook', async (c) => {
    const db = requireDb(c.env)
    const raw = await c.req.text()
    if (!(await webhookAuthentic(c, raw))) {
      await recordSecurityEvent(db, { kind: 'payment', severity: 'high', summary: 'Rejected MegaPay webhook with invalid signature' })
      return c.json({ ok: false }, 401)
    }
    try {
      await processWebhook(db, c.env, raw, c.req.raw)
    } catch (error) {
      console.error('megapay_webhook_error', error instanceof Error ? error.message : String(error))
    }
    return c.json({ ok: true }, 200)
  })

  routes.get('/dashboard', async (c) => {
    const { db, customer } = await customerFromSession(c)
    const websiteId = await ownedWebsite(db, customer.id)
    const conn = await megapayService.getConnection(db, 'restaurant', websiteId)
    const txs = await db
      .prepare('SELECT * FROM megapay_transactions WHERE owner_type = ? AND owner_id = ? ORDER BY created_at DESC LIMIT 50')
      .bind('restaurant', websiteId)
      .all<any>()
    const list = txs.results ?? []
    const completed = list.filter((t) => t.status === 'completed')
    return jsonOk({
      connection: conn
        ? {
            email: conn.megapayEmail,
            status: conn.connectionStatus,
            verificationStatus: conn.verificationStatus,
            connectedAt: conn.connectedAt,
            lastPaymentAt: conn.lastPaymentAt,
          }
        : null,
      summary: {
        totalTransactions: list.length,
        completed: completed.length,
        pending: list.filter((t) => t.status === 'pending').length,
        failed: list.filter((t) => t.status === 'failed').length,
        totalPaidMinor: completed.reduce((sum, t) => sum + t.amount_minor, 0),
      },
      transactions: list.map((t) => ({
        id: t.id,
        reference: t.reference,
        amount: t.amount_minor / 100,
        currency: t.currency,
        msisdn: t.msisdn,
        status: t.status,
        receipt: t.transaction_receipt,
        createdAt: t.created_at,
        verifiedAt: t.verified_at,
      })),
    })
  })

  routes.all('*', () => { throw new ApiError(404, 'not_found', 'Unknown MegaPay endpoint.') })
  routes.onError((error) => handleApiError(error))
  return routes
}
