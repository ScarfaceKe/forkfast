import { ApiError } from '../http/errors'
import { nowIso } from '../db/client'
import { getPreview } from '../demo/repository'
import * as repo from './repository'
import { themeByKey } from '../../shared/purchase'
import type { Env } from '../env'
import { reportIncident, recordSecurityEvent } from '../ops/monitor'
import { consumeRateLimit } from '../auth/rate-limit'

export function mpesaConfigured(env: Env): boolean {
  return Boolean(env.MPESA_CONSUMER_KEY && env.MPESA_CONSUMER_SECRET && env.MPESA_SHORTCODE && env.MPESA_PASSKEY && env.MPESA_CALLBACK_URL)
}

export function testMode(env: Env): boolean {
  return (env.MPESA_TEST_MODE ?? '').toLowerCase() === 'true'
}

function baseUrl(env: Env): string {
  return (env.MPESA_ENV ?? 'sandbox').toLowerCase() === 'production'
    ? 'https://api.safaricom.co.ke'
    : 'https://sandbox.safaricom.co.ke'
}

async function getAccessToken(env: Env): Promise<string> {
  const key = env.MPESA_CONSUMER_KEY!
  const secret = env.MPESA_CONSUMER_SECRET!
  const auth = btoa(`${key}:${secret}`)
  const res = await fetch(`${baseUrl(env)}/oauth/v1/generate?grant_type=client_credentials`, {
    headers: { Authorization: `Basic ${auth}` },
  })
  if (!res.ok) throw new ApiError(502, 'mpesa_auth_failed', 'Could not authenticate with M-Pesa.')
  const body = (await res.json()) as { access_token?: string }
  if (!body.access_token) throw new ApiError(502, 'mpesa_auth_failed', 'M-Pesa did not return an access token.')
  return body.access_token
}

function normalisePhone(phone: string): string {
  const digits = phone.replace(/\D/g, '')
  if (digits.startsWith('0')) return '254' + digits.slice(1)
  if (digits.startsWith('254')) return digits
  if (digits.startsWith('+')) return digits.slice(1)
  return digits
}

export async function startCheckout(env: Env, db: D1Database, previewId: string, input: {
  customerName: string
  customerPhone: string
  customerEmail?: string | null
  themeKey: string
  packageType?: string
}, ip?: string | null, userAgent?: string | null): Promise<{ purchaseId: string; checkoutRequestId: string | null; status: string }> {
  const preview = await getPreview(db, previewId)
  if (!preview) throw new ApiError(404, 'not_found', 'That preview does not exist.')
  if (preview.status !== 'approved' && preview.status !== 'shared' && preview.status !== 'purchased') {
    throw new ApiError(409, 'not_ready', 'This preview is not ready for purchase.')
  }
  const pricing = await repo.getPricing(db)
  if (!pricing.active) {
    throw new ApiError(409, 'pricing_not_configured', 'Pricing is not configured yet.')
  }
  const customerName = (input.customerName ?? '').trim()
  const customerPhone = normalisePhone(input.customerPhone ?? '')
  if (!customerName) throw new ApiError(422, 'validation_failed', 'Customer name is required.')
  if (!/^2547\d{8}$/.test(customerPhone)) throw new ApiError(422, 'validation_failed', 'Enter a valid Kenyan mobile number.')
  const theme = themeByKey(input.themeKey)

  const packageType = input.packageType === 'lifetime' ? 'lifetime' : 'monthly'

  // Limit checkout spam per caller; a checkout is always a customer action.
  const checkoutLimit = await consumeRateLimit(db, `checkout:${ip ?? 'unknown'}:${previewId}`, { limit: 20, windowSeconds: 600 })
  if (!checkoutLimit.allowed) throw new ApiError(429, 'too_many_attempts', 'Too many checkout attempts. Wait a few minutes and try again.')

  // Determine prices based on package type
  let amountMinor: number
  let setupFeeMinor: number
  if (packageType === 'lifetime') {
    // Lifetime: KSh 30,000 one-time, no setup fee, no subscription
    amountMinor = pricing.lifetimePriceMinor ?? 3000000
    setupFeeMinor = 0
  } else {
    // Monthly: KSh 10,000 initial (5,000 subscription + 5,000 setup)
    amountMinor = pricing.standardPriceMinor + pricing.setupFeeMinor
    setupFeeMinor = pricing.setupFeeMinor
  }

  // Prevent duplicate pending checkout for same preview/phone
  const existing = await db.prepare("SELECT id FROM website_purchases WHERE preview_id = ? AND customer_phone = ? AND status = 'pending_payment' ORDER BY created_at DESC LIMIT 1").bind(previewId, customerPhone).first<{ id: string }>()
  if (existing) {
    throw new ApiError(409, 'duplicate_checkout', 'A checkout is already in progress for this number.')
  }

  // Create price snapshot
  const priceSnapshot = JSON.stringify({
    packageType,
    amountMinor,
    setupFeeMinor,
    maintenanceMonthlyMinor: pricing.maintenanceMonthlyMinor,
    currency: pricing.currency,
    version: pricing.version,
    capturedAt: new Date().toISOString(),
  })

  const purchase = await repo.createPurchase(db, {
    previewId,
    leadId: preview.lead_id,
    businessName: preview.business_name,
    themeKey: theme.key,
    customerName,
    customerPhone,
    customerEmail: input.customerEmail ?? null,
    amountMinor,
    setupFeeMinor,
    maintenanceMonthlyMinor: pricing.maintenanceMonthlyMinor,
    currency: pricing.currency,
    packageType,
    priceSnapshot,
    priceVersion: pricing.version,
  })

  await repo.recordEvent(db, previewId, 'checkout_started', theme.key, { purchaseId: purchase.id }, ip ?? null, userAgent ?? null)

  if (!mpesaConfigured(env) && !testMode(env)) {
    await repo.updatePurchase(db, purchase.id, { status: 'failed', failureReason: 'M-Pesa is not configured.' })
    throw new ApiError(503, 'payment_not_configured', 'M-Pesa payments are not configured yet.')
  }

  if (testMode(env)) {
    // Simulate an STK push result
    const fakeCheckout = `TEST-${purchase.id}`
    await repo.updatePurchase(db, purchase.id, { checkoutRequestId: fakeCheckout, merchantRequestId: fakeCheckout })
    return { purchaseId: purchase.id, checkoutRequestId: fakeCheckout, status: 'pending_payment' }
  }

  const token = await getAccessToken(env)
  const timestamp = new Date().toISOString().replace(/[-:T.Z]/g, '').slice(0, 14)
  const password = btoa(`${env.MPESA_SHORTCODE}${env.MPESA_PASSKEY}${timestamp}`)
  const stkBody = {
    BusinessShortCode: env.MPESA_SHORTCODE,
    Password: password,
    Timestamp: timestamp,
    TransactionType: 'CustomerPayBillOnline',
    Amount: Math.round(amountMinor / 100),
    PartyA: customerPhone,
    PartyB: env.MPESA_SHORTCODE,
    PhoneNumber: customerPhone,
    CallBackURL: env.MPESA_CALLBACK_URL,
    AccountReference: preview.business_name.slice(0, 12),
    TransactionDesc: 'My Restaurant website',
  }
  const res = await fetch(`${baseUrl(env)}/mpesa/stkpush/v1/processrequest`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(stkBody),
  })
  const data = (await res.json().catch(() => ({}))) as { CheckoutRequestID?: string; MerchantRequestID?: string; ResponseCode?: string; ResponseDescription?: string }
  if (!res.ok || data.ResponseCode !== '0') {
    await repo.updatePurchase(db, purchase.id, { status: 'failed', failureReason: data.ResponseDescription ?? 'STK push failed.' })
    throw new ApiError(502, 'stk_failed', data.ResponseDescription ?? 'M-Pesa request failed.')
  }
  await repo.updatePurchase(db, purchase.id, {
    checkoutRequestId: data.CheckoutRequestID ?? null,
    merchantRequestId: data.MerchantRequestID ?? null,
  })
  return { purchaseId: purchase.id, checkoutRequestId: data.CheckoutRequestID ?? null, status: 'pending_payment' }
}

export async function handleCallback(db: D1Database, body: any): Promise<void> {
  const stk = body?.Body?.stkCallback
  if (!stk) return
  const checkoutRequestId = stk.CheckoutRequestID
  const resultCode = stk.ResultCode
  const purchase = checkoutRequestId ? await repo.getPurchaseByCheckout(db, String(checkoutRequestId)) : null
  if (!purchase) {
    // A renewal invoice uses the same callback endpoint. Check it before
    // treating the callback as unknown.
    if (checkoutRequestId) {
      const items = stk.CallbackMetadata?.Item ?? []
      const receipt = items.find((i: any) => i.Name === 'MpesaReceiptNumber')?.Value ?? null
      const amountRaw = items.find((i: any) => i.Name === 'Amount')?.Value
      const amount = amountRaw == null ? null : Number(amountRaw)
      const { handleSubscriptionCallback } = await import('../commercial/renewals')
      const handled = await handleSubscriptionCallback(db, String(checkoutRequestId), Number(resultCode), amount, receipt ? String(receipt) : null)
      if (handled) return
    }
    await recordSecurityEvent(db, { kind: 'payment', severity: 'warning', summary: 'Payment callback referenced an unknown checkout', detail: { resultCode: stk.ResultCode ?? null } })
    return
  }
  // Duplicate callback protection: a completed payment is never processed twice.
  if (purchase.status === 'paid') {
    await recordSecurityEvent(db, { kind: 'payment', severity: 'info', summary: 'Duplicate payment callback ignored', detail: { purchaseId: purchase.id } })
    return
  }
  if (resultCode === 0) {
    const items = stk.CallbackMetadata?.Item ?? []
    const receipt = items.find((i: any) => i.Name === 'MpesaReceiptNumber')?.Value ?? null
    // Server-side amount validation against the stored price snapshot.
    const callbackAmount = Number(items.find((i: any) => i.Name === 'Amount')?.Value)
    const expectedAmount = purchase.amountMinor / 100
    if (!Number.isFinite(callbackAmount) || Math.abs(callbackAmount - expectedAmount) > 0.01) {
      await reportIncident(db, {
        fingerprint: `payment.callback_amount_mismatch:${purchase.id}`,
        severity: 'critical',
        title: 'M-Pesa callback amount did not match the purchase price',
        detail: { purchaseId: purchase.id, expected: expectedAmount, received: Number.isFinite(callbackAmount) ? callbackAmount : null },
      }).catch(() => undefined)
      return
    }
    await repo.updatePurchase(db, purchase.id, {
      status: 'paid',
      mpesaReceipt: receipt ? String(receipt) : null,
      paidAt: nowIso(),
    })
    await db.prepare('UPDATE demo_previews SET purchased_at = ?, updated_at = ? WHERE id = ?').bind(nowIso(), nowIso(), purchase.previewId).run()
    await repo.recordEvent(db, purchase.previewId, 'payment_completed', purchase.themeKey, { purchaseId: purchase.id, receipt })
    // Trigger customer creation and website provisioning
    try {
      const { createCustomerFromPurchase } = await import('../customers/service')
      await createCustomerFromPurchase(db, purchase.id)
      // Create subscription record for monthly packages
      if (purchase.packageType === 'monthly') {
        const website = await db.prepare('SELECT id, customer_id FROM customer_websites WHERE purchase_id = ? LIMIT 1').bind(purchase.id).first<{ id: string; customer_id: string }>()
        if (website) {
          const customer = { id: website.customer_id }
          const now = nowIso()
          const nextBilling = new Date()
          nextBilling.setMonth(nextBilling.getMonth() + 1)
          await db.prepare(`INSERT OR IGNORE INTO website_subscriptions (id, customer_id, website_id, purchase_id, package_type, amount_minor, currency, status, billing_frequency, next_billing_date, last_payment_at, created_at, updated_at) VALUES (?, ?, ?, ?, 'monthly', ?, ?, 'active', 'monthly', ?, ?, ?, ?)`)
            .bind(crypto.randomUUID(), customer.id, website.id, purchase.id, purchase.amountMinor - purchase.setupFeeMinor, purchase.currency, nextBilling.toISOString(), now, now, now).run()
        }
      }
    } catch (err) {
      console.error('Customer creation failed:', err)
    }
  } else {
    await repo.updatePurchase(db, purchase.id, {
      status: 'failed',
      failureReason: stk.ResultDesc ?? 'Payment failed.',
    })
  }
}

export async function simulatePayment(db: D1Database, purchaseId: string): Promise<void> {
  // Test-only helper
  const purchase = await repo.getPurchase(db, purchaseId)
  if (!purchase) throw new ApiError(404, 'not_found', 'Purchase not found.')
  await repo.updatePurchase(db, purchase.id, { status: 'paid', mpesaReceipt: `TEST-${purchase.id}`, paidAt: nowIso() })
  await db.prepare('UPDATE demo_previews SET purchased_at = ?, updated_at = ? WHERE id = ?').bind(nowIso(), nowIso(), purchase.previewId).run()
  await repo.recordEvent(db, purchase.previewId, 'payment_completed', purchase.themeKey, { purchaseId: purchase.id, test: true })
  // Trigger customer creation and website provisioning
  try {
    const { createCustomerFromPurchase } = await import('../customers/service')
    await createCustomerFromPurchase(db, purchase.id)
    // Create subscription record for monthly packages
    if (purchase.packageType === 'monthly') {
      const website = await db.prepare('SELECT id, customer_id FROM customer_websites WHERE purchase_id = ? LIMIT 1').bind(purchase.id).first<{ id: string; customer_id: string }>()
      if (website) {
        const now = nowIso()
        const nextBilling = new Date()
        nextBilling.setMonth(nextBilling.getMonth() + 1)
        await db.prepare(`INSERT OR IGNORE INTO website_subscriptions (id, customer_id, website_id, purchase_id, package_type, amount_minor, currency, status, billing_frequency, next_billing_date, last_payment_at, created_at, updated_at) VALUES (?, ?, ?, ?, 'monthly', ?, ?, 'active', 'monthly', ?, ?, ?, ?)`)
          .bind(crypto.randomUUID(), website.customer_id, website.id, purchase.id, purchase.amountMinor - purchase.setupFeeMinor, purchase.currency, nextBilling.toISOString(), now, now, now).run()
      }
    }
  } catch (err) {
    console.error('Customer creation failed:', err)
  }
}

export async function getPricing(db: D1Database) {
  return repo.getPricing(db)
}

export async function updatePricing(db: D1Database, patch: any, adminId: string) {
  return repo.updatePricing(db, patch, adminId)
}

