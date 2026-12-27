import { Hono } from 'hono'
import { requireWrite, type AdminEnv } from '../auth/guard'
import { requireDb } from '../db/client'
import { jsonOk } from '../http/responses'
import { ApiError, handleApiError } from '../http/errors'
import * as purchaseService from '../purchase/service'
import * as repo from '../purchase/repository'
import * as demoRepo from '../demo/repository'
import { DEMO_THEMES } from '../../shared/demo'
import type { Env } from '../env'

export function createPurchaseRoutes() {
  const routes = new Hono<AdminEnv>()
  routes.get('/pricing', async (c) => {
    const db = requireDb(c.env)
    const pricing = await purchaseService.getPricing(db)
    return jsonOk({ pricing })
  })
  routes.put('/pricing', requireWrite, async (c) => {
    const db = requireDb(c.env)
    const admin = c.get('admin')
    const body = await c.req.json().catch(() => null) as Record<string, unknown> | null
    if (!body) throw new ApiError(400, 'bad_request', 'Send a JSON object.')
    const patch: Record<string, unknown> = {}
    if (typeof body.currency === 'string') patch.currency = body.currency
    if (typeof body.standardPriceMinor === 'number') patch.standardPriceMinor = body.standardPriceMinor
    if (typeof body.lifetimePriceMinor === 'number') patch.lifetimePriceMinor = body.lifetimePriceMinor
    if (typeof body.setupFeeMinor === 'number') patch.setupFeeMinor = body.setupFeeMinor
    if (typeof body.maintenanceMonthlyMinor === 'number') patch.maintenanceMonthlyMinor = body.maintenanceMonthlyMinor
    if (typeof body.depositMinor === 'number') patch.depositMinor = body.depositMinor
    if (typeof body.active === 'boolean') patch.active = body.active
    if (Array.isArray(body.paymentMethods)) patch.paymentMethods = body.paymentMethods
    const pricing = await purchaseService.updatePricing(db, patch, admin.id)
    return jsonOk({ pricing })
  })
  routes.get('/purchases', async (c) => {
    const db = requireDb(c.env)
    const purchases = await repo.listPurchases(db, 100)
    return jsonOk({ purchases })
  })
  routes.get('/preview-stats', async (c) => {
    const db = requireDb(c.env)
    const counts = await repo.eventCounts(db)
    return jsonOk({ counts })
  })
  routes.post('/purchases/:id/simulate', requireWrite, async (c) => {
    const db = requireDb(c.env)
    await purchaseService.simulatePayment(db, c.req.param('id'))
    return jsonOk({ ok: true })
  })
  routes.all('*', () => { throw new ApiError(404, 'not_found', 'Unknown purchase endpoint.') })
  routes.onError((error) => handleApiError(error))
  return routes
}

export function createPublicPurchaseRoutes() {
  const routes = new Hono<{ Bindings: Env }>()
  routes.get('/pricing', async (c) => {
    const db = requireDb(c.env)
    const pricing = await purchaseService.getPricing(db)
    return jsonOk({ pricing })
  })
  routes.post('/demo/:previewId/theme', async (c) => {
    const db = requireDb(c.env)
    const previewId = c.req.param('previewId')
    const preview = await demoRepo.getPreview(db, previewId)
    if (!preview) throw new ApiError(404, 'not_found', 'Preview not found.')
    const body = await c.req.json().catch(() => null) as Record<string, unknown> | null
    const themeKey = typeof body?.themeKey === 'string' ? body.themeKey : ''
    if (!DEMO_THEMES.some((theme) => theme.key === themeKey)) {
      throw new ApiError(422, 'validation_failed', 'That colour theme does not exist.')
    }
    // Save the choice on the preview so it stays after a reload and reaches checkout.
    await demoRepo.updatePreview(db, previewId, { theme: themeKey })
    await repo.recordEvent(db, previewId, 'theme_selected', themeKey, {}, c.req.header('cf-connecting-ip') ?? null, c.req.header('user-agent') ?? null)
    return jsonOk({ ok: true, themeKey })
  })
  routes.post('/demo/:previewId/events', async (c) => {
    const db = requireDb(c.env)
    const previewId = c.req.param('previewId')
    const preview = await demoRepo.getPreview(db, previewId)
    if (!preview) throw new ApiError(404, 'not_found', 'Preview not found.')
    const body = await c.req.json().catch(() => null) as Record<string, unknown> | null
    const eventType = typeof body?.eventType === 'string' ? body.eventType : 'viewed'
    const themeKey = typeof body?.themeKey === 'string' ? body.themeKey : null
    const metadata = (body?.metadata && typeof body.metadata === 'object') ? body.metadata as Record<string, unknown> : {}
    await repo.recordEvent(db, previewId, eventType, themeKey, metadata, c.req.header('cf-connecting-ip') ?? null, c.req.header('user-agent') ?? null)
    return jsonOk({ ok: true })
  })
  routes.post('/demo/:previewId/checkout', async (c) => {
    const db = requireDb(c.env)
    const previewId = c.req.param('previewId')
    const body = await c.req.json().catch(() => null) as Record<string, unknown> | null
    if (!body) throw new ApiError(400, 'bad_request', 'Send a JSON object.')
    const result = await purchaseService.startCheckout(c.env, db, previewId, {
      customerName: String(body.customerName ?? ''),
      customerPhone: String(body.customerPhone ?? ''),
      customerEmail: body.customerEmail ? String(body.customerEmail) : null,
      themeKey: String(body.themeKey ?? ''),
      packageType: body.packageType ? String(body.packageType) : 'monthly',
    }, c.req.header('cf-connecting-ip') ?? null, c.req.header('user-agent') ?? null)
    return jsonOk(result)
  })
  routes.get('/demo/:previewId/purchase/:purchaseId', async (c) => {
    const db = requireDb(c.env)
    const purchase = await repo.getPurchase(db, c.req.param('purchaseId'))
    if (!purchase) throw new ApiError(404, 'not_found', 'Purchase not found.')
    return jsonOk({ purchase })
  })
  routes.all('*', () => { throw new ApiError(404, 'not_found', 'Unknown endpoint.') })
  routes.onError((error) => handleApiError(error))
  return routes
}

export function createMpesaCallbackRoutes() {
  const routes = new Hono<{ Bindings: Env }>()
  routes.post('/mpesa/callback', async (c) => {
    const db = requireDb(c.env)
    const body = await c.req.json().catch(() => null)
    await purchaseService.handleCallback(db, body)
    return jsonOk({ ok: true })
  })
  routes.onError((error) => handleApiError(error))
  return routes
}

