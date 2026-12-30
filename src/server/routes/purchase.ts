import { Hono } from 'hono'
import { requireWrite, type AdminEnv } from '../auth/guard'
import { requireDb } from '../db/client'
import { jsonOk } from '../http/responses'
import { ApiError, handleApiError } from '../http/errors'
import * as purchaseService from '../purchase/service'
import * as repo from '../purchase/repository'
import * as demoRepo from '../demo/repository'
import { DEMO_STYLE_THEME, DEMO_THEMES, demoMenuItems, isLockedTheme } from '../../shared/demo'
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
  // Demo food checkout: lets a preview visitor add items, remove items and
  // place a test order. Prices come from the preview menu on the server. No
  // money is taken and no customer order is stored.
  routes.post('/demo/:previewId/orders', async (c) => {
    const db = requireDb(c.env)
    const previewId = c.req.param('previewId')
    const preview = await demoRepo.getPreview(db, previewId)
    if (!preview) throw new ApiError(404, 'not_found', 'Preview not found.')
    const body = await c.req.json().catch(() => null) as Record<string, unknown> | null
    if (!body) throw new ApiError(400, 'bad_request', 'Send a JSON object.')

    let content: { products?: unknown } = {}
    try { content = JSON.parse(preview.content) } catch {}
    const menu = demoMenuItems(preview.category, content.products)
    const byId = new Map(menu.map((item) => [item.id, item]))

    const name = String(body.customerName ?? '').trim().slice(0, 120)
    const phoneDigits = String(body.customerPhone ?? '').replace(/\D/g, '')
    const phone = phoneDigits.startsWith('0') ? '254' + phoneDigits.slice(1) : phoneDigits.startsWith('254') ? phoneDigits : phoneDigits.length === 9 ? '254' + phoneDigits : phoneDigits
    if (!name) throw new ApiError(422, 'validation_failed', 'Please enter your name.')
    if (!/^254[17]\d{8}$/.test(phone)) throw new ApiError(422, 'validation_failed', 'Enter a valid Kenyan mobile number, for example 0712345678.')
    const fulfilment = body.fulfilment === 'collection' ? 'collection' : 'delivery'
    const address = fulfilment === 'delivery' ? String(body.deliveryAddress ?? '').trim().slice(0, 400) : ''
    if (fulfilment === 'delivery' && !address) throw new ApiError(422, 'validation_failed', 'Delivery address is required.')

    const rawItems = Array.isArray(body.items) ? body.items : []
    if (!rawItems.length) throw new ApiError(422, 'validation_failed', 'Your cart is empty. Add something from the menu.')
    if (rawItems.length > 50) throw new ApiError(422, 'validation_failed', 'Too many items in one order.')

    const items: { name: string; quantity: number; lineMinor: number }[] = []
    let subtotalMinor = 0
    for (const raw of rawItems) {
      const entry = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
      const item = byId.get(String(entry.menuItemId ?? ''))
      if (!item) throw new ApiError(422, 'validation_failed', 'One of the menu items is no longer on this demo menu.')
      const quantity = Number(entry.quantity)
      if (!Number.isInteger(quantity) || quantity < 1 || quantity > 50) throw new ApiError(422, 'validation_failed', 'Quantity must be between 1 and 50.')
      const lineMinor = item.priceMinor * quantity
      subtotalMinor += lineMinor
      items.push({ name: item.name, quantity, lineMinor })
    }

    // Demo delivery rules match the cart: KSh 100 delivery, free over KSh 1,500.
    const deliveryFeeMinor = fulfilment === 'delivery' && subtotalMinor < 150000 ? 10000 : 0
    const totalMinor = subtotalMinor + deliveryFeeMinor
    const orderNumber = `DEMO-${Date.now().toString(36).toUpperCase()}-${Math.random().toString(36).slice(2, 6).toUpperCase()}`
    await repo.recordEvent(db, previewId, 'demo_order_placed', preview.theme, { orderNumber, totalMinor, fulfilment }, c.req.header('cf-connecting-ip') ?? null, c.req.header('user-agent') ?? null).catch(() => undefined)

    return jsonOk({
      demo: true,
      order: {
        id: orderNumber,
        orderNumber,
        customerName: name,
        customerPhone: phone,
        fulfilment,
        deliveryAddress: address || null,
        subtotalMinor,
        deliveryFeeMinor,
        totalMinor,
        currency: 'KES',
        paymentStatus: 'simulated',
        items,
      },
    }, { status: 201 })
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
  routes.get('/business-contact', async (c) => {
    const db = c.env.DB
    if (!db) return c.json({ ok: true, data: { whatsapp: null } })
    const row = await db.prepare("SELECT value FROM system_settings WHERE key = 'business_whatsapp'").first<{ value: string }>()
    let whatsapp: string | null = null
    try { whatsapp = row ? JSON.parse(row.value) : null } catch { whatsapp = row?.value ?? null }
    return c.json({ ok: true, data: { whatsapp } })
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

