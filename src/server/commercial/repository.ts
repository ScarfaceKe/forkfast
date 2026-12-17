import { first, run, nowIso, newId } from '../db/client'

// Maintenance Plans
export interface MaintenancePlanRow {
  id: string
  name: string
  description: string | null
  priceMinor: number
  currency: string
  billingFrequency: string
  inclusions: string[]
  exclusions: string[]
  active: number
  displayOrder: number
  createdAt: string
  updatedAt: string
  updatedBy: string | null
}

function mapPlan(row: any): MaintenancePlanRow {
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    priceMinor: row.price_minor,
    currency: row.currency,
    billingFrequency: row.billing_frequency,
    inclusions: safeJson(row.inclusions, []),
    exclusions: safeJson(row.exclusions, []),
    active: row.active,
    displayOrder: row.display_order,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    updatedBy: row.updated_by,
  }
}

export async function listMaintenancePlans(db: D1Database, activeOnly = false): Promise<MaintenancePlanRow[]> {
  const sql = activeOnly
    ? 'SELECT * FROM maintenance_plans WHERE active = 1 ORDER BY display_order ASC, created_at ASC'
    : 'SELECT * FROM maintenance_plans ORDER BY display_order ASC, created_at ASC'
  const res = await db.prepare(sql).all<any>()
  return (res.results ?? []).map(mapPlan)
}

export async function getMaintenancePlan(db: D1Database, id: string): Promise<MaintenancePlanRow | null> {
  const row = await first<any>(db, 'SELECT * FROM maintenance_plans WHERE id = ?', id)
  return row ? mapPlan(row) : null
}

export async function createMaintenancePlan(db: D1Database, input: {
  name: string
  description?: string | null
  priceMinor: number
  currency?: string
  billingFrequency?: string
  inclusions?: string[]
  exclusions?: string[]
  active?: boolean
  displayOrder?: number
  updatedBy?: string | null
}): Promise<MaintenancePlanRow> {
  const id = newId()
  const now = nowIso()
  await run(db, `INSERT INTO maintenance_plans (id, name, description, price_minor, currency, billing_frequency, inclusions, exclusions, active, display_order, created_at, updated_at, updated_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    id, input.name, input.description ?? null, input.priceMinor, input.currency ?? 'KES', input.billingFrequency ?? 'monthly', JSON.stringify(input.inclusions ?? []), JSON.stringify(input.exclusions ?? []), input.active ? 1 : 0, input.displayOrder ?? 0, now, now, input.updatedBy ?? null)
  const row = await first<any>(db, 'SELECT * FROM maintenance_plans WHERE id = ?', id)
  return mapPlan(row)
}

export async function updateMaintenancePlan(db: D1Database, id: string, patch: Partial<{
  name: string
  description: string | null
  priceMinor: number
  currency: string
  billingFrequency: string
  inclusions: string[]
  exclusions: string[]
  active: boolean
  displayOrder: number
}>, updatedBy?: string | null): Promise<MaintenancePlanRow | null> {
  const sets: string[] = []
  const params: unknown[] = []
  const map: Record<string, string> = {
    name: 'name',
    description: 'description',
    priceMinor: 'price_minor',
    currency: 'currency',
    billingFrequency: 'billing_frequency',
    displayOrder: 'display_order',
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
  if (patch.inclusions) {
    sets.push('inclusions = ?')
    params.push(JSON.stringify(patch.inclusions))
  }
  if (patch.exclusions) {
    sets.push('exclusions = ?')
    params.push(JSON.stringify(patch.exclusions))
  }
  if (!sets.length) return getMaintenancePlan(db, id)
  sets.push('updated_at = ?', 'updated_by = ?')
  params.push(nowIso(), updatedBy ?? null, id)
  await run(db, `UPDATE maintenance_plans SET ${sets.join(', ')} WHERE id = ?`, ...params)
  return getMaintenancePlan(db, id)
}

export async function deleteMaintenancePlan(db: D1Database, id: string): Promise<void> {
  await run(db, 'DELETE FROM maintenance_plans WHERE id = ?', id)
}

// Maintenance Subscriptions
export interface MaintenanceSubscriptionRow {
  id: string
  customerId: string
  websiteId: string
  planId: string
  status: string
  acceptedAt: string | null
  startedAt: string | null
  cancelledAt: string | null
  priceMinor: number
  currency: string
  billingFrequency: string
  nextBillingDate: string | null
  lastPaymentAt: string | null
  createdAt: string
  updatedAt: string
}

function mapMaintSub(row: any): MaintenanceSubscriptionRow {
  return {
    id: row.id,
    customerId: row.customer_id,
    websiteId: row.website_id,
    planId: row.plan_id,
    status: row.status,
    acceptedAt: row.accepted_at,
    startedAt: row.started_at,
    cancelledAt: row.cancelled_at,
    priceMinor: row.price_minor,
    currency: row.currency,
    billingFrequency: row.billing_frequency,
    nextBillingDate: row.next_billing_date,
    lastPaymentAt: row.last_payment_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

export async function listMaintenanceSubscriptions(db: D1Database, customerId?: string): Promise<MaintenanceSubscriptionRow[]> {
  const sql = customerId
    ? 'SELECT * FROM maintenance_subscriptions WHERE customer_id = ? ORDER BY created_at DESC'
    : 'SELECT * FROM maintenance_subscriptions ORDER BY created_at DESC'
  const stmt = customerId ? db.prepare(sql).bind(customerId) : db.prepare(sql)
  const res = await stmt.all<any>()
  return (res.results ?? []).map(mapMaintSub)
}

export async function getMaintenanceSubscription(db: D1Database, id: string): Promise<MaintenanceSubscriptionRow | null> {
  const row = await first<any>(db, 'SELECT * FROM maintenance_subscriptions WHERE id = ?', id)
  return row ? mapMaintSub(row) : null
}

export async function createMaintenanceSubscription(db: D1Database, input: {
  customerId: string
  websiteId: string
  planId: string
  priceMinor: number
  currency?: string
  billingFrequency: string
}): Promise<MaintenanceSubscriptionRow> {
  const id = newId()
  const now = nowIso()
  await run(db, `INSERT INTO maintenance_subscriptions (id, customer_id, website_id, plan_id, status, price_minor, currency, billing_frequency, created_at, updated_at) VALUES (?, ?, ?, ?, 'pending', ?, ?, ?, ?, ?)`,
    id, input.customerId, input.websiteId, input.planId, input.priceMinor, input.currency ?? 'KES', input.billingFrequency, now, now)
  const row = await first<any>(db, 'SELECT * FROM maintenance_subscriptions WHERE id = ?', id)
  return mapMaintSub(row)
}

export async function acceptMaintenanceSubscription(db: D1Database, id: string): Promise<MaintenanceSubscriptionRow | null> {
  const now = nowIso()
  await run(db, `UPDATE maintenance_subscriptions SET status = 'active', accepted_at = ?, started_at = ?, updated_at = ? WHERE id = ?`, now, now, now, id)
  return getMaintenanceSubscription(db, id)
}

export async function cancelMaintenanceSubscription(db: D1Database, id: string): Promise<MaintenanceSubscriptionRow | null> {
  const now = nowIso()
  await run(db, `UPDATE maintenance_subscriptions SET status = 'cancelled', cancelled_at = ?, updated_at = ? WHERE id = ?`, now, now, id)
  return getMaintenanceSubscription(db, id)
}

// Service Quotations
export interface ServiceQuotationRow {
  id: string
  customerId: string
  websiteId: string | null
  title: string
  description: string
  scope: string | null
  priceMinor: number
  currency: string
  status: string
  acceptedAt: string | null
  paidAt: string | null
  completedAt: string | null
  createdBy: string | null
  createdAt: string
  updatedAt: string
}

function mapQuote(row: any): ServiceQuotationRow {
  return {
    id: row.id,
    customerId: row.customer_id,
    websiteId: row.website_id,
    title: row.title,
    description: row.description,
    scope: row.scope,
    priceMinor: row.price_minor,
    currency: row.currency,
    status: row.status,
    acceptedAt: row.accepted_at,
    paidAt: row.paid_at,
    completedAt: row.completed_at,
    createdBy: row.created_by,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

export async function listServiceQuotations(db: D1Database, customerId?: string): Promise<ServiceQuotationRow[]> {
  const sql = customerId
    ? 'SELECT * FROM service_quotations WHERE customer_id = ? ORDER BY created_at DESC'
    : 'SELECT * FROM service_quotations ORDER BY created_at DESC'
  const stmt = customerId ? db.prepare(sql).bind(customerId) : db.prepare(sql)
  const res = await stmt.all<any>()
  return (res.results ?? []).map(mapQuote)
}

export async function getServiceQuotation(db: D1Database, id: string): Promise<ServiceQuotationRow | null> {
  const row = await first<any>(db, 'SELECT * FROM service_quotations WHERE id = ?', id)
  return row ? mapQuote(row) : null
}

export async function createServiceQuotation(db: D1Database, input: {
  customerId: string
  websiteId?: string | null
  title: string
  description: string
  scope?: string | null
  priceMinor: number
  currency?: string
  createdBy?: string | null
}): Promise<ServiceQuotationRow> {
  const id = newId()
  const now = nowIso()
  await run(db, `INSERT INTO service_quotations (id, customer_id, website_id, title, description, scope, price_minor, currency, status, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'quoted', ?, ?, ?)`,
    id, input.customerId, input.websiteId ?? null, input.title, input.description, input.scope ?? null, input.priceMinor, input.currency ?? 'KES', input.createdBy ?? null, now, now)
  const row = await first<any>(db, 'SELECT * FROM service_quotations WHERE id = ?', id)
  return mapQuote(row)
}

export async function acceptServiceQuotation(db: D1Database, id: string): Promise<ServiceQuotationRow | null> {
  const now = nowIso()
  await run(db, `UPDATE service_quotations SET status = 'accepted', accepted_at = ?, updated_at = ? WHERE id = ? AND status = 'quoted'`, now, now, id)
  return getServiceQuotation(db, id)
}

export async function rejectServiceQuotation(db: D1Database, id: string): Promise<ServiceQuotationRow | null> {
  const now = nowIso()
  await run(db, `UPDATE service_quotations SET status = 'rejected', updated_at = ? WHERE id = ? AND status = 'quoted'`, now, id)
  return getServiceQuotation(db, id)
}

export async function markQuotationPaid(db: D1Database, id: string): Promise<ServiceQuotationRow | null> {
  const now = nowIso()
  await run(db, `UPDATE service_quotations SET status = 'paid', paid_at = ?, updated_at = ? WHERE id = ? AND status = 'accepted'`, now, now, id)
  return getServiceQuotation(db, id)
}

export async function markQuotationCompleted(db: D1Database, id: string): Promise<ServiceQuotationRow | null> {
  const now = nowIso()
  await run(db, `UPDATE service_quotations SET status = 'completed', completed_at = ?, updated_at = ? WHERE id = ? AND status = 'paid'`, now, now, id)
  return getServiceQuotation(db, id)
}

function safeJson(val: any, fallback: any): any {
  if (typeof val !== 'string') return fallback
  try { return JSON.parse(val) } catch { return fallback }
}
