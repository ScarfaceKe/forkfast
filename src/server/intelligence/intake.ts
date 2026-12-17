// One flexible entry point for incomplete business information. Only one
// meaningful starting point is required. Strong duplicates are merged into the
// existing lead instead of creating a second record, and the lead is queued for
// autonomous research when the engine is enabled.
import type { Env } from '../env'
import type { IntakeResponse } from '../../shared/intelligence'
import { normaliseWebUrl, nameKey } from '../../shared/leads'
import { all, first, newId, nowIso, run } from '../db/client'
import { ApiError } from '../http/errors'
import { storeAttachment } from '../leads/attachments'
import { parseLeadInput } from '../leads/input'
import { createLead, findDuplicates, getLead, LeadValidationError } from '../leads/repository'
import { createResearchJob, findActiveResearchJob } from '../research/repository'
import { recordOutcome } from './repository'
import { ensureSchedulerQueued } from './scheduler'
import { readIntelligenceSettings } from './settings'

const str = (value: unknown, max = 1000): string => (typeof value === 'string' ? value.trim().slice(0, max) : '')
const stringList = (value: unknown, max = 20): string[] => {
  if (Array.isArray(value)) return value.map((entry) => str(entry, 120)).filter(Boolean).slice(0, max)
  if (typeof value === 'string') {
    return value
      .split(/[,\n;]+/)
      .map((entry) => entry.trim().slice(0, 120))
      .filter(Boolean)
      .slice(0, max)
  }
  return []
}

function platformUrl(kind: 'tiktok' | 'instagram' | 'facebook', raw: string): string | null {
  const value = raw.trim()
  if (!value) return null
  const web = normaliseWebUrl(value)
  if (web) return web.url
  const handle = value.replace(/^@/, '').replace(/^\/+/, '')
  if (!handle || !/^[a-zA-Z0-9._-]+$/.test(handle)) return null
  if (kind === 'tiktok') return `https://www.tiktok.com/@${handle}`
  if (kind === 'instagram') return `https://www.instagram.com/${handle}/`
  return `https://www.facebook.com/${handle}`
}

/** Maps any accepted intake field into the existing lead input shape. */
export function intakeToLeadBody(raw: Record<string, unknown>): { body: Record<string, unknown>; startingPoint: string | null; knownProducts: string[]; receivedFields: string[] } {
  const received: string[] = []
  const channels: { kind: string; value: string; verified?: boolean }[] = []
  const addChannel = (kind: string, value: unknown, verified = false) => {
    const text = str(value, 1000)
    if (!text) return
    channels.push({ kind, value: text, verified })
    if (!received.includes(kind)) received.push(kind)
  }
  addChannel('phone', raw.phone ?? raw.phoneNumber, true)
  addChannel('whatsapp', raw.whatsapp ?? raw.whatsAppNumber, true)
  addChannel('email', raw.email, true)
  for (const phone of stringList(raw.phones ?? raw.phoneNumbers, 10)) addChannel('phone', phone, true)

  const tiktok = str(raw.tiktok ?? raw.tiktokUrl ?? raw.tiktokProfile, 1000)
  if (tiktok) {
    const url = platformUrl('tiktok', tiktok)
    if (url) channels.push({ kind: 'tiktok', value: url })
    received.push('tiktok')
  }
  const instagram = str(raw.instagram ?? raw.instagramUrl ?? raw.instagramProfile, 1000)
  if (instagram) {
    const url = platformUrl('instagram', instagram)
    if (url) channels.push({ kind: 'instagram', value: url })
    received.push('instagram')
  }
  const facebook = str(raw.facebook ?? raw.facebookUrl ?? raw.facebookPage, 1000)
  if (facebook) {
    const url = platformUrl('facebook', facebook)
    if (url) channels.push({ kind: 'facebook', value: url })
    received.push('facebook')
  }

  if (Array.isArray(raw.channels)) {
    for (const entry of raw.channels.slice(0, 20)) {
      if (!entry || typeof entry !== 'object') continue
      const channel = entry as Record<string, unknown>
      const kind = str(channel.kind, 30)
      const value = str(channel.value, 1000)
      if (!kind || !value) continue
      channels.push({ kind, value, verified: channel.verified === true })
      if (!received.includes(kind)) received.push(kind)
    }
  }

  const websiteUrl = normaliseWebUrl(str(raw.websiteUrl ?? raw.website, 1000))?.url ?? null
  if (websiteUrl) {
    channels.push({ kind: 'website', value: websiteUrl })
    received.push('website')
  }
  const mapsUrl = normaliseWebUrl(str(raw.mapsUrl ?? raw.googleMapsUrl ?? raw.maps, 1000))?.url ?? null
  if (mapsUrl) received.push('maps')

  const knownProducts = stringList(raw.knownProducts ?? raw.products ?? raw.offeringsText ?? raw.offeringLabels, 30)
  if (knownProducts.length) received.push('products')
  const description = str(raw.description ?? raw.notes, 4000)
  if (description) received.push('description')
  const businessName = str(raw.businessName ?? raw.name, 200)
  if (businessName) received.push('businessName')
  const location = str(raw.location ?? raw.area, 300)
  const town = str(raw.town ?? raw.city, 120)
  const county = str(raw.county, 120)
  const shoppingMall = str(raw.shoppingMall ?? raw.mall, 160)
  const branch = str(raw.branch, 160)
  const locationBits = [location, town, county, shoppingMall, branch].filter(Boolean)
  if (locationBits.length) received.push('location')
  if (str(raw.category, 80)) received.push('category')

  // Keep product words in the description so the evidence scanner can read
  // them without requiring speciality slugs the administrator may not know.
  const productText = knownProducts.length ? `Known products: ${knownProducts.join(', ')}.` : ''
  const combinedDescription = [description, productText].filter(Boolean).join(' ').slice(0, 4000)

  const body: Record<string, unknown> = {
    businessName,
    category: str(raw.category, 80) || null,
    subcategory: str(raw.subcategory, 80) || null,
    description: combinedDescription,
    location,
    town: town || null,
    county: county || null,
    shoppingMall: shoppingMall || null,
    branch: branch || null,
    mapsUrl,
    websiteUrl,
    websiteStatus: websiteUrl ? 'has' : raw.websiteStatus === 'none' ? 'none' : 'unknown',
    channels,
    notes: str(raw.notes, 4000),
    sources: [],
    status: 'new',
    priority: Math.max(0, Math.min(Number(raw.priority ?? 0) || 0, 100)),
    duplicateAcknowledged: raw.duplicateAcknowledged === true,
  }

  const sourceNames: string[] = []
  if (tiktok) sourceNames.push('TikTok')
  if (instagram) sourceNames.push('Instagram')
  if (facebook) sourceNames.push('Facebook')
  if (mapsUrl) sourceNames.push('Google Maps')
  if (websiteUrl) sourceNames.push('Business website')
  body.sources = sourceNames

  let startingPoint: string | null = null
  const candidates: [string, unknown][] = [
    ['TikTok profile', tiktok],
    ['Instagram profile', instagram],
    ['Facebook page', facebook],
    ['Google Maps link', mapsUrl],
    ['Business website', websiteUrl],
    ['WhatsApp number', raw.whatsapp ?? raw.whatsAppNumber],
    ['Phone number', raw.phone ?? raw.phoneNumber],
    ['Email address', raw.email],
    ['Business name', businessName],
    ['Known products', knownProducts.join(', ')],
    ['Product description', description],
    ['Location', locationBits.join(', ')],
  ]
  for (const [label, value] of candidates) {
    if (typeof value === 'string' && value.trim()) {
      startingPoint = `${label}: ${value.trim().slice(0, 120)}`
      break
    }
  }
  if (!startingPoint && channels.length) startingPoint = `Channel: ${channels[0].kind}`
  return { body, startingPoint, knownProducts, receivedFields: received }
}

async function validCategory(db: D1Database, slug: string | null): Promise<boolean> {
  if (!slug) return true
  const row = await first<{ slug: string }>(db, "SELECT slug FROM lead_categories WHERE slug = ? AND kind = 'category' AND active = 1", slug)
  return Boolean(row)
}

async function findStrongDuplicate(db: D1Database, parsed: ReturnType<typeof parseLeadInput>, excludeId?: string): Promise<{ id: string; reason: string } | null> {
  const normalized = parsed.channels.map((channel) => channel.normalized).filter(Boolean)
  const domain = parsed.input.websiteUrl ? new URL(parsed.input.websiteUrl).hostname.replace(/^www\./i, '').toLowerCase() : null
  if (domain) {
    const row = await first<{ id: string }>(
      db,
      'SELECT id FROM leads WHERE id <> ? AND archived_at IS NULL AND website_domain = ? LIMIT 1',
      excludeId ?? '',
      domain,
    )
    if (row) return { id: row.id, reason: 'Same website domain' }
  }
  if (normalized.length) {
    const row = await first<{ lead_id: string; kind: string; normalized: string }>(
      db,
      `SELECT c.lead_id, c.kind, c.normalized
         FROM lead_contact_channels c
         JOIN leads l ON l.id = c.lead_id
        WHERE l.archived_at IS NULL AND l.id <> ? AND c.normalized IN (${normalized.map(() => '?').join(', ')})
        ORDER BY c.created_at ASC LIMIT 1`,
      excludeId ?? '',
      ...normalized,
    )
    if (row) return { id: row.lead_id, reason: `Same ${row.kind} identifier (${row.normalized})` }
  }
  return null
}

async function mergeIntoLead(
  db: D1Database,
  env: Env,
  adminId: string,
  existingId: string,
  parsed: ReturnType<typeof parseLeadInput>,
  raw: Record<string, unknown>,
  files: File[],
): Promise<{ leadId: string; addedChannels: number; attachments: number }> {
  const existing = await getLead(db, existingId)
  if (!existing) throw new ApiError(404, 'not_found', 'The existing lead to merge into does not exist.')
  const now = nowIso()
  const input = parsed.input
  const updates: string[] = []
  const params: unknown[] = []
  const setIf = (column: string, value: unknown) => {
    updates.push(`${column} = ?`)
    params.push(value)
  }
  if (!existing.businessName && input.businessName) {
    setIf('business_name', input.businessName)
    setIf('name_key', nameKey(input.businessName))
  }
  if (!existing.category && input.category) setIf('category', input.category)
  if (!existing.subcategory && input.subcategory) setIf('subcategory', input.subcategory)
  if (!existing.location && input.location) setIf('location', input.location)
  if (!existing.town && input.town) setIf('town', input.town)
  if (!existing.county && input.county) setIf('county', input.county)
  if (!existing.shoppingMall && input.shoppingMall) setIf('shopping_mall', input.shoppingMall)
  if (!existing.branch && input.branch) setIf('branch', input.branch)
  if (!existing.mapsUrl && input.mapsUrl) setIf('maps_url', input.mapsUrl)
  if (!existing.websiteUrl && input.websiteUrl) {
    setIf('website_url', input.websiteUrl)
    setIf('website_domain', new URL(input.websiteUrl).hostname.replace(/^www\./i, '').toLowerCase())
    setIf('website_status', 'has')
  }
  if (input.description && !existing.description.includes(input.description)) {
    setIf('description', [existing.description, input.description].filter(Boolean).join('\n').slice(0, 4000))
  }
  if (input.businessModel !== 'unknown' && existing.businessModel === 'unknown') setIf('business_model', input.businessModel)
  if (input.priority > existing.priority) setIf('priority', input.priority)
  setIf('autonomous', 1)
  setIf('updated_at', now)
  await run(db, `UPDATE leads SET ${updates.join(', ')} WHERE id = ?`, ...params, existingId)

  // Only add channels that were not already recorded.
  let addedChannels = 0
  for (const channel of parsed.channels) {
    try {
      const changes = await run(
        db,
        'INSERT OR IGNORE INTO lead_contact_channels (id, lead_id, kind, value, normalized, is_primary, verified, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
        newId(),
        existingId,
        channel.kind,
        channel.value.slice(0, 320),
        channel.normalized,
        channel.isPrimary ? 1 : 0,
        channel.verified ? 1 : 0,
        now,
      )
      addedChannels += changes
    } catch {
      // Ignore duplicate channel races.
    }
  }
  if (input.notes?.trim()) {
    await run(
      db,
      "INSERT INTO lead_notes (id, lead_id, kind, body, source, source_url, author_admin_id, created_at) VALUES (?, ?, 'research', ?, 'intake merge', NULL, ?, ?)",
      newId(),
      existingId,
      input.notes.trim().slice(0, 4000),
      adminId,
      now,
    )
  } else if (input.description?.trim()) {
    await run(
      db,
      "INSERT INTO lead_notes (id, lead_id, kind, body, source, source_url, author_admin_id, created_at) VALUES (?, ?, 'research', ?, 'intake merge', NULL, ?, ?)",
      newId(),
      existingId,
      `Additional intake information: ${input.description.trim().slice(0, 3800)}`,
      adminId,
      now,
    )
  }
  let attachments = 0
  for (const file of files) {
    try {
      const category = file.type.startsWith('image/') ? 'social_screenshot' : 'document'
      await storeAttachment(env, existingId, adminId, file, category, 'Uploaded with a merged intake submission.')
      attachments += 1
    } catch {
      // A missing attachment binding should not lose the lead merge.
    }
  }
  void raw
  return { leadId: existingId, addedChannels, attachments }
}

export interface IntakeOptions {
  files?: File[]
  mergeInto?: string | null
}

export async function submitIntake(
  env: Env,
  db: D1Database,
  adminId: string,
  raw: Record<string, unknown>,
  options: IntakeOptions = {},
): Promise<IntakeResponse> {
  const mapped = intakeToLeadBody(raw)
  if (!mapped.startingPoint) {
    throw new ApiError(422, 'starting_point_required', 'Provide at least one useful starting point: a profile URL, website, phone, email, business name, product description or location.')
  }

  let body = mapped.body
  // Unknown category labels are kept as text instead of rejecting a useful lead.
  const rawCategory = typeof body.category === 'string' ? body.category : null
  if (rawCategory && !(await validCategory(db, rawCategory))) {
    body = {
      ...body,
      category: null,
      description: [str(body.description), `Category supplied: ${rawCategory}.`].filter(Boolean).join(' ').slice(0, 4000),
    }
  }
  // Known speciality slugs may be sent through knownProducts; keep only valid
  // slugs in offerings and put free-text products in the description.
  const parsed = parseLeadInput(body)
  if (parsed.errors.businessName || parsed.errors.location || parsed.errors.description) {
    throw new ApiError(422, 'validation_failed', 'Some fields could not be read.', { fieldErrors: parsed.errors })
  }

  let leadId: string | null = null
  let merged = false
  let mergeReason = ''
  let mergeCandidates: Awaited<ReturnType<typeof findDuplicates>> = []
  void mergeCandidates

  if (options.mergeInto) {
    const target = await first<{ id: string }>(db, 'SELECT id FROM leads WHERE id = ?', options.mergeInto)
    if (!target) throw new ApiError(404, 'not_found', 'The lead selected for merging does not exist.')
    const result = await mergeIntoLead(db, env, adminId, target.id, parsed, raw, options.files ?? [])
    leadId = result.leadId
    merged = true
    mergeReason = 'merged into explicitly selected lead'
  } else {
    const strong = await findStrongDuplicate(db, parsed)
    if (strong) {
      const result = await mergeIntoLead(db, env, adminId, strong.id, parsed, raw, options.files ?? [])
      leadId = result.leadId
      merged = true
      mergeReason = strong.reason
    } else {
      mergeCandidates = await findDuplicates(db, parsed)
      const acknowledged = raw.duplicateAcknowledged === true
      if (mergeCandidates.length && !acknowledged) {
        throw new ApiError(409, 'possible_duplicate', 'This looks like a business that is already registered. Merge into an existing lead or acknowledge that this is a separate branch.', {
          candidates: mergeCandidates,
        })
      }
      try {
        const created = await createLead(db, adminId, parsed, { forceDuplicate: acknowledged })
        leadId = created.id
      } catch (error) {
        if (error instanceof LeadValidationError) {
          throw new ApiError(422, 'validation_failed', error.message, { fieldErrors: error.errors })
        }
        throw error
      }
      await run(db, 'UPDATE leads SET autonomous = 1, status = ?, updated_at = ? WHERE id = ?', 'new', nowIso(), leadId)
      let attachments = 0
      for (const file of options.files ?? []) {
        try {
          const category = file.type.startsWith('image/') ? 'social_screenshot' : 'document'
          await storeAttachment(env, leadId, adminId, file, category, 'Uploaded with an intake submission.')
          attachments += 1
        } catch {
          // Keep the lead even if an attachment could not be stored.
        }
      }
      void attachments
    }
  }

  const now = nowIso()
  await run(
    db,
    'INSERT INTO intake_submissions (id, lead_id, starting_point, raw_input, merged, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
    newId(),
    leadId!,
    mapped.startingPoint,
    JSON.stringify({ ...raw, files: (options.files ?? []).map((file) => ({ name: file.name, type: file.type, size: file.size })) }).slice(0, 20_000),
    merged ? 1 : 0,
    adminId,
    now,
  )
  if (merged) {
    await recordOutcome(db, {
      leadId: leadId!,
      outcomeType: 'duplicate_merged',
      details: { reason: mergeReason, startingPoint: mapped.startingPoint },
      createdBy: adminId,
    })
  }

  // Queue autonomous research unless the engine or research is paused.
  let researchJobId: string | null = null
  let researchQueued = false
  const settings = await readIntelligenceSettings(db)
  if (settings.engineEnabled && settings.researchEnabled) {
    const active = await findActiveResearchJob(db, leadId!)
    if (active) {
      researchJobId = active.id
      researchQueued = true
    } else {
      const prior = await first<{ n: number }>(db, 'SELECT COUNT(*) AS n FROM research_jobs WHERE lead_id = ?', leadId!)
      const createdJob = await createResearchJob(db, {
        leadId: leadId!,
        adminId,
        kind: (prior?.n ?? 0) > 0 ? 'refresh' : 'initial',
      })
      researchJobId = createdJob.job.id
      researchQueued = createdJob.created
      if (createdJob.created) {
        await run(db, "UPDATE leads SET status = 'research_pending', updated_at = ? WHERE id = ? AND status IN ('draft', 'new')", nowIso(), leadId!)
        try {
          await ensureSchedulerQueued(db)
        } catch {
          // The research job is durable; the next tick can start the scheduler.
        }
      }
    }
  }

  const leadIdFinal = leadId!
  const lead = await getLead(db, leadIdFinal)
  if (!lead) throw new ApiError(500, 'lead_missing', 'The lead could not be read after intake.')
  return {
    leadId: lead.id,
    merged,
    researchJobId,
    researchQueued,
    lead: { id: lead.id, businessName: lead.businessName, status: lead.status, category: lead.category },
    startingPoint: mapped.startingPoint,
  }
}

/** Small helper used by tests and the dashboard to list intake history. */
export async function listIntakeSubmissions(db: D1Database, leadId: string) {
  return all<{ id: string; starting_point: string; merged: number; created_by: string | null; created_at: string }>(
    db,
    'SELECT id, starting_point, merged, created_by, created_at FROM intake_submissions WHERE lead_id = ? ORDER BY created_at DESC LIMIT 20',
    leadId,
  )
}

