import { Hono } from 'hono'
import { requireWrite, type AdminEnv } from '../auth/guard'
import { requireDb, nowIso, run } from '../db/client'
import { jsonOk } from '../http/responses'
import { ApiError, handleApiError } from '../http/errors'
import * as customerRepo from '../customers/repository'
import * as customerService from '../customers/service'
import { recordAudit } from '../audit/log'
import { enqueueJob } from '../jobs/queue'
import { clientAddress, consumeRateLimit } from '../auth/rate-limit'
import { recordSecurityEvent } from '../ops/monitor'
import type { Env } from '../env'
import * as orders from '../orders/service'
import * as customization from '../orders/customization'
import * as staffService from '../staff/service'
import * as renewals from '../commercial/renewals'
import * as maintenance from '../commercial/maintenance'

async function otpHash(customerId: string, otp: string): Promise<string> {
  const encoder = new TextEncoder()
  const digest = await crypto.subtle.digest('SHA-256', encoder.encode(`forkfast-otp-v2:${customerId}:${otp}`))
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('')
}

function generateOtp(): string {
  const bytes = crypto.getRandomValues(new Uint32Array(1))
  return String(100000 + (bytes[0] % 900000))
}

export function createCustomerRoutes() {
  const routes = new Hono<AdminEnv>()

  // List websites (must come before /:id)
  routes.get('/websites', async (c) => {
    const db = requireDb(c.env)
    const status = c.req.query('status')
    const websites = await customerRepo.listWebsites(db, { status: status || undefined, limit: 100 })
    return jsonOk({ websites })
  })

  // List customers
  routes.get('/', async (c) => {
    const db = requireDb(c.env)
    const customers = await db.prepare('SELECT * FROM customers ORDER BY created_at DESC LIMIT 100').all<any>()
    return jsonOk({ customers: (customers.results ?? []).map((r: any) => ({
      id: r.id, leadId: r.lead_id, purchaseId: r.purchase_id, previewId: r.preview_id,
      email: r.email, phone: r.phone, name: r.name, status: r.status,
      createdAt: r.created_at, updatedAt: r.updated_at,
    })) })
  })

  // Payment configuration status
  routes.get('/payment-config', async (c) => {
    const env = c.env
    const isTestMode = env.MPESA_TEST_MODE === 'true' || env.MPESA_TEST_MODE === '1'
    const hasConsumerKey = !!env.MPESA_CONSUMER_KEY
    const hasConsumerSecret = !!env.MPESA_CONSUMER_SECRET
    const hasShortcode = !!env.MPESA_SHORTCODE
    const hasPasskey = !!env.MPESA_PASSKEY
    const hasCallbackUrl = !!env.MPESA_CALLBACK_URL
    const mpesaEnv = env.MPESA_ENV || 'sandbox'

    const missing: string[] = []
    if (!hasConsumerKey) missing.push('MPESA_CONSUMER_KEY')
    if (!hasConsumerSecret) missing.push('MPESA_CONSUMER_SECRET')
    if (!hasShortcode) missing.push('MPESA_SHORTCODE')
    if (!hasPasskey) missing.push('MPESA_PASSKEY')
    if (!hasCallbackUrl) missing.push('MPESA_CALLBACK_URL')

    return jsonOk({
      mode: isTestMode ? 'test' : 'live',
      testMode: isTestMode,
      environment: mpesaEnv,
      configured: hasConsumerKey && hasConsumerSecret && hasShortcode && hasPasskey,
      missingConfig: missing,
      callbackUrl: hasCallbackUrl ? env.MPESA_CALLBACK_URL : null,
      callbackConfigured: hasCallbackUrl,
      productionReady: !isTestMode && missing.length === 0,
      note: isTestMode
        ? 'Test mode is enabled. Payments are simulated. Disable MPESA_TEST_MODE and provide production credentials to activate live payments.'
        : missing.length > 0
        ? 'Live mode requested but configuration is incomplete.'
        : 'Live mode configured. Ready for production payments.',
    })
  })

  // Pricing configuration
  routes.get('/pricing-config', async (c) => {
    const db = requireDb(c.env)
    const rows = await db.prepare('SELECT * FROM pricing_config ORDER BY key').all<any>()
    const config: Record<string, { value: string; label: string | null; isTest: boolean }> = {}
    for (const row of rows.results || []) {
      config[row.key] = { value: row.value, label: row.label, isTest: row.is_test === 1 }
    }
    return jsonOk({ pricing: config, isTestPricing: Object.values(config).some(c => c.isTest) })
  })

  routes.put('/pricing-config/:key', async (c) => {
    const db = requireDb(c.env)
    const admin = c.get('admin' as any)
    const key = c.req.param('key')
    const body = await c.req.json().catch(() => null) as Record<string, unknown> | null
    if (!body || typeof body.value !== 'string') throw new ApiError(400, 'bad_request', 'Value is required.')

    const isTest = body.isTest === true ? 1 : body.isTest === false ? 0 : 1
    await db.prepare(
      `INSERT INTO pricing_config (id, key, value, label, is_test, updated_at, updated_by)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value = ?, is_test = ?, updated_at = ?, updated_by = ?`
    ).bind(
      `pricing_${key}`, key, body.value, body.label || null, isTest, nowIso(), admin?.id || null,
      body.value, isTest, nowIso(), admin?.id || null,
    ).run()

    return jsonOk({ ok: true })
  })

  // Get customer detail
  routes.get('/:id', async (c) => {
    const db = requireDb(c.env)
    const customer = await customerRepo.getCustomer(db, c.req.param('id'))
    if (!customer) throw new ApiError(404, 'not_found', 'Customer not found.')
    const websites = await customerRepo.getWebsitesByCustomer(db, customer.id)
    return jsonOk({ customer, websites })
  })

  // Get website detail
  routes.get('/websites/:id', async (c) => {
    const db = requireDb(c.env)
    const website = await customerRepo.getWebsite(db, c.req.param('id'))
    if (!website) throw new ApiError(404, 'not_found', 'Website not found.')
    const onboarding = await customerRepo.getOnboarding(db, website.id)
    const qualityCheck = await customerRepo.latestQualityCheck(db, website.id)
    const approvals = await customerRepo.getApprovals(db, website.id)
    const statusHistory = await customerRepo.getStatusHistory(db, website.id)
    const subscription = await customerRepo.getSubscriptionByWebsite(db, website.id)
    // Fetch lead category for category-specific onboarding
    let leadCategory: string | null = null
    let leadSubcategory: string | null = null
    if (website.leadId) {
      const lead = await db.prepare('SELECT category, subcategory FROM leads WHERE id = ?').bind(website.leadId).first<{ category: string | null; subcategory: string | null }>()
      leadCategory = lead?.category ?? null
      leadSubcategory = lead?.subcategory ?? null
    }
    return jsonOk({ website, onboarding, qualityCheck, approvals, statusHistory, subscription, leadCategory, leadSubcategory })
  })

  // Update website status (admin)
  routes.post('/websites/:id/status', requireWrite, async (c) => {
    const db = requireDb(c.env)
    const admin = c.get('admin')
    const body = await c.req.json().catch(() => null) as Record<string, unknown> | null
    const status = typeof body?.status === 'string' ? body.status : ''
    const reason = typeof body?.reason === 'string' ? body.reason : undefined
    const validStatuses = ['payment_pending', 'payment_verified', 'onboarding_started', 'awaiting_customer_info', 'configuration_in_progress', 'quality_assurance', 'awaiting_customer_approval', 'awaiting_admin_approval', 'live', 'suspended', 'maintenance', 'cancelled']
    if (!validStatuses.includes(status)) throw new ApiError(422, 'validation_failed', 'Invalid status.')
    await customerRepo.updateWebsiteStatus(db, c.req.param('id'), status, reason, admin.id)
    await recordAudit(db, {
      action: 'customer.website_status_changed',
      actor: { id: admin.id, email: admin.email },
      entityType: 'customer_website',
      entityId: c.req.param('id'),
      metadata: { status, reason },
      request: c.req.raw,
    })
    return jsonOk({ ok: true })
  })

  // Trigger quality check (admin)
  routes.post('/websites/:id/quality-check', requireWrite, async (c) => {
    const db = requireDb(c.env)
    const result = await customerService.runQualityCheck(db, c.req.param('id'))
    return jsonOk(result)
  })

  // Admin approve launch
  routes.post('/websites/:id/approve-launch', requireWrite, async (c) => {
    const db = requireDb(c.env)
    const admin = c.get('admin')
    const website = await customerRepo.getWebsite(db, c.req.param('id'))
    if (!website) throw new ApiError(404, 'not_found', 'Website not found.')
    if (website.status !== 'awaiting_admin_approval') {
      throw new ApiError(409, 'not_ready', 'Website is not awaiting admin approval.')
    }
    const qualityCheck = await customerRepo.latestQualityCheck(db, website.id)
    if (!qualityCheck || !qualityCheck.passed) {
      throw new ApiError(409, 'quality_failed', 'Quality check must pass before launch.')
    }
    await customerRepo.recordApproval(db, {
      websiteId: website.id,
      approvalType: 'admin',
      approved: true,
      approvedBy: admin.id,
    })
    // A custom domain is optional. Use it only when it has been verified;
    // otherwise the site stays on the assigned subdomain and still goes live.
    const productionUrl =
      website.customDomain && (website.domainStatus === 'verified' || website.domainStatus === 'active')
        ? `https://${website.customDomain}`
        : `https://${website.subdomain}.forkfast.app`
    await customerRepo.updateWebsite(db, website.id, {
      productionUrl,
      status: 'live',
      domainStatus: website.customDomain && (website.domainStatus === 'verified' || website.domainStatus === 'active') ? 'active' : website.domainStatus,
      sslStatus: website.customDomain && (website.domainStatus === 'verified' || website.domainStatus === 'active') ? 'active' : website.sslStatus,
    })
    await customerRepo.updateWebsiteStatus(db, website.id, 'live', 'Admin approved launch', admin.id)
    await recordAudit(db, {
      action: 'customer.website_launched',
      actor: { id: admin.id, email: admin.email },
      entityType: 'customer_website',
      entityId: website.id,
      metadata: { productionUrl },
      request: c.req.raw,
    })
    return jsonOk({ ok: true, productionUrl })
  })

  // Admin marks a requested custom domain as verified/active or failed.
  routes.post('/websites/:id/domain/verify', requireWrite, async (c) => {
    const db = requireDb(c.env)
    const admin = c.get('admin')
    const website = await customerRepo.getWebsite(db, c.req.param('id'))
    if (!website) throw new ApiError(404, 'not_found', 'Website not found.')
    const body = await c.req.json().catch(() => null) as Record<string, unknown> | null
    const verified = body?.verified === true
    if (verified) {
      await customerRepo.updateWebsite(db, website.id, {
        domainStatus: 'verified',
        sslStatus: 'pending',
      })
    } else {
      await customerRepo.updateWebsite(db, website.id, {
        domainStatus: 'failed',
        sslStatus: 'failed',
      })
    }
    await recordAudit(db, {
      action: 'customer.website_domain_verified',
      actor: { id: admin.id, email: admin.email },
      entityType: 'customer_website',
      entityId: website.id,
      metadata: { verified },
      request: c.req.raw,
    })
    return jsonOk({ ok: true })
  })

  // Retry provisioning
  routes.post('/websites/:id/retry-provision', requireWrite, async (c) => {
    const db = requireDb(c.env)
    const admin = c.get('admin')
    const website = await customerRepo.getWebsite(db, c.req.param('id'))
    if (!website) throw new ApiError(404, 'not_found', 'Website not found.')
    await enqueueJob(db, {
      type: 'website.provision',
      payload: { websiteId: website.id, customerId: website.customerId },
      idempotencyKey: `website.provision:${website.id}:retry:${Date.now()}`,
      priority: 50,
    })
    await recordAudit(db, {
      action: 'customer.provision_retried',
      actor: { id: admin.id, email: admin.email },
      entityType: 'customer_website',
      entityId: website.id,
      request: c.req.raw,
    })
    return jsonOk({ ok: true })
  })

  // List assistance requests
  routes.get('/assistance', async (c) => {
    const db = requireDb(c.env)
    const requests = await customerRepo.listAssistanceRequests(db)
    return jsonOk({ requests })
  })

  routes.all('*', () => { throw new ApiError(404, 'not_found', 'Unknown customer endpoint.') })
  routes.onError((error) => handleApiError(error))
  return routes
}

// Public customer routes (no admin auth required)
export function createPublicCustomerRoutes() {
  const routes = new Hono<{ Bindings: Env }>()

  // Request OTP for customer login (by email or phone)
  routes.post('/request-otp', async (c) => {
    const db = requireDb(c.env)
    const body = await c.req.json().catch(() => null) as Record<string, unknown> | null
    if (!body) throw new ApiError(400, 'bad_request', 'Send a JSON object.')
    const email = typeof body.email === 'string' ? body.email.trim() : ''
    const phone = typeof body.phone === 'string' ? body.phone.trim() : ''
    if (!email && !phone) throw new ApiError(422, 'validation_failed', 'Email or phone is required.')

    const limit = await consumeRateLimit(db, `otp-request:${clientAddress(c.req.raw)}:${email.toLowerCase() || phone}`, { limit: 5, windowSeconds: 900 })
    if (!limit.allowed) {
      await recordSecurityEvent(db, { kind: 'auth', severity: 'warning', summary: 'OTP request rate limit reached', detail: {} })
      throw new ApiError(429, 'too_many_attempts', 'Too many code requests. Wait a few minutes and try again.')
    }

    let customer: any = null
    if (email) {
      customer = await db.prepare('SELECT * FROM customers WHERE lower(email) = lower(?) LIMIT 1').bind(email).first()
    } else if (phone) {
      customer = await db.prepare('SELECT * FROM customers WHERE phone = ? LIMIT 1').bind(phone).first()
    }
    if (!customer) throw new ApiError(404, 'not_found', 'No customer account found.')

    // Cryptographically random, six digits, hashed together with the customer id.
    const otp = generateOtp()
    const hashHex = await otpHash(customer.id, otp)

    const id = crypto.randomUUID()
    const now = new Date().toISOString()
    const expiresAt = new Date(Date.now() + 10 * 60 * 1000).toISOString()
    await db.prepare(
      `INSERT INTO customer_otp_codes (id, customer_id, code_hash, expires_at, created_at) VALUES (?, ?, ?, ?, ?)`
    ).bind(id, customer.id, hashHex, expiresAt, now).run()

    // The code is returned only when tests explicitly opt in. Production never exposes it.
    const exposeOtp = c.env.OTP_TEST_MODE === 'true'
    return jsonOk({
      message: 'OTP sent to your email.',
      ...(exposeOtp ? { otp } : {}),
      customerId: customer.id,
    })
  })

  // Verify OTP and create session
  routes.post('/verify-otp', async (c) => {
    const db = requireDb(c.env)
    const body = await c.req.json().catch(() => null) as Record<string, unknown> | null
    if (!body) throw new ApiError(400, 'bad_request', 'Send a JSON object.')
    const customerId = typeof body.customerId === 'string' ? body.customerId : ''
    const otp = typeof body.otp === 'string' ? body.otp.trim() : ''
    if (!customerId || !otp) throw new ApiError(422, 'validation_failed', 'Customer ID and OTP are required.')
    if (!/^\d{6}$/.test(otp)) throw new ApiError(401, 'invalid_otp', 'Invalid or expired OTP code.')

    const verifyLimit = await consumeRateLimit(db, `otp-verify:${clientAddress(c.req.raw)}:${customerId}`, { limit: 10, windowSeconds: 600 })
    if (!verifyLimit.allowed) {
      await recordSecurityEvent(db, { kind: 'auth', severity: 'warning', summary: 'OTP verification rate limit reached', detail: {} })
      throw new ApiError(429, 'too_many_attempts', 'Too many attempts. Wait a few minutes and try again.')
    }

    const hashHex = await otpHash(customerId, otp)
    const otpRow = await db.prepare(
      `SELECT * FROM customer_otp_codes WHERE customer_id = ? AND code_hash = ? AND used_at IS NULL AND expires_at > ? AND attempts < 5 ORDER BY created_at DESC LIMIT 1`
    ).bind(customerId, hashHex, new Date().toISOString()).first<any>()
    if (!otpRow) {
      // Count the failed try against the newest active code and burn it after 5 misses.
      const latest = await db.prepare(
        `SELECT id, attempts FROM customer_otp_codes WHERE customer_id = ? AND used_at IS NULL AND expires_at > ? ORDER BY created_at DESC LIMIT 1`
      ).bind(customerId, new Date().toISOString()).first<any>()
      if (latest) {
        const attempts = Number(latest.attempts ?? 0) + 1
        await db.prepare(`UPDATE customer_otp_codes SET attempts = ?, used_at = CASE WHEN ? >= 5 THEN ? ELSE used_at END WHERE id = ?`)
          .bind(attempts, attempts, new Date().toISOString(), latest.id).run()
      }
      await recordSecurityEvent(db, { kind: 'auth', severity: 'warning', summary: 'Invalid OTP code entered', detail: {} })
      throw new ApiError(401, 'invalid_otp', 'Invalid or expired OTP code.')
    }

    await db.prepare(`UPDATE customer_otp_codes SET used_at = ? WHERE id = ?`).bind(new Date().toISOString(), otpRow.id).run()

    const customer = await customerRepo.getCustomer(db, customerId)
    if (!customer) throw new ApiError(404, 'not_found', 'Customer not found.')

    const token = await customerRepo.createCustomerSession(db, customer.id)
    return jsonOk({ token, customer: { id: customer.id, name: customer.name, email: customer.email } })
  })

  // Legacy login (backward compatible - now requires OTP)
  routes.post('/login', async (c) => {
    const db = requireDb(c.env)
    const body = await c.req.json().catch(() => null) as Record<string, unknown> | null
    if (!body) throw new ApiError(400, 'bad_request', 'Send a JSON object.')
    const email = typeof body.email === 'string' ? body.email.trim() : ''
    const phone = typeof body.phone === 'string' ? body.phone.trim() : ''
    if (!email && !phone) throw new ApiError(422, 'validation_failed', 'Email or phone is required.')

    const loginLimit = await consumeRateLimit(db, `customer-login:${clientAddress(c.req.raw)}:${email.toLowerCase() || phone}`, { limit: 5, windowSeconds: 900 })
    if (!loginLimit.allowed) throw new ApiError(429, 'too_many_attempts', 'Too many login attempts. Wait a few minutes and try again.')

    let customer: any = null
    if (email) {
      customer = await db.prepare('SELECT * FROM customers WHERE lower(email) = lower(?) LIMIT 1').bind(email).first()
    } else if (phone) {
      customer = await db.prepare('SELECT * FROM customers WHERE phone = ? LIMIT 1').bind(phone).first()
    }
    if (!customer) throw new ApiError(404, 'not_found', 'No customer account found.')

    const otp = generateOtp()
    const hashHex = await otpHash(customer.id, otp)

    const id = crypto.randomUUID()
    const now = new Date().toISOString()
    const expiresAt = new Date(Date.now() + 10 * 60 * 1000).toISOString()
    await db.prepare(
      `INSERT INTO customer_otp_codes (id, customer_id, code_hash, expires_at, created_at) VALUES (?, ?, ?, ?, ?)`
    ).bind(id, customer.id, hashHex, expiresAt, now).run()

    const exposeOtp = c.env.OTP_TEST_MODE === 'true'
    return jsonOk({
      message: 'OTP sent. Use verify-otp to complete login.',
      ...(exposeOtp ? { otp } : {}),
      customerId: customer.id,
    })
  })

  // Upload customer asset (logo, product photo, etc.)
  routes.post('/websites/:id/assets', async (c) => {
    const db = requireDb(c.env)
    const token = c.req.header('Authorization')?.replace('Bearer ', '') || c.req.query('token')
    if (!token) throw new ApiError(401, 'unauthorized', 'Session token required.')
    const customer = await customerRepo.getCustomerBySessionToken(db, token)
    if (!customer) throw new ApiError(401, 'unauthorized', 'Invalid or expired session.')

    const websiteId = c.req.param('id')
    const website = await customerRepo.getWebsite(db, websiteId)
    if (!website || website.customerId !== customer.id) throw new ApiError(403, 'forbidden', 'Access denied.')

    if (!c.env.FILES) throw new ApiError(503, 'storage_unavailable', 'File storage is not configured. Enable R2 in the Cloudflare dashboard to upload files.')

    const formData = await c.req.formData()
    const file = formData.get('file') as File | null
    const rawCategory = (formData.get('category') as string) || 'other'
    const categoryMap: Record<string, string> = { product: 'product_photo', gallery: 'menu_image' }
    const normalized = categoryMap[rawCategory] ?? rawCategory
    const category = ['logo', 'product_photo', 'menu_image', 'other'].includes(normalized) ? normalized : 'other'
    if (!file) throw new ApiError(422, 'no_file', 'No file provided.')

    const { sniffFile, safeFilename } = await import('../leads/attachments')
    const MAX_BYTES = 5 * 1024 * 1024 // 5 MB for customer assets
    if (file.size === 0) throw new ApiError(422, 'empty_file', 'That file is empty.')
    if (file.size > MAX_BYTES) throw new ApiError(413, 'file_too_large', 'Files must be 5 MB or smaller.')

    const buffer = await file.arrayBuffer()
    const sniffed = sniffFile(new Uint8Array(buffer.slice(0, 16)))
    if (!sniffed || !sniffed.contentType.startsWith('image/')) {
      throw new ApiError(415, 'unsupported_file', 'Only JPG, PNG and WebP images are accepted.')
    }

    const id = crypto.randomUUID()
    const storageKey = `customers/${customer.id}/websites/${websiteId}/${id}${sniffed.extension}`
    const now = new Date().toISOString()

    await c.env.FILES.put(storageKey, buffer, {
      httpMetadata: { contentType: sniffed.contentType },
      customMetadata: { customerId: customer.id, websiteId },
    })

    try {
      await db.prepare(
        `INSERT INTO customer_website_assets (id, website_id, customer_id, category, original_filename, content_type, size_bytes, storage_key, sha256, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).bind(
        id, websiteId, customer.id, category,
        safeFilename(file.name), sniffed.contentType, buffer.byteLength,
        storageKey, await (async () => {
          const digest = await crypto.subtle.digest('SHA-256', buffer)
          return Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('')
        })(),
        now,
      ).run()
    } catch (error) {
      await c.env.FILES.delete(storageKey).catch(() => undefined)
      throw error
    }

    // Update onboarding logoUrl if category is logo
    if (category === 'logo') {
      await db.prepare(
        `UPDATE onboarding_submissions SET logo_url = ?, updated_at = ? WHERE website_id = ?`
      ).bind(`/api/public/customers/websites/${websiteId}/assets/${id}`, now, websiteId).run()
    }

    return jsonOk({
      id,
      category,
      filename: safeFilename(file.name),
      contentType: sniffed.contentType,
      sizeBytes: buffer.byteLength,
      url: `/api/public/customers/websites/${websiteId}/assets/${id}`,
    })
  })

  // Serve customer asset
  routes.get('/websites/:id/assets/:assetId', async (c) => {
    const db = requireDb(c.env)
    const token = c.req.header('Authorization')?.replace('Bearer ', '') || c.req.query('token')
    const websiteId = c.req.param('id')
    const assetId = c.req.param('assetId')
    const website = await customerRepo.getWebsite(db, websiteId)
    if (!website) throw new ApiError(404, 'not_found', 'Website not found.')
    if (!c.env.FILES) throw new ApiError(503, 'storage_unavailable', 'File storage is not configured.')

    const asset = await db.prepare(
      'SELECT * FROM customer_website_assets WHERE id = ? AND website_id = ?'
    ).bind(assetId, websiteId).first<any>()
    if (!asset) throw new ApiError(404, 'not_found', 'Asset not found.')

    // Product photos may be shown on the public website. Logos and other
    // assets stay private and need a valid customer session.
    const publicAsset = asset.category === 'product_photo' || asset.category === 'menu_image'
    if (!publicAsset) {
      if (!token) throw new ApiError(401, 'unauthorized', 'Session token required.')
      const customer = await customerRepo.getCustomerBySessionToken(db, token)
      if (!customer || website.customerId !== customer.id) throw new ApiError(403, 'forbidden', 'Access denied.')
    }

    const object = await c.env.FILES.get(asset.storage_key)
    if (!object) throw new ApiError(404, 'not_found', 'The stored file is missing.')

    const headers = new Headers({
      'Content-Type': asset.content_type,
      'Content-Length': String(asset.size_bytes),
      'Cache-Control': 'private, no-store',
      'X-Content-Type-Options': 'nosniff',
    })
    return new Response(object.body, { status: 200, headers })
  })

  // Delete one of the customer's own assets. Ownership is checked again and
  // only this asset's storage key is removed.
  routes.delete('/websites/:id/assets/:assetId', async (c) => {
    const db = requireDb(c.env)
    const token = c.req.header('Authorization')?.replace('Bearer ', '') || c.req.query('token')
    if (!token) throw new ApiError(401, 'unauthorized', 'Session token required.')
    const customer = await customerRepo.getCustomerBySessionToken(db, token)
    if (!customer) throw new ApiError(401, 'unauthorized', 'Invalid or expired session.')
    const websiteId = c.req.param('id')
    const assetId = c.req.param('assetId')
    const website = await customerRepo.getWebsite(db, websiteId)
    if (!website || website.customerId !== customer.id) throw new ApiError(403, 'forbidden', 'Access denied.')
    const asset = await db.prepare('SELECT * FROM customer_website_assets WHERE id = ? AND website_id = ? AND customer_id = ?')
      .bind(assetId, websiteId, customer.id).first<any>()
    if (!asset) throw new ApiError(404, 'not_found', 'Asset not found.')
    if (c.env.FILES) await c.env.FILES.delete(asset.storage_key).catch(() => undefined)
    await db.prepare('DELETE FROM customer_website_assets WHERE id = ?').bind(asset.id).run()
    return jsonOk({ ok: true })
  })

  // Send test notification
  routes.post('/websites/:id/notify', async (c) => {
    const db = requireDb(c.env)
    const token = c.req.header('Authorization')?.replace('Bearer ', '') || c.req.query('token')
    if (!token) throw new ApiError(401, 'unauthorized', 'Session token required.')
    const customer = await customerRepo.getCustomerBySessionToken(db, token)
    if (!customer) throw new ApiError(401, 'unauthorized', 'Invalid or expired session.')

    const websiteId = c.req.param('id')
    const website = await customerRepo.getWebsite(db, websiteId)
    if (!website || website.customerId !== customer.id) throw new ApiError(403, 'forbidden', 'Access denied.')

    const body = await c.req.json().catch(() => null) as Record<string, unknown> | null
    const type = typeof body?.type === 'string' ? body.type : 'general'
    const subject = typeof body?.subject === 'string' ? body.subject : 'Forkfast Notification'
    const message = typeof body?.body === 'string' ? body.body : 'This is a test notification from Forkfast.'

    const { sendCustomerNotification } = await import('../customers/service')
    const result = await sendCustomerNotification(c.env, db, websiteId, type, subject, message)
    return jsonOk(result)
  })

  // Customer logout
  routes.post('/logout', async (c) => {
    const token = c.req.header('Authorization')?.replace('Bearer ', '') || c.req.query('token')
    if (token) {
      const db = requireDb(c.env)
      const encoder = new TextEncoder()
      const hash = await crypto.subtle.digest('SHA-256', encoder.encode(token))
      const hashHex = Array.from(new Uint8Array(hash)).map(b => b.toString(16).padStart(2, '0')).join('')
      await db.prepare('DELETE FROM customer_sessions WHERE token_hash = ?').bind(hashHex).run()
    }
    return jsonOk({ ok: true })
  })

  async function sessionCustomer(c: any) {
    const db = requireDb(c.env)
    const token = c.req.header('Authorization')?.replace('Bearer ', '') || c.req.query('token')
    if (!token) throw new ApiError(401, 'unauthorized', 'Session token required.')
    const customer = await customerRepo.getCustomerBySessionToken(db, token)
    if (!customer) throw new ApiError(401, 'unauthorized', 'Invalid or expired session.')
    return { db, customer }
  }

  async function requireOwnerWebsite(c: any, websiteId: string) {
    const { db, customer } = await sessionCustomer(c)
    const website = await customerRepo.getWebsite(db, websiteId)
    if (!website || website.customerId !== customer.id) throw new ApiError(403, 'forbidden', 'Access denied.')
    return { db, customer, website }
  }

  // --- Merchant menu, ordering, subscription and maintenance -------------
  routes.get('/websites/:id/menu', async (c) => {
    const { db, website } = await requireOwnerWebsite(c, c.req.param('id'))
    await orders.ensureMenuSeeded(db, website.id)
    return jsonOk({ items: await orders.listMenuItems(db, website.id, false) })
  })

  routes.post('/websites/:id/menu', async (c) => {
    const { db, website } = await requireOwnerWebsite(c, c.req.param('id'))
    const body = await c.req.json().catch(() => null) as Record<string, unknown> | null
    if (!body) throw new ApiError(400, 'bad_request', 'Send a JSON object.')
    const item = await orders.createMenuItem(db, website.id, body)
    return jsonOk({ item }, { status: 201 })
  })

  routes.patch('/websites/:id/menu/:itemId', async (c) => {
    const { db, website } = await requireOwnerWebsite(c, c.req.param('id'))
    const body = await c.req.json().catch(() => null) as Record<string, unknown> | null
    if (!body) throw new ApiError(400, 'bad_request', 'Send a JSON object.')
    const item = await orders.updateMenuItem(db, website.id, c.req.param('itemId'), body)
    return jsonOk({ item })
  })

  routes.delete('/websites/:id/menu/:itemId', async (c) => {
    const { db, website } = await requireOwnerWebsite(c, c.req.param('id'))
    await orders.deleteMenuItem(db, website.id, c.req.param('itemId'))
    return jsonOk({ ok: true })
  })

  routes.post('/websites/:id/menu/:itemId/image', async (c) => {
    const { db, website } = await requireOwnerWebsite(c, c.req.param('id'))
    const itemId = c.req.param('itemId')
    const existing = await db.prepare('SELECT id FROM restaurant_menu_items WHERE id = ? AND website_id = ?').bind(itemId, website.id).first<any>()
    if (!existing) throw new ApiError(404, 'not_found', 'Menu item not found.')
    if (!c.env.FILES) throw new ApiError(503, 'storage_unavailable', 'File storage is not configured.')
    const formData = await c.req.formData()
    const file = formData.get('file') as File | null
    if (!file) throw new ApiError(422, 'no_file', 'No file provided.')
    const { sniffFile, safeFilename } = await import('../leads/attachments')
    if (file.size === 0) throw new ApiError(422, 'empty_file', 'That file is empty.')
    if (file.size > 5 * 1024 * 1024) throw new ApiError(413, 'file_too_large', 'Files must be 5 MB or smaller.')
    const buffer = await file.arrayBuffer()
    const sniffed = sniffFile(new Uint8Array(buffer.slice(0, 16)))
    if (!sniffed || !sniffed.contentType.startsWith('image/')) throw new ApiError(415, 'unsupported_file', 'Only JPG, PNG and WebP images are accepted.')
    const id = crypto.randomUUID()
    const storageKey = `customers/${website.customerId}/websites/${website.id}/products/${id}${sniffed.extension}`
    const now = new Date().toISOString()
    await c.env.FILES.put(storageKey, buffer, { httpMetadata: { contentType: sniffed.contentType } })
    const url = `/api/public/customers/websites/${website.id}/assets/${id}`
    // Store the asset row so it can be served and deleted consistently.
    await db.prepare(`INSERT INTO customer_website_assets (id, website_id, customer_id, category, original_filename, content_type, size_bytes, storage_key, sha256, created_at)
      VALUES (?, ?, ?, 'product_photo', ?, ?, ?, ?, ?, ?)`).bind(
      id, website.id, website.customerId, safeFilename(file.name), sniffed.contentType, buffer.byteLength,
      storageKey,
      await (async () => { const digest = await crypto.subtle.digest('SHA-256', buffer); return Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('') })(),
      now,
    ).run()
    await orders.updateMenuItem(db, website.id, itemId, { imageUrl: url })
    return jsonOk({ id, url })
  })

  // --- Product customisation builder settings (tenant scoped) ------------
  routes.get('/websites/:id/customization-groups', async (c) => {
    const { db, website } = await requireOwnerWebsite(c, c.req.param('id'))
    return jsonOk({ groups: await customization.listCustomizationGroups(db, website.id) })
  })

  routes.post('/websites/:id/customization-groups', async (c) => {
    const { db, website } = await requireOwnerWebsite(c, c.req.param('id'))
    const body = await c.req.json().catch(() => null) as Record<string, unknown> | null
    if (!body) throw new ApiError(400, 'bad_request', 'Send a JSON object.')
    return jsonOk({ group: await customization.createCustomizationGroup(db, website.id, body) }, { status: 201 })
  })

  routes.patch('/websites/:id/customization-groups/:groupId', async (c) => {
    const { db, website } = await requireOwnerWebsite(c, c.req.param('id'))
    const body = await c.req.json().catch(() => null) as Record<string, unknown> | null
    if (!body) throw new ApiError(400, 'bad_request', 'Send a JSON object.')
    return jsonOk({ group: await customization.updateCustomizationGroup(db, website.id, c.req.param('groupId'), body) })
  })

  routes.delete('/websites/:id/customization-groups/:groupId', async (c) => {
    const { db, website } = await requireOwnerWebsite(c, c.req.param('id'))
    await customization.deleteCustomizationGroup(db, website.id, c.req.param('groupId'))
    return jsonOk({ ok: true })
  })

  routes.post('/websites/:id/customization-groups/:groupId/options', async (c) => {
    const { db, website } = await requireOwnerWebsite(c, c.req.param('id'))
    const body = await c.req.json().catch(() => null) as Record<string, unknown> | null
    if (!body) throw new ApiError(400, 'bad_request', 'Send a JSON object.')
    return jsonOk({ option: await customization.createCustomizationOption(db, website.id, c.req.param('groupId'), body) }, { status: 201 })
  })

  routes.patch('/websites/:id/customization-options/:optionId', async (c) => {
    const { db, website } = await requireOwnerWebsite(c, c.req.param('id'))
    const body = await c.req.json().catch(() => null) as Record<string, unknown> | null
    if (!body) throw new ApiError(400, 'bad_request', 'Send a JSON object.')
    return jsonOk({ option: await customization.updateCustomizationOption(db, website.id, c.req.param('optionId'), body) })
  })

  routes.delete('/websites/:id/customization-options/:optionId', async (c) => {
    const { db, website } = await requireOwnerWebsite(c, c.req.param('id'))
    await customization.deleteCustomizationOption(db, website.id, c.req.param('optionId'))
    return jsonOk({ ok: true })
  })

  routes.post('/websites/:id/customization-options/:optionId/image', async (c) => {
    const { db, website } = await requireOwnerWebsite(c, c.req.param('id'))
    const optionId = c.req.param('optionId')
    const existing = await db.prepare('SELECT id FROM restaurant_customization_options WHERE id = ? AND website_id = ?').bind(optionId, website.id).first<any>()
    if (!existing) throw new ApiError(404, 'not_found', 'Customisation option not found.')
    if (!c.env.FILES) throw new ApiError(503, 'storage_unavailable', 'File storage is not configured.')
    const formData = await c.req.formData()
    const file = formData.get('file') as File | null
    if (!file) throw new ApiError(422, 'no_file', 'No file provided.')
    const { sniffFile, safeFilename } = await import('../leads/attachments')
    if (file.size === 0) throw new ApiError(422, 'empty_file', 'That file is empty.')
    if (file.size > 5 * 1024 * 1024) throw new ApiError(413, 'file_too_large', 'Files must be 5 MB or smaller.')
    const buffer = await file.arrayBuffer()
    const sniffed = sniffFile(new Uint8Array(buffer.slice(0, 16)))
    if (!sniffed || !sniffed.contentType.startsWith('image/')) throw new ApiError(415, 'unsupported_file', 'Only JPG, PNG and WebP images are accepted.')
    const id = crypto.randomUUID()
    const storageKey = `customers/${website.customerId}/websites/${website.id}/options/${id}${sniffed.extension}`
    const now = new Date().toISOString()
    await c.env.FILES.put(storageKey, buffer, { httpMetadata: { contentType: sniffed.contentType } })
    const url = `/api/public/customers/websites/${website.id}/assets/${id}`
    const digest = await crypto.subtle.digest('SHA-256', buffer)
    const sha256 = Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('')
    await db.prepare(`INSERT INTO customer_website_assets (id, website_id, customer_id, category, original_filename, content_type, size_bytes, storage_key, sha256, created_at)
      VALUES (?, ?, ?, 'menu_image', ?, ?, ?, ?, ?, ?)`).bind(
      id, website.id, website.customerId, safeFilename(file.name), sniffed.contentType, buffer.byteLength, storageKey, sha256, now,
    ).run()
    const option = await customization.updateCustomizationOption(db, website.id, optionId, { imageUrl: url })
    return jsonOk({ id, url, option })
  })

  routes.get('/websites/:id/menu/:itemId/builder', async (c) => {
    const { db, website } = await requireOwnerWebsite(c, c.req.param('id'))
    const item = await db.prepare('SELECT id, name, builder_type FROM restaurant_menu_items WHERE id = ? AND website_id = ?').bind(c.req.param('itemId'), website.id).first<any>()
    if (!item) throw new ApiError(404, 'not_found', 'Menu item not found.')
    const groupIds = await customization.getProductGroupIds(db, website.id, item.id)
    const bundle = await customization.resolveProductBundle(db, website.id, item, await customization.websiteCategory(db, website.id))
    return jsonOk({ builderType: item.builder_type ?? 'auto', groupIds, resolved: bundle })
  })

  routes.put('/websites/:id/menu/:itemId/builder', async (c) => {
    const { db, website } = await requireOwnerWebsite(c, c.req.param('id'))
    const body = await c.req.json().catch(() => null) as Record<string, unknown> | null
    if (!body) throw new ApiError(400, 'bad_request', 'Send a JSON object.')
    const bundle = await customization.setProductGroups(db, website.id, c.req.param('itemId'), body)
    return jsonOk({ resolved: bundle })
  })

  routes.get('/websites/:id/categories', async (c) => {
    const { db, website } = await requireOwnerWebsite(c, c.req.param('id'))
    return jsonOk({ categories: await orders.listCategories(db, website.id) })
  })

  routes.post('/websites/:id/categories', async (c) => {
    await requireOwnerWebsite(c, c.req.param('id'))
    const body = await c.req.json().catch(() => null) as Record<string, unknown> | null
    const name = typeof body?.name === 'string' ? body.name.trim().slice(0, 80) : ''
    if (!name) throw new ApiError(422, 'validation_failed', 'Category name is required.')
    return jsonOk({ category: name })
  })

  routes.patch('/websites/:id/categories/:category', async (c) => {
    const { db, website } = await requireOwnerWebsite(c, c.req.param('id'))
    const body = await c.req.json().catch(() => null) as Record<string, unknown> | null
    const newName = typeof body?.name === 'string' ? body.name.trim().slice(0, 80) : ''
    if (!newName) throw new ApiError(422, 'validation_failed', 'New category name is required.')
    await orders.renameCategory(db, website.id, decodeURIComponent(c.req.param('category')), newName)
    return jsonOk({ ok: true })
  })

  routes.delete('/websites/:id/categories/:category', async (c) => {
    const { db, website } = await requireOwnerWebsite(c, c.req.param('id'))
    await orders.deleteCategory(db, website.id, decodeURIComponent(c.req.param('category')))
    return jsonOk({ ok: true })
  })

  routes.get('/websites/:id/staff', async (c) => {
    const { db, website } = await requireOwnerWebsite(c, c.req.param('id'))
    return jsonOk({ staff: await staffService.listStaff(db, website.id) })
  })

  routes.post('/websites/:id/staff', async (c) => {
    const { db, website } = await requireOwnerWebsite(c, c.req.param('id'))
    const body = await c.req.json().catch(() => null) as Record<string, unknown> | null
    if (!body) throw new ApiError(400, 'bad_request', 'Send a JSON object.')
    const member = await staffService.createStaff(db, website.id, body)
    return jsonOk({ staff: member }, { status: 201 })
  })

  routes.patch('/websites/:id/staff/:staffId', async (c) => {
    const { db, website } = await requireOwnerWebsite(c, c.req.param('id'))
    const body = await c.req.json().catch(() => null) as Record<string, unknown> | null
    if (!body) throw new ApiError(400, 'bad_request', 'Send a JSON object.')
    const member = await staffService.updateStaff(db, website.id, c.req.param('staffId'), body)
    return jsonOk({ staff: member })
  })

  routes.delete('/websites/:id/staff/:staffId', async (c) => {
    const { db, website } = await requireOwnerWebsite(c, c.req.param('id'))
    await staffService.deleteStaff(db, website.id, c.req.param('staffId'))
    return jsonOk({ ok: true })
  })

  routes.get('/websites/:id/analytics', async (c) => {
    const { db, website } = await requireOwnerWebsite(c, c.req.param('id'))
    const from = c.req.query('from') || undefined
    const to = c.req.query('to') || undefined
    return jsonOk({ analytics: await orders.getAnalytics(db, website.id, from, to) })
  })

  routes.get('/websites/:id/order-settings', async (c) => {
    const { db, website } = await requireOwnerWebsite(c, c.req.param('id'))
    return jsonOk({ settings: await orders.getOrderSettings(db, website.id) })
  })

  routes.put('/websites/:id/order-settings', async (c) => {
    const { db, website } = await requireOwnerWebsite(c, c.req.param('id'))
    const body = await c.req.json().catch(() => null) as Record<string, unknown> | null
    if (!body) throw new ApiError(400, 'bad_request', 'Send a JSON object.')
    return jsonOk({ settings: await orders.updateOrderSettings(db, website.id, body) })
  })

  routes.get('/websites/:id/orders', async (c) => {
    const { db, website } = await requireOwnerWebsite(c, c.req.param('id'))
    return jsonOk({ orders: await orders.listOrders(db, website.id) })
  })

  routes.post('/websites/:id/orders/:orderId/status', async (c) => {
    const { db, customer, website } = await requireOwnerWebsite(c, c.req.param('id'))
    const body = await c.req.json().catch(() => null) as Record<string, unknown> | null
    if (!body) throw new ApiError(400, 'bad_request', 'Send a JSON object.')
    if (body.paymentStatus !== undefined || body.payment_status !== undefined) {
      throw new ApiError(403, 'payment_status_read_only', 'Payment status is set only by a verified payment callback.')
    }
    const status = typeof body.status === 'string' ? body.status : ''
    const order = await orders.updateOrderStatus(
      db, website.id, c.req.param('orderId'), status as orders.OrderStatus, customer.id, typeof body.note === 'string' ? body.note : undefined,
    )
    return jsonOk({ order })
  })

  routes.get('/websites/:id/subscription', async (c) => {
    const { db, website } = await requireOwnerWebsite(c, c.req.param('id'))
    const subscription = await renewals.getWebsiteSubscription(db, website.id)
    return jsonOk({
      packageType: website.packageType ?? 'monthly',
      lifetimeExempt: (website.packageType ?? 'monthly') === 'lifetime',
      subscription,
      invoices: await renewals.listInvoices(db, website.id),
    })
  })

  routes.post('/websites/:id/subscription/invoices/:invoiceId/pay', async (c) => {
    const { db, customer, website } = await requireOwnerWebsite(c, c.req.param('id'))
    const limit = await consumeRateLimit(db, `sub-pay:${customer.id}:${c.req.param('invoiceId')}`, { limit: 5, windowSeconds: 60 })
    if (!limit.allowed) throw new ApiError(429, 'too_many_attempts', 'Too many payment requests. Wait a minute and try again.')
    const result = await renewals.startSubscriptionPayment(c.env, db, website.id, c.req.param('invoiceId'))
    await recordAudit(db, {
      action: 'subscription.pay_now',
      actor: { id: customer.id, email: customer.email },
      entityType: 'subscription_invoice',
      entityId: c.req.param('invoiceId'),
      metadata: { websiteId: website.id },
      request: c.req.raw,
    })
    return jsonOk(result)
  })

  routes.get('/websites/:id/maintenance', async (c) => {
    const { db, website } = await requireOwnerWebsite(c, c.req.param('id'))
    return jsonOk({ requests: await maintenance.listMaintenanceRequests(db, website.id), lifetimeFeeMinor: maintenance.LIFETIME_ASSISTED_MAINTENANCE_MINOR })
  })

  routes.post('/websites/:id/maintenance', async (c) => {
    const { db, customer, website } = await requireOwnerWebsite(c, c.req.param('id'))
    const body = await c.req.json().catch(() => null) as Record<string, unknown> | null
    if (!body) throw new ApiError(400, 'bad_request', 'Send a JSON object.')
    const request = await maintenance.createMaintenanceRequest(db, customer.id, website.id, String(body.subject ?? 'Maintenance request'), String(body.message ?? ''))
    return jsonOk({ request }, { status: 201 })
  })

  routes.post('/maintenance/:id/approve', async (c) => {
    const { db, customer } = await sessionCustomer(c)
    const request = await maintenance.approveMaintenanceCharge(db, customer.id, c.req.param('id'))
    return jsonOk({ request })
  })

  routes.post('/maintenance/:id/pay', async (c) => {
    const { db, customer } = await sessionCustomer(c)
    const testMode = (c.env.MPESA_TEST_MODE ?? '').toLowerCase() === 'true'
    const request = await maintenance.payMaintenanceCharge(db, customer.id, c.req.param('id'), testMode)
    return jsonOk({ request })
  })

  // Get customer's websites (requires session token)
  routes.get('/me', async (c) => {
    const db = requireDb(c.env)
    const token = c.req.header('Authorization')?.replace('Bearer ', '') || c.req.query('token')
    if (!token) throw new ApiError(401, 'unauthorized', 'Session token required.')
    const customer = await customerRepo.getCustomerBySessionToken(db, token)
    if (!customer) throw new ApiError(401, 'unauthorized', 'Invalid or expired session.')
    const websites = await customerRepo.getWebsitesByCustomer(db, customer.id)
    return jsonOk({ customer, websites })
  })

  // Get website detail for customer
  routes.get('/websites/:id', async (c) => {
    const db = requireDb(c.env)
    const token = c.req.header('Authorization')?.replace('Bearer ', '') || c.req.query('token')
    if (!token) throw new ApiError(401, 'unauthorized', 'Session token required.')
    const customer = await customerRepo.getCustomerBySessionToken(db, token)
    if (!customer) throw new ApiError(401, 'unauthorized', 'Invalid or expired session.')
    const website = await customerRepo.getWebsite(db, c.req.param('id'))
    if (!website || website.customerId !== customer.id) throw new ApiError(403, 'forbidden', 'Access denied.')
    const onboarding = await customerRepo.getOnboarding(db, website.id)
    const qualityCheck = await customerRepo.latestQualityCheck(db, website.id)
    let leadCategory: string | null = null
    if (website.leadId) {
      const lead = await db.prepare('SELECT category, subcategory FROM leads WHERE id = ?').bind(website.leadId).first<{ category: string | null; subcategory: string | null }>()
      leadCategory = lead?.category ?? null
    }
    return jsonOk({ website, onboarding, qualityCheck, leadCategory })
  })

  // Get onboarding data
  routes.get('/websites/:id/onboarding', async (c) => {
    const db = requireDb(c.env)
    const token = c.req.header('Authorization')?.replace('Bearer ', '') || c.req.query('token')
    if (!token) throw new ApiError(401, 'unauthorized', 'Session token required.')
    const customer = await customerRepo.getCustomerBySessionToken(db, token)
    if (!customer) throw new ApiError(401, 'unauthorized', 'Invalid or expired session.')
    const website = await customerRepo.getWebsite(db, c.req.param('id'))
    if (!website || website.customerId !== customer.id) throw new ApiError(403, 'forbidden', 'Access denied.')
    const onboarding = await customerRepo.getOrCreateOnboarding(db, website.id, customer.id)
    return jsonOk({ onboarding, website })
  })

  // Save onboarding progress
  routes.put('/websites/:id/onboarding', async (c) => {
    const db = requireDb(c.env)
    const token = c.req.header('Authorization')?.replace('Bearer ', '') || c.req.query('token')
    if (!token) throw new ApiError(401, 'unauthorized', 'Session token required.')
    const customer = await customerRepo.getCustomerBySessionToken(db, token)
    if (!customer) throw new ApiError(401, 'unauthorized', 'Invalid or expired session.')
    const website = await customerRepo.getWebsite(db, c.req.param('id'))
    if (!website || website.customerId !== customer.id) throw new ApiError(403, 'forbidden', 'Access denied.')

    const body = await c.req.json().catch(() => null) as Record<string, unknown> | null
    if (!body) throw new ApiError(400, 'bad_request', 'Send a JSON object.')

    const patch: Record<string, unknown> = {}
    if (typeof body.businessName === 'string') patch.businessName = body.businessName
    if (typeof body.businessDescription === 'string') patch.businessDescription = body.businessDescription
    if (Array.isArray(body.products)) patch.productsJson = JSON.stringify(body.products)
    if (body.productPrices && typeof body.productPrices === 'object') patch.productPricesJson = JSON.stringify(body.productPrices)
    if (Array.isArray(body.productPhotos)) patch.productPhotosJson = JSON.stringify(body.productPhotos)
    if (typeof body.logoUrl === 'string') patch.logoUrl = body.logoUrl
    if (typeof body.phone === 'string') patch.phone = body.phone
    if (typeof body.whatsapp === 'string') patch.whatsapp = body.whatsapp
    if (typeof body.email === 'string') patch.email = body.email
    if (typeof body.location === 'string') patch.location = body.location
    if (typeof body.openingHours === 'string') patch.openingHours = body.openingHours
    if (typeof body.deliveryArrangements === 'string') patch.deliveryArrangements = body.deliveryArrangements
    if (typeof body.collectionArrangements === 'string') patch.collectionArrangements = body.collectionArrangements
    if (typeof body.paymentPreferences === 'string') patch.paymentPreferences = body.paymentPreferences
    if (body.cakeOptions && typeof body.cakeOptions === 'object') patch.cakeOptionsJson = JSON.stringify(body.cakeOptions)
    if (body.customFields && typeof body.customFields === 'object') patch.customFieldsJson = JSON.stringify(body.customFields)

    await customerRepo.updateOnboarding(db, website.id, patch as any)

    // Recompute completion
    const onboarding = await customerRepo.getOnboarding(db, website.id)
    if (onboarding) {
      const percent = customerService.computeOnboardingCompletion(onboarding)
      await customerRepo.updateOnboarding(db, website.id, { completionPercent: percent })
    }

    // Update website status if onboarding started
    if (website.status === 'payment_verified') {
      await customerRepo.updateWebsiteStatus(db, website.id, 'onboarding_started', 'Customer started onboarding', 'customer')
    }

    return jsonOk({ ok: true })
  })

  // Submit onboarding (customer confirms info is complete)
  routes.post('/websites/:id/onboarding/submit', async (c) => {
    const db = requireDb(c.env)
    const token = c.req.header('Authorization')?.replace('Bearer ', '') || c.req.query('token')
    if (!token) throw new ApiError(401, 'unauthorized', 'Session token required.')
    const customer = await customerRepo.getCustomerBySessionToken(db, token)
    if (!customer) throw new ApiError(401, 'unauthorized', 'Invalid or expired session.')
    const website = await customerRepo.getWebsite(db, c.req.param('id'))
    if (!website || website.customerId !== customer.id) throw new ApiError(403, 'forbidden', 'Access denied.')

    const onboarding = await customerRepo.getOnboarding(db, website.id)
    if (!onboarding) throw new ApiError(404, 'not_found', 'Onboarding not found.')

    await customerRepo.updateOnboarding(db, website.id, { status: 'submitted' })
    await customerRepo.updateWebsiteStatus(db, website.id, 'configuration_in_progress', 'Customer submitted onboarding', 'customer')

    // Enqueue provisioning job
    await enqueueJob(db, {
      type: 'website.provision',
      payload: { websiteId: website.id, customerId: customer.id },
      idempotencyKey: `website.provision:${website.id}:${Date.now()}`,
      priority: 50,
    })

    return jsonOk({ ok: true })
  })

  // Customer requests an optional custom domain. A subdomain is always
  // available, so this is never required to publish or use the site.
  routes.put('/websites/:id/domain', async (c) => {
    const db = requireDb(c.env)
    const token = c.req.header('Authorization')?.replace('Bearer ', '') || c.req.query('token')
    if (!token) throw new ApiError(401, 'unauthorized', 'Session token required.')
    const customer = await customerRepo.getCustomerBySessionToken(db, token)
    if (!customer) throw new ApiError(401, 'unauthorized', 'Invalid or expired session.')
    const website = await customerRepo.getWebsite(db, c.req.param('id'))
    if (!website || website.customerId !== customer.id) throw new ApiError(403, 'forbidden', 'Access denied.')

    const body = await c.req.json().catch(() => null) as Record<string, unknown> | null
    if (!body) throw new ApiError(400, 'bad_request', 'Send a JSON object.')
    const raw = typeof body.customDomain === 'string' ? body.customDomain.trim().toLowerCase() : ''
    if (raw === '') {
      await customerRepo.updateWebsite(db, website.id, {
        customDomain: null,
        domainStatus: 'not_configured',
        sslStatus: 'not_configured',
      } as any)
    } else {
      const domain = raw.replace(/^https?:\/\//, '').replace(/\/$/, '')
      if (!/^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/.test(domain)) {
        throw new ApiError(422, 'validation_failed', 'Enter a valid domain name, for example yourbusiness.co.ke.')
      }
      await customerRepo.updateWebsite(db, website.id, {
        customDomain: domain,
        domainStatus: 'pending',
        sslStatus: 'pending',
      })
    }
    const updated = await customerRepo.getWebsite(db, website.id)
    return jsonOk({ website: updated })
  })

  // Customer approve website
  routes.post('/websites/:id/approve', async (c) => {
    const db = requireDb(c.env)
    const token = c.req.header('Authorization')?.replace('Bearer ', '') || c.req.query('token')
    if (!token) throw new ApiError(401, 'unauthorized', 'Session token required.')
    const customer = await customerRepo.getCustomerBySessionToken(db, token)
    if (!customer) throw new ApiError(401, 'unauthorized', 'Invalid or expired session.')
    const website = await customerRepo.getWebsite(db, c.req.param('id'))
    if (!website || website.customerId !== customer.id) throw new ApiError(403, 'forbidden', 'Access denied.')

    await customerRepo.recordApproval(db, {
      websiteId: website.id,
      approvalType: 'customer',
      approved: true,
      approvedBy: customer.id,
    })
    await customerRepo.updateWebsiteStatus(db, website.id, 'awaiting_admin_approval', 'Customer approved website', 'customer')

    return jsonOk({ ok: true })
  })

  // Customer request assistance
  routes.post('/assistance', async (c) => {
    const db = requireDb(c.env)
    const token = c.req.header('Authorization')?.replace('Bearer ', '') || c.req.query('token')
    if (!token) throw new ApiError(401, 'unauthorized', 'Session token required.')
    const customer = await customerRepo.getCustomerBySessionToken(db, token)
    if (!customer) throw new ApiError(401, 'unauthorized', 'Invalid or expired session.')
    const body = await c.req.json().catch(() => null) as Record<string, unknown> | null
    if (!body) throw new ApiError(400, 'bad_request', 'Send a JSON object.')
    await customerRepo.createAssistanceRequest(db, {
      customerId: customer.id,
      websiteId: typeof body.websiteId === 'string' ? body.websiteId : null,
      subject: String(body.subject ?? 'Assistance request'),
      message: String(body.message ?? ''),
    })
    return jsonOk({ ok: true })
  })

  // Get onboarding assistant suggestions (AI-powered)
  routes.post('/websites/:id/assistant', async (c) => {
    const db = requireDb(c.env)
    const token = c.req.header('Authorization')?.replace('Bearer ', '') || c.req.query('token')
    if (!token) throw new ApiError(401, 'unauthorized', 'Session token required.')
    const customer = await customerRepo.getCustomerBySessionToken(db, token)
    if (!customer) throw new ApiError(401, 'unauthorized', 'Invalid or expired session.')
    const website = await customerRepo.getWebsite(db, c.req.param('id'))
    if (!website || website.customerId !== customer.id) throw new ApiError(403, 'forbidden', 'Access denied.')

    const onboarding = await customerRepo.getOnboarding(db, website.id)
    const suggestions: string[] = []

    if (!onboarding?.businessName) suggestions.push('Please provide your business name.')
    if (!onboarding?.businessDescription) suggestions.push('Add a description of your business and what you offer.')
    if (!onboarding?.productsJson || onboarding.productsJson === '[]') suggestions.push('Add your products or menu items.')
    if (!onboarding?.productPricesJson || onboarding.productPricesJson === '{}') suggestions.push('Set prices for your products.')
    if (!onboarding?.phone && !onboarding?.whatsapp) suggestions.push('Add a phone number or WhatsApp contact.')
    if (!onboarding?.email) suggestions.push('Add a business email address.')
    if (!onboarding?.location) suggestions.push('Add your business location.')
    if (!onboarding?.openingHours) suggestions.push('Add your opening hours.')
    if (!onboarding?.deliveryArrangements && !onboarding?.collectionArrangements) suggestions.push('Specify delivery and/or collection arrangements.')
    if (!onboarding?.logoUrl) suggestions.push('Upload your business logo.')
    if (!onboarding?.productPhotosJson || onboarding.productPhotosJson === '[]') suggestions.push('Add product photographs to showcase your items.')

    // Check for inconsistencies
    if (onboarding?.businessDescription && onboarding.businessDescription.length < 20) {
      suggestions.push('Your business description is very short. Consider adding more detail.')
    }

    return jsonOk({ suggestions, completionPercent: onboarding?.completionPercent ?? 0 })
  })

  // Customer submits pilot feedback for their website.
  routes.post('/websites/:id/feedback', async (c) => {
    const db = requireDb(c.env)
    const token = c.req.header('Authorization')?.replace('Bearer ', '') || c.req.query('token')
    if (!token) throw new ApiError(401, 'unauthorized', 'Session token required.')
    const customer = await customerRepo.getCustomerBySessionToken(db, token)
    if (!customer) throw new ApiError(401, 'unauthorized', 'Invalid or expired session.')
    const website = await customerRepo.getWebsite(db, c.req.param('id'))
    if (!website || website.customerId !== customer.id) throw new ApiError(403, 'forbidden', 'Access denied.')
    const body = await c.req.json().catch(() => null) as Record<string, unknown> | null
    if (!body) throw new ApiError(400, 'bad_request', 'Send a JSON object.')
    const category = typeof body.category === 'string' ? body.category : 'general'
    const rating = typeof body.rating === 'number' ? body.rating : null
    if (rating !== null && (!Number.isInteger(rating) || rating < 1 || rating > 5)) {
      throw new ApiError(400, 'bad_request', 'rating must be an integer between 1 and 5.')
    }
    const comment = typeof body.comment === 'string' ? body.comment.slice(0, 4000) : ''
    const id = crypto.randomUUID()
    const now = nowIso()
    await run(db, `INSERT INTO pilot_feedback (id, lead_id, website_id, customer_id, category, rating, comment, submitted_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`, id, website.leadId ?? null, website.id, customer.id, category, rating, comment, customer.id, now)
    return jsonOk({ id }, { status: 201 })
  })

  routes.all('*', () => { throw new ApiError(404, 'not_found', 'Unknown endpoint.') })
  routes.onError((error) => handleApiError(error))
  return routes
}
