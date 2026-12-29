// Public ordering routes for a live restaurant website. Only published
// (live) websites accept orders. Every lookup uses the live site record, so a
// request for one restaurant can never read or change another tenant's data.
import { Hono } from 'hono'

import { requireDb } from '../db/client'
import type { Env } from '../env'
import { ApiError, handleApiError } from '../http/errors'
import { jsonOk } from '../http/responses'
import { clientAddress, consumeRateLimit } from '../auth/rate-limit'
import { findLiveSiteByRef } from '../customers/live'
import { ensureMenuSeeded, getOrderSettings, menuForPublic, createOrder, getOrder, initiateOrderPayment } from '../orders/service'
import type { CreateOrderInput } from '../orders/service'

export function createPublicSiteOrderRoutes() {
  const routes = new Hono<{ Bindings: Env }>()

  async function liveSite(db: D1Database, ref: string) {
    const site = await findLiveSiteByRef(db, ref)
    if (!site) throw new ApiError(404, 'not_found', 'Website not found or not live yet.')
    return site
  }

  routes.get('/:ref/menu', async (c) => {
    const db = requireDb(c.env)
    const site = await liveSite(db, c.req.param('ref'))
    await ensureMenuSeeded(db, site.websiteId)
    const [items, settings] = await Promise.all([menuForPublic(db, site.websiteId, site.category), getOrderSettings(db, site.websiteId)])
    let paymentConnected = false
    try {
      if (c.env.MEGAPAY_ENCRYPTION_KEY) {
        const { getConnection } = await import('../megapay/service')
        const conn = await getConnection(db, 'restaurant', site.websiteId)
        paymentConnected = Boolean(conn && conn.connectionStatus !== 'disconnected' && conn.encryptedApiKey)
      }
    } catch {
      paymentConnected = false
    }
    return jsonOk({
      websiteId: site.websiteId,
      businessName: site.businessName,
      currency: 'KES',
      items,
      settings,
      paymentConnected,
    })
  })

  routes.post('/:ref/orders', async (c) => {
    const db = requireDb(c.env)
    const site = await liveSite(db, c.req.param('ref'))
    const limit = await consumeRateLimit(db, `site-order:${clientAddress(c.req.raw)}:${site.websiteId}`, { limit: 30, windowSeconds: 60 })
    if (!limit.allowed) throw new ApiError(429, 'too_many_attempts', 'Too many order attempts. Wait a minute and try again.')
    const body = (await c.req.json().catch(() => null)) as Record<string, unknown> | null
    if (!body) throw new ApiError(400, 'bad_request', 'Send a JSON object.')
    await ensureMenuSeeded(db, site.websiteId)
    const input: CreateOrderInput = {
      customerName: String(body.customerName ?? ''),
      customerPhone: String(body.customerPhone ?? ''),
      customerEmail: body.customerEmail ? String(body.customerEmail) : null,
      fulfilment: body.fulfilment === 'collection' ? 'collection' : 'delivery',
      deliveryAddress: body.deliveryAddress ? String(body.deliveryAddress) : null,
      deliveryArea: body.deliveryArea ? String(body.deliveryArea) : null,
      notes: body.notes ? String(body.notes) : null,
      items: (Array.isArray(body.items) ? body.items : []).map((entry: any) => ({
        menuItemId: String(entry?.menuItemId ?? ''),
        quantity: Number(entry?.quantity ?? 0),
        variants: Array.isArray(entry?.variants) ? entry.variants.map(String) : [],
        extras: Array.isArray(entry?.extras) ? entry.extras.map(String) : [],
        selectedOptions: Array.isArray(entry?.selectedOptions) ? entry.selectedOptions.map(String) : [],
        fields: entry?.fields && typeof entry.fields === 'object' && !Array.isArray(entry.fields)
          ? Object.fromEntries(Object.entries(entry.fields).filter(([, v]) => typeof v === 'string').map(([k, v]) => [k, String(v)]))
          : {},
      })),
    }
    const result = await createOrder(db, site.websiteId, input)
    return jsonOk({
      order: {
        id: result.order.id,
        orderNumber: result.order.orderNumber,
        status: result.order.status,
        paymentStatus: result.order.paymentStatus,
        subtotalMinor: result.order.subtotalMinor,
        deliveryFeeMinor: result.order.deliveryFeeMinor,
        totalMinor: result.order.totalMinor,
        currency: result.order.currency,
        trackingToken: result.order.trackingToken,
      },
    }, { status: 201 })
  })

  routes.get('/:ref/orders/:orderId', async (c) => {
    const db = requireDb(c.env)
    const site = await liveSite(db, c.req.param('ref'))
    const token = c.req.query('token') ?? ''
    const result = await getOrder(db, site.websiteId, c.req.param('orderId'))
    if (!token || token !== result.order.trackingToken) throw new ApiError(404, 'not_found', 'Order not found.')
    const { trackingToken: _omit, ...order } = result.order
    return jsonOk({ order, items: result.items, events: result.events })
  })

  routes.post('/:ref/orders/:orderId/pay', async (c) => {
    const db = requireDb(c.env)
    const site = await liveSite(db, c.req.param('ref'))
    const limit = await consumeRateLimit(db, `site-order-pay:${clientAddress(c.req.raw)}:${site.websiteId}`, { limit: 10, windowSeconds: 60 })
    if (!limit.allowed) throw new ApiError(429, 'too_many_attempts', 'Too many payment requests. Wait a minute and try again.')
    const body = (await c.req.json().catch(() => null)) as Record<string, unknown> | null
    const token = typeof body?.token === 'string' ? body.token : ''
    if (!token) throw new ApiError(422, 'validation_failed', 'Order token is required.')
    const result = await initiateOrderPayment(c.env, db, site.websiteId, c.req.param('orderId'), token)
    return jsonOk(result)
  })

  routes.all('*', () => { throw new ApiError(404, 'not_found', 'Unknown site endpoint.') })
  routes.onError((error) => handleApiError(error))
  return routes
}
