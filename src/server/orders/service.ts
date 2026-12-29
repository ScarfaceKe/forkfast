// Per-tenant restaurant ordering. Every query is scoped to one customer
// website. Prices are always calculated on the server from stored menu items;
// the browser never supplies totals. Payment is started only by an explicit
// customer action and always uses that restaurant's own MegaPay connection.
import { first, all, newId, nowIso, run } from '../db/client'
import { ApiError } from '../http/errors'
import type { Env } from '../env'
import { initiateStkPush } from '../megapay/adapter'
import * as megapayService from '../megapay/service'
import * as customization from './customization'
import { priceSelection, type BuilderGroup, type HalfSelections, type SelectionSnapshot } from '../../shared/builder'

export interface MenuOption {
  name: string
  priceMinor: number
}

export interface MenuItemDto {
  id: string
  websiteId: string
  name: string
  description: string | null
  category: string | null
  priceMinor: number
  imageUrl: string | null
  variants: MenuOption[]
  extras: MenuOption[]
  available: boolean
  sortOrder: number
  builderType: string
  discountPercent: number
  /** Resolved customisation groups for this product (public menu only). */
  groups?: BuilderGroup[]
  builderSimple?: boolean
}

export interface OrderSettings {
  websiteId: string
  deliveryEnabled: boolean
  collectionEnabled: boolean
  deliveryFeeMinor: number
  freeDeliveryOverMinor: number | null
  minOrderMinor: number
  deliveryAreas: { name: string; feeMinor: number }[]
  operatingHours: { open?: string; close?: string; days?: number[] }
}

export const ORDER_STATUSES = [
  'pending_payment',
  'paid_awaiting_confirmation',
  'accepted',
  'preparing',
  'ready_for_collection',
  'ready_for_dispatch',
  'out_for_delivery',
  'completed',
  'rejected',
  'cancelled',
  'payment_failed',
] as const

export type OrderStatus = (typeof ORDER_STATUSES)[number]

/** Allowed merchant status moves. payment_failed and paid states are set by payment events. */
export const ORDER_TRANSITIONS: Record<OrderStatus, OrderStatus[]> = {
  pending_payment: ['cancelled'],
  payment_failed: ['cancelled'],
  paid_awaiting_confirmation: ['accepted', 'rejected', 'cancelled'],
  accepted: ['preparing', 'rejected', 'cancelled'],
  preparing: ['ready_for_collection', 'ready_for_dispatch', 'cancelled'],
  ready_for_collection: ['completed', 'cancelled'],
  ready_for_dispatch: ['out_for_delivery', 'cancelled'],
  out_for_delivery: ['completed'],
  completed: [],
  rejected: [],
  cancelled: [],
}

function parseJson<T>(raw: unknown, fallback: T): T {
  if (typeof raw !== 'string' || !raw) return fallback
  try {
    return JSON.parse(raw) as T
  } catch {
    return fallback
  }
}

function normaliseOptions(value: unknown): MenuOption[] {
  if (!Array.isArray(value)) return []
  const out: MenuOption[] = []
  for (const entry of value) {
    if (!entry || typeof entry !== 'object') continue
    const name = typeof (entry as any).name === 'string' ? (entry as any).name.trim().slice(0, 80) : ''
    const priceMinor = Number((entry as any).priceMinor ?? 0)
    if (!name) continue
    if (!Number.isFinite(priceMinor) || priceMinor < 0 || priceMinor > 10_000_000) {
      throw new ApiError(422, 'validation_failed', 'Option prices must be zero or more.')
    }
    out.push({ name, priceMinor: Math.round(priceMinor) })
  }
  return out.slice(0, 30)
}

function mapItem(row: any): MenuItemDto {
  return {
    id: row.id,
    websiteId: row.website_id,
    name: row.name,
    description: row.description ?? null,
    category: row.category ?? null,
    priceMinor: Number(row.price_minor ?? 0),
    imageUrl: row.image_url ?? null,
    variants: parseJson<MenuOption[]>(row.variants, []),
    extras: parseJson<MenuOption[]>(row.extras, []),
    available: row.available === 1,
    sortOrder: Number(row.sort_order ?? 0),
    builderType: row.builder_type ?? 'auto',
    discountPercent: Number(row.discount_percent ?? 0),
  }
}

function mapSettings(row: any, websiteId: string): OrderSettings {
  if (!row) {
    return {
      websiteId,
      deliveryEnabled: true,
      collectionEnabled: true,
      deliveryFeeMinor: 0,
      freeDeliveryOverMinor: null,
      minOrderMinor: 0,
      deliveryAreas: [],
      operatingHours: {},
    }
  }
  return {
    websiteId: row.website_id,
    deliveryEnabled: row.delivery_enabled === 1,
    collectionEnabled: row.collection_enabled === 1,
    deliveryFeeMinor: Number(row.delivery_fee_minor ?? 0),
    freeDeliveryOverMinor: row.free_delivery_over_minor == null ? null : Number(row.free_delivery_over_minor),
    minOrderMinor: Number(row.min_order_minor ?? 0),
    deliveryAreas: parseJson<any[]>(row.delivery_areas, []).map((a) => ({ name: String(a.name ?? ''), feeMinor: Number(a.feeMinor ?? 0) })),
    operatingHours: parseJson<any>(row.operating_hours, {}),
  }
}

export async function getOrderSettings(db: D1Database, websiteId: string): Promise<OrderSettings> {
  const row = await first<any>(db, 'SELECT * FROM restaurant_settings WHERE website_id = ?', websiteId)
  return mapSettings(row, websiteId)
}

export async function updateOrderSettings(db: D1Database, websiteId: string, body: Record<string, unknown>): Promise<OrderSettings> {
  const current = await getOrderSettings(db, websiteId)
  const next = { ...current }
  if (typeof body.deliveryEnabled === 'boolean') next.deliveryEnabled = body.deliveryEnabled
  if (typeof body.collectionEnabled === 'boolean') next.collectionEnabled = body.collectionEnabled
  for (const key of ['deliveryFeeMinor', 'minOrderMinor'] as const) {
    if (body[key] !== undefined) {
      const value = Number(body[key])
      if (!Number.isFinite(value) || value < 0) throw new ApiError(422, 'validation_failed', 'Fees and minimums must be zero or more.')
      next[key] = Math.round(value)
    }
  }
  if (body.freeDeliveryOverMinor !== undefined) {
    if (body.freeDeliveryOverMinor === null || body.freeDeliveryOverMinor === '') next.freeDeliveryOverMinor = null
    else {
      const value = Number(body.freeDeliveryOverMinor)
      if (!Number.isFinite(value) || value < 0) throw new ApiError(422, 'validation_failed', 'Free delivery threshold must be zero or more.')
      next.freeDeliveryOverMinor = Math.round(value)
    }
  }
  if (body.deliveryAreas !== undefined) {
    if (!Array.isArray(body.deliveryAreas)) throw new ApiError(422, 'validation_failed', 'Delivery areas must be a list.')
    next.deliveryAreas = body.deliveryAreas.map((entry: any) => {
      const name = typeof entry?.name === 'string' ? entry.name.trim().slice(0, 80) : ''
      const feeMinor = Number(entry?.feeMinor ?? 0)
      if (!name || !Number.isFinite(feeMinor) || feeMinor < 0) throw new ApiError(422, 'validation_failed', 'Each delivery area needs a name and a valid fee.')
      return { name, feeMinor: Math.round(feeMinor) }
    })
  }
  if (body.operatingHours !== undefined) {
    if (!body.operatingHours || typeof body.operatingHours !== 'object') throw new ApiError(422, 'validation_failed', 'Operating hours must be an object.')
    const hours = body.operatingHours as any
    const valid = ['open', 'close'].every((k) => hours[k] === undefined || /^([01]\d|2[0-3]):[0-5]\d$/.test(String(hours[k])))
    if (!valid) throw new ApiError(422, 'validation_failed', 'Use HH:MM times for operating hours.')
    next.operatingHours = {
      ...(hours.open ? { open: String(hours.open) } : {}),
      ...(hours.close ? { close: String(hours.close) } : {}),
      ...(Array.isArray(hours.days) ? { days: hours.days.filter((d: any) => Number.isInteger(d) && d >= 1 && d <= 7) } : {}),
    }
  }
  const now = nowIso()
  await run(
    db,
    `INSERT INTO restaurant_settings (website_id, delivery_enabled, collection_enabled, delivery_fee_minor, free_delivery_over_minor, min_order_minor, delivery_areas, operating_hours, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(website_id) DO UPDATE SET delivery_enabled = excluded.delivery_enabled, collection_enabled = excluded.collection_enabled,
       delivery_fee_minor = excluded.delivery_fee_minor, free_delivery_over_minor = excluded.free_delivery_over_minor, min_order_minor = excluded.min_order_minor,
       delivery_areas = excluded.delivery_areas, operating_hours = excluded.operating_hours, updated_at = excluded.updated_at`,
    websiteId,
    next.deliveryEnabled ? 1 : 0,
    next.collectionEnabled ? 1 : 0,
    next.deliveryFeeMinor,
    next.freeDeliveryOverMinor,
    next.minOrderMinor,
    JSON.stringify(next.deliveryAreas),
    JSON.stringify(next.operatingHours),
    now,
  )
  return getOrderSettings(db, websiteId)
}

export async function listMenuItems(db: D1Database, websiteId: string, publicOnly = false): Promise<MenuItemDto[]> {
  const rows = publicOnly
    ? await all<any>(db, 'SELECT * FROM restaurant_menu_items WHERE website_id = ? AND available = 1 ORDER BY sort_order ASC, created_at ASC', websiteId)
    : await all<any>(db, 'SELECT * FROM restaurant_menu_items WHERE website_id = ? ORDER BY sort_order ASC, created_at ASC', websiteId)
  return rows.map(mapItem)
}

function parsePriceToMinor(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return Math.round(value * 100)
  if (typeof value === 'string') {
    const digits = value.replace(/[^\d.]/g, '')
    const n = Number(digits)
    if (digits && Number.isFinite(n)) return Math.round(n * 100)
  }
  return null
}

/**
 * Seeds a tenant's menu from its onboarding data or approved preview once.
 * This connects the purchased preview to the live ordering menu without
 * needing a second copy of the product data.
 */
export async function ensureMenuSeeded(db: D1Database, websiteId: string): Promise<void> {
  const existing = await first<{ n: number }>(db, 'SELECT COUNT(*) AS n FROM restaurant_menu_items WHERE website_id = ?', websiteId)
  if ((existing?.n ?? 0) > 0) return
  const website = await first<any>(db, 'SELECT id, preview_id, business_name FROM customer_websites WHERE id = ?', websiteId)
  if (!website) return
  const onboarding = await first<any>(db, 'SELECT * FROM onboarding_submissions WHERE website_id = ?', websiteId)
  const preview = website.preview_id ? await first<any>(db, 'SELECT content FROM demo_previews WHERE id = ?', website.preview_id) : null
  const previewContent = preview ? parseJson<any>(preview.content, {}) : {}
  const previewProducts: any[] = Array.isArray(previewContent.products) ? previewContent.products : []

  const onboardingProducts = parseJson<any[]>(onboarding?.products_json, [])
  const prices = parseJson<Record<string, unknown>>(onboarding?.product_prices_json, {})
  const photos = parseJson<string[]>(onboarding?.product_photos_json, [])
  const source = onboardingProducts.length
    ? onboardingProducts.map((item, index) => {
        const name = typeof item === 'string' ? item : String(item?.name ?? item?.title ?? 'Menu item')
        const price = typeof item === 'string' ? prices[name] : (item?.price ?? prices[name])
        return { name, description: typeof item === 'string' ? '' : String(item?.description ?? ''), price, image: typeof item === 'string' ? photos[index] ?? null : item?.image ?? photos[index] ?? null }
      })
    : previewProducts.map((item) => ({ name: String(item?.name ?? 'Menu item'), description: String(item?.description ?? ''), price: item?.price, image: item?.image ?? null }))

  const now = nowIso()
  let order = 0
  for (const item of source) {
    const name = String(item.name ?? '').trim().slice(0, 120)
    if (!name) continue
    const priceMinor = parsePriceToMinor(item.price) ?? 0
    await run(
      db,
      `INSERT INTO restaurant_menu_items (id, website_id, name, description, category, price_minor, image_url, variants, extras, available, sort_order, created_at, updated_at)
       VALUES (?, ?, ?, ?, NULL, ?, ?, '[]', '[]', 1, ?, ?, ?)`,
      newId(), websiteId, name, item.description || null, priceMinor, typeof item.image === 'string' ? item.image : null, order, now, now,
    )
    order += 1
  }
}

/** Public menu: available items only, with resolved customisation groups. */
export async function menuForPublic(db: D1Database, websiteId: string, category?: string): Promise<MenuItemDto[]> {
  const items = await listMenuItems(db, websiteId, true)
  const cat = category ?? (await customization.websiteCategory(db, websiteId))
  const out: MenuItemDto[] = []
  for (const item of items) {
    const bundle = await customization.resolveProductBundle(db, websiteId, item, cat)
    out.push({ ...item, builderType: bundle.simple ? 'simple' : bundle.builderType, groups: bundle.groups, builderSimple: bundle.simple })
  }
  return out
}

export async function createMenuItem(db: D1Database, websiteId: string, body: Record<string, unknown>): Promise<MenuItemDto> {
  const name = typeof body.name === 'string' ? body.name.trim().slice(0, 120) : ''
  if (!name) throw new ApiError(422, 'validation_failed', 'Item name is required.')
  const priceMinor = Number(body.priceMinor ?? 0)
  if (!Number.isFinite(priceMinor) || priceMinor < 0) throw new ApiError(422, 'validation_failed', 'Price must be zero or more.')
  const id = newId()
  const now = nowIso()
  await run(
    db,
    `INSERT INTO restaurant_menu_items (id, website_id, name, description, category, price_minor, image_url, variants, extras, available, sort_order, builder_type, discount_percent, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    id, websiteId, name,
    typeof body.description === 'string' ? body.description.trim().slice(0, 1000) || null : null,
    typeof body.category === 'string' ? body.category.trim().slice(0, 80) || null : null,
    Math.round(priceMinor),
    typeof body.imageUrl === 'string' ? body.imageUrl.trim().slice(0, 1000) || null : null,
    JSON.stringify(normaliseOptions(body.variants)),
    JSON.stringify(normaliseOptions(body.extras)),
    body.available === false ? 0 : 1,
    Number.isFinite(Number(body.sortOrder)) ? Math.round(Number(body.sortOrder)) : 0,
    typeof body.builderType === 'string' ? body.builderType.slice(0, 20) : 'auto',
    Number.isFinite(Number(body.discountPercent)) ? Math.max(0, Math.min(90, Math.round(Number(body.discountPercent)))) : 0,
    now, now,
  )
  return mapItem(await first<any>(db, 'SELECT * FROM restaurant_menu_items WHERE id = ? AND website_id = ?', id, websiteId))
}

export async function updateMenuItem(db: D1Database, websiteId: string, itemId: string, body: Record<string, unknown>): Promise<MenuItemDto> {
  const existing = await first<any>(db, 'SELECT * FROM restaurant_menu_items WHERE id = ? AND website_id = ?', itemId, websiteId)
  if (!existing) throw new ApiError(404, 'not_found', 'Menu item not found.')
  const sets: string[] = []
  const params: unknown[] = []
  if (typeof body.name === 'string') {
    const name = body.name.trim().slice(0, 120)
    if (!name) throw new ApiError(422, 'validation_failed', 'Item name is required.')
    sets.push('name = ?'); params.push(name)
  }
  if (body.description !== undefined) { sets.push('description = ?'); params.push(typeof body.description === 'string' ? body.description.trim().slice(0, 1000) || null : null) }
  if (body.category !== undefined) { sets.push('category = ?'); params.push(typeof body.category === 'string' ? body.category.trim().slice(0, 80) || null : null) }
  if (body.priceMinor !== undefined) {
    const priceMinor = Number(body.priceMinor)
    if (!Number.isFinite(priceMinor) || priceMinor < 0) throw new ApiError(422, 'validation_failed', 'Price must be zero or more.')
    sets.push('price_minor = ?'); params.push(Math.round(priceMinor))
  }
  if (body.imageUrl !== undefined) { sets.push('image_url = ?'); params.push(typeof body.imageUrl === 'string' ? body.imageUrl.trim().slice(0, 1000) || null : null) }
  if (body.variants !== undefined) { sets.push('variants = ?'); params.push(JSON.stringify(normaliseOptions(body.variants))) }
  if (body.extras !== undefined) { sets.push('extras = ?'); params.push(JSON.stringify(normaliseOptions(body.extras))) }
  if (body.available !== undefined) { sets.push('available = ?'); params.push(body.available ? 1 : 0) }
  if (body.sortOrder !== undefined && Number.isFinite(Number(body.sortOrder))) { sets.push('sort_order = ?'); params.push(Math.round(Number(body.sortOrder))) }
  if (typeof body.builderType === 'string' && ['auto', 'simple', 'plate', 'burger', 'pizza', 'shawarma', 'chicken', 'fish', 'bbq', 'cake', 'drink', 'dessert', 'hotdog', 'fries', 'sandwich', 'meal', 'generic'].includes(body.builderType)) { sets.push('builder_type = ?'); params.push(body.builderType) }
  if (body.discountPercent !== undefined) {
    const pct = Number(body.discountPercent)
    if (!Number.isFinite(pct) || pct < 0 || pct > 90) throw new ApiError(422, 'validation_failed', 'Discount must be between 0 and 90 percent.')
    sets.push('discount_percent = ?'); params.push(Math.round(pct))
  }
  if (!sets.length) return mapItem(existing)
  sets.push('updated_at = ?'); params.push(nowIso(), itemId, websiteId)
  await run(db, `UPDATE restaurant_menu_items SET ${sets.join(', ')} WHERE id = ? AND website_id = ?`, ...params)
  return mapItem(await first<any>(db, 'SELECT * FROM restaurant_menu_items WHERE id = ? AND website_id = ?', itemId, websiteId))
}

export async function deleteMenuItem(db: D1Database, websiteId: string, itemId: string): Promise<void> {
  const changes = await run(db, 'DELETE FROM restaurant_menu_items WHERE id = ? AND website_id = ?', itemId, websiteId)
  if (!changes) throw new ApiError(404, 'not_found', 'Menu item not found.')
}

export interface OrderItemInput {
  menuItemId: string
  quantity: number
  variants?: string[]
  extras?: string[]
  selectedOptions?: string[]
  fields?: Record<string, string>
  halves?: HalfSelections
}

export interface CreateOrderInput {
  customerName: string
  customerPhone: string
  customerEmail?: string | null
  fulfilment: 'delivery' | 'collection'
  deliveryAddress?: string | null
  deliveryArea?: string | null
  notes?: string | null
  items: OrderItemInput[]
}

function hoursNowNairobi(now = new Date()): { minutes: number; day: number } {
  const utc = now.getUTCHours() * 60 + now.getUTCMinutes()
  const minutes = (utc + 180) % 1440
  const jsDay = now.getUTCDay() || 7
  const day = jsDay // 1=Mon..7=Sun (UTC day is close enough; evening shift can change day)
  return { minutes, day }
}

export async function createOrder(db: D1Database, websiteId: string, input: CreateOrderInput, currency = 'KES'): Promise<{ order: any; items: any[] }> {
  const settings = await getOrderSettings(db, websiteId)
  const name = (input.customerName ?? '').trim().slice(0, 120)
  const phoneDigits = String(input.customerPhone ?? '').replace(/\D/g, '')
  const phone = phoneDigits.startsWith('0') ? '254' + phoneDigits.slice(1) : phoneDigits.startsWith('254') ? phoneDigits : phoneDigits.length === 9 ? '254' + phoneDigits : phoneDigits
  if (!name) throw new ApiError(422, 'validation_failed', 'Customer name is required.')
  if (!/^254[17]\d{8}$/.test(phone)) throw new ApiError(422, 'validation_failed', 'Enter a valid Kenyan mobile number.')
  if (input.fulfilment !== 'delivery' && input.fulfilment !== 'collection') throw new ApiError(422, 'validation_failed', 'Choose delivery or collection.')
  if (input.fulfilment === 'delivery' && !settings.deliveryEnabled) throw new ApiError(409, 'delivery_unavailable', 'This restaurant does not offer delivery.')
  if (input.fulfilment === 'collection' && !settings.collectionEnabled) throw new ApiError(409, 'collection_unavailable', 'This restaurant does not offer collection.')

  const { minutes, day } = hoursNowNairobi()
  const oh = settings.operatingHours
  if (oh.open && oh.close && (!oh.days || oh.days.length === 0 || oh.days.includes(day))) {
    const [oH, oM] = oh.open.split(':').map(Number)
    const [cH, cM] = oh.close.split(':').map(Number)
    const open = oH * 60 + oM
    const close = cH * 60 + cM
    const inside = close >= open ? minutes >= open && minutes <= close : minutes >= open || minutes <= close
    if (!inside) throw new ApiError(409, 'closed', 'The restaurant is closed for online orders now.')
  }

  if (!Array.isArray(input.items) || input.items.length === 0) throw new ApiError(422, 'validation_failed', 'Your cart is empty.')
  if (input.items.length > 50) throw new ApiError(422, 'validation_failed', 'Too many items in one order.')

  const items = await listMenuItems(db, websiteId, false)
  const byId = new Map(items.map((item) => [item.id, item]))
  const category = await customization.websiteCategory(db, websiteId)
  const lines: { item: MenuItemDto; quantity: number; variants: MenuOption[]; extras: MenuOption[]; unitMinor: number; lineMinor: number; customizations: SelectionSnapshot[]; builderType: string }[] = []
  let subtotalMinor = 0
  for (const raw of input.items) {
    const item = byId.get(String(raw?.menuItemId ?? ''))
    if (!item) throw new ApiError(422, 'validation_failed', 'One of the menu items does not exist for this restaurant.')
    if (!item.available) throw new ApiError(409, 'item_unavailable', `${item.name} is not available now.`)
    const quantity = Number(raw.quantity)
    if (!Number.isInteger(quantity) || quantity < 1 || quantity > 50) throw new ApiError(422, 'validation_failed', 'Quantity must be between 1 and 50.')
    const wantedVariants = Array.isArray(raw.variants) ? raw.variants.map(String) : []
    const wantedExtras = Array.isArray(raw.extras) ? raw.extras.map(String) : []
    const variants = item.variants.filter((v) => wantedVariants.includes(v.name))
    if (variants.length !== new Set(wantedVariants).size) throw new ApiError(422, 'validation_failed', `Unknown option for ${item.name}.`)
    const extras = item.extras.filter((e) => wantedExtras.includes(e.name))
    if (extras.length !== new Set(wantedExtras).size) throw new ApiError(422, 'validation_failed', `Unknown extra for ${item.name}.`)
    // Authoritative builder validation and price: option ids come from the
    // browser, but their names and prices are resolved from stored records.
    const bundle = await customization.resolveProductBundle(db, websiteId, item, category)
    const selectedIds = Array.isArray(raw.selectedOptions) ? raw.selectedOptions.map(String) : []
    const fields = raw.fields && typeof raw.fields === 'object' ? raw.fields : {}
    const halves = raw.halves && typeof raw.halves === 'object' && !Array.isArray(raw.halves) ? raw.halves : {}
    const preDiscount = item.priceMinor + variants.reduce((s, v) => s + v.priceMinor, 0) + extras.reduce((s, e) => s + e.priceMinor, 0)
    let builderUnit = priceSelection({ priceMinor: preDiscount, groups: bundle.groups, discountPercent: item.discountPercent }, selectedIds, fields, halves)
    if (!builderUnit.ok) throw new ApiError(422, 'validation_failed', builderUnit.error ?? `Invalid customisation for ${item.name}.`)
    const unitMinor = builderUnit.unitMinor
    const lineMinor = unitMinor * quantity
    subtotalMinor += lineMinor
    lines.push({ item, quantity, variants, extras, unitMinor, lineMinor, customizations: builderUnit.snapshot, builderType: bundle.simple ? 'simple' : bundle.builderType })
  }

  if (settings.minOrderMinor > 0 && subtotalMinor < settings.minOrderMinor) {
    throw new ApiError(422, 'below_minimum', `The minimum order is KSh ${(settings.minOrderMinor / 100).toLocaleString('en-KE')}.`)
  }

  let deliveryFeeMinor = 0
  let deliveryAddress: string | null = null
  let deliveryArea: string | null = null
  if (input.fulfilment === 'delivery') {
    deliveryAddress = String(input.deliveryAddress ?? '').trim().slice(0, 400)
    if (!deliveryAddress) throw new ApiError(422, 'validation_failed', 'Delivery address is required.')
    const areaName = String(input.deliveryArea ?? '').trim()
    if (settings.deliveryAreas.length > 0) {
      const area = settings.deliveryAreas.find((a) => a.name.toLowerCase() === areaName.toLowerCase())
      if (!area) throw new ApiError(422, 'validation_failed', 'Choose a delivery area we serve.')
      deliveryArea = area.name
      deliveryFeeMinor = area.feeMinor
    } else {
      deliveryArea = areaName || null
      deliveryFeeMinor = settings.deliveryFeeMinor
    }
    if (settings.freeDeliveryOverMinor != null && subtotalMinor >= settings.freeDeliveryOverMinor) deliveryFeeMinor = 0
  }

  const totalMinor = subtotalMinor + deliveryFeeMinor
  const orderId = newId()
  const now = nowIso()
  const orderNumber = `ORD-${Date.now().toString(36).toUpperCase()}-${Math.random().toString(36).slice(2, 6).toUpperCase()}`
  const trackingToken = crypto.randomUUID().replace(/-/g, '')
  await run(
    db,
    `INSERT INTO restaurant_orders (id, order_number, website_id, customer_name, customer_phone, customer_email, fulfilment, delivery_address, delivery_area, notes,
      subtotal_minor, delivery_fee_minor, total_minor, currency, status, payment_status, tracking_token, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending_payment', 'pending', ?, ?, ?)`,
    orderId, orderNumber, websiteId, name, phone, input.customerEmail ? String(input.customerEmail).trim().slice(0, 200) : null,
    input.fulfilment, deliveryAddress, deliveryArea, input.notes ? String(input.notes).trim().slice(0, 500) : null,
    subtotalMinor, deliveryFeeMinor, totalMinor, currency, trackingToken, now, now,
  )
  for (const line of lines) {
    await run(
      db,
      `INSERT INTO restaurant_order_items (id, order_id, menu_item_id, name, unit_price_minor, quantity, variants, extras, line_total_minor, customizations, builder_type) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      newId(), orderId, line.item.id, line.item.name, line.unitMinor, line.quantity, JSON.stringify(line.variants.map((v) => v.name)), JSON.stringify(line.extras.map((e) => e.name)), line.lineMinor, JSON.stringify(line.customizations), line.builderType,
    )
  }
  await run(db, 'INSERT INTO restaurant_order_events (id, order_id, status, note, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?)',
    newId(), orderId, 'pending_payment', 'Order placed. Waiting for payment.', 'customer', now)
  return getOrder(db, websiteId, orderId)
}

export async function getOrder(db: D1Database, websiteId: string, orderId: string): Promise<{ order: any; items: any[]; events: any[] }> {
  const row = await first<any>(db, 'SELECT * FROM restaurant_orders WHERE id = ? AND website_id = ?', orderId, websiteId)
  if (!row) throw new ApiError(404, 'not_found', 'Order not found.')
  const items = await all<any>(db, 'SELECT * FROM restaurant_order_items WHERE order_id = ?', orderId)
  const events = await all<any>(db, 'SELECT status, note, created_at FROM restaurant_order_events WHERE order_id = ? ORDER BY created_at ASC', orderId)
  return {
    order: {
      id: row.id, orderNumber: row.order_number, websiteId: row.website_id, customerName: row.customer_name, customerPhone: row.customer_phone,
      customerEmail: row.customer_email, fulfilment: row.fulfilment, deliveryAddress: row.delivery_address, deliveryArea: row.delivery_area,
      notes: row.notes, subtotalMinor: row.subtotal_minor, deliveryFeeMinor: row.delivery_fee_minor, totalMinor: row.total_minor,
      currency: row.currency, status: row.status, paymentStatus: row.payment_status, paymentReference: row.payment_reference,
      transactionRequestId: row.transaction_request_id, trackingToken: row.tracking_token, createdAt: row.created_at, updatedAt: row.updated_at,
    },
    items: items.map((i) => ({
      id: i.id, menuItemId: i.menu_item_id, name: i.name, unitPriceMinor: i.unit_price_minor, quantity: i.quantity,
      variants: parseJson<string[]>(i.variants, []), extras: parseJson<string[]>(i.extras, []), lineTotalMinor: i.line_total_minor,
      customizations: parseJson<SelectionSnapshot[]>(i.customizations, []), builderType: i.builder_type ?? null,
    })),
    events: events.map((e) => ({ status: e.status, note: e.note, createdAt: e.created_at })),
  }
}

export async function listOrders(db: D1Database, websiteId: string, limit = 100): Promise<any[]> {
  const rows = await all<any>(db, 'SELECT * FROM restaurant_orders WHERE website_id = ? ORDER BY created_at DESC LIMIT ?', websiteId, Math.min(Math.max(limit, 1), 200))
  return rows.map((row) => ({
    id: row.id, orderNumber: row.order_number, customerName: row.customer_name, customerPhone: row.customer_phone,
    fulfilment: row.fulfilment, deliveryAddress: row.delivery_address, deliveryArea: row.delivery_area,
    subtotalMinor: row.subtotal_minor, deliveryFeeMinor: row.delivery_fee_minor, totalMinor: row.total_minor,
    currency: row.currency, status: row.status, paymentStatus: row.payment_status, createdAt: row.created_at, updatedAt: row.updated_at,
  }))
}

export async function updateOrderStatus(
  db: D1Database,
  websiteId: string,
  orderId: string,
  nextStatus: OrderStatus,
  actor: string,
  note?: string,
): Promise<any> {
  const row = await first<any>(db, 'SELECT * FROM restaurant_orders WHERE id = ? AND website_id = ?', orderId, websiteId)
  if (!row) throw new ApiError(404, 'not_found', 'Order not found.')
  const current = row.status as OrderStatus
  if (!ORDER_STATUSES.includes(nextStatus)) throw new ApiError(422, 'validation_failed', 'Unknown order status.')
  if (!ORDER_TRANSITIONS[current]?.includes(nextStatus)) {
    throw new ApiError(409, 'invalid_transition', `An order cannot move from ${current} to ${nextStatus}.`)
  }
  const now = nowIso()
  await run(db, 'UPDATE restaurant_orders SET status = ?, updated_at = ? WHERE id = ? AND website_id = ?', nextStatus, now, orderId, websiteId)
  await run(db, 'INSERT INTO restaurant_order_events (id, order_id, status, note, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?)',
    newId(), orderId, nextStatus, note ?? null, actor, now)
  return (await getOrder(db, websiteId, orderId)).order
}

export async function listCategories(db: D1Database, websiteId: string): Promise<string[]> {
  const rows = await all<any>(db, 'SELECT DISTINCT category FROM restaurant_menu_items WHERE website_id = ? AND category IS NOT NULL AND category <> \'\' ORDER BY category ASC', websiteId)
  return rows.map((row) => String(row.category))
}

export async function renameCategory(db: D1Database, websiteId: string, oldName: string, newName: string): Promise<void> {
  const oldCategory = oldName.trim().slice(0, 80)
  const newCategory = newName.trim().slice(0, 80)
  if (!oldCategory || !newCategory) throw new ApiError(422, 'validation_failed', 'Category names are required.')
  await run(db, 'UPDATE restaurant_menu_items SET category = ?, updated_at = ? WHERE website_id = ? AND category = ?', newCategory, nowIso(), websiteId, oldCategory)
}

export async function deleteCategory(db: D1Database, websiteId: string, category: string): Promise<void> {
  const name = category.trim().slice(0, 80)
  if (!name) throw new ApiError(422, 'validation_failed', 'Category name is required.')
  await run(db, 'UPDATE restaurant_menu_items SET category = NULL, updated_at = ? WHERE website_id = ? AND category = ?', nowIso(), websiteId, name)
}

export interface WebsiteAnalytics {
  totalOrders: number
  paidOrders: number
  pendingOrders: number
  revenueMinor: number
  averageOrderMinor: number
  statusCounts: { status: string; count: number }[]
  topItems: { name: string; quantity: number; revenueMinor: number }[]
}

function nairobiBoundaries(from?: string, to?: string): { startUtc: string | null; endUtcExclusive: string | null } {
  // Convert Africa/Nairobi (UTC+3) calendar dates to UTC ISO boundaries.
  const startUtc = from ? new Date(`${from}T00:00:00+03:00`).toISOString() : null
  let endUtcExclusive: string | null = null
  if (to) {
    // day after to
    const d = new Date(`${to}T00:00:00+03:00`)
    d.setUTCDate(d.getUTCDate() + 1)
    endUtcExclusive = d.toISOString()
  }
  return { startUtc, endUtcExclusive }
}

export async function getAnalytics(db: D1Database, websiteId: string, from?: string, to?: string): Promise<WebsiteAnalytics> {
  const { startUtc, endUtcExclusive } = nairobiBoundaries(from, to)
  const dateClause = startUtc || endUtcExclusive
    ? ` AND ${startUtc ? 'created_at >= ?' : '1=1'}${endUtcExclusive ? ' AND created_at < ?' : ''}`
    : ''
  const dateParams: any[] = []
  if (startUtc) dateParams.push(startUtc)
  if (endUtcExclusive) dateParams.push(endUtcExclusive)

  const summary = await first<any>(db, `SELECT
    COUNT(*) AS total_orders,
    COALESCE(SUM(CASE WHEN payment_status = 'paid' THEN 1 ELSE 0 END), 0) AS paid_orders,
    COALESCE(SUM(CASE WHEN payment_status = 'pending' THEN 1 ELSE 0 END), 0) AS pending_orders,
    COALESCE(SUM(CASE WHEN payment_status = 'paid' THEN total_minor ELSE 0 END), 0) AS revenue_minor,
    COALESCE(AVG(total_minor), 0) AS average_order_minor
    FROM restaurant_orders WHERE website_id = ?${dateClause}`, websiteId, ...dateParams)
  const statusRows = await all<any>(db, `SELECT status, COUNT(*) AS count FROM restaurant_orders WHERE website_id = ?${dateClause} GROUP BY status ORDER BY status`, websiteId, ...dateParams)
  const topRows = await all<any>(db, `SELECT i.name AS name, COALESCE(SUM(i.quantity), 0) AS quantity, COALESCE(SUM(i.line_total_minor), 0) AS revenue_minor
    FROM restaurant_order_items i JOIN restaurant_orders o ON o.id = i.order_id
    WHERE o.website_id = ? AND o.payment_status = 'paid'${dateClause.replace('created_at', 'o.created_at')}
    GROUP BY i.name ORDER BY revenue_minor DESC LIMIT 5`, websiteId, ...dateParams)
  return {
    totalOrders: Number(summary?.total_orders ?? 0),
    paidOrders: Number(summary?.paid_orders ?? 0),
    pendingOrders: Number(summary?.pending_orders ?? 0),
    revenueMinor: Number(summary?.revenue_minor ?? 0),
    averageOrderMinor: Math.round(Number(summary?.average_order_minor ?? 0)),
    statusCounts: statusRows.map((row) => ({ status: String(row.status), count: Number(row.count) })),
    topItems: topRows.map((row) => ({ name: String(row.name), quantity: Number(row.quantity), revenueMinor: Number(row.revenue_minor) })),
  }
}

/** Called only after a verified payment callback. Marks the order paid. */
export async function markOrderPaid(db: D1Database, orderId: string, reference: string | null): Promise<boolean> {
  const now = nowIso()
  const row = await first<any>(db, 'SELECT id, status, payment_status, website_id FROM restaurant_orders WHERE id = ?', orderId)
  if (!row || row.payment_status === 'paid') return false
  const nextStatus = row.status === 'pending_payment' || row.status === 'payment_failed' ? 'paid_awaiting_confirmation' : row.status
  await run(db, "UPDATE restaurant_orders SET payment_status = 'paid', status = ?, payment_reference = COALESCE(?, payment_reference), updated_at = ? WHERE id = ?", nextStatus, reference, now, orderId)
  await run(db, 'INSERT INTO restaurant_order_events (id, order_id, status, note, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?)',
    newId(), orderId, nextStatus, 'Payment confirmed.', 'system', now)
  return true
}

export async function markOrderPaymentFailed(db: D1Database, orderId: string): Promise<void> {
  const row = await first<any>(db, 'SELECT id, payment_status FROM restaurant_orders WHERE id = ?', orderId)
  if (!row || row.payment_status === 'paid') return
  const now = nowIso()
  await run(db, "UPDATE restaurant_orders SET payment_status = 'failed', status = 'payment_failed', updated_at = ? WHERE id = ?", now, orderId)
  await run(db, 'INSERT INTO restaurant_order_events (id, order_id, status, note, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?)',
    newId(), orderId, 'payment_failed', 'Payment was not completed.', 'system', now)
}

export async function initiateOrderPayment(
  env: Env,
  db: D1Database,
  websiteId: string,
  orderId: string,
  trackingToken: string,
): Promise<{ success: boolean; transactionRequestId: string | null; message: string }> {
  const row = await first<any>(db, 'SELECT * FROM restaurant_orders WHERE id = ? AND website_id = ?', orderId, websiteId)
  if (!row || row.tracking_token !== trackingToken) throw new ApiError(404, 'not_found', 'Order not found.')
  if (row.payment_status === 'paid') throw new ApiError(409, 'already_paid', 'This order is already paid.')
  if (row.status === 'cancelled' || row.status === 'rejected') throw new ApiError(409, 'order_closed', 'This order is closed.')

  // One active payment request per order: a repeat click returns the existing
  // request instead of creating a second STK push.
  if (row.transaction_request_id && row.status === 'pending_payment') {
    const existing = await first<any>(db, "SELECT * FROM megapay_transactions WHERE transaction_request_id = ? AND order_id = ? AND status = 'pending'", row.transaction_request_id, orderId)
    if (existing) return { success: true, transactionRequestId: existing.transaction_request_id, message: 'Payment request already sent. Check your phone.' }
  }

  let secret: string
  try {
    secret = megapayService.megapaySecret(env)
  } catch (error) {
    throw new ApiError(503, 'megapay_key_missing', error instanceof Error ? error.message : 'MegaPay encryption key is missing.')
  }
  const conn = await megapayService.getConnection(db, 'restaurant', websiteId)
  const creds = await megapayService.getCredentials(db, secret, 'restaurant', websiteId)
  if (!conn || !creds) throw new ApiError(409, 'not_connected', 'This restaurant has not connected a MegaPay account. M-Pesa checkout is unavailable.')

  const amount = row.total_minor / 100
  const result = await initiateStkPush(creds, amount, row.customer_phone, row.order_number)
  const now = nowIso()
  if (!result.success || !result.transactionRequestId) {
    await run(db, 'UPDATE restaurant_orders SET updated_at = ? WHERE id = ?', now, orderId)
    return { success: false, transactionRequestId: null, message: result.message }
  }
  const txId = newId()
  await run(
    db,
    `INSERT INTO megapay_transactions (id, connection_id, owner_type, owner_id, order_type, order_id, reference, transaction_request_id, amount_minor, currency, msisdn, status, created_at, updated_at)
     VALUES (?, ?, 'restaurant', ?, 'food_order', ?, ?, ?, ?, ?, ?, 'pending', ?, ?)`,
    txId, conn.id, websiteId, orderId, row.order_number, result.transactionRequestId, row.total_minor, row.currency || 'KES', row.customer_phone, now, now,
  )
  await run(db, 'UPDATE restaurant_orders SET transaction_request_id = ?, payment_reference = ?, updated_at = ? WHERE id = ?', result.transactionRequestId, row.order_number, now, orderId)
  await run(db, 'UPDATE merchant_payment_connections SET last_payment_at = ? WHERE id = ?', now, conn.id)
  return { success: true, transactionRequestId: result.transactionRequestId, message: result.message }
}
