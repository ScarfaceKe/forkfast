import { all, first, newId, nowIso, run } from '../db/client'

export interface CustomerRow {
  id: string
  leadId: string | null
  purchaseId: string | null
  previewId: string | null
  email: string | null
  phone: string | null
  name: string
  status: string
  createdAt: string
  updatedAt: string
}

function mapCustomer(row: any): CustomerRow {
  return {
    id: row.id,
    leadId: row.lead_id,
    purchaseId: row.purchase_id,
    previewId: row.preview_id,
    email: row.email,
    phone: row.phone,
    name: row.name,
    status: row.status,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

export async function findCustomerByPurchase(db: D1Database, purchaseId: string): Promise<CustomerRow | null> {
  const row = await first<any>(db, 'SELECT * FROM customers WHERE purchase_id = ?', purchaseId)
  return row ? mapCustomer(row) : null
}

export async function findCustomerByLead(db: D1Database, leadId: string): Promise<CustomerRow | null> {
  const row = await first<any>(db, 'SELECT * FROM customers WHERE lead_id = ? ORDER BY created_at DESC LIMIT 1', leadId)
  return row ? mapCustomer(row) : null
}

export async function createCustomer(db: D1Database, input: {
  leadId: string | null
  purchaseId: string | null
  previewId: string | null
  name: string
  email: string | null
  phone: string | null
}): Promise<CustomerRow> {
  // Prevent duplicate customer for the same purchase
  if (input.purchaseId) {
    const existing = await findCustomerByPurchase(db, input.purchaseId)
    if (existing) return existing
  }
  const id = newId()
  const now = nowIso()
  await run(db, `INSERT INTO customers (id, lead_id, purchase_id, preview_id, email, phone, name, status, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, 'active', ?, ?)`,
    id, input.leadId, input.purchaseId, input.previewId, input.email, input.phone, input.name, now, now)
  const row = await first<any>(db, 'SELECT * FROM customers WHERE id = ?', id)
  return mapCustomer(row)
}

export interface CustomerWebsiteRow {
  id: string
  customerId: string
  leadId: string | null
  purchaseId: string | null
  previewId: string | null
  projectRef: string
  businessName: string
  packageName: string
  packageType: string
  subscriptionStatus: string
  themeKey: string
  status: string
  baseUrl: string | null
  productionUrl: string | null
  subdomain: string | null
  customDomain: string | null
  domainStatus: string
  sslStatus: string
  currency: string
  timezone: string
  createdAt: string
  updatedAt: string
  launchedAt: string | null
}

function mapWebsite(row: any): CustomerWebsiteRow {
  return {
    id: row.id,
    customerId: row.customer_id,
    leadId: row.lead_id,
    purchaseId: row.purchase_id,
    previewId: row.preview_id,
    projectRef: row.project_ref,
    businessName: row.business_name,
    packageName: row.package_name,
    packageType: row.package_type ?? 'monthly',
    subscriptionStatus: row.subscription_status ?? 'active',
    themeKey: row.theme_key,
    status: row.status,
    baseUrl: row.base_url,
    productionUrl: row.production_url,
    subdomain: row.subdomain,
    customDomain: row.custom_domain,
    domainStatus: row.domain_status,
    sslStatus: row.ssl_status,
    currency: row.currency,
    timezone: row.timezone,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    launchedAt: row.launched_at,
  }
}

export async function findWebsiteByPurchase(db: D1Database, purchaseId: string): Promise<CustomerWebsiteRow | null> {
  const row = await first<any>(db, 'SELECT * FROM customer_websites WHERE purchase_id = ?', purchaseId)
  return row ? mapWebsite(row) : null
}

export async function findWebsiteByProjectRef(db: D1Database, projectRef: string): Promise<CustomerWebsiteRow | null> {
  const row = await first<any>(db, 'SELECT * FROM customer_websites WHERE project_ref = ?', projectRef)
  return row ? mapWebsite(row) : null
}

export async function createWebsite(db: D1Database, input: {
  customerId: string
  leadId: string | null
  purchaseId: string | null
  previewId: string | null
  businessName: string
  packageName: string
  packageType?: string
  themeKey: string
  currency?: string
  timezone?: string
}): Promise<CustomerWebsiteRow> {
  // Prevent duplicate website for the same purchase
  if (input.purchaseId) {
    const existing = await findWebsiteByPurchase(db, input.purchaseId)
    if (existing) return existing
  }
  const id = newId()
  const now = nowIso()
  const projectRef = `FF-${Date.now().toString(36).toUpperCase()}-${Math.random().toString(36).slice(2, 6).toUpperCase()}`
  const subdomain = projectRef.toLowerCase().replace(/[^a-z0-9]/g, '-')
  const packageType = input.packageType ?? 'monthly'
  const subscriptionStatus = packageType === 'lifetime' ? 'lifetime' : 'active'
  await run(db, `INSERT INTO customer_websites (id, customer_id, lead_id, purchase_id, preview_id, project_ref, business_name, package_name, package_type, subscription_status, theme_key, status, subdomain, currency, timezone, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'payment_pending', ?, ?, ?, ?, ?)`,
    id, input.customerId, input.leadId, input.purchaseId, input.previewId, projectRef, input.businessName, input.packageName, packageType, subscriptionStatus, input.themeKey, subdomain, input.currency ?? 'KES', input.timezone ?? 'Africa/Nairobi', now, now)
  const row = await first<any>(db, 'SELECT * FROM customer_websites WHERE id = ?', id)
  return mapWebsite(row)
}

export async function getWebsite(db: D1Database, id: string): Promise<CustomerWebsiteRow | null> {
  const row = await first<any>(db, 'SELECT * FROM customer_websites WHERE id = ?', id)
  return row ? mapWebsite(row) : null
}

export async function getWebsitesByCustomer(db: D1Database, customerId: string): Promise<CustomerWebsiteRow[]> {
  return (await all<any>(db, 'SELECT * FROM customer_websites WHERE customer_id = ? ORDER BY created_at DESC', customerId)).map(mapWebsite)
}

export async function updateWebsiteStatus(db: D1Database, id: string, status: string, reason?: string, changedBy?: string): Promise<void> {
  const now = nowIso()
  const website = await getWebsite(db, id)
  if (!website) return
  await run(db, 'UPDATE customer_websites SET status = ?, updated_at = ? WHERE id = ?', status, now, id)
  await run(db, `INSERT INTO website_status_history (id, website_id, from_status, to_status, reason, changed_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)`,
    newId(), id, website.status, status, reason ?? null, changedBy ?? null, now)
  if (status === 'live') {
    await run(db, 'UPDATE customer_websites SET launched_at = ? WHERE id = ? AND launched_at IS NULL', now, id)
  }
}

export async function updateWebsite(db: D1Database, id: string, patch: Partial<{
  businessName: string
  productionUrl: string
  baseUrl: string
  customDomain: string
  domainStatus: string
  sslStatus: string
  status: string
}>): Promise<void> {
  const sets: string[] = []
  const params: unknown[] = []
  const map: Record<string, string> = {
    businessName: 'business_name',
    productionUrl: 'production_url',
    baseUrl: 'base_url',
    customDomain: 'custom_domain',
    domainStatus: 'domain_status',
    sslStatus: 'ssl_status',
    status: 'status',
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
  await run(db, `UPDATE customer_websites SET ${sets.join(', ')} WHERE id = ?`, ...params)
}

export async function listWebsites(db: D1Database, options: { status?: string; customerId?: string; limit?: number } = {}): Promise<CustomerWebsiteRow[]> {
  const limit = Math.max(1, Math.min(options.limit ?? 100, 200))
  const where: string[] = []
  const params: unknown[] = []
  if (options.status) { where.push('status = ?'); params.push(options.status) }
  if (options.customerId) { where.push('customer_id = ?'); params.push(options.customerId) }
  const sql = `SELECT * FROM customer_websites${where.length ? ` WHERE ${where.join(' AND ')}` : ''} ORDER BY updated_at DESC LIMIT ?`
  return (await all<any>(db, sql, ...params, limit)).map(mapWebsite)
}

export async function getCustomer(db: D1Database, id: string): Promise<CustomerRow | null> {
  const row = await first<any>(db, 'SELECT * FROM customers WHERE id = ?', id)
  return row ? mapCustomer(row) : null
}

export async function getCustomerBySessionToken(db: D1Database, token: string): Promise<CustomerRow | null> {
  // Hash the token for lookup
  const encoder = new TextEncoder()
  const hash = await crypto.subtle.digest('SHA-256', encoder.encode(token))
  const hashHex = Array.from(new Uint8Array(hash)).map(b => b.toString(16).padStart(2, '0')).join('')
  const session = await first<any>(db, 'SELECT * FROM customer_sessions WHERE token_hash = ? AND expires_at > ?', hashHex, nowIso())
  if (!session) return null
  await run(db, 'UPDATE customer_sessions SET last_seen_at = ? WHERE id = ?', nowIso(), session.id)
  const customer = await getCustomer(db, session.customer_id)
  return customer
}

export async function createCustomerSession(db: D1Database, customerId: string, expiresInDays = 30): Promise<string> {
  const token = crypto.randomUUID() + '-' + crypto.randomUUID()
  const encoder = new TextEncoder()
  const hash = await crypto.subtle.digest('SHA-256', encoder.encode(token))
  const hashHex = Array.from(new Uint8Array(hash)).map(b => b.toString(16).padStart(2, '0')).join('')
  const id = newId()
  const now = nowIso()
  const expiresAt = new Date(Date.now() + expiresInDays * 24 * 60 * 60 * 1000).toISOString()
  await run(db, `INSERT INTO customer_sessions (id, customer_id, token_hash, expires_at, created_at) VALUES (?, ?, ?, ?, ?)`,
    id, customerId, hashHex, expiresAt, now)
  return token
}

// --- Onboarding ---

export interface OnboardingRow {
  id: string
  websiteId: string
  customerId: string
  businessName: string | null
  businessDescription: string | null
  productsJson: string
  productPricesJson: string
  productPhotosJson: string
  logoUrl: string | null
  phone: string | null
  whatsapp: string | null
  email: string | null
  location: string | null
  openingHours: string | null
  deliveryArrangements: string | null
  collectionArrangements: string | null
  paymentPreferences: string | null
  cakeOptionsJson: string
  customFieldsJson: string
  completionPercent: number
  status: string
  createdAt: string
  updatedAt: string
}

function mapOnboarding(row: any): OnboardingRow {
  return {
    id: row.id,
    websiteId: row.website_id,
    customerId: row.customer_id,
    businessName: row.business_name,
    businessDescription: row.business_description,
    productsJson: row.products_json,
    productPricesJson: row.product_prices_json,
    productPhotosJson: row.product_photos_json,
    logoUrl: row.logo_url,
    phone: row.phone,
    whatsapp: row.whatsapp,
    email: row.email,
    location: row.location,
    openingHours: row.opening_hours,
    deliveryArrangements: row.delivery_arrangements,
    collectionArrangements: row.collection_arrangements,
    paymentPreferences: row.payment_preferences,
    cakeOptionsJson: row.cake_options_json,
    customFieldsJson: row.custom_fields_json,
    completionPercent: row.completion_percent,
    status: row.status,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

export async function getOrCreateOnboarding(db: D1Database, websiteId: string, customerId: string): Promise<OnboardingRow> {
  const existing = await first<any>(db, 'SELECT * FROM onboarding_submissions WHERE website_id = ?', websiteId)
  if (existing) return mapOnboarding(existing)
  const id = newId()
  const now = nowIso()
  await run(db, `INSERT INTO onboarding_submissions (id, website_id, customer_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?)`,
    id, websiteId, customerId, now, now)
  const row = await first<any>(db, 'SELECT * FROM onboarding_submissions WHERE id = ?', id)
  return mapOnboarding(row)
}

export async function getOnboarding(db: D1Database, websiteId: string): Promise<OnboardingRow | null> {
  const row = await first<any>(db, 'SELECT * FROM onboarding_submissions WHERE website_id = ?', websiteId)
  return row ? mapOnboarding(row) : null
}

export async function updateOnboarding(db: D1Database, websiteId: string, patch: Partial<{
  businessName: string
  businessDescription: string
  productsJson: string
  productPricesJson: string
  productPhotosJson: string
  logoUrl: string
  phone: string
  whatsapp: string
  email: string
  location: string
  openingHours: string
  deliveryArrangements: string
  collectionArrangements: string
  paymentPreferences: string
  cakeOptionsJson: string
  customFieldsJson: string
  completionPercent: number
  status: string
}>): Promise<void> {
  const sets: string[] = []
  const params: unknown[] = []
  const map: Record<string, string> = {
    businessName: 'business_name',
    businessDescription: 'business_description',
    productsJson: 'products_json',
    productPricesJson: 'product_prices_json',
    productPhotosJson: 'product_photos_json',
    logoUrl: 'logo_url',
    phone: 'phone',
    whatsapp: 'whatsapp',
    email: 'email',
    location: 'location',
    openingHours: 'opening_hours',
    deliveryArrangements: 'delivery_arrangements',
    collectionArrangements: 'collection_arrangements',
    paymentPreferences: 'payment_preferences',
    cakeOptionsJson: 'cake_options_json',
    customFieldsJson: 'custom_fields_json',
    completionPercent: 'completion_percent',
    status: 'status',
  }
  for (const [key, col] of Object.entries(map)) {
    if (key in patch) {
      sets.push(`${col} = ?`)
      params.push((patch as any)[key])
    }
  }
  if (!sets.length) return
  sets.push('updated_at = ?')
  params.push(nowIso(), websiteId)
  await run(db, `UPDATE onboarding_submissions SET ${sets.join(', ')} WHERE website_id = ?`, ...params)
}

// --- Quality checks ---

export interface QualityCheckRow {
  id: string
  websiteId: string
  passed: number
  score: number
  checks: string
  issues: string
  createdAt: string
}

export async function recordQualityCheck(db: D1Database, input: {
  websiteId: string
  passed: boolean
  score: number
  checks: Record<string, unknown>
  issues: string[]
}): Promise<QualityCheckRow> {
  const id = newId()
  const now = nowIso()
  await run(db, `INSERT INTO website_quality_checks (id, website_id, passed, score, checks, issues, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)`,
    id, input.websiteId, input.passed ? 1 : 0, input.score, JSON.stringify(input.checks), JSON.stringify(input.issues), now)
  const row = await first<any>(db, 'SELECT * FROM website_quality_checks WHERE id = ?', id)
  return {
    id: row.id,
    websiteId: row.website_id,
    passed: row.passed,
    score: row.score,
    checks: row.checks,
    issues: row.issues,
    createdAt: row.created_at,
  }
}

export async function latestQualityCheck(db: D1Database, websiteId: string): Promise<QualityCheckRow | null> {
  const row = await first<any>(db, 'SELECT * FROM website_quality_checks WHERE website_id = ? ORDER BY created_at DESC LIMIT 1', websiteId)
  if (!row) return null
  return {
    id: row.id,
    websiteId: row.website_id,
    passed: row.passed,
    score: row.score,
    checks: row.checks,
    issues: row.issues,
    createdAt: row.created_at,
  }
}

// --- Approvals ---

export async function recordApproval(db: D1Database, input: {
  websiteId: string
  approvalType: 'customer' | 'admin'
  approved: boolean
  approvedBy: string | null
  notes?: string
}): Promise<void> {
  const id = newId()
  const now = nowIso()
  await run(db, `INSERT INTO website_approvals (id, website_id, approval_type, approved, approved_by, notes, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)`,
    id, input.websiteId, input.approvalType, input.approved ? 1 : 0, input.approvedBy, input.notes ?? null, now)
}

export async function getApprovals(db: D1Database, websiteId: string): Promise<any[]> {
  return all<any>(db, 'SELECT * FROM website_approvals WHERE website_id = ? ORDER BY created_at DESC', websiteId)
}

// --- Subscriptions ---

export interface SubscriptionRow {
  id: string
  customerId: string
  websiteId: string
  packageName: string
  billingCycle: string
  amountMinor: number
  currency: string
  status: string
  nextBillingDate: string | null
  lastPaymentAt: string | null
  createdAt: string
  updatedAt: string
  cancelledAt: string | null
}

export async function createSubscription(db: D1Database, input: {
  customerId: string
  websiteId: string
  packageName: string
  billingCycle: string
  amountMinor: number
  currency: string
}): Promise<SubscriptionRow> {
  const id = newId()
  const now = nowIso()
  await run(db, `INSERT INTO subscriptions (id, customer_id, website_id, package_name, billing_cycle, amount_minor, currency, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, 'active', ?, ?)`,
    id, input.customerId, input.websiteId, input.packageName, input.billingCycle, input.amountMinor, input.currency, now, now)
  const row = await first<any>(db, 'SELECT * FROM subscriptions WHERE id = ?', id)
  return {
    id: row.id,
    customerId: row.customer_id,
    websiteId: row.website_id,
    packageName: row.package_name,
    billingCycle: row.billing_cycle,
    amountMinor: row.amount_minor,
    currency: row.currency,
    status: row.status,
    nextBillingDate: row.next_billing_date,
    lastPaymentAt: row.last_payment_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    cancelledAt: row.cancelled_at,
  }
}

export async function getSubscriptionByWebsite(db: D1Database, websiteId: string): Promise<SubscriptionRow | null> {
  const row = await first<any>(db, 'SELECT * FROM subscriptions WHERE website_id = ? ORDER BY created_at DESC LIMIT 1', websiteId)
  if (!row) return null
  return {
    id: row.id,
    customerId: row.customer_id,
    websiteId: row.website_id,
    packageName: row.package_name,
    billingCycle: row.billing_cycle,
    amountMinor: row.amount_minor,
    currency: row.currency,
    status: row.status,
    nextBillingDate: row.next_billing_date,
    lastPaymentAt: row.last_payment_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    cancelledAt: row.cancelled_at,
  }
}

// --- Assistance requests ---

export async function createAssistanceRequest(db: D1Database, input: {
  customerId: string
  websiteId: string | null
  subject: string
  message: string
}): Promise<void> {
  const id = newId()
  const now = nowIso()
  await run(db, `INSERT INTO assistance_requests (id, customer_id, website_id, subject, message, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 'open', ?, ?)`,
    id, input.customerId, input.websiteId, input.subject, input.message, now, now)
}

export async function listAssistanceRequests(db: D1Database, customerId?: string): Promise<any[]> {
  if (customerId) {
    return all<any>(db, 'SELECT * FROM assistance_requests WHERE customer_id = ? ORDER BY created_at DESC', customerId)
  }
  return all<any>(db, 'SELECT * FROM assistance_requests ORDER BY created_at DESC LIMIT 100')
}

// --- Status history ---

export async function getStatusHistory(db: D1Database, websiteId: string): Promise<any[]> {
  return all<any>(db, 'SELECT * FROM website_status_history WHERE website_id = ? ORDER BY created_at DESC', websiteId)
}
