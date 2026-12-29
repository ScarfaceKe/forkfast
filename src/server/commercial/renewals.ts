// Monthly website subscriptions. Renewal is never automatic: background work
// only creates invoices and reminders. The customer must choose Pay Now, and
// only that explicit request starts an STK Push. Lifetime purchases have no
// subscription row, so they are never billed or suspended.
import { all, first, newId, nowIso, run } from '../db/client'
import { ApiError } from '../http/errors'
import type { Env } from '../env'
import * as megapayService from '../megapay/service'
import { initiateStkPush } from '../megapay/adapter'

const DAY_MS = 24 * 60 * 60 * 1000
export const GRACE_DAYS = 7

const isoDate = (date: Date) => date.toISOString().slice(0, 10)

export async function getWebsiteSubscription(db: D1Database, websiteId: string): Promise<any | null> {
  const row = await first<any>(db, 'SELECT * FROM website_subscriptions WHERE website_id = ? ORDER BY created_at DESC LIMIT 1', websiteId)
  if (!row) return null
  return {
    id: row.id, websiteId: row.website_id, purchaseId: row.purchase_id, packageType: row.package_type,
    amountMinor: row.amount_minor, currency: row.currency, status: row.status,
    billingFrequency: row.billing_frequency, nextBillingDate: row.next_billing_date,
    lastPaymentAt: row.last_payment_at, createdAt: row.created_at,
  }
}

export async function listInvoices(db: D1Database, websiteId: string): Promise<any[]> {
  const rows = await all<any>(db, 'SELECT * FROM subscription_invoices WHERE website_id = ? ORDER BY due_date DESC', websiteId)
  return rows.map((row) => ({
    id: row.id, subscriptionId: row.subscription_id, amountMinor: row.amount_minor, currency: row.currency,
    dueDate: row.due_date, status: row.status, receipt: row.receipt, checkoutRequestId: row.checkout_request_id,
    reminderSentAt: row.reminder_sent_at, paidAt: row.paid_at, createdAt: row.created_at,
  }))
}

/**
 * Creates invoices inside the 3-day reminder window and applies the 7-day
 * grace period. It never initiates a payment.
 */
export async function runRenewalCycle(db: D1Database, now = new Date()): Promise<{ invoicesCreated: number; reminders: number; pastDue: number; suspended: number }> {
  const today = isoDate(now)
  const windowEnd = isoDate(new Date(now.getTime() + 3 * DAY_MS))
  const subscriptions = await all<any>(db, "SELECT * FROM website_subscriptions WHERE status IN ('active', 'past_due')")
  let invoicesCreated = 0
  let reminders = 0
  let pastDue = 0
  let suspended = 0
  const stamp = nowIso()
  for (const sub of subscriptions) {
    if (sub.package_type !== 'monthly' || !sub.next_billing_date) continue
    const due = String(sub.next_billing_date).slice(0, 10)
    if (due <= windowEnd) {
      const existing = await first<any>(db, 'SELECT * FROM subscription_invoices WHERE subscription_id = ? AND due_date = ?', sub.id, due)
      if (!existing) {
        await run(
          db,
          `INSERT OR IGNORE INTO subscription_invoices (id, subscription_id, customer_id, website_id, amount_minor, currency, due_date, status, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, 'unpaid', ?, ?)`,
          newId(), sub.id, sub.customer_id, sub.website_id, sub.amount_minor, sub.currency, due, stamp, stamp,
        )
        invoicesCreated += 1
      }
    }
    // Pick the oldest unpaid invoice for grace period handling.
    const unpaid = await first<any>(db, "SELECT * FROM subscription_invoices WHERE subscription_id = ? AND status IN ('unpaid', 'failed') ORDER BY due_date ASC LIMIT 1", sub.id)
    if (unpaid?.reminder_sent_at == null && unpaid && unpaid.due_date <= windowEnd) {
      await run(db, 'UPDATE subscription_invoices SET reminder_sent_at = ?, updated_at = ? WHERE id = ?', stamp, stamp, unpaid.id)
      await run(
        db,
        `INSERT INTO onboarding_notifications (id, website_id, customer_id, notification_type, channel, status, created_at)
         VALUES (?, ?, ?, 'renewal_reminder', 'email', 'pending', ?)`,
        newId(), sub.website_id, sub.customer_id, stamp,
      )
      reminders += 1
    }
    if (unpaid && unpaid.due_date < today) {
      const overdueDays = Math.floor((Date.parse(today + 'T00:00:00Z') - Date.parse(unpaid.due_date + 'T00:00:00Z')) / DAY_MS)
      if (sub.status === 'active') {
        await run(db, "UPDATE website_subscriptions SET status = 'past_due', updated_at = ? WHERE id = ?", stamp, sub.id)
        pastDue += 1
      }
      if (overdueDays > GRACE_DAYS) {
        await run(db, "UPDATE website_subscriptions SET status = 'suspended', updated_at = ? WHERE id = ? AND status <> 'suspended'", stamp, sub.id)
        const website = await first<any>(db, 'SELECT id, status, package_type FROM customer_websites WHERE id = ?', sub.website_id)
        if (website && website.package_type === 'monthly' && website.status !== 'suspended') {
          // Data is preserved. Only the public status changes.
          await run(db, "UPDATE customer_websites SET status = 'suspended', subscription_status = 'expired', updated_at = ? WHERE id = ?", stamp, website.id)
          await run(db, 'INSERT INTO website_status_history (id, website_id, from_status, to_status, reason, changed_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
            newId(), website.id, website.status, 'suspended', 'Monthly subscription unpaid after the 7-day grace period', 'system', stamp)
          suspended += 1
        }
      }
    }
  }
  return { invoicesCreated, reminders, pastDue, suspended }
}

export async function ensureRenewalCycleQueued(db: D1Database): Promise<boolean> {
  const existing = await first<{ id: string }>(
    db,
    "SELECT id FROM jobs WHERE type = 'subscriptions.renewals' AND status IN ('queued', 'running') AND idempotency_key LIKE ? LIMIT 1",
    `subscriptions.renewals:${isoDate(new Date())}%`,
  )
  if (existing) return false
  const { enqueueJob } = await import('../jobs/queue')
  await enqueueJob(db, {
    type: 'subscriptions.renewals',
    payload: {},
    idempotencyKey: `subscriptions.renewals:${isoDate(new Date())}`,
    priority: 60,
  })
  return true
}

/** Explicit customer Pay Now action. Returns a pending request id; it never confirms payment on its own. */
export async function startSubscriptionPayment(
  env: Env,
  db: D1Database,
  websiteId: string,
  invoiceId: string,
): Promise<{ invoiceId: string; checkoutRequestId: string | null; status: string }> {
  const invoice = await first<any>(db, 'SELECT * FROM subscription_invoices WHERE id = ? AND website_id = ?', invoiceId, websiteId)
  if (!invoice) throw new ApiError(404, 'not_found', 'Invoice not found.')
  if (invoice.status === 'paid') throw new ApiError(409, 'already_paid', 'This invoice is already paid.')
  if (String(invoice.due_date) === '' && invoice.amount_minor <= 0) throw new ApiError(422, 'validation_failed', 'Invoice has no amount.')
  // One customer action creates one request. A repeat click returns the same pending request.
  if (invoice.checkout_request_id) {
    return { invoiceId: invoice.id, checkoutRequestId: invoice.checkout_request_id, status: 'pending_payment' }
  }
  const testMode = (env.MPESA_TEST_MODE ?? '').toLowerCase() === 'true'
  if (testMode) {
    const checkout = `SUB-${invoice.id}`
    await run(db, 'UPDATE subscription_invoices SET checkout_request_id = ?, updated_at = ? WHERE id = ?', checkout, nowIso(), invoice.id)
    return { invoiceId: invoice.id, checkoutRequestId: checkout, status: 'pending_payment' }
  }
  let secret: string
  try {
    secret = megapayService.megapaySecret(env)
  } catch (error) {
    throw new ApiError(503, 'megapay_key_missing', error instanceof Error ? error.message : 'MegaPay encryption key is missing.')
  }
  const creds = await megapayService.getCredentials(db, secret, 'platform', 'forkfast')
  const conn = await megapayService.getConnection(db, 'platform', 'forkfast')
  if (!creds || !conn) throw new ApiError(409, 'not_connected', 'My Restaurant has not connected its MegaPay account yet. Online renewal payment is unavailable.')
  const customer = await first<any>(db, 'SELECT phone FROM customers WHERE id = ?', invoice.customer_id)
  const msisdn = customer?.phone ? String(customer.phone) : ''
  if (!msisdn) throw new ApiError(422, 'validation_failed', 'Add a phone number to your account before paying.')
  const reference = `SUB-${String(invoice.id).slice(0, 8)}`
  const result = await initiateStkPush(creds, invoice.amount_minor / 100, msisdn, reference)
  if (!result.success || !result.transactionRequestId) {
    throw new ApiError(502, 'stk_failed', result.message || 'Payment request failed.')
  }
  const now = nowIso()
  await run(
    db,
    `INSERT INTO megapay_transactions (id, connection_id, owner_type, owner_id, order_type, order_id, reference, transaction_request_id, amount_minor, currency, msisdn, status, created_at, updated_at)
     VALUES (?, ?, 'platform', 'forkfast', 'subscription', ?, ?, ?, ?, ?, ?, 'pending', ?, ?)`,
    newId(), conn.id, invoice.id, reference, result.transactionRequestId, invoice.amount_minor, invoice.currency || 'KES', msisdn, now, now,
  )
  await run(db, 'UPDATE subscription_invoices SET checkout_request_id = ?, updated_at = ? WHERE id = ?', result.transactionRequestId, now, invoice.id)
  return { invoiceId: invoice.id, checkoutRequestId: result.transactionRequestId, status: 'pending_payment' }
}

/** Applies a verified customer payment to one invoice. Used by the payment callback path. */
export async function confirmSubscriptionInvoice(
  db: D1Database,
  invoice: any,
  receipt: string | null,
  paidAt = nowIso(),
): Promise<boolean> {
  const changes = await run(
    db,
    "UPDATE subscription_invoices SET status = 'paid', receipt = ?, paid_at = ?, updated_at = ? WHERE id = ? AND status <> 'paid'",
    receipt, paidAt, nowIso(), invoice.id,
  )
  if (!changes) return false
  const sub = await first<any>(db, 'SELECT * FROM website_subscriptions WHERE id = ?', invoice.subscription_id)
  if (!sub) return true
  // Fixed one-month calendar step from the due date.
  const base = new Date(String(invoice.due_date ?? isoDate(new Date())).slice(0, 10) + 'T00:00:00Z')
  if (Number.isNaN(base.getTime())) base.setTime(Date.now())
  const next = new Date(base)
  next.setUTCMonth(next.getUTCMonth() + 1)
  const stamp = nowIso()
  await run(
    db,
    "UPDATE website_subscriptions SET status = 'active', last_payment_at = ?, next_billing_date = ?, updated_at = ? WHERE id = ?",
    stamp, next.toISOString(), stamp, sub.id,
  )
  const website = await first<any>(db, 'SELECT id, status, package_type FROM customer_websites WHERE id = ?', invoice.website_id)
  if (website && website.package_type === 'monthly' && website.status === 'suspended') {
    await run(db, "UPDATE customer_websites SET status = 'live', subscription_status = 'active', updated_at = ? WHERE id = ?", stamp, website.id)
    await run(db, 'INSERT INTO website_status_history (id, website_id, from_status, to_status, reason, changed_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
      newId(), website.id, website.status, 'live', 'Subscription renewed by customer payment', 'system', stamp)
  } else if (website) {
    await run(db, "UPDATE customer_websites SET subscription_status = 'active', updated_at = ? WHERE id = ? AND package_type = 'monthly'", stamp, website.id)
  }
  return true
}

/** Finds an unpaid invoice by checkout request id and confirms it only when the amount matches. */
export async function handleSubscriptionCallback(db: D1Database, checkoutRequestId: string, resultCode: number, amount: number | null, receipt: string | null): Promise<boolean> {
  const invoice = await first<any>(db, 'SELECT * FROM subscription_invoices WHERE checkout_request_id = ? ORDER BY created_at DESC LIMIT 1', checkoutRequestId)
  if (!invoice) return false
  if (invoice.status === 'paid') return true
  if (resultCode === 0) {
    if (amount !== null && (Number.isNaN(amount) || Math.abs(amount - invoice.amount_minor / 100) > 0.01)) return true
    await confirmSubscriptionInvoice(db, invoice, receipt)
  } else {
    // Failed or cancelled payment stays unpaid; clear the request so the customer can try again.
    await run(db, "UPDATE subscription_invoices SET status = 'failed', checkout_request_id = NULL, updated_at = ? WHERE id = ? AND status <> 'paid'", nowIso(), invoice.id)
  }
  return true
}
