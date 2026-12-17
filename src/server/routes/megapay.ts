import { Hono } from 'hono'
import { requireDb, nowIso } from '../db/client'
import { ApiError, handleApiError } from '../http/errors'
import { jsonOk } from '../http/responses'
import { requireWrite } from '../auth/guard'
import type { Env } from '../env'
import * as megapayService from '../megapay/service'
import { initiateStkPush, checkTransactionStatus, parseWebhookPayload } from '../megapay/adapter'

// Admin MegaPay routes (platform account)
export function createAdminMegaPayRoutes() {
  const routes = new Hono<{ Bindings: Env }>()

  // Get platform connection status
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

  // Connect/update platform MegaPay account
  routes.post('/connection', requireWrite, async (c) => {
    const db = requireDb(c.env)
    const body = await c.req.json().catch(() => null) as Record<string, unknown> | null
    if (!body) throw new ApiError(400, 'bad_request', 'Send a JSON object.')
    const email = typeof body.email === 'string' ? body.email.trim() : ''
    const apiKey = typeof body.apiKey === 'string' ? body.apiKey.trim() : ''
    if (!email || !apiKey) throw new ApiError(422, 'validation_failed', 'Email and API key are required.')

    const conn = await megapayService.upsertConnection(db, 'platform', 'forkfast', email, apiKey, body.accountLabel as string)
    return jsonOk({ ok: true, connectionId: conn.id })
  })

  // Test platform connection
  routes.post('/connection/test', requireWrite, async (c) => {
    const db = requireDb(c.env)
    const result = await megapayService.testConnection(db, 'platform', 'forkfast')
    return jsonOk(result)
  })

  // Disconnect platform account
  routes.post('/connection/disconnect', requireWrite, async (c) => {
    const db = requireDb(c.env)
    await megapayService.disconnectConnection(db, 'platform', 'forkfast')
    return jsonOk({ ok: true })
  })

  // Initiate STK Push for platform payment (website purchase, subscription)
  routes.post('/stk-push', requireWrite, async (c) => {
    const db = requireDb(c.env)
    const body = await c.req.json().catch(() => null) as Record<string, unknown> | null
    if (!body) throw new ApiError(400, 'bad_request', 'Send a JSON object.')

    const amount = typeof body.amount === 'number' ? body.amount : Number(body.amount)
    const msisdn = typeof body.msisdn === 'string' ? body.msisdn.trim() : ''
    const reference = typeof body.reference === 'string' ? body.reference.trim() : `FF-${Date.now()}`
    const orderType = typeof body.orderType === 'string' ? body.orderType : 'other'
    const orderId = typeof body.orderId === 'string' ? body.orderId : null

    if (!amount || amount <= 0) throw new ApiError(422, 'validation_failed', 'Amount must be positive.')
    if (!msisdn) throw new ApiError(422, 'validation_failed', 'Phone number is required.')

    const creds = await megapayService.getCredentials(db, 'platform', 'forkfast')
    if (!creds) throw new ApiError(409, 'not_connected', 'MegaPay account is not connected. Connect your account first.')

    const conn = await megapayService.getConnection(db, 'platform', 'forkfast')
    const result = await initiateStkPush(creds, amount, msisdn, reference)

    if (result.success && result.transactionRequestId) {
      // Record transaction
      const txId = crypto.randomUUID()
      const now = nowIso()
      await db.prepare(
        `INSERT INTO megapay_transactions (id, connection_id, owner_type, owner_id, order_type, order_id, reference, transaction_request_id, amount_minor, currency, msisdn, status, created_at, updated_at) VALUES (?, ?, 'platform', 'forkfast', ?, ?, ?, ?, ?, 'KES', ?, 'pending', ?, ?)`
      ).bind(txId, conn!.id, orderType, orderId, reference, result.transactionRequestId, Math.round(amount * 100), msisdn, now, now).run()

      // Update last payment
      await db.prepare('UPDATE merchant_payment_connections SET last_payment_at = ? WHERE id = ?').bind(now, conn!.id).run()
    }

    return jsonOk({
      success: result.success,
      transactionRequestId: result.transactionRequestId,
      message: result.message,
    })
  })

  // Verify transaction status
  routes.post('/verify-transaction', requireWrite, async (c) => {
    const db = requireDb(c.env)
    const body = await c.req.json().catch(() => null) as Record<string, unknown> | null
    if (!body) throw new ApiError(400, 'bad_request', 'Send a JSON object.')
    const requestId = typeof body.transactionRequestId === 'string' ? body.transactionRequestId : ''
    if (!requestId) throw new ApiError(422, 'validation_failed', 'Transaction request ID is required.')

    const creds = await megapayService.getCredentials(db, 'platform', 'forkfast')
    if (!creds) throw new ApiError(409, 'not_connected', 'MegaPay account is not connected.')

    const result = await checkTransactionStatus(creds, requestId)

    // Update transaction record if found
    const tx = await db.prepare('SELECT * FROM megapay_transactions WHERE transaction_request_id = ?').bind(requestId).first<any>()
    if (tx) {
      const status = result.transactionStatus === 'Completed' ? 'completed' : (result.resultCode === '0' ? 'completed' : 'failed')
      const now = nowIso()
      await db.prepare(
        `UPDATE megapay_transactions SET status = ?, transaction_id = ?, transaction_receipt = ?, result_code = ?, result_desc = ?, verified_at = ?, updated_at = ? WHERE id = ?`
      ).bind(status, result.transactionId, result.transactionReceipt, result.resultCode, result.resultDesc, now, now, tx.id).run()

      if (status === 'completed' && result.transactionReceipt) {
        await db.prepare(
          `INSERT INTO payment_receipts (id, transaction_id, receipt_number, amount_minor, currency, paid_at, created_at) VALUES (?, ?, ?, ?, 'KES', ?, ?)`
        ).bind(crypto.randomUUID(), tx.id, result.transactionReceipt, tx.amount_minor, result.transactionDate || now, now).run()
      }
    }

    return jsonOk({
      resultCode: result.resultCode,
      resultDesc: result.resultDesc,
      transactionStatus: result.transactionStatus,
      transactionId: result.transactionId,
      transactionReceipt: result.transactionReceipt,
      transactionAmount: result.transactionAmount,
    })
  })

  // Webhook endpoint for MegaPay callbacks
  routes.post('/webhook', async (c) => {
    const db = requireDb(c.env)
    const body = await c.req.json().catch(() => null)
    const payload = parseWebhookPayload(body)
    if (!payload) return c.json({ ok: true }, 200)

    const now = nowIso()

    // Find transaction by reference or request ID
    let tx: any = null
    if (payload.TransactionReference) {
      tx = await db.prepare('SELECT * FROM megapay_transactions WHERE reference = ?').bind(payload.TransactionReference).first<any>()
    }
    if (!tx && payload.CheckoutRequestID) {
      tx = await db.prepare('SELECT * FROM megapay_transactions WHERE transaction_request_id = ?').bind(payload.CheckoutRequestID).first<any>()
    }

    if (tx) {
      // Idempotency: skip if already completed
      if (tx.status === 'completed') {
        return c.json({ ok: true }, 200)
      }

      // Server-side verification: call MegaPay API to confirm transaction status
      const verification = await megapayService.verifyTransactionViaApi(db, tx)

      if (verification.verified) {
        const receipt = verification.transactionReceipt || payload.TransactionReceipt
        await db.prepare(
          `UPDATE megapay_transactions SET status = 'completed', transaction_id = ?, transaction_receipt = COALESCE(?, transaction_receipt), result_code = ?, result_desc = ?, webhook_received_at = ?, verified_at = ?, updated_at = ? WHERE id = ?`
        ).bind(verification.transactionId || tx.transaction_id, receipt, verification.resultCode || String(payload.ResponseCode), verification.resultDesc || payload.ResponseDescription, now, now, now, tx.id).run()

        if (receipt) {
          await db.prepare(
            `INSERT OR IGNORE INTO payment_receipts (id, transaction_id, receipt_number, amount_minor, currency, paid_at, created_at) VALUES (?, ?, ?, ?, 'KES', ?, ?)`
          ).bind(crypto.randomUUID(), tx.id, receipt, tx.amount_minor, payload.TransactionDate || now, now).run()
        }
      } else {
        // Verification failed or transaction not completed
        await db.prepare(
          `UPDATE megapay_transactions SET status = ?, result_code = ?, result_desc = ?, webhook_received_at = ?, updated_at = ? WHERE id = ?`
        ).bind(verification.status, verification.resultCode, verification.resultDesc, now, now, tx.id).run()
      }
    }

    // Always return 200 to MegaPay
    return c.json({ ok: true }, 200)
  })

  routes.all('*', () => { throw new ApiError(404, 'not_found', 'Unknown MegaPay endpoint.') })
  routes.onError((error) => handleApiError(error))
  return routes
}

// Public MegaPay routes (restaurant connections + checkout)
export function createPublicMegaPayRoutes() {
  const routes = new Hono<{ Bindings: Env }>()

  // Get restaurant connection status (requires customer session)
  routes.get('/connection', async (c) => {
    const db = requireDb(c.env)
    const token = c.req.header('Authorization')?.replace('Bearer ', '') || c.req.query('token')
    if (!token) throw new ApiError(401, 'unauthorized', 'Session token required.')
    const customer = await (await import('../customers/repository')).getCustomerBySessionToken(db, token)
    if (!customer) throw new ApiError(401, 'unauthorized', 'Invalid or expired session.')

    // Use authenticated customer's ID, not query param (prevent cross-customer access)
    const customerId = customer.id

    // Find the customer's website to get tenant ID
    const website = await db.prepare('SELECT id FROM customer_websites WHERE customer_id = ? LIMIT 1').bind(customerId).first<any>()
    if (!website) throw new ApiError(404, 'not_found', 'No website found for customer.')

    const conn = await megapayService.getConnection(db, 'restaurant', website.id)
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

  // Connect restaurant MegaPay account
  routes.post('/connection', async (c) => {
    const db = requireDb(c.env)
    const token = c.req.header('Authorization')?.replace('Bearer ', '') || c.req.query('token')
    if (!token) throw new ApiError(401, 'unauthorized', 'Session token required.')
    const customer = await (await import('../customers/repository')).getCustomerBySessionToken(db, token)
    if (!customer) throw new ApiError(401, 'unauthorized', 'Invalid or expired session.')

    const body = await c.req.json().catch(() => null) as Record<string, unknown> | null
    if (!body) throw new ApiError(400, 'bad_request', 'Send a JSON object.')

    const email = typeof body.email === 'string' ? body.email.trim() : ''
    const apiKey = typeof body.apiKey === 'string' ? body.apiKey.trim() : ''
    if (!email || !apiKey) throw new ApiError(422, 'validation_failed', 'Email and API key are required.')

    const website = await db.prepare('SELECT id FROM customer_websites WHERE customer_id = ? LIMIT 1').bind(customer.id).first<any>()
    if (!website) throw new ApiError(404, 'not_found', 'No website found for customer.')

    const conn = await megapayService.upsertConnection(db, 'restaurant', website.id, email, apiKey, body.accountLabel as string)
    return jsonOk({ ok: true, connectionId: conn.id })
  })

  // Test restaurant connection
  routes.post('/connection/test', async (c) => {
    const db = requireDb(c.env)
    const token = c.req.header('Authorization')?.replace('Bearer ', '') || c.req.query('token')
    if (!token) throw new ApiError(401, 'unauthorized', 'Session token required.')
    const customer = await (await import('../customers/repository')).getCustomerBySessionToken(db, token)
    if (!customer) throw new ApiError(401, 'unauthorized', 'Invalid or expired session.')

    const website = await db.prepare('SELECT id FROM customer_websites WHERE customer_id = ? LIMIT 1').bind(customer.id).first<any>()
    if (!website) throw new ApiError(404, 'not_found', 'No website found for customer.')

    const result = await megapayService.testConnection(db, 'restaurant', website.id)
    return jsonOk(result)
  })

  // Disconnect restaurant account
  routes.post('/connection/disconnect', async (c) => {
    const db = requireDb(c.env)
    const token = c.req.header('Authorization')?.replace('Bearer ', '') || c.req.query('token')
    if (!token) throw new ApiError(401, 'unauthorized', 'Session token required.')
    const customer = await (await import('../customers/repository')).getCustomerBySessionToken(db, token)
    if (!customer) throw new ApiError(401, 'unauthorized', 'Invalid or expired session.')

    const website = await db.prepare('SELECT id FROM customer_websites WHERE customer_id = ? LIMIT 1').bind(customer.id).first<any>()
    if (!website) throw new ApiError(404, 'not_found', 'No website found for customer.')

    await megapayService.disconnectConnection(db, 'restaurant', website.id)
    return jsonOk({ ok: true })
  })

  // Initiate STK Push for restaurant order (uses restaurant's own credentials)
  routes.post('/stk-push', async (c) => {
    const db = requireDb(c.env)
    const token = c.req.header('Authorization')?.replace('Bearer ', '') || c.req.query('token')
    if (!token) throw new ApiError(401, 'unauthorized', 'Session token required.')
    const customer = await (await import('../customers/repository')).getCustomerBySessionToken(db, token)
    if (!customer) throw new ApiError(401, 'unauthorized', 'Invalid or expired session.')

    const body = await c.req.json().catch(() => null) as Record<string, unknown> | null
    if (!body) throw new ApiError(400, 'bad_request', 'Send a JSON object.')

    const websiteId = typeof body.websiteId === 'string' ? body.websiteId : ''
    const amount = typeof body.amount === 'number' ? body.amount : Number(body.amount)
    const msisdn = typeof body.msisdn === 'string' ? body.msisdn.trim() : ''
    const reference = typeof body.reference === 'string' ? body.reference.trim() : `ORD-${Date.now()}`
    const orderId = typeof body.orderId === 'string' ? body.orderId : null

    if (!websiteId) throw new ApiError(422, 'validation_failed', 'Website ID is required.')
    // Verify website belongs to authenticated customer
    const ownedWebsite = await db.prepare('SELECT id FROM customer_websites WHERE id = ? AND customer_id = ?').bind(websiteId, customer.id).first<any>()
    if (!ownedWebsite) throw new ApiError(403, 'forbidden', 'Access denied.')
    if (!amount || amount <= 0) throw new ApiError(422, 'validation_failed', 'Amount must be positive.')
    if (!msisdn) throw new ApiError(422, 'validation_failed', 'Phone number is required.')

    // Resolve credentials from the restaurant's connection (server-side, not from frontend)
    const creds = await megapayService.getCredentials(db, 'restaurant', websiteId)
    if (!creds) throw new ApiError(409, 'not_connected', 'This restaurant has not connected a MegaPay account. M-Pesa checkout is unavailable.')

    const conn = await megapayService.getConnection(db, 'restaurant', websiteId)
    const result = await initiateStkPush(creds, amount, msisdn, reference)

    if (result.success && result.transactionRequestId) {
      const txId = crypto.randomUUID()
      const now = nowIso()
      await db.prepare(
        `INSERT INTO megapay_transactions (id, connection_id, owner_type, owner_id, order_type, order_id, reference, transaction_request_id, amount_minor, currency, msisdn, status, created_at, updated_at) VALUES (?, ?, 'restaurant', ?, 'food_order', ?, ?, ?, ?, 'KES', ?, 'pending', ?, ?)`
      ).bind(txId, conn!.id, websiteId, orderId, reference, result.transactionRequestId, Math.round(amount * 100), msisdn, now, now).run()

      await db.prepare('UPDATE merchant_payment_connections SET last_payment_at = ? WHERE id = ?').bind(now, conn!.id).run()
    }

    return jsonOk({
      success: result.success,
      transactionRequestId: result.transactionRequestId,
      message: result.message,
    })
  })

  // Verify restaurant transaction
  routes.post('/verify-transaction', async (c) => {
    const db = requireDb(c.env)
    const body = await c.req.json().catch(() => null) as Record<string, unknown> | null
    if (!body) throw new ApiError(400, 'bad_request', 'Send a JSON object.')
    const requestId = typeof body.transactionRequestId === 'string' ? body.transactionRequestId : ''
    if (!requestId) throw new ApiError(422, 'validation_failed', 'Transaction request ID is required.')

    const tx = await db.prepare('SELECT * FROM megapay_transactions WHERE transaction_request_id = ?').bind(requestId).first<any>()
    if (!tx) throw new ApiError(404, 'not_found', 'Transaction not found.')

    const conn = await megapayService.getConnectionById(db, tx.connection_id)
    if (!conn) throw new ApiError(404, 'not_found', 'Connection not found.')

    const apiKey = await megapayService.decryptApiKey(conn.encryptedApiKey)
    const creds = { apiKey, email: conn.megapayEmail }

    const result = await checkTransactionStatus(creds, requestId)

    const status = result.transactionStatus === 'Completed' ? 'completed' : (result.resultCode === '0' ? 'completed' : 'failed')
    const now = nowIso()
    await db.prepare(
      `UPDATE megapay_transactions SET status = ?, transaction_id = ?, transaction_receipt = ?, result_code = ?, result_desc = ?, verified_at = ?, updated_at = ? WHERE id = ?`
    ).bind(status, result.transactionId, result.transactionReceipt, result.resultCode, result.resultDesc, now, now, tx.id).run()

    if (status === 'completed' && result.transactionReceipt) {
      await db.prepare(
        `INSERT OR IGNORE INTO payment_receipts (id, transaction_id, receipt_number, amount_minor, currency, paid_at, created_at) VALUES (?, ?, ?, ?, 'KES', ?, ?)`
      ).bind(crypto.randomUUID(), tx.id, result.transactionReceipt, tx.amount_minor, result.transactionDate || now, now).run()
    }

    return jsonOk({
      resultCode: result.resultCode,
      resultDesc: result.resultDesc,
      transactionStatus: result.transactionStatus,
      transactionId: result.transactionId,
      transactionReceipt: result.transactionReceipt,
      transactionAmount: result.transactionAmount,
    })
  })

  // Webhook endpoint (shared - routes to correct transaction)
  routes.post('/webhook', async (c) => {
    const db = requireDb(c.env)
    const body = await c.req.json().catch(() => null)
    const payload = parseWebhookPayload(body)
    if (!payload) return c.json({ ok: true }, 200)

    const now = nowIso()
    let tx: any = null
    if (payload.TransactionReference) {
      tx = await db.prepare('SELECT * FROM megapay_transactions WHERE reference = ?').bind(payload.TransactionReference).first<any>()
    }
    if (!tx && payload.CheckoutRequestID) {
      tx = await db.prepare('SELECT * FROM megapay_transactions WHERE transaction_request_id = ?').bind(payload.CheckoutRequestID).first<any>()
    }

    if (tx) {
      if (tx.status === 'completed') return c.json({ ok: true }, 200)

      // Server-side verification: call MegaPay API to confirm transaction status
      const verification = await megapayService.verifyTransactionViaApi(db, tx)

      if (verification.verified) {
        const receipt = verification.transactionReceipt || payload.TransactionReceipt
        await db.prepare(
          `UPDATE megapay_transactions SET status = 'completed', transaction_id = ?, transaction_receipt = COALESCE(?, transaction_receipt), result_code = ?, result_desc = ?, webhook_received_at = ?, verified_at = ?, updated_at = ? WHERE id = ?`
        ).bind(verification.transactionId || tx.transaction_id, receipt, verification.resultCode || String(payload.ResponseCode), verification.resultDesc || payload.ResponseDescription, now, now, now, tx.id).run()

        if (receipt) {
          await db.prepare(
            `INSERT OR IGNORE INTO payment_receipts (id, transaction_id, receipt_number, amount_minor, currency, paid_at, created_at) VALUES (?, ?, ?, ?, 'KES', ?, ?)`
          ).bind(crypto.randomUUID(), tx.id, receipt, tx.amount_minor, payload.TransactionDate || now, now).run()
        }
      } else {
        await db.prepare(
          `UPDATE megapay_transactions SET status = ?, result_code = ?, result_desc = ?, webhook_received_at = ?, updated_at = ? WHERE id = ?`
        ).bind(verification.status, verification.resultCode, verification.resultDesc, now, now, tx.id).run()
      }
    }

    return c.json({ ok: true }, 200)
  })

  // Get restaurant payment dashboard data
  routes.get('/dashboard', async (c) => {
    const db = requireDb(c.env)
    const token = c.req.header('Authorization')?.replace('Bearer ', '') || c.req.query('token')
    if (!token) throw new ApiError(401, 'unauthorized', 'Session token required.')
    const customer = await (await import('../customers/repository')).getCustomerBySessionToken(db, token)
    if (!customer) throw new ApiError(401, 'unauthorized', 'Invalid or expired session.')

    const website = await db.prepare('SELECT id FROM customer_websites WHERE customer_id = ? LIMIT 1').bind(customer.id).first<any>()
    if (!website) throw new ApiError(404, 'not_found', 'No website found for customer.')

    const conn = await megapayService.getConnection(db, 'restaurant', website.id)
    const txs = await db.prepare(
      'SELECT * FROM megapay_transactions WHERE owner_type = ? AND owner_id = ? ORDER BY created_at DESC LIMIT 50'
    ).bind('restaurant', website.id).all<any>()

    const completedCount = txs.results?.filter((t: any) => t.status === 'completed').length || 0
    const pendingCount = txs.results?.filter((t: any) => t.status === 'pending').length || 0
    const failedCount = txs.results?.filter((t: any) => t.status === 'failed').length || 0
    const totalPaid = txs.results?.filter((t: any) => t.status === 'completed').reduce((sum: number, t: any) => sum + t.amount_minor, 0) || 0

    return jsonOk({
      connection: conn ? {
        email: conn.megapayEmail,
        status: conn.connectionStatus,
        verificationStatus: conn.verificationStatus,
        connectedAt: conn.connectedAt,
        lastPaymentAt: conn.lastPaymentAt,
      } : null,
      summary: {
        totalTransactions: txs.results?.length || 0,
        completed: completedCount,
        pending: pendingCount,
        failed: failedCount,
        totalPaidMinor: totalPaid,
      },
      transactions: (txs.results || []).map((t: any) => ({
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
