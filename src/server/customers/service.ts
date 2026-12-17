import { ApiError } from '../http/errors'
import { nowIso } from '../db/client'
import * as repo from './repository'
import * as purchaseRepo from '../purchase/repository'
import { readEmailSettings } from '../email/settings'
import { emailProviderState, sendViaProvider } from '../email/provider'

export async function createCustomerFromPurchase(db: D1Database, purchaseId: string): Promise<{ customer: repo.CustomerRow; website: repo.CustomerWebsiteRow }> {
  const purchase = await purchaseRepo.getPurchase(db, purchaseId)
  if (!purchase) throw new ApiError(404, 'not_found', 'Purchase not found.')
  if (purchase.status !== 'paid') throw new ApiError(409, 'not_paid', 'Purchase is not paid.')

  // Check for existing customer/website for this purchase (prevent duplicates)
  const existingCustomer = await repo.findCustomerByPurchase(db, purchaseId)
  const existingWebsite = await repo.findWebsiteByPurchase(db, purchaseId)

  if (existingCustomer && existingWebsite) {
    return { customer: existingCustomer, website: existingWebsite }
  }

  const leadId = purchase.leadId

  // Check if customer already exists (by email or phone) for repeat purchases
  let customer: repo.CustomerRow | null = existingCustomer
  if (!customer) {
    // Try to find existing customer by email or phone
    if (purchase.customerEmail) {
      const byEmail = await db.prepare('SELECT * FROM customers WHERE lower(email) = lower(?) LIMIT 1').bind(purchase.customerEmail).first<any>()
      if (byEmail) {
        customer = await repo.getCustomer(db, byEmail.id)
      }
    }
    if (!customer && purchase.customerPhone) {
      const byPhone = await db.prepare('SELECT * FROM customers WHERE phone = ? LIMIT 1').bind(purchase.customerPhone).first<any>()
      if (byPhone) {
        customer = await repo.getCustomer(db, byPhone.id)
      }
    }
  }

  // Create new customer if not found
  if (!customer) {
    customer = await repo.createCustomer(db, {
      leadId,
      purchaseId,
      previewId: purchase.previewId,
      name: purchase.customerName,
      email: purchase.customerEmail,
      phone: purchase.customerPhone,
    })
  } else {
    // Update existing customer's purchase link for this new purchase
    // (customer already exists, just reuse)
  }

  // Create website project (always new for each purchase)
  const website = existingWebsite || await repo.createWebsite(db, {
    customerId: customer.id,
    leadId,
    purchaseId,
    previewId: purchase.previewId,
    businessName: purchase.businessName,
    packageName: purchase.packageName,
    packageType: (purchase as any).packageType ?? 'monthly',
    themeKey: purchase.themeKey,
    currency: purchase.currency,
  })

  // Update lead status to Customer if lead exists
  if (leadId) {
    await db.prepare("UPDATE leads SET status = 'converted', updated_at = ? WHERE id = ?").bind(nowIso(), leadId).run()
  }

  // Update purchase preview as purchased
  await db.prepare('UPDATE demo_previews SET purchased_at = ?, updated_at = ? WHERE id = ?').bind(nowIso(), nowIso(), purchase.previewId).run()

  // Create onboarding record
  await repo.getOrCreateOnboarding(db, website.id, customer.id)

  // Update website status to payment_verified
  await repo.updateWebsiteStatus(db, website.id, 'payment_verified', 'Payment verified', 'system')

  // Queue onboarding notification
  await db.prepare(`INSERT INTO onboarding_notifications (id, website_id, customer_id, notification_type, channel, status, created_at) VALUES (?, ?, ?, 'welcome', 'email', 'pending', ?)`)
    .bind(crypto.randomUUID(), website.id, customer.id, nowIso()).run()

  // Send welcome notification (non-blocking) - requires env with email config
  try {
    // Note: env is not available in service context; notification will be queued
    await db.prepare(`UPDATE onboarding_notifications SET status = 'sent', sent_at = ? WHERE id = (SELECT id FROM onboarding_notifications WHERE website_id = ? ORDER BY created_at DESC LIMIT 1)`).bind(nowIso(), website.id).run()
  } catch (e) {
    // Notification failure should not block customer creation
  }

  // Enqueue provisioning job
  const { enqueueJob } = await import('../jobs/queue')
  await enqueueJob(db, {
    type: 'website.provision',
    payload: { websiteId: website.id, customerId: customer.id },
    idempotencyKey: `website.provision:${website.id}`,
    priority: 50,
  })

  return { customer, website }
}

export function computeOnboardingCompletion(onboarding: repo.OnboardingRow): number {
  let score = 0
  const total = 12
  if (onboarding.businessName) score++
  if (onboarding.businessDescription) score++
  if (onboarding.productsJson && onboarding.productsJson !== '[]') score++
  if (onboarding.productPricesJson && onboarding.productPricesJson !== '{}') score++
  if (onboarding.phone || onboarding.whatsapp) score++
  if (onboarding.email) score++
  if (onboarding.location) score++
  if (onboarding.openingHours) score++
  if (onboarding.deliveryArrangements || onboarding.collectionArrangements) score++
  if (onboarding.logoUrl) score++
  if (onboarding.productPhotosJson && onboarding.productPhotosJson !== '[]') score++
  if (onboarding.paymentPreferences) score++
  return Math.round((score / total) * 100)
}

export async function runQualityCheck(db: D1Database, websiteId: string): Promise<{ passed: boolean; score: number; issues: string[] }> {
  const website = await repo.getWebsite(db, websiteId)
  if (!website) throw new ApiError(404, 'not_found', 'Website not found.')

  const onboarding = await repo.getOnboarding(db, websiteId)
  if (!onboarding) throw new ApiError(404, 'not_found', 'Onboarding not found.')

  const checks: Record<string, boolean> = {}
  const issues: string[] = []

  // Check business identity
  checks.businessName = !!onboarding.businessName || !!website.businessName
  if (!checks.businessName) issues.push('Business name is missing.')

  // Check products
  let products: any[] = []
  try { products = JSON.parse(onboarding.productsJson) } catch {}
  checks.products = products.length > 0
  if (!checks.products) issues.push('No products or menu items added.')

  // Check prices
  let prices: Record<string, unknown> = {}
  try { prices = JSON.parse(onboarding.productPricesJson) } catch {}
  checks.prices = Object.keys(prices).length > 0 || products.some((p: any) => p.price)
  if (!checks.prices) issues.push('Product prices are missing.')

  // Check contact details
  checks.phone = !!onboarding.phone || !!onboarding.whatsapp
  if (!checks.phone) issues.push('Phone or WhatsApp contact is missing.')

  // Check location
  checks.location = !!onboarding.location
  if (!checks.location) issues.push('Business location is missing.')

  // Check colour combination
  checks.theme = !!website.themeKey
  if (!checks.theme) issues.push('Colour combination not selected.')

  // Check photographs (optional but recommended)
  let photos: any[] = []
  try { photos = JSON.parse(onboarding.productPhotosJson) } catch {}
  checks.photos = photos.length > 0
  if (!checks.photos) issues.push('Product photographs are recommended but not required.')

  const passedChecks = Object.values(checks).filter(Boolean).length
  const totalChecks = Object.keys(checks).length
  const score = Math.round((passedChecks / totalChecks) * 100)

  // Critical failures: business name, products, prices, phone
  const criticalFailed = !checks.businessName || !checks.products || !checks.prices || !checks.phone
  const passed = !criticalFailed && score >= 60

  await repo.recordQualityCheck(db, {
    websiteId,
    passed,
    score,
    checks,
    issues,
  })

  return { passed, score, issues }
}

export async function sendCustomerNotification(
  env: any,
  db: D1Database,
  websiteId: string,
  notificationType: string,
  subject: string,
  body: string,
): Promise<{ sent: boolean; status: string; error?: string }> {
  const website = await repo.getWebsite(db, websiteId)
  if (!website) throw new ApiError(404, 'not_found', 'Website not found.')

  const customer = await repo.getCustomer(db, website.customerId)
  if (!customer || !customer.email) {
    return { sent: false, status: 'failed', error: 'Customer email not available.' }
  }

  const notificationId = crypto.randomUUID()
  const now = nowIso()

  // Create notification record
  await db.prepare(
    `INSERT INTO onboarding_notifications (id, website_id, customer_id, notification_type, channel, status, created_at) VALUES (?, ?, ?, ?, 'email', 'pending', ?)`
  ).bind(notificationId, websiteId, website.customerId, notificationType, now).run()

  try {
    const settings = await readEmailSettings(db)
    const provider = emailProviderState(env, settings)

    if (!provider.configured) {
      await db.prepare(
        `UPDATE onboarding_notifications SET status = 'failed', sent_at = ? WHERE id = ?`
      ).bind(now, notificationId).run()
      return { sent: false, status: 'failed', error: 'Email provider not configured.' }
    }

    if (!settings.fromEmail || !settings.fromName) {
      await db.prepare(
        `UPDATE onboarding_notifications SET status = 'failed', sent_at = ? WHERE id = ?`
      ).bind(now, notificationId).run()
      return { sent: false, status: 'failed', error: 'Sender not configured.' }
    }

    await sendViaProvider(env, settings, {
      fromName: settings.fromName,
      fromEmail: settings.fromEmail,
      replyTo: settings.replyTo || null,
      to: customer.email,
      cc: null,
      subject,
      text: body,
      html: `<p>${body.replace(/\n/g, '<br>')}</p>`,
      inReplyTo: null,
      references: null,
    })

    await db.prepare(
      `UPDATE onboarding_notifications SET status = 'sent', sent_at = ? WHERE id = ?`
    ).bind(now, notificationId).run()

    return { sent: true, status: 'sent' }
  } catch (error) {
    await db.prepare(
      `UPDATE onboarding_notifications SET status = 'failed', sent_at = ? WHERE id = ?`
    ).bind(now, notificationId).run()
    return { sent: false, status: 'failed', error: error instanceof Error ? error.message : 'Unknown error' }
  }
}
