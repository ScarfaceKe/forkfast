import { first, run, nowIso, newId } from '../db/client'

function safeJson(val: any, fallback: any): any {
  if (typeof val !== 'string') return fallback
  try { return JSON.parse(val) } catch { return fallback }
}

export interface PricingRow {
  id: string
  currency: string
  standardPriceMinor: number
  lifetimePriceMinor: number
  setupFeeMinor: number
  maintenanceMonthlyMinor: number
  depositMinor: number
  active: number
  paymentMethods: string
  version: number
  effectiveDate: string | null
  packageDescriptions: Record<string, string>
  inclusions: Record<string, string[]>
  exclusions: Record<string, string[]>
  hostingDisclosure: string | null
  domainDisclosure: string | null
  thirdPartyDisclosure: string | null
  updatedAt: string
  updatedBy: string | null
}

export async function getPricing(db: D1Database): Promise<PricingRow> {
  const row = await first<any>(db, 'SELECT * FROM website_pricing WHERE id = ?', 'default')
  if (row) {
    return {
      id: row.id,
      currency: row.currency,
      standardPriceMinor: row.standard_price_minor,
      lifetimePriceMinor: row.lifetime_price_minor ?? 3000000,
      setupFeeMinor: row.setup_fee_minor,
      maintenanceMonthlyMinor: row.maintenance_monthly_minor,
      depositMinor: row.deposit_minor,
      active: row.active,
      paymentMethods: row.payment_methods,
      version: row.version ?? 1,
      effectiveDate: row.effective_date ?? null,
      packageDescriptions: safeJson(row.package_descriptions, {}),
      inclusions: safeJson(row.inclusions, {}),
      exclusions: safeJson(row.exclusions, {}),
      hostingDisclosure: row.hosting_disclosure ?? null,
      domainDisclosure: row.domain_disclosure ?? null,
      thirdPartyDisclosure: row.third_party_disclosure ?? null,
      updatedAt: row.updated_at,
      updatedBy: row.updated_by,
    }
  }
  const now = nowIso()
  await run(db,       `INSERT OR IGNORE INTO website_pricing (id, currency, standard_price_minor, lifetime_price_minor, setup_fee_minor, maintenance_monthly_minor, deposit_minor, active, payment_methods, version, updated_at) VALUES ('default', 'KES', 500000, 3000000, 500000, 0, 0, 1, '["mpesa"]', 1, ?)`, now)
  const created = await first<any>(db, 'SELECT * FROM website_pricing WHERE id = ?', 'default')
  return {
    id: created.id,
    currency: created.currency,
          standardPriceMinor: created.standard_price_minor,
      lifetimePriceMinor: created.lifetime_price_minor ?? 3000000,
      setupFeeMinor: created.setup_fee_minor,
    maintenanceMonthlyMinor: created.maintenance_monthly_minor,
    depositMinor: created.deposit_minor,
    active: created.active,
    paymentMethods: created.payment_methods,
    version: created.version ?? 1,
    effectiveDate: created.effective_date ?? null,
    packageDescriptions: safeJson(created.package_descriptions, {}),
    inclusions: safeJson(created.inclusions, {}),
    exclusions: safeJson(created.exclusions, {}),
    hostingDisclosure: created.hosting_disclosure ?? null,
    domainDisclosure: created.domain_disclosure ?? null,
    thirdPartyDisclosure: created.third_party_disclosure ?? null,
    updatedAt: created.updated_at,
    updatedBy: created.updated_by,
  }
}

export async function updatePricing(db: D1Database, patch: Partial<{
  currency: string
  standardPriceMinor: number
  lifetimePriceMinor: number
  setupFeeMinor: number
  maintenanceMonthlyMinor: number
  depositMinor: number
  active: boolean
  paymentMethods: string[]
  version: number
  effectiveDate: string
  packageDescriptions: Record<string, string>
  inclusions: Record<string, string[]>
  exclusions: Record<string, string[]>
  hostingDisclosure: string
  domainDisclosure: string
  thirdPartyDisclosure: string
}>, adminId: string): Promise<PricingRow> {
  const oldPricing = await getPricing(db)
  const sets: string[] = []
  const params: unknown[] = []
  const map: Record<string, string> = {
    currency: 'currency',
    standardPriceMinor: 'standard_price_minor',
    lifetimePriceMinor: 'lifetime_price_minor',
    setupFeeMinor: 'setup_fee_minor',
    maintenanceMonthlyMinor: 'maintenance_monthly_minor',
    depositMinor: 'deposit_minor',
    version: 'version',
    effectiveDate: 'effective_date',
    hostingDisclosure: 'hosting_disclosure',
    domainDisclosure: 'domain_disclosure',
    thirdPartyDisclosure: 'third_party_disclosure',
  }
  for (const [key, col] of Object.entries(map)) {
    if (key in patch) {
      sets.push(`${col} = ?`)
      params.push((patch as any)[key])
    }
  }
  if (patch.active !== undefined) {
    sets.push('active = ?')
    params.push(patch.active ? 1 : 0)
  }
  if (patch.paymentMethods) {
    sets.push('payment_methods = ?')
    params.push(JSON.stringify(patch.paymentMethods))
  }
  if (patch.packageDescriptions) {
    sets.push('package_descriptions = ?')
    params.push(JSON.stringify(patch.packageDescriptions))
  }
  if (patch.inclusions) {
    sets.push('inclusions = ?')
    params.push(JSON.stringify(patch.inclusions))
  }
  if (patch.exclusions) {
    sets.push('exclusions = ?')
    params.push(JSON.stringify(patch.exclusions))
  }
  if (!sets.length) return getPricing(db)
  sets.push('updated_at = ?', 'updated_by = ?')
  params.push(nowIso(), adminId, 'default')
  await run(db, `UPDATE website_pricing SET ${sets.join(', ')} WHERE id = ?`, ...params)

  // Audit log
  for (const [key, val] of Object.entries(patch)) {
    const oldVal = (oldPricing as any)[key]
    if (oldVal !== val) {
      await run(db, `INSERT INTO pricing_audit (id, field_name, old_value, new_value, changed_by, changed_at) VALUES (?, ?, ?, ?, ?, ?)`,
        crypto.randomUUID(), key, JSON.stringify(oldVal), JSON.stringify(val), adminId, nowIso())
    }
  }

  return getPricing(db)
}

export interface PurchaseRow {
  id: string
  previewId: string
  leadId: string | null
  businessName: string
  packageName: string
  packageType: string
  currency: string
  amountMinor: number
  setupFeeMinor: number
  maintenanceMonthlyMinor: number
  themeKey: string
  customerName: string
  customerPhone: string
  customerEmail: string | null
  status: string
  paymentProvider: string
  checkoutRequestId: string | null
  merchantRequestId: string | null
  mpesaReceipt: string | null
  failureReason: string | null
  priceSnapshot: string | null
  subscriptionType: string
  priceVersion: number
  createdAt: string
  updatedAt: string
  paidAt: string | null
}

function mapPurchase(row: any): PurchaseRow {
  return {
    id: row.id,
    previewId: row.preview_id,
    leadId: row.lead_id,
    businessName: row.business_name,
    packageName: row.package_name,
    packageType: row.package_type ?? 'monthly',
    currency: row.currency,
    amountMinor: row.amount_minor,
    setupFeeMinor: row.setup_fee_minor,
    maintenanceMonthlyMinor: row.maintenance_monthly_minor,
    themeKey: row.theme_key,
    customerName: row.customer_name,
    customerPhone: row.customer_phone,
    customerEmail: row.customer_email,
    status: row.status,
    paymentProvider: row.payment_provider,
    checkoutRequestId: row.checkout_request_id,
    merchantRequestId: row.merchant_request_id,
    mpesaReceipt: row.mpesa_receipt,
    failureReason: row.failure_reason,
    priceSnapshot: row.price_snapshot ?? null,
    subscriptionType: row.subscription_type ?? 'monthly',
    priceVersion: row.price_version ?? 1,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    paidAt: row.paid_at,
  }
}

export async function createPurchase(db: D1Database, input: {
  previewId: string
  leadId: string | null
  businessName: string
  themeKey: string
  customerName: string
  customerPhone: string
  customerEmail?: string | null
  amountMinor: number
  setupFeeMinor: number
  maintenanceMonthlyMinor: number
  currency: string
  packageType?: string
  priceSnapshot?: string
  priceVersion?: number
}): Promise<PurchaseRow> {
  const id = newId()
  const now = nowIso()
  const packageType = input.packageType ?? 'monthly'
  const subscriptionType = packageType === 'lifetime' ? 'lifetime' : 'monthly'
  await run(db, `INSERT INTO website_purchases (id, preview_id, lead_id, business_name, package_name, package_type, currency, amount_minor, setup_fee_minor, maintenance_monthly_minor, theme_key, customer_name, customer_phone, customer_email, status, price_snapshot, subscription_type, price_version, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending_payment', ?, ?, ?, ?, ?)`,
    id, input.previewId, input.leadId, input.businessName, packageType, packageType, input.currency, input.amountMinor, input.setupFeeMinor, input.maintenanceMonthlyMinor, input.themeKey, input.customerName, input.customerPhone, input.customerEmail ?? null, input.priceSnapshot ?? null, subscriptionType, input.priceVersion ?? 1, now, now)
  const row = await first<any>(db, 'SELECT * FROM website_purchases WHERE id = ?', id)
  return mapPurchase(row)
}

export async function getPurchase(db: D1Database, id: string): Promise<PurchaseRow | null> {
  const row = await first<any>(db, 'SELECT * FROM website_purchases WHERE id = ?', id)
  return row ? mapPurchase(row) : null
}

export async function getPurchaseByCheckout(db: D1Database, checkoutRequestId: string): Promise<PurchaseRow | null> {
  const row = await first<any>(db, 'SELECT * FROM website_purchases WHERE checkout_request_id = ?', checkoutRequestId)
  return row ? mapPurchase(row) : null
}

export async function updatePurchase(db: D1Database, id: string, patch: Partial<{
  status: string
  checkoutRequestId: string | null
  merchantRequestId: string | null
  mpesaReceipt: string | null
  failureReason: string | null
  paidAt: string | null
}>): Promise<void> {
  const sets: string[] = []
  const params: unknown[] = []
  const map: Record<string, string> = {
    status: 'status',
    checkoutRequestId: 'checkout_request_id',
    merchantRequestId: 'merchant_request_id',
    mpesaReceipt: 'mpesa_receipt',
    failureReason: 'failure_reason',
    paidAt: 'paid_at',
  }
  for (const [key, col] of Object.entries(map)) {
    if (key in patch) {
      sets.push(`${col} = ?`)
      params.push((patch as any)[key])
    }
  }
  if (!sets.length) return
  sets.push('updated_at = ?')
  params.push(nowIso(), id)
  await run(db, `UPDATE website_purchases SET ${sets.join(', ')} WHERE id = ?`, ...params)
}

export async function listPurchases(db: D1Database, limit = 50): Promise<PurchaseRow[]> {
  const res = await db.prepare('SELECT * FROM website_purchases ORDER BY created_at DESC LIMIT ?').bind(limit).all<any>()
  return (res.results ?? []).map(mapPurchase)
}

export async function recordEvent(db: D1Database, previewId: string, eventType: string, themeKey?: string | null, metadata?: Record<string, unknown>, ip?: string | null, userAgent?: string | null): Promise<void> {
  const id = newId()
  const now = nowIso()
  await run(db, `INSERT INTO preview_events (id, preview_id, event_type, theme_key, metadata, ip, user_agent, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    id, previewId, eventType, themeKey ?? null, JSON.stringify(metadata ?? {}), ip ?? null, userAgent ?? null, now)
}

export async function listEvents(db: D1Database, previewId?: string, limit = 100): Promise<any[]> {
  const sql = previewId
    ? 'SELECT * FROM preview_events WHERE preview_id = ? ORDER BY created_at DESC LIMIT ?'
    : 'SELECT * FROM preview_events ORDER BY created_at DESC LIMIT ?'
  const stmt = previewId ? db.prepare(sql).bind(previewId, limit) : db.prepare(sql).bind(limit)
  const res = await stmt.all<any>()
  return res.results ?? []
}

export async function eventCounts(db: D1Database): Promise<Record<string, number>> {
  const res = await db.prepare('SELECT event_type, COUNT(*) AS c FROM preview_events GROUP BY event_type').all<{ event_type: string; c: number }>()
  const out: Record<string, number> = {}
  for (const r of res.results ?? []) out[r.event_type] = r.c
  return out
}

