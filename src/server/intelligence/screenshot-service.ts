// Screenshot intelligence workflow. Reuses existing lead, attachment/R2,
// website-audit, demo-preview and WhatsApp tables and services. Every distinct
// phone number becomes its own lead; related branches share a parent brand but
// keep separate permissions, conversations, previews and sales records.
import { nameKey, normaliseEmail, normalisePhone, normaliseWebUrl } from '../../shared/leads'
import {
  emptyExtraction,
  type IndependentLeadSummary,
  type LeadIntelligenceResponse,
  type SalesIntelligenceDto,
  type ScreenshotDto,
  type ScreenshotExtractionData,
  type ScreenshotFieldSource,
  type ScreenshotSource,
  type ScreenshotStatus,
  type ScreenshotVisionEvidence,
  type ScreenshotVisionLocation,
  type ScreenshotVisionProduct,
  type ScreenshotVisionUnclear,
  type WebsiteAuditDto,
  type WebsiteClassification,
} from '../../shared/screenshot-intelligence'
import { SCREENSHOT_SOURCES } from '../../shared/screenshot-intelligence'
import { DEMO_HERO_PHOTOS, demoPhotoForProduct, type DemoCategoryKey, type DemoContent, type DemoProduct } from '../../shared/demo'
import { recordAudit } from '../audit/log'
import { first, newId, nowIso, run } from '../db/client'
import type { Env } from '../env'
import { ApiError } from '../http/errors'
import { enqueueJob } from '../jobs/queue'
import { attachmentRow, deleteAttachment, storeAttachment } from '../leads/attachments'
import { parseLeadInput } from '../leads/input'
import { createLead, getLead } from '../leads/repository'
import * as demoRepo from '../demo/repository'
import { generatePreview, regeneratePreview } from '../demo/service'
import { recordOutcome } from './repository'
import { readIntelligenceSettings } from './settings'
import { extractScreenshotWithVision, ScreenshotVisionUnavailableError } from './screenshot-extraction'
import { aiCapacitySummary, isAiProvidersUnavailable, runAiTask } from '../ai'
import { auditWebsite, countyForTown, latestWebsiteAudit, saveWebsiteAudit } from './website-audit'
import { buildSalesPlan } from './sales-personalisation'
import { mapLeadCategoryToDemo } from './investigate'
import { FOOD_PRODUCTS, normaliseLocationValue } from './foods'
import * as whatsappRepo from '../whatsapp/repository'
import {
  approveMessage as approveWhatsAppMessage,
  createDraft as createWhatsAppDraft,
  queueMessageSend as queueWhatsAppSend,
  scheduleFollowupSequence as scheduleWhatsAppFollowups,
  whatsappPermission,
} from '../whatsapp/service'

interface ScreenshotRow {
  id: string
  lead_id: string
  attachment_id: string
  source: ScreenshotSource
  source_url: string | null
  original_filename: string
  content_type: string
  size_bytes: number
  status: ScreenshotStatus
  extraction_json: string
  verification_json: string
  unclear_json: string
  evidence_json: string
  field_sources_json: string
  error: string | null
  uploaded_by: string
  created_at: string
  updated_at: string
  processed_at: string | null
}

interface LeadIntelRow {
  id: string
  business_name: string
  name_key: string
  category: string | null
  description: string
  website_status: string
  website_url: string | null
  website_domain: string | null
  location: string
  town: string | null
  county: string | null
  shopping_mall: string | null
  branch: string | null
  status: string
  outreach_ready: number
  priority: number
  archived_at: string | null
  primary_phone: string | null
  parent_brand_id: string | null
  origin_screenshot_id: string | null
  location_confirmed: number
  is_staging: number
}

const SOURCE_VALUES = new Set(SCREENSHOT_SOURCES.map((entry) => entry.value))
const isSource = (value: string): value is ScreenshotSource => SOURCE_VALUES.has(value as ScreenshotSource)

const parse = <T>(value: unknown, fallback: T): T => {
  try {
    return JSON.parse(String(value ?? '')) as T
  } catch {
    return fallback
  }
}

function screenshotDto(db: D1Database, row: ScreenshotRow, linkedLeadIds?: string[]): ScreenshotDto {
  void db
  const extraction = parse<Partial<ScreenshotExtractionData>>(row.extraction_json, {})
  const hasExtraction = Boolean(row.extraction_json && row.extraction_json !== '{}' && Object.keys(extraction).length)
  return {
    id: row.id,
    leadId: row.lead_id,
    attachmentId: row.attachment_id,
    source: row.source,
    sourceUrl: row.source_url,
    originalFilename: row.original_filename,
    contentType: row.content_type,
    sizeBytes: row.size_bytes,
    status: row.status,
    extraction: hasExtraction ? { ...emptyExtraction(), ...extraction } : null,
    verification: parse<Record<string, unknown>>(row.verification_json, {}),
    unclear: parse<ScreenshotVisionUnclear[]>(row.unclear_json, []),
    evidence: parse<ScreenshotVisionEvidence[]>(row.evidence_json, []),
    fieldSources: parse<ScreenshotFieldSource[]>(row.field_sources_json, []),
    error: row.error,
    processedAt: row.processed_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    linkedLeadIds: linkedLeadIds ?? [],
    contentUrl: `/api/admin/leads/${row.lead_id}/screenshots/${row.id}/content`,
  }
}

async function linkedLeadIdsForScreenshot(db: D1Database, screenshotId: string): Promise<string[]> {
  const rows = await db
    .prepare('SELECT lead_id FROM lead_screenshot_contacts WHERE screenshot_id = ? ORDER BY created_at ASC')
    .bind(screenshotId)
    .all<{ lead_id: string }>()
  return (rows.results ?? []).map((row) => row.lead_id)
}

export async function getScreenshotRow(db: D1Database, screenshotId: string): Promise<ScreenshotRow | null> {
  return first<ScreenshotRow>(db, 'SELECT * FROM lead_screenshots WHERE id = ?', screenshotId)
}

export async function listScreenshotsForLead(db: D1Database, leadId: string): Promise<ScreenshotDto[]> {
  const rows = await db
    .prepare(
      `SELECT DISTINCT s.* FROM lead_screenshots s
         LEFT JOIN lead_screenshot_contacts c ON c.screenshot_id = s.id
        WHERE s.lead_id = ? OR c.lead_id = ?
        ORDER BY s.created_at ASC, s.rowid ASC`,
    )
    .bind(leadId, leadId)
    .all<ScreenshotRow>()
  const out: ScreenshotDto[] = []
  for (const row of rows.results ?? []) {
    out.push(screenshotDto(db, row, await linkedLeadIdsForScreenshot(db, row.id)))
  }
  return out
}

export async function canAccessScreenshot(db: D1Database, leadId: string, screenshotId: string): Promise<ScreenshotRow | null> {
  const row = await getScreenshotRow(db, screenshotId)
  if (!row) return null
  if (row.lead_id === leadId) return row
  const link = await first<{ screenshot_id: string }>(
    db,
    'SELECT screenshot_id FROM lead_screenshot_contacts WHERE screenshot_id = ? AND lead_id = ? LIMIT 1',
    screenshotId,
    leadId,
  )
  return link ? row : null
}

async function enqueueScreenshotProcessing(
  db: D1Database,
  screenshotId: string,
  adminId: string | null,
  options: { retry?: boolean } = {},
): Promise<void> {
  await run(
    db,
    "UPDATE lead_screenshots SET status = 'queued', error = NULL, updated_at = ? WHERE id = ? AND status IN ('uploaded', 'retry_required', 'failed')",
    nowIso(),
    screenshotId,
  )
  await enqueueJob(db, {
    type: 'lead.screenshot.process',
    payload: { screenshotId },
    idempotencyKey: options.retry ? `screenshot.process:${screenshotId}:reprocess:${Date.now()}` : `screenshot.process:${screenshotId}`,
    maxAttempts: 3,
    priority: 20,
    createdBy: adminId,
  })
}

async function storeScreenshot(
  env: Env,
  db: D1Database,
  leadId: string,
  adminId: string,
  file: File,
  source: ScreenshotSource,
  sourceUrl: string | null,
  description: string | null,
): Promise<ScreenshotRow> {
  const category = source === 'website' || source === 'google_maps' ? 'website_screenshot' : 'social_screenshot'
  const stored = await storeAttachment(env, leadId, adminId, file, category, description)
  if (!stored.previewable) {
    await deleteAttachment(env, stored.id)
    throw new ApiError(415, 'unsupported_file', 'Screenshot uploads accept JPG, PNG and WebP images only.')
  }
  const id = newId()
  const now = nowIso()
  await run(
    db,
    `INSERT INTO lead_screenshots (id, lead_id, attachment_id, source, source_url, original_filename, content_type, size_bytes, status, uploaded_by, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'uploaded', ?, ?, ?)`,
    id,
    leadId,
    stored.id,
    source,
    sourceUrl,
    stored.originalFilename,
    stored.contentType,
    stored.sizeBytes,
    adminId,
    now,
    now,
  )
  const row = await getScreenshotRow(db, id)
  if (!row) throw new Error('Screenshot insert did not produce a row.')
  return row
}

export interface ScreenshotUploadResult {
  screenshots: ScreenshotDto[]
  errors: { filename: string; message: string; key?: string }[]
  acceptedKeys: string[]
}

export async function registerScreenshotsForLead(
  env: Env,
  db: D1Database,
  leadId: string,
  adminId: string,
  files: File[],
  sourceRaw: string,
  sourceUrlRaw: string | null,
  description: string | null,
  clientKeys: string[] = [],
): Promise<ScreenshotUploadResult> {
  const source = isSource(sourceRaw) ? sourceRaw : 'other'
  const sourceUrl = normaliseWebUrl(sourceUrlRaw)?.url ?? null
  const lead = await getLead(db, leadId)
  if (!lead) throw new ApiError(404, 'not_found', 'That lead does not exist.')
  if (!files.length) throw new ApiError(400, 'bad_request', 'Choose at least one screenshot.')
  const rows: ScreenshotRow[] = []
  const screenshots: ScreenshotDto[] = []
  const acceptedKeys: string[] = []
  const errors: ScreenshotUploadResult['errors'] = []
  let firstError: unknown = null
  for (let index = 0; index < files.length; index += 1) {
    const file = files[index]!
    const key = (clientKeys[index] ?? '').trim().slice(0, 120)
    try {
      const row = await storeScreenshot(env, db, leadId, adminId, file, source, sourceUrl, description)
      rows.push(row)
      screenshots.push(screenshotDto(db, row, row.lead_id === leadId ? [leadId] : []))
      acceptedKeys.push(key)
    } catch (error) {
      if (!firstError) firstError = error
      errors.push({ filename: file.name || 'screenshot', message: error instanceof Error ? error.message : 'Upload failed.', key })
    }
  }
  if (!rows.length) {
    if (firstError instanceof ApiError) throw firstError
    throw new ApiError(400, 'upload_failed', errors[0]?.message ?? 'No screenshot could be stored.', { errors })
  }
  for (const row of rows) await enqueueScreenshotProcessing(db, row.id, adminId)
  await recordAudit(db, {
    action: 'intelligence.screenshots_uploaded',
    actor: { id: adminId, email: null },
    entityType: 'lead',
    entityId: leadId,
    metadata: { count: rows.length, failed: errors.length, source, sourceUrl },
  })
  return { screenshots, errors, acceptedKeys }
}

export async function reprocessScreenshot(env: Env, db: D1Database, screenshotId: string, adminId: string): Promise<void> {
  void env
  const row = await getScreenshotRow(db, screenshotId)
  if (!row) throw new ApiError(404, 'not_found', 'That screenshot does not exist.')
  await run(
    db,
    "UPDATE lead_screenshots SET status = 'queued', error = NULL, updated_at = ? WHERE id = ?",
    nowIso(),
    screenshotId,
  )
  await enqueueScreenshotProcessing(db, screenshotId, adminId, { retry: true })
}

export interface ScreenshotIntakeManualFields {
  businessName?: string
  category?: string
  description?: string
  location?: string
  town?: string
  county?: string
  shoppingMall?: string
  branch?: string
  websiteUrl?: string
}

export async function submitScreenshotIntake(
  env: Env,
  db: D1Database,
  adminId: string,
  files: File[],
  sourceRaw: string,
  sourceUrlRaw: string | null,
  manual: ScreenshotIntakeManualFields = {},
  clientKeys: string[] = [],
): Promise<{ leadId: string; screenshots: ScreenshotDto[]; errors: { filename: string; message: string; key?: string }[]; acceptedKeys: string[] }> {
  if (!files.length) throw new ApiError(400, 'bad_request', 'Choose at least one screenshot.')
  if (files.length > 10) throw new ApiError(422, 'too_many_files', 'Upload at most 10 screenshots at a time. Add more to the same lead afterwards.')
  const source = isSource(sourceRaw) ? sourceRaw : 'other'
  const sourceUrl = normaliseWebUrl(sourceUrlRaw)?.url ?? null
  const now = nowIso()
  const leadId = newId()
  await db.batch([
    db
      .prepare(
        `INSERT INTO leads (id, business_name, name_key, description, status, qualification, outreach_ready, sources, verification, created_by, created_at, updated_at)
         VALUES (?, '', '', '', 'new', 'incomplete', 0, '[]', 'unverified', ?, ?, ?)`,
      )
      .bind(leadId, adminId, now, now),
    db
      .prepare("INSERT OR IGNORE INTO lead_permissions (lead_id, status, channels, created_at, updated_at) VALUES (?, 'not_obtained', '[]', ?, ?)")
      .bind(leadId, now, now),
    db.prepare('UPDATE leads SET is_staging = 1, autonomous = 0 WHERE id = ?').bind(leadId),
  ])

  const screenshots: ScreenshotDto[] = []
  // Optional information typed by the administrator. The vision extraction
  // still fills what it can; these values are treated as administrator data.
  const manualName = (manual.businessName ?? '').trim().slice(0, 200)
  const manualWeb = manual.websiteUrl ? normaliseWebUrl(manual.websiteUrl) : null
  let manualCategory: string | null = null
  const rawCategory = (manual.category ?? '').trim()
  if (rawCategory) {
    const found = await first<{ slug: string }>(
      db,
      "SELECT slug FROM lead_categories WHERE kind = 'category' AND active = 1 AND (slug = ? OR lower(label) = ?) LIMIT 1",
      rawCategory,
      rawCategory.toLowerCase(),
    )
    if (found) manualCategory = found.slug
  }
  const manualLocation = (manual.location ?? '').trim().slice(0, 300)
  const manualTown = (manual.town ?? '').trim().slice(0, 120)
  const manualCounty = (manual.county ?? '').trim().slice(0, 120)
  const manualMall = (manual.shoppingMall ?? '').trim().slice(0, 160)
  const manualBranch = (manual.branch ?? '').trim().slice(0, 160)
  const manualDescription = (manual.description ?? '').trim().slice(0, 4000)
  const hasManualLocation = Boolean(manualLocation || manualTown || manualCounty || manualBranch || manualMall)
  if (manualName || manualWeb || manualCategory || manualDescription || hasManualLocation) {
    await run(
      db,
      `UPDATE leads SET
         business_name = ?, name_key = ?, category = COALESCE(?, category), description = ?,
         location = ?, town = COALESCE(?, town), county = COALESCE(?, county), shopping_mall = COALESCE(?, shopping_mall), branch = COALESCE(?, branch),
         website_url = COALESCE(?, website_url), website_domain = COALESCE(?, website_domain),
         website_status = CASE WHEN ? IS NOT NULL THEN 'has' ELSE website_status END,
         location_confirmed = ?, updated_at = ? WHERE id = ?`,
      manualName,
      nameKey(manualName),
      manualCategory,
      manualDescription,
      manualLocation,
      manualTown || null,
      manualCounty || (manualTown ? countyForTown(manualTown) : null),
      manualMall || null,
      manualBranch || null,
      manualWeb?.url ?? null,
      manualWeb?.domain ?? null,
      manualWeb?.url ?? null,
      hasManualLocation ? 1 : 0,
      now,
      leadId,
    )
  }

  const errors: { filename: string; message: string; key?: string }[] = []
  const acceptedKeys: string[] = []
  let firstError: unknown = null
  for (let index = 0; index < files.length; index += 1) {
    const file = files[index]!
    const key = (clientKeys[index] ?? '').trim().slice(0, 120)
    try {
      const row = await storeScreenshot(env, db, leadId, adminId, file, source, sourceUrl, 'Screenshot intake submission.')
      screenshots.push(screenshotDto(db, row, [leadId]))
      acceptedKeys.push(key)
    } catch (error) {
      if (!firstError) firstError = error
      errors.push({ filename: file.name || 'screenshot', message: error instanceof Error ? error.message : 'Upload failed.', key })
    }
  }
  if (!screenshots.length) {
    await db.batch([
      db.prepare('DELETE FROM lead_permissions WHERE lead_id = ?').bind(leadId),
      db.prepare('DELETE FROM leads WHERE id = ? AND is_staging = 1').bind(leadId),
    ])
    if (firstError instanceof ApiError) throw firstError
    throw new ApiError(400, 'upload_failed', errors[0]?.message ?? 'No screenshot could be stored.', { errors })
  }
  for (const shot of screenshots) await enqueueScreenshotProcessing(db, shot.id, adminId)
  await recordAudit(db, {
    action: 'intelligence.screenshot_intake_submitted',
    actor: { id: adminId, email: null },
    entityType: 'lead',
    entityId: leadId,
    metadata: { screenshots: screenshots.length, failed: errors.length, source, sourceUrl },
  })
  return { leadId, screenshots, errors, acceptedKeys }
}

async function ensureBrand(db: D1Database, rawName: string): Promise<{ id: string; name: string; nameKey: string } | null> {
  const name = rawName.replace(/\s+/g, ' ').trim().slice(0, 200)
  if (!name) return null
  const key = nameKey(name)
  if (!key) return null
  const existing = await first<{ id: string; name: string; name_key: string }>(
    db,
    'SELECT id, name, name_key FROM lead_brands WHERE name_key = ? LIMIT 1',
    key,
  )
  if (existing) return { id: existing.id, name: existing.name, nameKey: existing.name_key }
  const id = newId()
  const now = nowIso()
  try {
    await run(db, 'INSERT INTO lead_brands (id, name, name_key, created_at, updated_at) VALUES (?, ?, ?, ?, ?)', id, name, key, now, now)
    return { id, name, nameKey: key }
  } catch {
    const raced = await first<{ id: string; name: string; name_key: string }>(db, 'SELECT id, name, name_key FROM lead_brands WHERE name_key = ? LIMIT 1', key)
    return raced ? { id: raced.id, name: raced.name, nameKey: raced.name_key } : null
  }
}

function mapCategoryKeyToSlug(key: string): string {
  switch (key) {
    case 'burger':
      return 'burger_restaurant'
    case 'pizza':
      return 'pizza_restaurant'
    case 'chicken':
      return 'fried_chicken'
    case 'shawarma':
      return 'shawarma'
    case 'nyama-choma':
      return 'nyama_choma'
    case 'bakery':
      return 'bakery'
    case 'cake-studio':
      return 'cake_studio'
    case 'pastry':
      return 'pastry'
    case 'cafe':
      return 'cafe'
    case 'fish':
      return 'restaurant'
    default:
      return 'restaurant'
  }
}

async function resolveCategorySlug(db: D1Database, categoryText: string, products: ScreenshotVisionProduct[]): Promise<string | null> {
  const text = categoryText.trim()
  if (text) {
    const direct = await first<{ slug: string }>(
      db,
      "SELECT slug FROM lead_categories WHERE kind = 'category' AND active = 1 AND (lower(slug) = ? OR lower(label) = ?) LIMIT 1",
      text.toLowerCase().replace(/\s+/g, '_'),
      text.toLowerCase(),
    )
    if (direct) return direct.slug
  }
  const haystack = `${text} ${products.map((product) => `${product.name} ${product.category}`).join(' ')}`
  const matched = FOOD_PRODUCTS.find((entry) => entry.patterns.some((pattern) => pattern.test(haystack)))
  if (matched) {
    const slug = mapCategoryKeyToSlug(matched.category)
    const known = await first<{ slug: string }>(db, "SELECT slug FROM lead_categories WHERE kind = 'category' AND slug = ? AND active = 1", slug)
    if (known) return known.slug
  }
  return null
}

function socialUrl(platform: string, raw: string): string | null {
  const value = raw.trim()
  if (!value) return null
  const direct = normaliseWebUrl(value)
  if (direct) return direct.url
  const handle = value.replace(/^@/, '').replace(/^\/+/, '').split(/[?#\s]/)[0] ?? ''
  if (!handle || !/^[a-zA-Z0-9._-]+$/.test(handle)) return null
  if (platform === 'tiktok') return `https://www.tiktok.com/@${handle}`
  if (platform === 'instagram') return `https://www.instagram.com/${handle}/`
  if (platform === 'facebook') return `https://www.facebook.com/${handle}`
  return null
}

function sourceLabelFor(source: ScreenshotSource): string {
  switch (source) {
    case 'tiktok':
      return 'TikTok'
    case 'instagram':
      return 'Instagram'
    case 'facebook':
      return 'Facebook'
    case 'google_maps':
      return 'Google Maps'
    case 'website':
      return 'Business website'
    default:
      return 'Other'
  }
}

interface NormalisedContacts {
  contacts: { raw: string; normalized: string; whatsapp: boolean; branchName: string; town: string; county: string; estate: string; address: string; evidence: string }[]
  emails: string[]
  websites: string[]
  social: { platform: string; url: string; evidence: string }[]
  products: ScreenshotVisionProduct[]
  locations: ScreenshotVisionLocation[]
  unclear: ScreenshotVisionUnclear[]
  evidence: ScreenshotVisionEvidence[]
  businessName: string
  brandName: string
  description: string
  category: string
}

function normaliseExtractedData(extraction: ScreenshotExtractionData): NormalisedContacts {
  const unclear = [...extraction.unclear]
  const byPhone = new Map<string, NormalisedContacts['contacts'][number]>()
  for (const contact of extraction.contacts) {
    const normalized = normalisePhone(contact.phone)
    if (!normalized) {
      unclear.push({ field: 'contacts.phone', issue: `Could not read a valid Kenyan phone number from "${contact.phone.slice(0, 40)}".` })
      continue
    }
    const existing = byPhone.get(normalized)
    if (existing) {
      existing.whatsapp = existing.whatsapp || contact.whatsapp
      existing.branchName = existing.branchName || contact.branchName
      existing.town = existing.town || contact.town
      existing.county = existing.county || contact.county
      existing.estate = existing.estate || contact.estate
      existing.address = existing.address || contact.address
      existing.evidence = existing.evidence || contact.evidence
    } else {
      byPhone.set(normalized, {
        raw: contact.phone,
        normalized,
        whatsapp: contact.whatsapp,
        branchName: contact.branchName.trim(),
        town: contact.town.trim(),
        county: contact.county.trim(),
        estate: contact.estate.trim(),
        address: contact.address.trim(),
        evidence: contact.evidence,
      })
    }
  }
  const emails = [...new Set(extraction.emails.map((value) => normaliseEmail(value)).filter((value): value is string => Boolean(value)))]
  const websites = [...new Set(extraction.websites.map((value) => normaliseWebUrl(value)?.url).filter((value): value is string => Boolean(value)))]
  const social: NormalisedContacts['social'] = []
  const seenSocial = new Set<string>()
  for (const entry of extraction.socialProfiles) {
    const url = socialUrl(entry.platform, entry.value)
    if (!url) continue
    const key = `${entry.platform}:${url}`
    if (seenSocial.has(key)) continue
    seenSocial.add(key)
    social.push({ platform: entry.platform, url, evidence: entry.evidence })
  }
  const productMap = new Map<string, ScreenshotVisionProduct>()
  for (const product of extraction.products) {
    const key = product.name.toLowerCase().trim()
    if (!key) continue
    const existing = productMap.get(key)
    if (existing) {
      existing.price = existing.price || product.price
      existing.variations = [...new Set([...existing.variations, ...product.variations])]
    } else {
      productMap.set(key, { ...product, variations: [...new Set(product.variations)] })
    }
  }
  const locationMap = new Map<string, ScreenshotVisionLocation>()
  for (const location of extraction.locations) {
    const key = JSON.stringify(location)
    if (!locationMap.has(key)) locationMap.set(key, location)
  }
  return {
    contacts: [...byPhone.values()],
    emails,
    websites,
    social,
    products: [...productMap.values()],
    locations: [...locationMap.values()],
    unclear,
    evidence: extraction.evidence,
    businessName: extraction.businessName.trim(),
    brandName: extraction.brandName.trim(),
    description: extraction.description.trim(),
    category: extraction.category.trim(),
  }
}

async function findExistingLeadForPhone(db: D1Database, phone: string): Promise<LeadIntelRow | null> {
  const primary = await first<LeadIntelRow>(db, 'SELECT * FROM leads WHERE primary_phone = ? AND archived_at IS NULL LIMIT 1', phone)
  if (primary) return primary
  const channel = await first<{ lead_id: string }>(
    db,
    `SELECT l.id AS lead_id FROM leads l
      JOIN lead_contact_channels c ON c.lead_id = l.id
     WHERE l.archived_at IS NULL AND c.kind IN ('phone', 'whatsapp') AND c.normalized = ?
     ORDER BY l.created_at ASC LIMIT 1`,
    phone,
  )
  if (!channel) return null
  return first<LeadIntelRow>(db, 'SELECT * FROM leads WHERE id = ?', channel.lead_id)
}

async function insertChannels(db: D1Database, leadId: string, channels: { kind: string; value: string; normalized: string; isPrimary: boolean; verified: boolean }[], now: string): Promise<void> {
  for (const channel of channels) {
    try {
      await run(
        db,
        'INSERT OR IGNORE INTO lead_contact_channels (id, lead_id, kind, value, normalized, is_primary, verified, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
        newId(),
        leadId,
        channel.kind,
        channel.value.slice(0, 320),
        channel.normalized.slice(0, 320),
        channel.isPrimary ? 1 : 0,
        channel.verified ? 1 : 0,
        now,
      )
    } catch {
      // Duplicate channel races are harmless.
    }
  }
}

function contactLocation(contact: NormalisedContacts['contacts'][number], locations: ScreenshotVisionLocation[]): {
  branch: string
  town: string
  county: string
  estate: string
  address: string
  shoppingMall: string
} {
  let matched = locations.find((location) => {
    if (contact.branchName && location.branchName && normaliseLocationValue(contact.branchName) === normaliseLocationValue(location.branchName)) return true
    if (contact.town && location.town && normaliseLocationValue(contact.town) === normaliseLocationValue(location.town)) return true
    return false
  })
  if (!matched && locations.length === 1) matched = locations[0]
  const branch = contact.branchName || matched?.branchName || ''
  const town = contact.town || matched?.town || ''
  const county = contact.county || matched?.county || countyForTown(town) || ''
  const estate = contact.estate || matched?.estate || matched?.neighbourhood || ''
  const address = contact.address || matched?.address || matched?.street || ''
  const shoppingMall = matched?.shoppingCentre || ''
  return { branch, town, county, estate, address, shoppingMall }
}

function buildBusinessName(brandName: string, contact: { branch: string; town: string; estate: string }, fallback: string, appendPlace = false): string {
  const base = (brandName || fallback).trim()
  const branchLabel = contact.branch || (appendPlace ? contact.town || contact.estate : '')
  if (!base) return branchLabel
  if (!branchLabel) return base
  if (base.toLowerCase().includes(branchLabel.toLowerCase())) return base
  return `${base} - ${branchLabel}`.slice(0, 200)
}

async function updateLeadExtractionFields(
  db: D1Database,
  leadId: string,
  data: {
    businessName?: string
    category?: string | null
    description?: string
    location?: string
    town?: string | null
    county?: string | null
    shoppingMall?: string | null
    branch?: string | null
    websiteUrl?: string | null
    parentBrandId?: string | null
    primaryPhone?: string | null
    originScreenshotId?: string | null
    staging?: boolean
  },
): Promise<void> {
  const current = await first<LeadIntelRow>(db, 'SELECT * FROM leads WHERE id = ?', leadId)
  if (!current) return
  const news = nowIso()
  const sets: string[] = ['updated_at = ?']
  const params: unknown[] = [news]
  const set = (column: string, value: unknown) => {
    sets.push(`${column} = ?`)
    params.push(value)
  }
  if (data.businessName && !current.business_name) {
    set('business_name', data.businessName.slice(0, 200))
    set('name_key', nameKey(data.businessName))
  }
  if (data.category && !current.category) set('category', data.category)
  if (data.description && !current.description) set('description', data.description.slice(0, 4000))
  if (data.location && !current.location && !current.location_confirmed) set('location', data.location.slice(0, 300))
  if (data.town && !current.town && !current.location_confirmed) set('town', data.town.slice(0, 120))
  if (data.county && !current.county && !current.location_confirmed) set('county', data.county.slice(0, 120))
  if (data.shoppingMall && !current.shopping_mall && !current.location_confirmed) set('shopping_mall', data.shoppingMall.slice(0, 160))
  if (data.branch && !current.branch && !current.location_confirmed) set('branch', data.branch.slice(0, 160))
  if (data.websiteUrl && !current.website_url) {
    set('website_url', data.websiteUrl)
    const web = normaliseWebUrl(data.websiteUrl)
    if (web) set('website_domain', web.domain)
    if (current.website_status === 'unknown') set('website_status', 'has')
  }
  if (data.parentBrandId && !current.parent_brand_id) set('parent_brand_id', data.parentBrandId)
  if (data.primaryPhone && !current.primary_phone) set('primary_phone', data.primaryPhone)
  if (data.originScreenshotId && !current.origin_screenshot_id) set('origin_screenshot_id', data.originScreenshotId)
  if (data.staging === false && current.is_staging) set('is_staging', 0)
  if (sets.length > 1) await run(db, `UPDATE leads SET ${sets.join(', ')} WHERE id = ?`, ...params, leadId)
}

async function createContactLead(
  db: D1Database,
  input: {
    brandName: string
    contact: NormalisedContacts['contacts'][number]
    location: ReturnType<typeof contactLocation>
    extraction: NormalisedContacts
    categorySlug: string | null
    websiteUrl: string | null
    brandId: string | null
    screenshotId: string
    source: ScreenshotSource
    sourceUrl: string | null
    appendPlace: boolean
  },
): Promise<string> {
  const baseName = buildBusinessName(input.brandName, input.location, '', input.appendPlace)
  const addressBits = [input.location.address, input.location.estate, input.location.town, input.location.county].filter(Boolean)
  const channels: { kind: string; value: string; verified?: boolean; isPrimary?: boolean }[] = [
    { kind: 'phone', value: input.contact.normalized, verified: true, isPrimary: true },
  ]
  if (input.contact.whatsapp) {
    channels.push({ kind: 'whatsapp', value: input.contact.normalized, verified: true, isPrimary: true })
  }
  for (const email of input.extraction.emails.slice(0, 10)) channels.push({ kind: 'email', value: email, verified: true })
  for (const social of input.extraction.social.slice(0, 10)) {
    if (['tiktok', 'instagram', 'facebook'].includes(social.platform)) {
      channels.push({ kind: social.platform, value: social.url })
    }
  }
  if (input.websiteUrl) channels.push({ kind: 'website', value: input.websiteUrl })
  const body: Record<string, unknown> = {
    businessName: baseName,
    category: input.categorySlug,
    description: input.extraction.description || `Contact for ${input.brandName || baseName || 'this business'}.`,
    location: addressBits.join(', '),
    town: input.location.town || null,
    county: input.location.county || null,
    shoppingMall: input.location.shoppingMall || null,
    branch: input.location.branch || null,
    websiteUrl: input.websiteUrl,
    websiteStatus: input.websiteUrl ? 'has' : 'unknown',
    channels,
    sources: [sourceLabelFor(input.source)],
    sourceUrl: input.sourceUrl,
    notes: `Created independently from screenshot ${input.screenshotId}. Phone ${input.contact.normalized}. Public details are not marketing permission.`,
    status: 'new',
    priority: 0,
    verification: 'public_source',
  }
  const parsed = parseLeadInput(body)
  const created = await createLead(db, 'system', parsed, { forceDuplicate: true })
  await run(
    db,
    'UPDATE leads SET primary_phone = ?, parent_brand_id = ?, origin_screenshot_id = ?, autonomous = 0, is_staging = 0, updated_at = ? WHERE id = ?',
    input.contact.normalized,
    input.brandId,
    input.screenshotId,
    nowIso(),
    created.id,
  )
  return created.id
}

function base64Of(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer)
  let binary = ''
  const chunk = 0x80_00
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk))
  }
  return btoa(binary)
}

function buildFieldSources(
  extraction: ScreenshotExtractionData,
  verification: Record<string, unknown>,
  screenshotId: string,
  source: string,
  unclear: ScreenshotVisionUnclear[],
): ScreenshotFieldSource[] {
  const verificationCompleted = verification.verificationCompleted === true
  const changed = Array.isArray(verification.changedFields) ? (verification.changedFields as string[]) : []
  const lowFields = new Set(unclear.map((entry) => entry.field))
  const out: ScreenshotFieldSource[] = []
  const add = (field: string, present: boolean, baseField: string) => {
    if (!present) return
    const confidence: ScreenshotFieldSource['confidence'] = !verificationCompleted
      ? 'medium'
      : changed.includes(baseField) || lowFields.has(field) || lowFields.has(baseField)
        ? 'medium'
        : lowFields.has(field)
          ? 'low'
          : 'high'
    out.push({ field, screenshotId, source, confidence })
  }
  add('ocrText', Boolean(extraction.ocrText), 'ocrText')
  add('businessName', Boolean(extraction.businessName), 'businessName')
  add('brandName', Boolean(extraction.brandName), 'brandName')
  add('category', Boolean(extraction.category), 'category')
  add('description', Boolean(extraction.description), 'description')
  for (const contact of extraction.contacts) add(`contacts.phone:${contact.phone}`, true, 'contacts')
  add('emails', extraction.emails.length > 0, 'emails')
  add('websites', extraction.websites.length > 0, 'websites')
  add('socialProfiles', extraction.socialProfiles.length > 0, 'socialProfiles')
  add('locations', extraction.locations.length > 0, 'locations')
  add('products', extraction.products.length > 0, 'products')
  add('openingHours', extraction.openingHours.length > 0, 'openingHours')
  add('deliveryInfo', Boolean(extraction.deliveryInfo), 'deliveryInfo')
  add('collectionInfo', Boolean(extraction.collectionInfo), 'collectionInfo')
  add('promotions', extraction.promotions.length > 0, 'promotions')
  add('evidence', extraction.evidence.length > 0, 'evidence')
  return out
}

async function markScreenshot(
  db: D1Database,
  screenshotId: string,
  patch: {
    status: ScreenshotStatus
    extraction?: ScreenshotExtractionData
    verification?: Record<string, unknown>
    unclear?: ScreenshotVisionUnclear[]
    evidence?: ScreenshotVisionEvidence[]
    fieldSources?: ScreenshotFieldSource[]
    error?: string | null
    processed?: boolean
  },
): Promise<void> {
  const now = nowIso()
  const sets = ['status = ?', 'updated_at = ?']
  const params: unknown[] = [patch.status, now]
  if (patch.extraction !== undefined) {
    sets.push('extraction_json = ?')
    params.push(JSON.stringify(patch.extraction))
  }
  if (patch.verification !== undefined) {
    sets.push('verification_json = ?')
    params.push(JSON.stringify(patch.verification))
  }
  if (patch.unclear !== undefined) {
    sets.push('unclear_json = ?')
    params.push(JSON.stringify(patch.unclear))
  }
  if (patch.evidence !== undefined) {
    sets.push('evidence_json = ?')
    params.push(JSON.stringify(patch.evidence))
  }
  if (patch.fieldSources !== undefined) {
    sets.push('field_sources_json = ?')
    params.push(JSON.stringify(patch.fieldSources))
  }
  if (patch.error !== undefined) {
    sets.push('error = ?')
    params.push(patch.error)
  }
  if (patch.processed) {
    sets.push('processed_at = ?')
    params.push(now)
  }
  await run(db, `UPDATE lead_screenshots SET ${sets.join(', ')} WHERE id = ?`, ...params, screenshotId)
}

export async function processScreenshot(env: Env, db: D1Database, screenshotId: string): Promise<Record<string, unknown>> {
  const row = await getScreenshotRow(db, screenshotId)
  if (!row) throw new Error('Screenshot not found.')
  if ((row.status === 'completed' || row.status === 'completed_with_warnings') && row.processed_at) {
    const linked = await first<{ screenshot_id: string }>(db, 'SELECT screenshot_id FROM lead_screenshot_contacts WHERE screenshot_id = ? LIMIT 1', screenshotId)
    if (linked) return { skipped: true, reason: 'already_processed' }
  }
  if (!env.FILES) throw new Error('Private screenshot storage is not configured.')
  const attachment = await attachmentRow(env, row.attachment_id)
  if (!attachment) throw new Error('The uploaded screenshot attachment is missing.')
  await run(db, "UPDATE lead_screenshots SET status = 'processing', error = NULL, updated_at = ? WHERE id = ?", nowIso(), screenshotId)

  const object = await env.FILES.get(attachment.storage_key)
  if (!object) {
    const message = 'The stored screenshot file is missing from private storage.'
    await markScreenshot(db, screenshotId, { status: 'failed', error: message, processed: true })
    throw new Error(message)
  }
  const buffer = typeof object.arrayBuffer === 'function' ? await object.arrayBuffer() : await new Response(object.body).arrayBuffer()

  let vision
  try {
    vision = await extractScreenshotWithVision(env, db, {
      imageBase64: base64Of(buffer),
      contentType: attachment.content_type,
      filename: attachment.original_filename,
      source: row.source,
      sourceUrl: row.source_url,
      leadId: row.lead_id,
      screenshotId,
    })
  } catch (error) {
    if (isAiProvidersUnavailable(error)) {
      // Both providers are out of verified free capacity. Keep the screenshot
      // and its stored file; mark it queued and let the durable job retry after
      // the provider reset/backoff without losing information.
      const message = `BOTH AI PROVIDERS TEMPORARILY UNAVAILABLE — ${error.message}. Processing will resume when verified free capacity becomes available.`
      await markScreenshot(db, screenshotId, {
        status: 'queued',
        verification: {
          provider: 'queued',
          passes: 0,
          verificationCompleted: false,
          limitations: [message],
          attempts: error.attempts,
        },
        unclear: [{ field: 'ocr', issue: message.slice(0, 500) }],
        error: message.slice(0, 1000),
      })
      await recordAudit(db, {
        action: 'intelligence.screenshot_ai_queued',
        entityType: 'lead_screenshot',
        entityId: screenshotId,
        outcome: 'failure',
        metadata: { leadId: row.lead_id, reason: 'both_ai_providers_unavailable', retryAfterSeconds: error.retryAfterSeconds },
      })
      throw error
    }
    if (error instanceof ScreenshotVisionUnavailableError) {
      await markScreenshot(db, screenshotId, {
        status: 'retry_required',
        verification: { provider: 'none', passes: 0, verificationCompleted: false, limitations: [error.message] },
        unclear: [{ field: 'ocr', issue: error.message }],
        error: error.message,
        processed: true,
      })
      await recordAudit(db, {
        action: 'intelligence.screenshot_retry_required',
        entityType: 'lead_screenshot',
        entityId: screenshotId,
        outcome: 'failure',
        metadata: { leadId: row.lead_id, reason: 'vision_not_configured' },
      })
      return { status: 'retry_required', reason: 'vision_not_configured' }
    }
    const message = error instanceof Error ? error.message : 'Screenshot extraction failed.'
    await markScreenshot(db, screenshotId, { status: 'failed', error: message.slice(0, 1000) })
    await recordAudit(db, {
      action: 'intelligence.screenshot_failed',
      entityType: 'lead_screenshot',
      entityId: screenshotId,
      outcome: 'failure',
      metadata: { leadId: row.lead_id, error: message.slice(0, 300) },
    })
    throw error
  }

  const extraction = vision.extraction
  const normalised = normaliseExtractedData(extraction)
  const hasInfo = Boolean(
    normalised.businessName || normalised.brandName || normalised.contacts.length || normalised.locations.length || normalised.products.length,
  )
  const verification = { ...vision.verification, unclearCount: normalised.unclear.length }
  const fieldSources = buildFieldSources(extraction, verification, screenshotId, row.source, normalised.unclear)
  if (!hasInfo) {
    const message = 'The screenshot was read but no business name, phone number, location or product was found. Check that the image is clear, then retry.'
    await markScreenshot(db, screenshotId, {
      status: 'failed',
      extraction,
      verification,
      unclear: normalised.unclear.length ? normalised.unclear : [{ field: 'image', issue: message }],
      evidence: normalised.evidence,
      fieldSources,
      error: message,
      processed: true,
    })
    await recordAudit(db, {
      action: 'intelligence.screenshot_failed',
      entityType: 'lead_screenshot',
      entityId: screenshotId,
      outcome: 'failure',
      metadata: { leadId: row.lead_id, reason: 'no_readable_information' },
    })
    return { screenshotId, status: 'failed', reason: 'no_readable_information' }
  }
  const status: ScreenshotStatus = normalised.unclear.length > 0 ? 'completed_with_warnings' : 'completed'
  await markScreenshot(db, screenshotId, {
    status,
    extraction,
    verification,
    unclear: normalised.unclear,
    evidence: normalised.evidence,
    fieldSources,
    error: null,
    processed: true,
  })

  const baseLead = await first<LeadIntelRow>(db, 'SELECT * FROM leads WHERE id = ?', row.lead_id)
  if (!baseLead) throw new Error('The lead for this screenshot no longer exists.')

  const extractedName = normalised.brandName || normalised.businessName
  const brand = await ensureBrand(db, extractedName || baseLead.business_name)
  const categorySlug = await resolveCategorySlug(db, normalised.category, normalised.products)
  const categoryForContacts = categorySlug ?? baseLead.category ?? null
  const websiteUrl = normalised.websites[0] ?? baseLead.website_url ?? null
  const primaryLocation = normalised.locations[0]
  const generalLocationText = primaryLocation
    ? [primaryLocation.address || primaryLocation.street, primaryLocation.estate || primaryLocation.neighbourhood, primaryLocation.town, primaryLocation.county].filter(Boolean).join(', ')
    : ''
  const multiContact = normalised.contacts.length > 1
  const distinctPlaces = new Set(
    [
      ...normalised.contacts.map((entry) => entry.branchName || entry.town || entry.estate),
      ...normalised.locations.map((entry) => entry.branchName || entry.town || entry.estate || entry.neighbourhood),
    ]
      .map((value) => value.trim().toLowerCase())
      .filter(Boolean),
  )
  const multiBranch = distinctPlaces.size > 1

  await updateLeadExtractionFields(db, baseLead.id, {
    businessName: extractedName,
    category: categoryForContacts,
    description: normalised.description,
    location: !multiContact || !baseLead.is_staging ? generalLocationText : '',
    town: !multiContact || !baseLead.is_staging ? primaryLocation?.town || null : null,
    county: !multiContact || !baseLead.is_staging ? primaryLocation?.county || (primaryLocation?.town ? countyForTown(primaryLocation.town) : null) : null,
    shoppingMall: !multiContact || !baseLead.is_staging ? primaryLocation?.shoppingCentre || null : null,
    branch: !multiContact || !baseLead.is_staging ? primaryLocation?.branchName || null : null,
    websiteUrl,
    parentBrandId: brand?.id ?? null,
    originScreenshotId: screenshotId,
  })

  const linkedLeadIds = new Set<string>()
  const now = nowIso()
  let promotedStaging = false
  let websiteForContacts = websiteUrl

  const linkScreenshot = async (leadId: string, phone: string | null, contactName: string | null, branch: string | null) => {
    await run(
      db,
      'INSERT OR IGNORE INTO lead_screenshot_contacts (screenshot_id, lead_id, phone, contact_name, branch, created_at) VALUES (?, ?, ?, ?, ?, ?)',
      screenshotId,
      leadId,
      phone ?? '',
      contactName ?? '',
      branch ?? '',
      now,
    )
    linkedLeadIds.add(leadId)
  }

  const fallbackLocation = baseLead.location_confirmed === 1
    ? {
        branch: baseLead.branch || '',
        town: baseLead.town || '',
        county: baseLead.county || countyForTown(baseLead.town) || '',
        estate: '',
        address: baseLead.location || '',
        shoppingMall: baseLead.shopping_mall || '',
      }
    : { branch: '', town: '', county: '', estate: '', address: '', shoppingMall: '' }

  for (const contact of normalised.contacts) {
    const extractedLocation = contactLocation(contact, normalised.locations)
    const location = {
      branch: extractedLocation.branch || fallbackLocation.branch,
      town: extractedLocation.town || fallbackLocation.town,
      county: extractedLocation.county || fallbackLocation.county,
      estate: extractedLocation.estate || fallbackLocation.estate,
      address: extractedLocation.address || fallbackLocation.address,
      shoppingMall: extractedLocation.shoppingMall || fallbackLocation.shoppingMall,
    }
    const existing = await findExistingLeadForPhone(db, contact.normalized)
    let leadId: string
    if (existing) {
      leadId = existing.id
      if (brand && !existing.parent_brand_id) {
        await run(db, 'UPDATE leads SET parent_brand_id = ?, updated_at = ? WHERE id = ?', brand.id, now, leadId)
      }
      if (!existing.primary_phone) {
        try {
          await run(db, 'UPDATE leads SET primary_phone = ?, updated_at = ? WHERE id = ?', contact.normalized, now, leadId)
        } catch {
          // A parallel worker set the same phone first; the existing row remains the single endpoint.
        }
      }
      if (!existing.origin_screenshot_id) {
        await run(db, 'UPDATE leads SET origin_screenshot_id = ?, updated_at = ? WHERE id = ?', screenshotId, now, leadId)
      }
      // Ensure both phone and explicit WhatsApp channels exist without assuming WhatsApp.
      const channels: { kind: string; value: string; normalized: string; isPrimary: boolean; verified: boolean }[] = [
        { kind: 'phone', value: contact.normalized, normalized: contact.normalized, isPrimary: true, verified: true },
      ]
      if (contact.whatsapp) channels.push({ kind: 'whatsapp', value: contact.normalized, normalized: contact.normalized, isPrimary: true, verified: true })
      await insertChannels(db, leadId, channels, now)
      await updateLeadExtractionFields(db, leadId, {
        businessName: buildBusinessName(brand?.name || extractedName || existing.business_name, location, existing.business_name, multiBranch),
        category: categoryForContacts,
        description: normalised.description,
        location: [location.address, location.estate, location.town, location.county].filter(Boolean).join(', '),
        town: location.town || null,
        county: location.county || null,
        shoppingMall: location.shoppingMall || null,
        branch: location.branch || null,
        websiteUrl: websiteForContacts,
        parentBrandId: brand?.id ?? null,
        primaryPhone: contact.normalized,
        originScreenshotId: screenshotId,
      })
    } else if (baseLead.is_staging === 1 && !promotedStaging && !baseLead.primary_phone) {
      // The staging row becomes the first contact lead. It was never shown as a
      // separate business; this keeps one lead per distinct phone number.
      leadId = baseLead.id
      promotedStaging = true
      const businessName = buildBusinessName(brand?.name || extractedName || '', location, '', multiBranch)
      const contactChannels: { kind: string; value: string; normalized: string; isPrimary: boolean; verified: boolean }[] = [
        { kind: 'phone', value: contact.normalized, normalized: contact.normalized, isPrimary: true, verified: true },
      ]
      if (contact.whatsapp) {
        contactChannels.push({ kind: 'whatsapp', value: contact.normalized, normalized: contact.normalized, isPrimary: true, verified: true })
      }
      for (const email of normalised.emails.slice(0, 10)) {
        contactChannels.push({ kind: 'email', value: email, normalized: email, isPrimary: false, verified: true })
      }
      for (const social of normalised.social) {
        if (['tiktok', 'instagram', 'facebook'].includes(social.platform)) {
          contactChannels.push({ kind: social.platform, value: social.url, normalized: social.url, isPrimary: false, verified: false })
        }
      }
      if (websiteForContacts) contactChannels.push({ kind: 'website', value: websiteForContacts, normalized: websiteForContacts, isPrimary: false, verified: false })
      await insertChannels(db, leadId, contactChannels, now)
      const addressBits = [location.address, location.estate, location.town, location.county].filter(Boolean)
      await run(
        db,
        `UPDATE leads SET
           business_name = ?, name_key = ?, category = COALESCE(category, ?), description = CASE WHEN description = '' THEN ? ELSE description END,
           location = CASE WHEN location = '' THEN ? ELSE location END, town = COALESCE(town, ?), county = COALESCE(county, ?),
           shopping_mall = COALESCE(shopping_mall, ?), branch = COALESCE(branch, ?),
           website_url = COALESCE(website_url, ?), website_domain = COALESCE(website_domain, ?),
           website_status = CASE WHEN website_url IS NULL AND ? IS NOT NULL THEN 'has' ELSE website_status END,
           primary_phone = ?, parent_brand_id = ?, origin_screenshot_id = ?, is_staging = 0, autonomous = 0, sources = ?, verification = 'public_source', updated_at = ?
         WHERE id = ?`,
        businessName.slice(0, 200),
        nameKey(businessName),
        categoryForContacts,
        normalised.description.slice(0, 4000),
        addressBits.join(', ').slice(0, 300),
        location.town || null,
        location.county || null,
        location.shoppingMall || null,
        location.branch || null,
        websiteForContacts,
        websiteForContacts ? normaliseWebUrl(websiteForContacts)?.domain ?? null : null,
        websiteForContacts,
        contact.normalized,
        brand?.id ?? null,
        screenshotId,
        JSON.stringify([sourceLabelFor(row.source)]),
        now,
        leadId,
      )
    } else {
      leadId = await createContactLead(db, {
        brandName: brand?.name || extractedName || baseLead.business_name,
        contact,
        location,
        extraction: normalised,
        categorySlug: categoryForContacts,
        websiteUrl: websiteForContacts,
        brandId: brand?.id ?? null,
        screenshotId,
        source: row.source,
        sourceUrl: row.source_url,
        appendPlace: multiBranch,
      })
    }
    await linkScreenshot(leadId, contact.normalized, contact.branchName || location.branch || null, location.branch || null)
  }

  if (!normalised.contacts.length) {
    // No readable phone: keep the business as one lead for human review.
    await linkScreenshot(baseLead.id, null, null, primaryLocation?.branchName || null)
    if (baseLead.is_staging === 1) {
      await updateLeadExtractionFields(db, baseLead.id, { staging: false, businessName: extractedName, parentBrandId: brand?.id ?? null })
    }
  } else if (baseLead.is_staging === 1 && !promotedStaging) {
    // All extracted phones already exist on other leads, so the staging row is
    // not a business or a contact. Link this screenshot for traceability. When
    // every screenshot in the submission is finished, move the files to the
    // existing lead and remove the staging row so no placeholder lead remains.
    await run(db, "UPDATE leads SET business_name = ?, parent_brand_id = COALESCE(parent_brand_id, ?), updated_at = ? WHERE id = ?", extractedName || baseLead.business_name, brand?.id ?? null, now, baseLead.id)
    await linkScreenshot(baseLead.id, null, null, null)
    const targetLeadId = [...linkedLeadIds].find((leadId) => leadId !== baseLead.id)
    const pending = await first<{ n: number }>(
      db,
      "SELECT COUNT(*) AS n FROM lead_screenshots WHERE lead_id = ? AND id != ? AND status IN ('uploaded', 'queued', 'processing')",
      baseLead.id,
      screenshotId,
    )
    if (targetLeadId && (pending?.n ?? 0) === 0) {
      await db.batch([
        db.prepare('UPDATE lead_attachments SET lead_id = ? WHERE lead_id = ?').bind(targetLeadId, baseLead.id),
        db.prepare('UPDATE lead_screenshots SET lead_id = ? WHERE lead_id = ?').bind(targetLeadId, baseLead.id),
        db.prepare('DELETE FROM leads WHERE id = ? AND is_staging = 1').bind(baseLead.id),
      ])
      linkedLeadIds.delete(baseLead.id)
      linkedLeadIds.add(targetLeadId)
    }
  }

  if (baseLead.is_staging !== 1 && !linkedLeadIds.has(baseLead.id)) {
    await linkScreenshot(baseLead.id, baseLead.primary_phone, null, baseLead.branch)
  }

  // Queue website audit + preview + personalised sales preparation for every
  // affected independent contact lead. Each lead keeps its own preview and
  // conversation. Staging-only rows with no contact are skipped there.
  for (const leadId of linkedLeadIds) {
    const leadRow = await first<{ is_staging: number; primary_phone: string | null; business_name: string }>(db, 'SELECT is_staging, primary_phone, business_name FROM leads WHERE id = ?', leadId)
    if (!leadRow || (leadRow.is_staging === 1 && !leadRow.primary_phone)) continue
    await enqueueJob(db, {
      type: 'lead.sales.prepare',
      payload: { leadId, screenshotId },
      idempotencyKey: `lead.sales.prepare:${leadId}:${screenshotId}`,
      maxAttempts: 3,
      priority: 30,
      createdBy: 'system',
    })
  }

  await recordAudit(db, {
    action: 'intelligence.screenshot_processed',
    entityType: 'lead_screenshot',
    entityId: screenshotId,
    metadata: {
      baseLeadId: row.lead_id,
      source: row.source,
      status,
      phones: normalised.contacts.length,
      contactLeads: linkedLeadIds.size,
      unclear: normalised.unclear.length,
      verificationPasses: vision.verification.passes,
      verificationCompleted: vision.verification.verificationCompleted,
    },
  })
  await recordOutcome(db, {
    leadId: linkedLeadIds.size === 1 ? [...linkedLeadIds][0] : null,
    outcomeType: status === 'completed' ? 'screenshot_extracted' : 'screenshot_completed_with_warnings',
    details: { screenshotId, phones: normalised.contacts.length, leads: linkedLeadIds.size, unclear: normalised.unclear.length },
    createdBy: 'system',
  })

  return {
    screenshotId,
    status,
    baseLeadId: row.lead_id,
    contactLeadIds: [...linkedLeadIds],
    phones: normalised.contacts.map((contact) => contact.normalized),
    unclear: normalised.unclear.length,
    verificationPasses: vision.verification.passes,
  }
}

function parsePrice(value: string): number | null {
  const match = value.match(/\d[\d,]*(?:\.\d+)?/)
  if (!match) return null
  const number = Number(match[0].replace(/,/g, ''))
  return Number.isFinite(number) && number > 0 ? number : null
}

async function combinedProductsForLead(db: D1Database, leadId: string): Promise<ScreenshotVisionProduct[]> {
  const rows = await db
    .prepare(
      `SELECT DISTINCT s.extraction_json FROM lead_screenshots s
         LEFT JOIN lead_screenshot_contacts c ON c.screenshot_id = s.id
        WHERE s.lead_id = ? OR c.lead_id = ?`,
    )
    .bind(leadId, leadId)
    .all<{ extraction_json: string }>()
  const map = new Map<string, ScreenshotVisionProduct>()
  for (const row of rows.results ?? []) {
    const extraction = parse<Partial<ScreenshotExtractionData>>(row.extraction_json, {})
    for (const product of extraction.products ?? []) {
      const key = (product.name ?? '').toLowerCase().trim()
      if (!key) continue
      const existing = map.get(key)
      if (existing) {
        existing.price = existing.price || product.price || ''
        existing.variations = [...new Set([...(existing.variations ?? []), ...(product.variations ?? [])])]
      } else {
        map.set(key, {
          name: product.name,
          price: product.price ?? '',
          category: product.category ?? '',
          variations: product.variations ?? [],
        })
      }
    }
  }
  return [...map.values()]
}

function demoContentForLead(
  lead: LeadIntelRow,
  category: DemoCategoryKey,
  products: ScreenshotVisionProduct[],
  extractionInfo: { deliveryInfo: string; collectionInfo: string; locationConfirmed?: boolean },
): DemoContent {
  const businessName = lead.business_name || 'Your business'
  const demoProducts: DemoProduct[] = products.slice(0, 30).map((product, index) => ({
    name: product.name,
    description: product.variations.length ? `Options: ${product.variations.join(', ')}` : product.category || '',
    price: parsePrice(product.price),
    image: demoPhotoForProduct(category, product.name, index),
  }))
  const location = [lead.branch, lead.location, lead.shopping_mall, lead.town, lead.county]
    .filter((value): value is string => Boolean(value && value.trim()))
    .filter((value, index, list) => list.findIndex((entry) => entry.toLowerCase() === value.toLowerCase()) === index)
    .join(', ')
  const deliveryNote =
    extractionInfo.deliveryInfo || extractionInfo.collectionInfo
      ? [extractionInfo.deliveryInfo, extractionInfo.collectionInfo].filter(Boolean).join(' ')
      : 'Delivery and collection options to be confirmed.'
  return {
    businessName,
    category,
    tagline: `Order online from ${businessName}`,
    heroImage: DEMO_HERO_PHOTOS[category] ?? DEMO_HERO_PHOTOS.restaurant,
    about: `A preview of an online ordering website for ${businessName}.${location ? ` Based in ${location}.` : ''}`,
    products: demoProducts,
    contactPhone: lead.primary_phone,
    location: location || null,
    deliveryNote,
    customCakeForm: category === 'cake-studio' || products.some((product) => /\bcakes?\b/i.test(product.name)),
  }
}

async function extractionMetaForLead(db: D1Database, leadId: string): Promise<{ deliveryInfo: string; collectionInfo: string }> {
  const rows = await db
    .prepare(
      `SELECT DISTINCT s.extraction_json FROM lead_screenshots s
         LEFT JOIN lead_screenshot_contacts c ON c.screenshot_id = s.id
        WHERE s.lead_id = ? OR c.lead_id = ?`,
    )
    .bind(leadId, leadId)
    .all<{ extraction_json: string }>()
  let deliveryInfo = ''
  let collectionInfo = ''
  for (const row of rows.results ?? []) {
    const extraction = parse<Partial<ScreenshotExtractionData>>(row.extraction_json, {})
    if (!deliveryInfo && extraction.deliveryInfo) deliveryInfo = extraction.deliveryInfo
    if (!collectionInfo && extraction.collectionInfo) collectionInfo = extraction.collectionInfo
  }
  return { deliveryInfo, collectionInfo }
}

interface SalesIntelRow {
  lead_id: string
  parent_brand_id: string | null
  branch_location: string | null
  scenario: string
  strategy: string
  intro_text: string
  priority: string
  preview_id: string | null
  audit_id: string | null
  outreach_status: string
  conversion_status: string
  communication_summary: string
  updated_at: string
  created_at: string
  preview_url?: string | null
  preview_status?: string | null
}

async function getSalesIntelRow(db: D1Database, leadId: string): Promise<SalesIntelRow | null> {
  return first<SalesIntelRow>(db, 'SELECT * FROM lead_sales_intelligence WHERE lead_id = ?', leadId)
}

function salesDtoFromRow(row: SalesIntelRow | null): SalesIntelligenceDto | null {
  if (!row) return null
  return {
    leadId: row.lead_id,
    parentBrandId: row.parent_brand_id,
    branchLocation: row.branch_location,
    scenario: row.scenario,
    strategy: row.strategy,
    introText: row.intro_text,
    priority: row.priority,
    previewId: row.preview_id,
    previewUrl: row.preview_url ?? (row.preview_id ? `/demo/${row.preview_id}` : null),
    previewStatus: row.preview_status ?? null,
    auditId: row.audit_id,
    outreachStatus: row.outreach_status,
    conversionStatus: row.conversion_status,
    communicationSummary: parse<Record<string, unknown>>(row.communication_summary, {}),
    updatedAt: row.updated_at,
  }
}

export async function prepareLeadSales(
  env: Env,
  db: D1Database,
  leadId: string,
  triggerScreenshotId: string | null = null,
): Promise<Record<string, unknown>> {
  const lead = await first<LeadIntelRow>(db, 'SELECT * FROM leads WHERE id = ?', leadId)
  if (!lead) return { skipped: true, reason: 'lead_missing' }
  if (lead.archived_at) return { skipped: true, reason: 'archived' }
  if (lead.is_staging === 1 && !lead.primary_phone) return { skipped: true, reason: 'staging_without_phone' }

  // Find the branch's primary phone from the lead row or its contact channels.
  let primaryPhone = lead.primary_phone
  if (!primaryPhone) {
    const channel = await first<{ normalized: string }>(
      db,
      "SELECT normalized FROM lead_contact_channels WHERE lead_id = ? AND kind IN ('phone', 'whatsapp') ORDER BY is_primary DESC, created_at ASC LIMIT 1",
      leadId,
    )
    if (channel?.normalized) {
      primaryPhone = channel.normalized
      try {
        await run(db, 'UPDATE leads SET primary_phone = ?, updated_at = ? WHERE id = ? AND primary_phone IS NULL', primaryPhone, nowIso(), leadId)
      } catch {
        // The unique index protects against a parallel duplicate endpoint.
      }
    }
  }
  lead.primary_phone = primaryPhone ?? null

  // Resolve the website from this lead, its parent brand or a sibling branch.
  let websiteUrl = lead.website_url
  if (!websiteUrl) {
    const channel = await first<{ normalized: string }>(
      db,
      "SELECT normalized FROM lead_contact_channels WHERE lead_id = ? AND kind = 'website' ORDER BY created_at ASC LIMIT 1",
      leadId,
    )
    if (channel?.normalized) websiteUrl = normaliseWebUrl(channel.normalized)?.url ?? null
  }
  if (!websiteUrl && lead.parent_brand_id) {
    const sibling = await first<{ website_url: string }>(
      db,
      'SELECT website_url FROM leads WHERE parent_brand_id = ? AND website_url IS NOT NULL AND archived_at IS NULL ORDER BY created_at ASC LIMIT 1',
      lead.parent_brand_id,
    )
    if (sibling?.website_url) websiteUrl = sibling.website_url
  }
  if (websiteUrl && !lead.website_url) {
    const web = normaliseWebUrl(websiteUrl)
    await run(
      db,
      'UPDATE leads SET website_url = ?, website_domain = ?, updated_at = ? WHERE id = ? AND website_url IS NULL',
      websiteUrl,
      web?.domain ?? null,
      nowIso(),
      leadId,
    )
    lead.website_url = websiteUrl
  }

  // 1. Website audit runs before the first sales introduction is prepared.
  // An existing audit for the same URL is reused so new screenshots do not
  // replace the saved report; changing the website URL triggers a new audit.
  const normalizedWebsite = websiteUrl ? (normaliseWebUrl(websiteUrl)?.url ?? websiteUrl) : null
  let audit = await latestWebsiteAudit(db, leadId)
  const auditedUrl = audit?.requestedUrl ? (normaliseWebUrl(audit.requestedUrl)?.url ?? audit.requestedUrl) : null
  if (!audit || auditedUrl !== normalizedWebsite) {
    audit = await saveWebsiteAudit(db, leadId, await auditWebsite(websiteUrl))
  }
  const websiteStatus =
    audit.classification === 'no_website_discovered'
      ? 'none'
      : audit.classification === 'could_not_be_inspected'
        ? 'unknown'
        : audit.classification === 'strong_online_ordering' || audit.classification === 'reasonably_good'
          ? 'has'
          : 'needs_improvement'
  // Automated audit status updates apply to screenshot-derived leads and to
  // leads whose website status is still unknown. A status recorded by hand on
  // a manually entered lead is preserved; the audit report still stores its
  // own classification for review.
  const managesWebsiteStatus = Boolean(lead.origin_screenshot_id) || !lead.website_status || lead.website_status === 'unknown'
  if (managesWebsiteStatus) {
    await run(db, 'UPDATE leads SET website_status = ?, updated_at = ? WHERE id = ?', websiteStatus, nowIso(), leadId)
  }

  // 2. Personalised preview using only verified products from the screenshots.
  const demoCategory = (mapLeadCategoryToDemo(lead.category ?? '') ?? 'restaurant') as DemoCategoryKey
  const products = await combinedProductsForLead(db, leadId)
  const extractionMeta = await extractionMetaForLead(db, leadId)
  const content = demoContentForLead(lead, demoCategory, products, extractionMeta)
  const existingSales = await getSalesIntelRow(db, leadId)
  let preview: demoRepo.DemoPreviewRow | null = null
  if (existingSales?.preview_id) preview = await demoRepo.getPreview(db, existingSales.preview_id)
  if (preview && ['approved', 'shared'].includes(preview.status)) {
    // Preserve an approved or shared preview.
  } else if (preview) {
    preview = await regeneratePreview(db, 'system', preview.id, { content })
    await demoRepo.updatePreview(db, preview.id, { source: 'screenshot_intelligence', businessName: content.businessName, status: 'pending_review' })
    preview = (await demoRepo.getPreview(db, preview.id)) ?? preview
  } else {
    preview = await generatePreview(db, 'system', leadId, {
      category: demoCategory,
      content,
      source: 'screenshot_intelligence',
      status: 'pending_review',
    })
  }
  const origin = (env.APP_ORIGIN ?? '').trim().replace(/\/+$/, '') || 'https://myrestaurant.cc.cd'
  const previewUrl = preview ? `${origin}/demo/${preview.id}` : null

  // 3. Personalised sales plan/introduction from this exact audit.
  const plan = buildSalesPlan(audit, {
    businessName: lead.business_name || 'your restaurant',
    branch: lead.branch,
    town: lead.town,
    county: lead.county,
    location: lead.location,
    shoppingMall: lead.shopping_mall,
    previewUrl,
  })

  // Optional AI polish of the sales introduction. This enhancement never
  // blocks the sales workflow: if both providers are out of free capacity (or
  // the AI output fails validation), the deterministic personalised message
  // above is kept. This is the only sales-message AI path and goes through the
  // central router.
  let salesMessageProvider: string | null = null
  let salesMessageModel: string | null = null
  if (plan.outreachRecommended) {
    try {
      const capacity = await aiCapacitySummary(env, db)
      if (capacity.available) {
        const generated = await runAiTask(env, db, {
          task: 'sales_message',
          system: 'You write short, honest WhatsApp sales introductions for My Restaurant, which builds websites with online ordering for food businesses in Kenya. My Restaurant messages the business first, so this is an outbound sales introduction. Use ONLY the supplied verified findings. Never call it a demo or a preview; always call it a website. The website has an example menu for now, not the customer real menu, so never say the website has their menu; say example menu. When you mention pricing, use exactly KSh 5,000 setup fee and KSh 5,000 monthly (KSh 10,000 to start: setup plus first month); the website includes online ordering with M-Pesa. Never invent other prices, features, faults or claims. Do not claim a website was tested; describe only the recorded audit. Return JSON only: {"introText": string}. Keep it under 500 characters, friendly, specific, natural and without pressure. Write like a real person texting, sometimes skip the final full stop. No legal or financial advice.',
          prompt: `Business: ${lead.business_name}\nLocation: ${[lead.branch, lead.town, lead.county, lead.location].filter(Boolean).join(', ') || 'not recorded'}\nWebsite audit classification: ${audit.classification}\nRecorded strengths: ${audit.strengths.slice(0, 6).join(' | ') || 'none'}\nRecorded weaknesses: ${audit.weaknesses.slice(0, 6).join(' | ') || 'none'}\nRecommended improvements: ${audit.recommendedImprovements.slice(0, 6).join(' | ') || 'none'}\nWebsite link: ${previewUrl ?? 'none'}\nPricing: setup KSh 5,000, monthly KSh 5,000, KSh 10,000 to start (setup plus first month). Includes online ordering with M-Pesa.\nDeterministic draft to improve (keep its factual limits and do not add unsupported facts):\n${plan.introText}`,
          jsonSchema: {
            type: 'object',
            additionalProperties: false,
            required: ['introText'],
            properties: { introText: { type: 'string' } },
          },
          schemaName: 'forkfast_sales_intro',
          maxOutputTokens: 1200,
          temperature: 0.4,
          leadId,
          screenshotId: triggerScreenshotId,
        })
        const generatedText = generated.json && typeof generated.json === 'object' && typeof (generated.json as { introText?: unknown }).introText === 'string'
          ? (generated.json as { introText: string }).introText.trim().slice(0, 1500)
          : ''
        // Validate that the model did not introduce a phone number, URL or price absent from the draft.
        const unsupported = /https?:\/\//i.test(generatedText) && !(previewUrl && generatedText.includes(previewUrl))
        if (generatedText.length >= 40 && !unsupported) {
          plan.introText = generatedText
          salesMessageProvider = generated.provider
          salesMessageModel = generated.model
        }
      }
    } catch {
      // Deterministic plan remains in place. Optional enhancement never fails the job.
    }
  }

  // 4. Communication only when this contact has its own documented permission.
  const existingCommunication = parse<Record<string, unknown>>(existingSales?.communication_summary, {})
  let outreachStatus = plan.outreachRecommended ? 'not_prepared' : 'not_recommended'
  const communicationSummary: Record<string, unknown> = { ...existingCommunication }
  if (salesMessageProvider) {
    communicationSummary.salesMessageAi = { provider: salesMessageProvider, model: salesMessageModel, reviewedByHuman: false }
  }
  if (plan.outreachRecommended) {
    if (!primaryPhone) {
      outreachStatus = 'blocked_no_phone'
      communicationSummary.reason = 'No valid phone number is recorded for this contact.'
    } else {
      const suppressed = await whatsappRepo.findSuppression(db, primaryPhone)
      const permission = await whatsappPermission(db, leadId)
      if (suppressed) {
        outreachStatus = 'blocked_opted_out'
        communicationSummary.reason = 'This phone number is suppressed, so no message is created or sent.'
      } else if (!permission.ok) {
        outreachStatus = 'blocked_no_permission'
        communicationSummary.reason = permission.detail
      } else {
        const existingOutbound = await first<{ id: string; status: string; conversation_id: string }>(
          db,
          `SELECT m.id, m.status, m.conversation_id FROM whatsapp_messages m
             JOIN whatsapp_conversations c ON c.id = m.conversation_id
            WHERE c.lead_id = ? AND m.direction = 'outbound'
            ORDER BY m.created_at ASC LIMIT 1`,
          leadId,
        )
        if (existingOutbound) {
          outreachStatus = ['sent', 'delivered', 'read'].includes(existingOutbound.status) ? 'sent' : existingOutbound.status === 'queued' ? 'queued' : 'draft_created'
          communicationSummary.whatsappMessageId = existingOutbound.id
          communicationSummary.whatsappConversationId = existingOutbound.conversation_id
        } else {
          try {
            const draft = await createWhatsAppDraft(db, 'system', { leadId, phone: primaryPhone, body: plan.introText, aiGenerated: true })
            communicationSummary.whatsappDraftId = draft.id
            communicationSummary.whatsappConversationId = draft.conversation_id
            communicationSummary.phone = primaryPhone
            outreachStatus = 'draft_created'
            const settings = await readIntelligenceSettings(db)
            if (settings.autoCommunicationEnabled) {
              try {
                const approved = await approveWhatsAppMessage(db, 'system', draft.id)
                await queueWhatsAppSend(db, 'system', approved.id)
                outreachStatus = 'queued'
                communicationSummary.queued = true
                const conv = await whatsappRepo.getConversationRow(db, draft.conversation_id)
                if (conv) {
                  const followups = await scheduleWhatsAppFollowups(db, 'system', conv.id, leadId)
                  communicationSummary.followupIds = followups
                }
              } catch (error) {
                communicationSummary.queued = false
                communicationSummary.sendBlocker = error instanceof Error ? error.message.slice(0, 300) : 'Could not queue the message.'
              }
            } else {
              communicationSummary.queued = false
              communicationSummary.reason = 'Approved-draft automation is off; the draft waits for human approval.'
            }
          } catch (error) {
            outreachStatus = 'draft_failed'
            communicationSummary.error = error instanceof Error ? error.message.slice(0, 300) : 'Could not create the WhatsApp draft.'
          }
        }
      }
    }
  }

  const now = nowIso()
  await run(
    db,
    `INSERT INTO lead_sales_intelligence (
       lead_id, parent_brand_id, branch_location, scenario, strategy, intro_text, priority, preview_id, audit_id,
       outreach_status, conversion_status, communication_summary, updated_at, created_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'new', ?, ?, ?)
     ON CONFLICT (lead_id) DO UPDATE SET
       parent_brand_id = excluded.parent_brand_id,
       branch_location = excluded.branch_location,
       scenario = excluded.scenario,
       strategy = excluded.strategy,
       intro_text = excluded.intro_text,
       priority = excluded.priority,
       preview_id = excluded.preview_id,
       audit_id = excluded.audit_id,
       outreach_status = excluded.outreach_status,
       communication_summary = excluded.communication_summary,
       updated_at = excluded.updated_at`,
    leadId,
    lead.parent_brand_id,
    lead.branch || lead.town || lead.county || lead.location || null,
    plan.scenario,
    plan.strategy,
    plan.introText,
    plan.priority,
    preview?.id ?? null,
    audit.id,
    outreachStatus,
    JSON.stringify(communicationSummary),
    now,
    now,
  )
  await run(db, 'UPDATE leads SET priority = CASE WHEN ? > priority THEN ? ELSE priority END, updated_at = ? WHERE id = ?', plan.priority === 'high' ? 80 : plan.priority === 'medium' ? 50 : 20, plan.priority === 'high' ? 80 : plan.priority === 'medium' ? 50 : 20, now, leadId)

  await recordAudit(db, {
    action: 'intelligence.sales_prepared',
    entityType: 'lead',
    entityId: leadId,
    metadata: {
      triggerScreenshotId,
      auditId: audit.id,
      classification: audit.classification,
      scenario: plan.scenario,
      priority: plan.priority,
      previewId: preview?.id ?? null,
      outreachStatus,
      autoCommunication: outreachStatus === 'queued',
    },
  })
  await recordOutcome(db, {
    leadId,
    outcomeType: 'sales_intelligence_prepared',
    details: { scenario: plan.scenario, priority: plan.priority, classification: audit.classification, auditId: audit.id, previewId: preview?.id ?? null, outreachStatus },
    createdBy: 'system',
  })

  return {
    leadId,
    auditId: audit.id,
    classification: audit.classification,
    scenario: plan.scenario,
    priority: plan.priority,
    previewId: preview?.id ?? null,
    previewUrl,
    outreachStatus,
    introText: plan.introText,
  }
}

export async function getLeadIntelligence(db: D1Database, leadId: string): Promise<LeadIntelligenceResponse> {
  const lead = await getLead(db, leadId)
  if (!lead) throw new ApiError(404, 'not_found', 'That lead does not exist.')
  const row = await first<LeadIntelRow>(db, 'SELECT * FROM leads WHERE id = ?', leadId)
  const brand = row?.parent_brand_id
    ? await first<{ id: string; name: string }>(db, 'SELECT id, name FROM lead_brands WHERE id = ?', row.parent_brand_id)
    : null

  const screenshots = await listScreenshotsForLead(db, leadId)
  const extracted: LeadIntelligenceResponse['extracted'] = {
    businessNames: [],
    brandNames: [],
    categories: [],
    descriptions: [],
    phones: [],
    emails: [],
    websites: [],
    socialProfiles: [],
    locations: [],
    products: [],
    openingHours: [],
    deliveryInfo: [],
    collectionInfo: [],
    promotions: [],
    unclear: [],
    evidence: [],
  }
  const addUnique = <T>(list: T[], value: T, key?: (value: T) => string) => {
    if (key ? !list.some((entry) => key(entry) === key(value)) : !list.includes(value)) list.push(value)
  }
  const phoneLinkRows = await db
    .prepare('SELECT screenshot_id, lead_id, phone FROM lead_screenshot_contacts')
    .all<{ screenshot_id: string; lead_id: string; phone: string }>()
  const phoneLead = new Map<string, string>()
  for (const link of phoneLinkRows.results ?? []) phoneLead.set(`${link.screenshot_id}:${link.phone}`, link.lead_id)

  for (const screenshot of screenshots) {
    const extraction = screenshot.extraction
    if (!extraction) continue
    if (extraction.businessName) addUnique(extracted.businessNames, extraction.businessName)
    if (extraction.brandName) addUnique(extracted.brandNames, extraction.brandName)
    if (extraction.category) addUnique(extracted.categories, extraction.category)
    if (extraction.description) addUnique(extracted.descriptions, extraction.description)
    for (const contact of extraction.contacts) {
      const normalized = normalisePhone(contact.phone)
      if (!normalized) continue
      const linked = phoneLead.get(`${screenshot.id}:${normalized}`) ?? null
      addUnique(
        extracted.phones,
        { phone: normalized, whatsapp: contact.whatsapp, source: screenshot.source, evidence: contact.evidence, leadId: linked, branch: contact.branchName || null },
        (entry) => `${entry.phone}:${entry.leadId ?? ''}`,
      )
    }
    for (const email of extraction.emails) {
      const normalized = normaliseEmail(email)
      if (normalized) addUnique(extracted.emails, normalized)
    }
    for (const website of extraction.websites) {
      const normalized = normaliseWebUrl(website)?.url
      if (normalized) addUnique(extracted.websites, normalized)
    }
    for (const social of extraction.socialProfiles) {
      addUnique(extracted.socialProfiles, social, (entry) => `${entry.platform}:${entry.value}`)
    }
    for (const location of extraction.locations) addUnique(extracted.locations, location, (entry) => JSON.stringify(entry))
    for (const product of extraction.products) addUnique(extracted.products, product, (entry) => entry.name.toLowerCase())
    for (const value of extraction.openingHours) addUnique(extracted.openingHours, value)
    if (extraction.deliveryInfo) addUnique(extracted.deliveryInfo, extraction.deliveryInfo)
    if (extraction.collectionInfo) addUnique(extracted.collectionInfo, extraction.collectionInfo)
    for (const value of extraction.promotions) addUnique(extracted.promotions, value)
    for (const issue of screenshot.unclear) addUnique(extracted.unclear, issue, (entry) => `${entry.field}:${entry.issue}`)
    for (const evidence of screenshot.evidence) addUnique(extracted.evidence, evidence, (entry) => `${entry.field}:${entry.value}`)
  }

  const auditRows = await db
    .prepare('SELECT * FROM website_audits WHERE lead_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 20')
    .bind(leadId)
    .all<Record<string, unknown>>()
  const audits: WebsiteAuditDto[] = []
  for (const auditRow of auditRows.results ?? []) {
    const audit = await latestWebsiteAudit(db, leadId)
    // Reload each row through the same parser by selecting its id when needed.
    if (!audits.some((entry) => entry.id === String(auditRow.id))) {
      const single = await first<Record<string, unknown>>(db, 'SELECT * FROM website_audits WHERE id = ?', String(auditRow.id))
      if (single) audits.push(parseWebsiteAuditRow(single))
    }
    void audit
  }
  // Ensure the newest audit is first even when multiple audits exist.
  audits.sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))

  const salesRow = await first<SalesIntelRow>(
    db,
    `SELECT si.*, dp.preview_url AS preview_url, dp.status AS preview_status
       FROM lead_sales_intelligence si
       LEFT JOIN demo_previews dp ON dp.id = si.preview_id
      WHERE si.lead_id = ?`,
    leadId,
  )

  const siblingRows = row?.parent_brand_id
    ? await db
        .prepare(
          `SELECT l.*, COALESCE(p.status, 'not_obtained') AS permission_status, COALESCE(p.channels, '[]') AS permission_channels,
                  si.priority AS sales_priority, si.scenario, si.preview_id, si.conversion_status,
                  dp.preview_url,
                  (SELECT classification FROM website_audits wa WHERE wa.lead_id = l.id ORDER BY wa.created_at DESC LIMIT 1) AS website_classification,
                  (SELECT id FROM whatsapp_conversations wc WHERE wc.lead_id = l.id ORDER BY wc.updated_at DESC LIMIT 1) AS conversation_id,
                  (SELECT status FROM whatsapp_conversations wc WHERE wc.lead_id = l.id ORDER BY wc.updated_at DESC LIMIT 1) AS conversation_status,
                  (SELECT stage FROM whatsapp_conversations wc WHERE wc.lead_id = l.id ORDER BY wc.updated_at DESC LIMIT 1) AS conversation_stage,
                  EXISTS(SELECT 1 FROM whatsapp_suppressions ws WHERE ws.normalized = REPLACE(l.primary_phone, '+', '')) AS opted_out
             FROM leads l
             LEFT JOIN lead_permissions p ON p.lead_id = l.id
             LEFT JOIN lead_sales_intelligence si ON si.lead_id = l.id
             LEFT JOIN demo_previews dp ON dp.id = si.preview_id
            WHERE l.parent_brand_id = ? AND l.archived_at IS NULL
            ORDER BY l.created_at ASC`,
        )
        .bind(row.parent_brand_id)
        .all<Record<string, unknown>>()
    : await db
        .prepare(
          `SELECT l.*, COALESCE(p.status, 'not_obtained') AS permission_status, COALESCE(p.channels, '[]') AS permission_channels,
                  si.priority AS sales_priority, si.scenario, si.preview_id, si.conversion_status,
                  dp.preview_url,
                  (SELECT classification FROM website_audits wa WHERE wa.lead_id = l.id ORDER BY wa.created_at DESC LIMIT 1) AS website_classification,
                  (SELECT id FROM whatsapp_conversations wc WHERE wc.lead_id = l.id ORDER BY wc.updated_at DESC LIMIT 1) AS conversation_id,
                  (SELECT status FROM whatsapp_conversations wc WHERE wc.lead_id = l.id ORDER BY wc.updated_at DESC LIMIT 1) AS conversation_status,
                  (SELECT stage FROM whatsapp_conversations wc WHERE wc.lead_id = l.id ORDER BY wc.updated_at DESC LIMIT 1) AS conversation_stage,
                  EXISTS(SELECT 1 FROM whatsapp_suppressions ws WHERE ws.normalized = REPLACE(l.primary_phone, '+', '')) AS opted_out
             FROM leads l
             LEFT JOIN lead_permissions p ON p.lead_id = l.id
             LEFT JOIN lead_sales_intelligence si ON si.lead_id = l.id
             LEFT JOIN demo_previews dp ON dp.id = si.preview_id
            WHERE l.id = ?`,
        )
        .bind(leadId)
        .all<Record<string, unknown>>()
  const siblingLeads: IndependentLeadSummary[] = (siblingRows.results ?? []).map((entry) => ({
    id: String(entry.id),
    businessName: String(entry.business_name ?? ''),
    branch: (entry.branch as string | null) ?? null,
    town: (entry.town as string | null) ?? null,
    county: (entry.county as string | null) ?? null,
    location: (entry.location as string | null) ?? null,
    primaryPhone: (entry.primary_phone as string | null) ?? null,
    status: String(entry.status ?? ''),
    permissionStatus: String(entry.permission_status ?? 'not_obtained'),
    permissionChannels: parse<string[]>(entry.permission_channels, []),
    outreachReady: entry.outreach_ready === 1,
    websiteClassification: (entry.website_classification as string | null) ?? null,
    salesPriority: (entry.sales_priority as string | null) ?? null,
    scenario: (entry.scenario as string | null) ?? null,
    previewId: (entry.preview_id as string | null) ?? null,
    previewUrl: (entry.preview_url as string | null) ?? null,
    conversationId: (entry.conversation_id as string | null) ?? null,
    conversationStatus: (entry.conversation_status as string | null) ?? null,
    conversationStage: (entry.conversation_stage as string | null) ?? null,
    optedOut: Boolean(entry.opted_out),
    conversionStatus: (entry.conversion_status as string | null) ?? null,
  }))

  const conversationRows = await db
    .prepare('SELECT id, lead_id, jid, status, stage, unread FROM whatsapp_conversations WHERE lead_id = ? ORDER BY updated_at DESC')
    .bind(leadId)
    .all<{ id: string; lead_id: string; jid: string; status: string; stage: string; unread: number }>()
  const conversations: LeadIntelligenceResponse['conversations'] = []
  for (const conv of conversationRows.results ?? []) {
    const messages = await whatsappRepo.messagesForConversation(db, conv.id)
    const contactPhone = (await whatsappRepo.contactsForLead(db, leadId)).find((entry) => entry.jid === conv.jid)?.phone ?? row?.primary_phone ?? ''
    const suppressed = contactPhone ? await whatsappRepo.findSuppression(db, contactPhone) : null
    conversations.push({
      id: conv.id,
      leadId: conv.lead_id,
      jid: conv.jid,
      status: conv.status,
      stage: conv.stage,
      unread: conv.unread,
      optedOut: Boolean(suppressed),
      messages: messages.map((message) => ({
        id: message.id,
        direction: message.direction,
        status: message.status,
        body: message.body_text,
        createdAt: message.created_at,
        sentAt: message.sent_at,
        deliveredAt: message.delivered_at,
      })),
    })
  }
  const followupRows = await db
    .prepare('SELECT id, conversation_id, sequence, scheduled_at, status FROM whatsapp_followups WHERE lead_id = ? ORDER BY sequence ASC')
    .bind(leadId)
    .all<{ id: string; conversation_id: string; sequence: number; scheduled_at: string; status: string }>()

  const socialChannels = lead.channels.filter((channel) => ['tiktok', 'instagram', 'facebook'].includes(channel.kind))
  const onlinePresence = {
    websites: [...new Set([...(lead.websiteUrl ? [lead.websiteUrl] : []), ...extracted.websites])],
    social: [
      ...socialChannels.map((channel) => ({ kind: channel.kind, value: channel.value })),
      ...extracted.socialProfiles.map((profile) => ({ kind: profile.platform, value: profile.value })),
    ].filter((entry, index, list) => list.findIndex((item) => item.kind === entry.kind && item.value === entry.value) === index),
  }

  return {
    lead: {
      id: lead.id,
      businessName: lead.businessName,
      category: lead.category,
      categoryLabel: lead.categoryLabel,
      parentBrandId: row?.parent_brand_id ?? null,
      parentBrandName: brand?.name ?? null,
      branch: lead.branch,
      location: lead.location,
      town: lead.town,
      county: lead.county,
      shoppingMall: lead.shoppingMall,
      locationConfirmed: row?.location_confirmed === 1,
      websiteUrl: lead.websiteUrl,
      websiteStatus: lead.websiteStatus,
      status: lead.status,
      primaryPhone: row?.primary_phone ?? null,
    },
    business: {
      businessName: lead.businessName,
      category: lead.categoryLabel ?? lead.category,
      description: lead.description,
      parentBrand: brand?.name ?? null,
      branchLocation: [lead.branch, lead.town, lead.county, lead.location].filter(Boolean).join(', ') || null,
    },
    screenshots,
    extracted,
    onlinePresence,
    websiteAudits: audits,
    latestAudit: audits[0] ?? null,
    sales: salesDtoFromRow(salesRow),
    siblingLeads,
    conversations,
    followups: (followupRows.results ?? []).map((followup) => ({
      id: followup.id,
      conversationId: followup.conversation_id,
      sequence: followup.sequence,
      scheduledAt: followup.scheduled_at,
      status: followup.status,
    })),
  }
}

function parseWebsiteAuditRow(row: Record<string, unknown>): WebsiteAuditDto {
  return {
    id: String(row.id),
    leadId: String(row.lead_id),
    requestedUrl: (row.requested_url as string | null) ?? null,
    finalUrl: (row.final_url as string | null) ?? null,
    inspectionDate: String(row.inspection_date),
    classification: row.classification as WebsiteClassification,
    pagesInspected: parse(row.pages_inspected, []),
    strengths: parse(row.strengths, []),
    weaknesses: parse(row.weaknesses, []),
    missingFeatures: parse(row.missing_features, []),
    orderingAssessment: parse(row.ordering_assessment, {}),
    mobileAssessment: parse(row.mobile_assessment, {}),
    designAssessment: parse(row.design_assessment, {}),
    businessInfoAssessment: parse(row.business_info_assessment, {}),
    technicalObservations: parse(row.technical_observations, {}),
    recommendedImprovements: parse(row.recommended_improvements, []),
    evidenceUrls: parse(row.evidence_urls, []),
    limitations: parse(row.limitations, []),
    httpStatus: typeof row.http_status === 'number' ? row.http_status : null,
    createdAt: String(row.created_at),
  }
}

export interface CorrectionInput {
  businessName?: string
  category?: string
  branch?: string
  location?: string
  town?: string
  county?: string
  shoppingMall?: string
  websiteUrl?: string
  confirmLocation?: boolean
}

export async function correctLeadIntelligence(
  db: D1Database,
  leadId: string,
  adminId: string,
  input: CorrectionInput,
): Promise<{ corrected: boolean; changes: Record<string, { from: string | null; to: string | null }> }> {
  const lead = await first<LeadIntelRow>(db, 'SELECT * FROM leads WHERE id = ?', leadId)
  if (!lead) throw new ApiError(404, 'not_found', 'That lead does not exist.')
  const changes: Record<string, { from: string | null; to: string | null }> = {}
  const updates: string[] = []
  const params: unknown[] = []
  const now = nowIso()
  const record = async (field: string, from: string | null, to: string | null) => {
    if (from === to) return
    changes[field] = { from, to }
    await run(
      db,
      'INSERT INTO lead_field_corrections (id, lead_id, field, old_value, new_value, corrected_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
      newId(),
      leadId,
      field,
      from,
      to,
      adminId,
      now,
    )
  }
  const set = async (field: string, column: string, from: string | null, to: string | null) => {
    updates.push(`${column} = ?`)
    params.push(to)
    await record(field, from, to)
  }
  if (typeof input.businessName === 'string' && input.businessName.trim()) {
    const value = input.businessName.trim().slice(0, 200)
    await set('businessName', 'business_name', lead.business_name || null, value)
    updates.push('name_key = ?')
    params.push(nameKey(value))
  }
  if (typeof input.category === 'string' && input.category.trim()) {
    const category = input.category.trim()
    const known = await first<{ slug: string }>(db, "SELECT slug FROM lead_categories WHERE slug = ? AND kind = 'category' AND active = 1", category)
    if (!known) throw new ApiError(422, 'validation_failed', `Unknown category: ${category}`)
    await set('category', 'category', lead.category, category)
  }
  if (typeof input.branch === 'string') await set('branch', 'branch', lead.branch, input.branch.trim().slice(0, 160) || null)
  if (typeof input.location === 'string') await set('location', 'location', lead.location || null, input.location.trim().slice(0, 300))
  if (typeof input.town === 'string') await set('town', 'town', lead.town, input.town.trim().slice(0, 120) || null)
  if (typeof input.county === 'string') await set('county', 'county', lead.county, input.county.trim().slice(0, 120) || null)
  if (typeof input.shoppingMall === 'string') await set('shoppingMall', 'shopping_mall', lead.shopping_mall, input.shoppingMall.trim().slice(0, 160) || null)
  if (typeof input.websiteUrl === 'string') {
    const raw = input.websiteUrl.trim()
    const web = raw ? normaliseWebUrl(raw) : null
    if (raw && !web) throw new ApiError(422, 'validation_failed', 'Enter a valid website address.')
    await set('websiteUrl', 'website_url', lead.website_url, web?.url ?? null)
    updates.push('website_domain = ?')
    params.push(web?.domain ?? null)
    if (web) updates.push("website_status = 'has'")
  }
  if (input.confirmLocation === true) {
    updates.push('location_confirmed = 1')
    await record('locationConfirmed', lead.location_confirmed === 1 ? '1' : '0', '1')
  }
  if (!updates.length) throw new ApiError(422, 'validation_failed', 'No correctable field was supplied.')
  await run(db, `UPDATE leads SET ${updates.join(', ')}, updated_at = ? WHERE id = ?`, ...params, now, leadId)
  return { corrected: true, changes }
}
