import { Hono } from 'hono'
import { requireWrite, type AdminEnv } from '../auth/guard'
import { requireDb } from '../db/client'
import { jsonOk } from '../http/responses'
import { ApiError, handleApiError } from '../http/errors'
import * as customerRepo from '../customers/repository'
import * as customerService from '../customers/service'
import { recordAudit } from '../audit/log'
import { enqueueJob } from '../jobs/queue'
import type { Env } from '../env'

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
    // Set production URL
    const productionUrl = `https://${website.subdomain}.forkfast.app`
    await customerRepo.updateWebsite(db, website.id, { productionUrl, status: 'live' })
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

  // Customer login
  routes.post('/login', async (c) => {
    const db = requireDb(c.env)
    const body = await c.req.json().catch(() => null) as Record<string, unknown> | null
    if (!body) throw new ApiError(400, 'bad_request', 'Send a JSON object.')
    const email = typeof body.email === 'string' ? body.email.trim() : ''
    const phone = typeof body.phone === 'string' ? body.phone.trim() : ''
    if (!email && !phone) throw new ApiError(422, 'validation_failed', 'Email or phone is required.')

    let customer: any = null
    if (email) {
      customer = await db.prepare('SELECT * FROM customers WHERE lower(email) = lower(?) LIMIT 1').bind(email).first()
    } else if (phone) {
      customer = await db.prepare('SELECT * FROM customers WHERE phone = ? LIMIT 1').bind(phone).first()
    }
    if (!customer) throw new ApiError(404, 'not_found', 'No customer account found.')

    // For simplicity, create a session without password (test mode)
    // In production, this would verify a password or OTP
    const token = await customerRepo.createCustomerSession(db, customer.id)
    return jsonOk({ token, customer: { id: customer.id, name: customer.name, email: customer.email } })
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

  routes.all('*', () => { throw new ApiError(404, 'not_found', 'Unknown endpoint.') })
  routes.onError((error) => handleApiError(error))
  return routes
}
