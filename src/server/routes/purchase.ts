import { Hono } from 'hono'
import { requireWrite, type AdminEnv } from '../auth/guard'
import { requireDb } from '../db/client'
import { jsonOk } from '../http/responses'
import { ApiError, handleApiError } from '../http/errors'
import * as purchaseService from '../purchase/service'
import * as repo from '../purchase/repository'
import * as demoRepo from '../demo/repository'
import { DEMO_STYLE_THEME, DEMO_THEMES, demoPhotoForProduct, isLockedTheme } from '../../shared/demo'
import { buildPreviewMenu, priceSelection } from '../../shared/builder'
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
    if (isLockedTheme(preview.category) && themeKey !== DEMO_STYLE_THEME) {
      throw new ApiError(422, 'theme_locked', 'The burger template is locked to Deep Green + Golden Yellow.')
    }
    // Save the choice on the preview so it stays after a reload and reaches checkout.
    await demoRepo.updatePreview(db, previewId, { theme: themeKey })
    await repo.recordEvent(db, previewId, 'theme_selected', themeKey, {}, c.req.header('cf-connecting-ip') ?? null, c.req.header('user-agent') ?? null)
    return jsonOk({ ok: true, themeKey })
  })
  routes.post('/demo/:previewId/demo-order', async (c) => {
    // Preview-only demonstration checkout. It validates selections and prices
    // them with the same engine as a live order, but never writes an order,
    // never contacts MegaPay and never takes payment.
    const db = requireDb(c.env)
    const previewId = c.req.param('previewId')
    const preview = await demoRepo.getPreview(db, previewId)
    if (!preview) throw new ApiError(404, 'not_found', 'Preview not found.')
    const body = await c.req.json().catch(() => null) as Record<string, unknown> | null
    if (!body) throw new ApiError(400, 'bad_request', 'Send a JSON object.')
    let content: any = {}
    try { content = typeof preview.content === 'string' ? JSON.parse(preview.content) : (preview.content ?? {}) } catch { content = {} }
    const products = Array.isArray(content.products) ? content.products : []
    const menu = buildPreviewMenu(preview.category, products, demoPhotoForProduct)
    const byId = new Map(menu.map((item) => [item.id, item]))
    const rawItems = Array.isArray(body.items) ? body.items : []
    if (!rawItems.length) throw new ApiError(422, 'validation_failed', 'Your preview cart is empty.')
    let subtotalMinor = 0
    const lines = []
    for (const raw of rawItems) {
      const product = byId.get(String((raw as any)?.menuItemId ?? ''))
      if (!product) throw new ApiError(422, 'validation_failed', 'One of the preview items does not exist.')
      const quantity = Number((raw as any)?.quantity ?? 1)
      if (!Number.isInteger(quantity) || quantity < 1 || quantity > 50) throw new ApiError(422, 'validation_failed', 'Quantity must be between 1 and 50.')
      const selected = Array.isArray((raw as any)?.selectedOptions) ? (raw as any).selectedOptions.map(String) : []
      const fields = (raw as any)?.fields && typeof (raw as any).fields === 'object' ? (raw as any).fields : {}
      const priced = priceSelection({ priceMinor: product.priceMinor, groups: product.groups }, selected, fields)
      if (!priced.ok) throw new ApiError(422, 'validation_failed', priced.error ?? `Invalid customisation for ${product.name}.`)
      const lineMinor = priced.unitMinor * quantity
      subtotalMinor += lineMinor
      lines.push({ productId: product.id, name: product.name, quantity, unitMinor: priced.unitMinor, lineMinor, customizations: priced.snapshot })
    }
    return jsonOk({
      demonstration: true,
      reference: 'DEMO-' + Math.random().toString(36).slice(2, 8).toUpperCase(),
      currency: 'KES',
      items: lines,
      subtotalMinor,
      totalMinor: subtotalMinor,
      message: 'This is a demonstration checkout. No order was placed and no payment was taken.',
    }, { status: 201 })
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
    // Purchase details contain personal data. Require the checkout reference
    // returned to the buyer and match it to the preview in the path.
    const checkoutRequestId = c.req.query('checkoutRequestId') ?? ''
    if (!purchase || purchase.previewId !== c.req.param('previewId') || !purchase.checkoutRequestId || purchase.checkoutRequestId !== checkoutRequestId) {
      throw new ApiError(404, 'not_found', 'Purchase not found.')
    }
    return jsonOk({
      purchase: {
        id: purchase.id,
        previewId: purchase.previewId,
        businessName: purchase.businessName,
        packageType: purchase.packageType,
        amountMinor: purchase.amountMinor,
        currency: purchase.currency,
        status: purchase.status,
        mpesaReceipt: purchase.mpesaReceipt,
        paidAt: purchase.paidAt,
      },
    })
  })
  routes.all('*', () => { throw new ApiError(404, 'not_found', 'Unknown endpoint.') })
  routes.onError((error) => handleApiError(error))
  return routes
}

export function createMpesaCallbackRoutes() {
  const routes = new Hono<{ Bindings: Env }>()
  routes.post('/mpesa/callback', async (c) => {
    const db = requireDb(c.env)
    // Daraja callbacks are not cryptographically signed. When a shared callback
    // secret is configured, require it before touching any payment record.
    const configured = (c.env.MPESA_CALLBACK_SECRET ?? '').trim()
    if (configured) {
      const provided = (c.req.header('x-mpesa-callback-secret') ?? c.req.query('token') ?? '').trim()
      const enc = new TextEncoder()
      const [a, b] = await Promise.all([
        crypto.subtle.digest('SHA-256', enc.encode(provided)),
        crypto.subtle.digest('SHA-256', enc.encode(configured)),
      ])
      const left = new Uint8Array(a)
      const right = new Uint8Array(b)
      let diff = 0
      for (let i = 0; i < left.length; i += 1) diff |= left[i] ^ right[i]
      if (diff !== 0) {
        await purchaseService.handleCallback(db, null)
        throw new ApiError(401, 'invalid_callback', 'Invalid payment callback credentials.')
      }
    }
    const body = await c.req.json().catch(() => null)
    await purchaseService.handleCallback(db, body)
    return jsonOk({ ok: true })
  })
  routes.onError((error) => handleApiError(error))
  return routes
}

