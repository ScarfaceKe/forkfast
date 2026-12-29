import { Hono } from 'hono'
import { requireWrite, type AdminEnv } from '../auth/guard'
import { recordAudit } from '../audit/log'
import { requireDb } from '../db/client'
import { jsonOk } from '../http/responses'
import { ApiError, handleApiError } from '../http/errors'
import * as repo from '../commercial/repository'
import * as renewals from '../commercial/renewals'
import * as maintenance from '../commercial/maintenance'
import type { Env } from '../env'

export function createAdminCommercialRoutes() {
  const routes = new Hono<AdminEnv>()

  // Maintenance plans CRUD
  routes.get('/maintenance-plans', async (c) => {
    const db = requireDb(c.env)
    const plans = await repo.listMaintenancePlans(db)
    return jsonOk({ plans })
  })

  routes.post('/maintenance-plans', requireWrite, async (c) => {
    const db = requireDb(c.env)
    const admin = c.get('admin')
    const body = await c.req.json().catch(() => null) as Record<string, unknown> | null
    if (!body) throw new ApiError(400, 'bad_request', 'Send a JSON object.')
    if (typeof body.name !== 'string' || !body.name.trim()) throw new ApiError(422, 'validation_failed', 'Plan name is required.')
    if (typeof body.priceMinor !== 'number' || body.priceMinor < 0) throw new ApiError(422, 'validation_failed', 'Price is required.')
    const plan = await repo.createMaintenancePlan(db, {
      name: body.name.trim(),
      description: typeof body.description === 'string' ? body.description : null,
      priceMinor: body.priceMinor,
      currency: typeof body.currency === 'string' ? body.currency : 'KES',
      billingFrequency: typeof body.billingFrequency === 'string' ? body.billingFrequency : 'monthly',
      inclusions: Array.isArray(body.inclusions) ? body.inclusions as string[] : [],
      exclusions: Array.isArray(body.exclusions) ? body.exclusions as string[] : [],
      active: body.active === true,
      displayOrder: typeof body.displayOrder === 'number' ? body.displayOrder : 0,
      updatedBy: admin.id,
    })
    return jsonOk({ plan })
  })

  routes.put('/maintenance-plans/:id', requireWrite, async (c) => {
    const db = requireDb(c.env)
    const admin = c.get('admin')
    const body = await c.req.json().catch(() => null) as Record<string, unknown> | null
    if (!body) throw new ApiError(400, 'bad_request', 'Send a JSON object.')
    const patch: any = {}
    if (typeof body.name === 'string') patch.name = body.name
    if (typeof body.description === 'string' || body.description === null) patch.description = body.description
    if (typeof body.priceMinor === 'number') patch.priceMinor = body.priceMinor
    if (typeof body.currency === 'string') patch.currency = body.currency
    if (typeof body.billingFrequency === 'string') patch.billingFrequency = body.billingFrequency
    if (Array.isArray(body.inclusions)) patch.inclusions = body.inclusions
    if (Array.isArray(body.exclusions)) patch.exclusions = body.exclusions
    if (typeof body.active === 'boolean') patch.active = body.active
    if (typeof body.displayOrder === 'number') patch.displayOrder = body.displayOrder
    const plan = await repo.updateMaintenancePlan(db, c.req.param('id'), patch, admin.id)
    if (!plan) throw new ApiError(404, 'not_found', 'Plan not found.')
    return jsonOk({ plan })
  })

  routes.delete('/maintenance-plans/:id', requireWrite, async (c) => {
    const db = requireDb(c.env)
    await repo.deleteMaintenancePlan(db, c.req.param('id'))
    return jsonOk({ ok: true })
  })

  // Service quotations
  routes.get('/quotations', async (c) => {
    const db = requireDb(c.env)
    const customerId = c.req.query('customerId')
    const quotes = await repo.listServiceQuotations(db, customerId || undefined)
    return jsonOk({ quotations: quotes })
  })

  routes.post('/quotations', requireWrite, async (c) => {
    const db = requireDb(c.env)
    const admin = c.get('admin')
    const body = await c.req.json().catch(() => null) as Record<string, unknown> | null
    if (!body) throw new ApiError(400, 'bad_request', 'Send a JSON object.')
    if (typeof body.customerId !== 'string') throw new ApiError(422, 'validation_failed', 'Customer ID is required.')
    if (typeof body.title !== 'string' || !body.title.trim()) throw new ApiError(422, 'validation_failed', 'Title is required.')
    if (typeof body.description !== 'string' || !body.description.trim()) throw new ApiError(422, 'validation_failed', 'Description is required.')
    if (typeof body.priceMinor !== 'number' || body.priceMinor < 0) throw new ApiError(422, 'validation_failed', 'Price is required.')
    const quote = await repo.createServiceQuotation(db, {
      customerId: body.customerId,
      websiteId: typeof body.websiteId === 'string' ? body.websiteId : null,
      title: body.title.trim(),
      description: body.description.trim(),
      scope: typeof body.scope === 'string' ? body.scope : null,
      priceMinor: body.priceMinor,
      currency: typeof body.currency === 'string' ? body.currency : 'KES',
      createdBy: admin.id,
    })
    return jsonOk({ quotation: quote })
  })

  routes.post('/quotations/:id/complete', requireWrite, async (c) => {
    const db = requireDb(c.env)
    const quote = await repo.markQuotationCompleted(db, c.req.param('id'))
    if (!quote) throw new ApiError(404, 'not_found', 'Quotation not found or not in paid status.')
    return jsonOk({ quotation: quote })
  })

  // Maintenance subscriptions (admin view)
  routes.get('/maintenance-subscriptions', async (c) => {
    const db = requireDb(c.env)
    const subs = await repo.listMaintenanceSubscriptions(db)
    return jsonOk({ subscriptions: subs })
  })

  // Maintenance requests with charge, approval and payment state.
  routes.get('/maintenance-requests', async (c) => {
    const db = requireDb(c.env)
    const res = await db.prepare('SELECT * FROM assistance_requests ORDER BY created_at DESC LIMIT 200').all<any>()
    return jsonOk({ requests: res.results ?? [] })
  })

  routes.post('/maintenance-requests/:id/start', requireWrite, async (c) => {
    const db = requireDb(c.env)
    const admin = c.get('admin')
    const request = await maintenance.startMaintenanceWork(db, c.req.param('id'))
    await recordAudit(db, {
      action: 'maintenance.work_started',
      actor: { id: admin.id, email: admin.email },
      entityType: 'assistance_request',
      entityId: request.id,
      metadata: { chargeMinor: request.chargeMinor },
      request: c.req.raw,
    })
    return jsonOk({ request })
  })

  // All monthly website subscriptions and their invoices.
  routes.get('/website-subscriptions', async (c) => {
    const db = requireDb(c.env)
    const subs = await db.prepare('SELECT * FROM website_subscriptions ORDER BY created_at DESC LIMIT 200').all<any>()
    const invoices = await db.prepare('SELECT * FROM subscription_invoices ORDER BY due_date DESC LIMIT 200').all<any>()
    return jsonOk({ subscriptions: subs.results ?? [], invoices: invoices.results ?? [] })
  })

  // Runs the renewal pass only on explicit admin request; it creates invoices
  // and reminders and never initiates a payment.
  routes.post('/website-subscriptions/run-renewals', requireWrite, async (c) => {
    const db = requireDb(c.env)
    const result = await renewals.runRenewalCycle(db)
    return jsonOk(result)
  })

  // Commercial dashboard summary (real aggregates; optional from/to date filters)
  routes.get('/dashboard', async (c) => {
    const db = requireDb(c.env)
    const from = c.req.query('from')
    const to = c.req.query('to')
    const startUtc = from ? new Date(`${from}T00:00:00+03:00`).toISOString() : null
    let endUtcExclusive: string | null = null
    if (to) {
      const d = new Date(`${to}T00:00:00+03:00`)
      d.setUTCDate(d.getUTCDate() + 1)
      endUtcExclusive = d.toISOString()
    }
    const dateSql = (col: string) => {
      const parts: string[] = []
      const params: any[] = []
      if (startUtc) { parts.push(`${col} >= ?`); params.push(startUtc) }
      if (endUtcExclusive) { parts.push(`${col} < ?`); params.push(endUtcExclusive) }
      return { clause: parts.length ? ` AND ${parts.join(' AND ')}` : '', params }
    }
    const customers = await db.prepare('SELECT COUNT(*) as c FROM customers').first<{ c: number }>()
    const websites = await db.prepare('SELECT package_type, COUNT(*) as c FROM customer_websites GROUP BY package_type').all<{ package_type: string; c: number }>()
    const pDate = dateSql('created_at')
    const purchases = await db.prepare(`SELECT status, package_type, COUNT(*) as c, SUM(amount_minor) as total FROM website_purchases WHERE 1=1${pDate.clause} GROUP BY status, package_type`).bind(...pDate.params).all<any>()
    const sDate = dateSql('created_at')
    const subs = await db.prepare(`SELECT status, COUNT(*) as c FROM website_subscriptions WHERE 1=1${sDate.clause} GROUP BY status`).bind(...sDate.params).all<any>()
    const mDate = dateSql('created_at')
    const maintSubs = await db.prepare(`SELECT status, COUNT(*) as c FROM maintenance_subscriptions WHERE 1=1${mDate.clause} GROUP BY status`).bind(...mDate.params).all<any>()
    const qDate = dateSql('created_at')
    const quotes = await db.prepare(`SELECT status, COUNT(*) as c, SUM(price_minor) as total FROM service_quotations WHERE 1=1${qDate.clause} GROUP BY status`).bind(...qDate.params).all<any>()

    // Leads
    const lDate = dateSql('created_at')
    const leadsTotal = await db.prepare(`SELECT COUNT(*) as c FROM leads WHERE 1=1${lDate.clause}`).bind(...lDate.params).first<{ c: number }>()
    const leadsByCategory = await db.prepare(`SELECT category, COUNT(*) as c FROM leads WHERE 1=1${lDate.clause} GROUP BY category`).bind(...lDate.params).all<{ category: string; c: number }>()
    const leadsByStatus = await db.prepare(`SELECT status, COUNT(*) as c FROM leads WHERE 1=1${lDate.clause} GROUP BY status`).bind(...lDate.params).all<{ status: string; c: number }>()

    // Previews
    const pvDate = dateSql('created_at')
    const previewsTotal = await db.prepare(`SELECT COUNT(*) as c FROM demo_previews WHERE 1=1${pvDate.clause}`).bind(...pvDate.params).first<{ c: number }>()
    const previewsByStatus = await db.prepare(`SELECT status, COUNT(*) as c FROM demo_previews WHERE 1=1${pvDate.clause} GROUP BY status`).bind(...pvDate.params).all<{ status: string; c: number }>()
    const peDate = dateSql('created_at')
    const previewOpens = await db.prepare(`SELECT COUNT(*) as c FROM preview_events WHERE event_type = 'view'${peDate.clause}`).bind(...peDate.params).first<{ c: number }>()

    // WhatsApp / email performance
    const waMessages = await db.prepare("SELECT direction, COUNT(*) as c FROM whatsapp_messages GROUP BY direction").all<{ direction: string; c: number }>()
    const waConversations = await db.prepare('SELECT COUNT(*) as c FROM whatsapp_conversations').first<{ c: number }>()
    const emailMessages = await db.prepare("SELECT direction, COUNT(*) as c FROM email_messages GROUP BY direction").all<{ direction: string; c: number }>()
    const emailConversations = await db.prepare('SELECT COUNT(*) as c FROM email_conversations').first<{ c: number }>()

    // Restaurant orders (business activity, NOT My Restaurant revenue)
    const oDate = dateSql('created_at')
    const orderSummary = await db.prepare(`SELECT status, COUNT(*) as c, SUM(total_minor) as total FROM restaurant_orders WHERE 1=1${oDate.clause} GROUP BY status`).bind(...oDate.params).all<any>()
    const ordersTotal = await db.prepare(`SELECT COUNT(*) as c FROM restaurant_orders WHERE 1=1${oDate.clause}`).bind(...oDate.params).first<{ c: number }>()

    const pkgCounts: Record<string, number> = {}
    for (const w of websites.results ?? []) pkgCounts[w.package_type] = w.c

    const purchaseSummary: any[] = purchases.results ?? []
    const paidPurchases = purchaseSummary.filter((p: any) => p.status === 'paid')
    const monthlyRevenue = paidPurchases.filter((p: any) => p.package_type === 'monthly').reduce((s: number, p: any) => s + (p.total ?? 0), 0)
    const lifetimeRevenue = paidPurchases.filter((p: any) => p.package_type === 'lifetime').reduce((s: number, p: any) => s + (p.total ?? 0), 0)
    const pendingRevenue = purchaseSummary.filter((p: any) => p.status === 'pending_payment').reduce((s: number, p: any) => s + (p.total ?? 0), 0)
    const failedRevenue = purchaseSummary.filter((p: any) => p.status === 'failed').reduce((s: number, p: any) => s + (p.total ?? 0), 0)
    const maintenanceRevenue = (quotes.results ?? []).filter((q: any) => ['paid', 'completed'].includes(q.status)).reduce((s: number, q: any) => s + (q.total ?? 0), 0)

    // Active monthly subscribers & upcoming renewals
    const activeSubs = (subs.results ?? []).find((s: any) => s.status === 'active')?.c ?? 0
    const upcomingRenewals = await db.prepare("SELECT COUNT(*) as c FROM website_subscriptions WHERE status = 'active' AND next_billing_date IS NOT NULL AND next_billing_date <= date('now', '+7 days')").first<{ c: number }>()

    return jsonOk({
      filters: { from: from ?? null, to: to ?? null },
      customers: customers?.c ?? 0,
      packageCounts: pkgCounts,
      purchases: purchaseSummary,
      subscriptions: subs.results ?? [],
      maintenanceSubscriptions: maintSubs.results ?? [],
      quotations: quotes.results ?? [],
      leads: { total: leadsTotal?.c ?? 0, byCategory: leadsByCategory.results ?? [], byStatus: leadsByStatus.results ?? [] },
      previews: { total: previewsTotal?.c ?? 0, byStatus: previewsByStatus.results ?? [], opens: previewOpens?.c ?? 0 },
      communication: {
        whatsapp: { messages: waMessages.results ?? [], conversations: waConversations?.c ?? 0 },
        email: { messages: emailMessages.results ?? [], conversations: emailConversations?.c ?? 0 },
      },
      orders: { total: ordersTotal?.c ?? 0, byStatus: orderSummary.results ?? [] },
      revenue: {
        gross: monthlyRevenue + lifetimeRevenue + maintenanceRevenue,
        monthlySubscriptions: monthlyRevenue,
        lifetimePurchases: lifetimeRevenue,
        maintenance: maintenanceRevenue,
        pending: pendingRevenue,
        failed: failedRevenue,
        // estimated operating costs are not tracked; reported as 0 rather than invented
        estimatedOperatingCosts: 0,
      },
      retention: { activeSubscribers: activeSubs, upcomingRenewals: upcomingRenewals?.c ?? 0 },
    })
  })

  routes.all('*', () => { throw new ApiError(404, 'not_found', 'Unknown commercial endpoint.') })
  routes.onError((error) => handleApiError(error))
  return routes
}

export function createPublicCommercialRoutes() {
  const routes = new Hono<{ Bindings: Env }>()

  // Active maintenance plans (public)
  routes.get('/maintenance-plans', async (c) => {
    const db = requireDb(c.env)
    const plans = await repo.listMaintenancePlans(db, true)
    return jsonOk({ plans })
  })

  // Customer maintenance subscriptions
  routes.get('/maintenance-subscriptions', async (c) => {
    const db = requireDb(c.env)
    const token = c.req.header('Authorization')?.replace('Bearer ', '') || c.req.query('token')
    if (!token) throw new ApiError(401, 'unauthorized', 'Session token required.')
    const customer = await (await import('../customers/repository')).getCustomerBySessionToken(db, token)
    if (!customer) throw new ApiError(401, 'unauthorized', 'Invalid or expired session.')
    const subs = await repo.listMaintenanceSubscriptions(db, customer.id)
    return jsonOk({ subscriptions: subs })
  })

  routes.post('/maintenance-subscriptions', async (c) => {
    const db = requireDb(c.env)
    const token = c.req.header('Authorization')?.replace('Bearer ', '') || c.req.query('token')
    if (!token) throw new ApiError(401, 'unauthorized', 'Session token required.')
    const customer = await (await import('../customers/repository')).getCustomerBySessionToken(db, token)
    if (!customer) throw new ApiError(401, 'unauthorized', 'Invalid or expired session.')

    const body = await c.req.json().catch(() => null) as Record<string, unknown> | null
    if (!body) throw new ApiError(400, 'bad_request', 'Send a JSON object.')
    const planId = typeof body.planId === 'string' ? body.planId : ''
    const websiteId = typeof body.websiteId === 'string' ? body.websiteId : ''
    if (!planId || !websiteId) throw new ApiError(422, 'validation_failed', 'Plan ID and website ID are required.')

    // Verify website belongs to customer
    const website = await db.prepare('SELECT id FROM customer_websites WHERE id = ? AND customer_id = ?').bind(websiteId, customer.id).first<any>()
    if (!website) throw new ApiError(403, 'forbidden', 'Access denied.')

    const plan = await repo.getMaintenancePlan(db, planId)
    if (!plan || !plan.active) throw new ApiError(404, 'not_found', 'Maintenance plan not found or not active.')

    const sub = await repo.createMaintenanceSubscription(db, {
      customerId: customer.id,
      websiteId,
      planId,
      priceMinor: plan.priceMinor,
      currency: plan.currency,
      billingFrequency: plan.billingFrequency,
    })
    return jsonOk({ subscription: sub })
  })

  routes.post('/maintenance-subscriptions/:id/accept', async (c) => {
    const db = requireDb(c.env)
    const token = c.req.header('Authorization')?.replace('Bearer ', '') || c.req.query('token')
    if (!token) throw new ApiError(401, 'unauthorized', 'Session token required.')
    const customer = await (await import('../customers/repository')).getCustomerBySessionToken(db, token)
    if (!customer) throw new ApiError(401, 'unauthorized', 'Invalid or expired session.')

    const sub = await repo.getMaintenanceSubscription(db, c.req.param('id'))
    if (!sub || sub.customerId !== customer.id) throw new ApiError(404, 'not_found', 'Subscription not found.')
    const accepted = await repo.acceptMaintenanceSubscription(db, sub.id)
    return jsonOk({ subscription: accepted })
  })

  routes.post('/maintenance-subscriptions/:id/cancel', async (c) => {
    const db = requireDb(c.env)
    const token = c.req.header('Authorization')?.replace('Bearer ', '') || c.req.query('token')
    if (!token) throw new ApiError(401, 'unauthorized', 'Session token required.')
    const customer = await (await import('../customers/repository')).getCustomerBySessionToken(db, token)
    if (!customer) throw new ApiError(401, 'unauthorized', 'Invalid or expired session.')

    const sub = await repo.getMaintenanceSubscription(db, c.req.param('id'))
    if (!sub || sub.customerId !== customer.id) throw new ApiError(404, 'not_found', 'Subscription not found.')
    const cancelled = await repo.cancelMaintenanceSubscription(db, sub.id)
    return jsonOk({ subscription: cancelled })
  })

  // Customer service quotations
  routes.get('/quotations', async (c) => {
    const db = requireDb(c.env)
    const token = c.req.header('Authorization')?.replace('Bearer ', '') || c.req.query('token')
    if (!token) throw new ApiError(401, 'unauthorized', 'Session token required.')
    const customer = await (await import('../customers/repository')).getCustomerBySessionToken(db, token)
    if (!customer) throw new ApiError(401, 'unauthorized', 'Invalid or expired session.')
    const quotes = await repo.listServiceQuotations(db, customer.id)
    return jsonOk({ quotations: quotes })
  })

  routes.post('/quotations/:id/accept', async (c) => {
    const db = requireDb(c.env)
    const token = c.req.header('Authorization')?.replace('Bearer ', '') || c.req.query('token')
    if (!token) throw new ApiError(401, 'unauthorized', 'Session token required.')
    const customer = await (await import('../customers/repository')).getCustomerBySessionToken(db, token)
    if (!customer) throw new ApiError(401, 'unauthorized', 'Invalid or expired session.')

    const quote = await repo.getServiceQuotation(db, c.req.param('id'))
    if (!quote || quote.customerId !== customer.id) throw new ApiError(404, 'not_found', 'Quotation not found.')
    const accepted = await repo.acceptServiceQuotation(db, quote.id)
    return jsonOk({ quotation: accepted })
  })

  routes.post('/quotations/:id/reject', async (c) => {
    const db = requireDb(c.env)
    const token = c.req.header('Authorization')?.replace('Bearer ', '') || c.req.query('token')
    if (!token) throw new ApiError(401, 'unauthorized', 'Session token required.')
    const customer = await (await import('../customers/repository')).getCustomerBySessionToken(db, token)
    if (!customer) throw new ApiError(401, 'unauthorized', 'Invalid or expired session.')

    const quote = await repo.getServiceQuotation(db, c.req.param('id'))
    if (!quote || quote.customerId !== customer.id) throw new ApiError(404, 'not_found', 'Quotation not found.')
    const rejected = await repo.rejectServiceQuotation(db, quote.id)
    return jsonOk({ quotation: rejected })
  })

  routes.all('*', () => { throw new ApiError(404, 'not_found', 'Unknown endpoint.') })
  routes.onError((error) => handleApiError(error))
  return routes
}
