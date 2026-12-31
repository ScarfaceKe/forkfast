// Lead persistence. Every query for the lead system lives here, next to the
// audit trail it feeds, and all multi-table writes are one D1 batch so a lead
// can never be left with half its channels or facts.
import {
  isQualified,
  nameKey,
  normalisePhone,
  permissionAllowsOutreach,
  statusProblem,
  type DuplicateCandidate,
  type LeadAttachmentDto,
  type LeadChannelDto,
  type LeadDetail,
  type LeadInput,
  type LeadListResponse,
  type LeadNoteDto,
  type LeadPermissionDto,
  type LeadStats,
  type LeadStatus,
  type PermissionChannel,
  type PermissionInput,
  type PermissionStatus,
  type VerificationLevel,
} from '../../shared/leads'
import { all, first, newId, nowIso, parseJson, run } from '../db/client'
import type { ParsedLead } from './input'

export class LeadValidationError extends Error {
  readonly errors: Record<string, string>
  constructor(errors: Record<string, string>, message = 'Please check the highlighted fields.') {
    super(message)
    this.name = 'LeadValidationError'
    this.errors = errors
  }
}

export class LeadDuplicateError extends Error {
  readonly candidates: DuplicateCandidate[]
  constructor(candidates: DuplicateCandidate[]) {
    super('This looks like a business that is already registered.')
    this.name = 'LeadDuplicateError'
    this.candidates = candidates
  }
}

interface LeadRow {
  id: string
  business_name: string
  name_key: string
  category: string | null
  category_label?: string | null
  subcategory: string | null
  description: string
  business_model: LeadInput['businessModel']
  offerings: string
  website_status: LeadDetail['websiteStatus']
  website_url: string | null
  website_domain: string | null
  website_issues: string
  location: string
  town: string | null
  county: string | null
  shopping_mall: string | null
  branch: string | null
  maps_url: string | null
  status: LeadStatus
  qualification: 'incomplete' | 'qualified'
  outreach_ready: number
  sources: string
  source_url: string | null
  verification: VerificationLevel
  physically_visited: number
  contacted: number
  priority: number
  archived_at: string | null
  duplicate_of: string | null
  created_by: string
  created_at: string
  updated_at: string
  channel_kinds?: string | null
  permission_status?: PermissionStatus | null
}

interface ChannelRow {
  id: string
  kind: LeadChannelDto['kind']
  value: string
  normalized: string
  is_primary: number
  verified: number
}

const EMPTY_PERMISSION: LeadPermissionDto = {
  status: 'not_obtained',
  channels: [],
  obtainedAt: null,
  method: null,
  evidence: null,
  obtainedBy: null,
  withdrawnAt: null,
  updatedAt: null,
}

const toChannel = (row: ChannelRow): LeadChannelDto => ({
  id: row.id,
  kind: row.kind,
  value: row.value,
  normalized: row.normalized,
  isPrimary: row.is_primary === 1,
  verified: row.verified === 1,
})

function toListItem(row: LeadRow): LeadDetail {
  return {
    id: row.id,
    businessName: row.business_name,
    category: row.category,
    categoryLabel: row.category_label ?? null,
    subcategory: row.subcategory,
    town: row.town,
    county: row.county,
    shoppingMall: row.shopping_mall,
    branch: row.branch,
    websiteStatus: row.website_status,
    status: row.status,
    qualification: row.qualification,
    outreachReady: row.outreach_ready === 1,
    permissionStatus: row.permission_status ?? 'not_obtained',
    channelKinds: (row.channel_kinds ?? '').split(',').filter(Boolean),
    priority: row.priority,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    description: row.description,
    businessModel: row.business_model,
    offerings: parseJson<string[]>(row.offerings, []),
    offeringLabels: [],
    websiteUrl: row.website_url,
    websiteDomain: row.website_domain,
    websiteIssues: parseJson<string[]>(row.website_issues, []),
    location: row.location,
    mapsUrl: row.maps_url,
    sources: parseJson<string[]>(row.sources, []),
    sourceUrl: row.source_url,
    verification: row.verification,
    physicallyVisited: row.physically_visited === 1,
    contacted: row.contacted === 1,
    archivedAt: row.archived_at,
    duplicateOf: row.duplicate_of,
    createdBy: row.created_by,
    channels: [],
    contacts: [],
    attachments: [],
    notes: [],
    facts: [],
    permission: { ...EMPTY_PERMISSION },
  }
}

interface ChannelFacts {
  hasWhatsApp: boolean
  hasEmail: boolean
}

export function channelFacts(channels: { kind: string; verified: boolean }[]): ChannelFacts {
  return {
    hasWhatsApp: channels.some((channel) => channel.kind === 'whatsapp' && channel.verified),
    hasEmail: channels.some((channel) => channel.kind === 'email'),
  }
}

export interface LeadFlags {
  qualified: boolean
  outreachReady: boolean
}

export function leadFlags(
  input: Pick<LeadInput, 'businessName' | 'location' | 'town'>,
  channels: { kind: string; verified: boolean }[],
  permission: Pick<LeadPermissionDto, 'status' | 'channels' | 'withdrawnAt'>,
): LeadFlags {
  const facts = channelFacts(channels)
  const qualified = isQualified({
    businessName: input.businessName,
    location: input.location,
    town: input.town,
    hasWhatsApp: facts.hasWhatsApp,
    hasEmail: facts.hasEmail,
  })
  const outreachReady = qualified && permissionAllowsOutreach(permission.status, permission.channels, permission.withdrawnAt)
  return { qualified, outreachReady }
}

/** Classification slugs come from the database, so new ones need no code change. */
export async function classificationErrors(db: D1Database, input: LeadInput): Promise<Record<string, string>> {
  const errors: Record<string, string> = {}
  const row = (slug: string) =>
    first<{ slug: string; parent_slug: string | null }>(db, 'SELECT slug, parent_slug FROM lead_categories WHERE slug = ? AND active = 1', slug)

  if (input.category) {
    const category = await row(input.category)
    if (!category) errors.category = 'Choose a known business category.'
    else if (input.subcategory) {
      const subcategory = await row(input.subcategory)
      if (!subcategory || subcategory.parent_slug !== input.category) errors.subcategory = 'Choose a subcategory that belongs to the selected category.'
    }
  } else if (input.subcategory) {
    errors.subcategory = 'Choose a category before its subcategory.'
  }

  for (const offering of input.offerings) {
    const speciality = await row(offering)
    if (!speciality) errors.offerings = 'One of the selected specialities is not recognised.'
  }
  return errors
}

function leadValues(input: LeadInput, flags: LeadFlags, adminId: string, now: string) {
  const websiteDomain = input.websiteUrl ? new URL(input.websiteUrl).hostname.replace(/^www\./i, '').toLowerCase() : null
  return {
    business_name: input.businessName,
    name_key: nameKey(input.businessName),
    category: input.category,
    subcategory: input.subcategory,
    description: input.description,
    business_model: input.businessModel,
    offerings: JSON.stringify(input.offerings),
    website_status: input.websiteStatus,
    website_url: input.websiteUrl,
    website_domain: websiteDomain,
    website_issues: JSON.stringify(input.websiteIssues),
    location: input.location,
    town: input.town,
    county: input.county,
    shopping_mall: input.shoppingMall,
    branch: input.branch,
    maps_url: input.mapsUrl,
    status: input.status,
    qualification: flags.qualified ? 'qualified' : 'incomplete',
    outreach_ready: flags.outreachReady ? 1 : 0,
    sources: JSON.stringify(input.sources),
    source_url: input.sourceUrl,
    verification: input.verification,
    physically_visited: input.physicallyVisited ? 1 : 0,
    contacted: input.contacted ? 1 : 0,
    priority: input.priority,
    duplicate_of: null,
    created_by: adminId,
    updated_at: now,
  }
}

function childStatements(
  db: D1Database,
  leadId: string,
  parsed: ParsedLead,
  adminId: string,
  now: string,
): D1PreparedStatement[] {
  const statements: D1PreparedStatement[] = []
  for (const channel of parsed.channels) {
    statements.push(
      db
        .prepare(
          'INSERT INTO lead_contact_channels (id, lead_id, kind, value, normalized, is_primary, verified, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
        )
        .bind(newId(), leadId, channel.kind, channel.value.slice(0, 320), channel.normalized, channel.isPrimary ? 1 : 0, channel.verified ? 1 : 0, now),
    )
  }
  for (const contact of parsed.input.contacts) {
    statements.push(
      db
        .prepare('INSERT INTO lead_contacts (id, lead_id, name, position, phone, email, preferred_channel, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
        .bind(newId(), leadId, contact.name, contact.position, contact.phone, contact.email, contact.preferredChannel, now),
    )
  }
  for (const fact of parsed.input.facts) {
    statements.push(
      db
        .prepare(
          'INSERT INTO lead_facts (id, lead_id, key, value, provenance, source_url, recorded_by, recorded_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
        )
        .bind(newId(), leadId, fact.key, fact.value, fact.provenance, fact.sourceUrl, adminId, now, now),
    )
  }
  if (parsed.input.notes?.trim()) {
    statements.push(
      db
        .prepare("INSERT INTO lead_notes (id, lead_id, kind, body, source, source_url, author_admin_id, created_at) VALUES (?, ?, 'research', ?, ?, ?, ?, ?)")
        .bind(newId(), leadId, parsed.input.notes.trim(), parsed.input.sources[0] ?? null, parsed.input.sourceUrl, adminId, now),
    )
  }
  return statements
}

export async function createLead(
  db: D1Database,
  adminId: string,
  parsed: ParsedLead,
  options: { forceDuplicate?: boolean } = {},
): Promise<LeadDetail> {
  const errors = { ...parsed.errors, ...(await classificationErrors(db, parsed.input)) }
  if (Object.keys(errors).length) throw new LeadValidationError(errors)

  const permission: Pick<LeadPermissionDto, 'status' | 'channels' | 'withdrawnAt'> = { status: 'not_obtained', channels: [], withdrawnAt: null }
  const flags = leadFlags(parsed.input, parsed.channels, permission)
  const problem = statusProblem(parsed.input.status, {
    businessName: parsed.input.businessName,
    location: parsed.input.location,
    town: parsed.input.town,
    hasWhatsApp: channelFacts(parsed.channels).hasWhatsApp,
    hasEmail: channelFacts(parsed.channels).hasEmail,
    qualified: flags.qualified,
    permissionStatus: 'not_obtained',
    permissionChannels: [],
  })
  if (problem) throw new LeadValidationError({ status: problem })

  if (!parsed.input.duplicateAcknowledged && !options.forceDuplicate) {
    const candidates = await findDuplicates(db, parsed)
    if (candidates.length) throw new LeadDuplicateError(candidates)
  }

  const now = nowIso()
  const id = newId()
  const values = leadValues(parsed.input, flags, adminId, now)
  const statements: D1PreparedStatement[] = [
    db
      .prepare(
        `INSERT INTO leads (id, business_name, name_key, category, subcategory, description, business_model, offerings,
            website_status, website_url, website_domain, website_issues, location, town, county, shopping_mall, branch,
            maps_url, status, qualification, outreach_ready, sources, source_url, verification, physically_visited,
            contacted, priority, duplicate_of, created_by, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        id,
        values.business_name,
        values.name_key,
        values.category,
        values.subcategory,
        values.description,
        values.business_model,
        values.offerings,
        values.website_status,
        values.website_url,
        values.website_domain,
        values.website_issues,
        values.location,
        values.town,
        values.county,
        values.shopping_mall,
        values.branch,
        values.maps_url,
        values.status,
        values.qualification,
        values.outreach_ready,
        values.sources,
        values.source_url,
        values.verification,
        values.physically_visited,
        values.contacted,
        values.priority,
        values.duplicate_of,
        values.created_by,
        now,
        now,
      ),
    db
      .prepare("INSERT INTO lead_permissions (lead_id, status, channels, created_at, updated_at) VALUES (?, 'not_obtained', '[]', ?, ?)")
      .bind(id, now, now),
    ...childStatements(db, id, parsed, adminId, now),
  ]
  await db.batch(statements)
  const created = await getLead(db, id)
  if (!created) throw new Error('Lead insert did not produce a row.')
  return created
}

export async function updateLead(
  db: D1Database,
  leadId: string,
  adminId: string,
  parsed: ParsedLead,
  options: { forceDuplicate?: boolean } = {},
): Promise<LeadDetail | null> {
  const existing = await first<{ id: string }>(db, 'SELECT id FROM leads WHERE id = ?', leadId)
  if (!existing) return null

  const errors = { ...parsed.errors, ...(await classificationErrors(db, parsed.input)) }
  if (Object.keys(errors).length) throw new LeadValidationError(errors)

  const permission = await getPermission(db, leadId)
  const flags = leadFlags(parsed.input, parsed.channels, permission)
  const facts = channelFacts(parsed.channels)
  const problem = statusProblem(parsed.input.status, {
    businessName: parsed.input.businessName,
    location: parsed.input.location,
    town: parsed.input.town,
    hasWhatsApp: facts.hasWhatsApp,
    hasEmail: facts.hasEmail,
    qualified: flags.qualified,
    permissionStatus: permission.status,
    permissionChannels: permission.channels,
    permissionWithdrawnAt: permission.withdrawnAt,
  })
  if (problem) throw new LeadValidationError({ status: problem })

  if (!parsed.input.duplicateAcknowledged && !options.forceDuplicate) {
    const candidates = await findDuplicates(db, parsed, leadId)
    if (candidates.length) throw new LeadDuplicateError(candidates)
  }

  const now = nowIso()
  const values = leadValues(parsed.input, flags, adminId, now)
  const archivedAt = parsed.input.status === 'archived' ? now : null
  const statements: D1PreparedStatement[] = [
    db
      .prepare(
        `UPDATE leads SET business_name = ?, name_key = ?, category = ?, subcategory = ?, description = ?, business_model = ?,
            offerings = ?, website_status = ?, website_url = ?, website_domain = ?, website_issues = ?, location = ?, town = ?,
            county = ?, shopping_mall = ?, branch = ?, maps_url = ?, status = ?, qualification = ?, outreach_ready = ?,
            sources = ?, source_url = ?, verification = ?, physically_visited = ?, contacted = ?, priority = ?,
            archived_at = ?, updated_at = ?
          WHERE id = ?`,
      )
      .bind(
        values.business_name,
        values.name_key,
        values.category,
        values.subcategory,
        values.description,
        values.business_model,
        values.offerings,
        values.website_status,
        values.website_url,
        values.website_domain,
        values.website_issues,
        values.location,
        values.town,
        values.county,
        values.shopping_mall,
        values.branch,
        values.maps_url,
        values.status,
        values.qualification,
        values.outreach_ready,
        values.sources,
        values.source_url,
        values.verification,
        values.physically_visited,
        values.contacted,
        values.priority,
        archivedAt,
        now,
        leadId,
      ),
    db.prepare('DELETE FROM lead_contact_channels WHERE lead_id = ?').bind(leadId),
    db.prepare('DELETE FROM lead_contacts WHERE lead_id = ?').bind(leadId),
    db.prepare('DELETE FROM lead_facts WHERE lead_id = ?').bind(leadId),
    ...childStatements(db, leadId, parsed, adminId, now),
  ]
  await db.batch(statements)
  return getLead(db, leadId)
}

export async function getPermission(db: D1Database, leadId: string): Promise<LeadPermissionDto> {
  const row = await first<{
    status: PermissionStatus
    channels: string
    obtained_at: string | null
    method: string | null
    evidence: string | null
    obtained_by: string | null
    withdrawn_at: string | null
    updated_at: string | null
  }>(db, 'SELECT * FROM lead_permissions WHERE lead_id = ?', leadId)
  if (!row) return { ...EMPTY_PERMISSION }
  return {
    status: row.status,
    channels: parseJson<PermissionChannel[]>(row.channels, []),
    obtainedAt: row.obtained_at,
    method: row.method,
    evidence: row.evidence,
    obtainedBy: row.obtained_by,
    withdrawnAt: row.withdrawn_at,
    updatedAt: row.updated_at,
  }
}

export async function updatePermission(
  db: D1Database,
  leadId: string,
  adminId: string,
  permission: PermissionInput,
): Promise<LeadDetail | null> {
  const lead = await first<LeadRow>(db, 'SELECT * FROM leads WHERE id = ?', leadId)
  if (!lead) return null

  const channelRows = await all<ChannelRow>(db, 'SELECT * FROM lead_contact_channels WHERE lead_id = ?', leadId)
  const facts = channelFacts(channelRows.map((row) => ({ kind: row.kind, verified: row.verified === 1 })))
  const qualified = isQualified({
    businessName: lead.business_name,
    location: lead.location,
    town: lead.town,
    hasWhatsApp: facts.hasWhatsApp,
    hasEmail: facts.hasEmail,
  })
  const withdrawnAt = permission.withdrawn ? nowIso() : null
  const outreachReady =
    qualified && permissionAllowsOutreach(permission.status, permission.channels, withdrawnAt)

  const statusProblemNow = statusProblem(lead.status, {
    businessName: lead.business_name,
    location: lead.location,
    town: lead.town,
    hasWhatsApp: facts.hasWhatsApp,
    hasEmail: facts.hasEmail,
    qualified,
    permissionStatus: permission.status,
    permissionChannels: permission.channels,
    permissionWithdrawnAt: withdrawnAt,
  })
  if (statusProblemNow) {
    throw new LeadValidationError({
      status: `Recorded, but this lead cannot stay in "${lead.status.replace(/_/g, ' ')}": ${statusProblemNow}`,
    })
  }

  const now = nowIso()
  await db.batch([
    db
      .prepare(
        `INSERT INTO lead_permissions (lead_id, status, channels, obtained_at, method, evidence, obtained_by, withdrawn_at, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (lead_id) DO UPDATE SET status = excluded.status, channels = excluded.channels, obtained_at = excluded.obtained_at,
           method = excluded.method, evidence = excluded.evidence, obtained_by = excluded.obtained_by,
           withdrawn_at = excluded.withdrawn_at, updated_at = excluded.updated_at`,
      )
      .bind(
        leadId,
        permission.status,
        JSON.stringify(permission.channels),
        permission.status === 'not_obtained' || permission.status === 'do_not_contact' ? null : permission.obtainedAt,
        permission.method,
        permission.evidence,
        permission.status === 'not_obtained' || permission.status === 'do_not_contact' ? null : adminId,
        withdrawnAt,
        now,
        now,
      ),
    db.prepare('UPDATE leads SET qualification = ?, outreach_ready = ?, updated_at = ? WHERE id = ?').bind(
      qualified ? 'qualified' : 'incomplete',
      outreachReady ? 1 : 0,
      now,
      leadId,
    ),
  ])
  return getLead(db, leadId)
}

export async function changeLeadStatus(
  db: D1Database,
  leadId: string,
  status: LeadStatus,
): Promise<{ lead: LeadDetail | null; problem: string | null }> {
  const lead = await first<LeadRow>(db, 'SELECT * FROM leads WHERE id = ?', leadId)
  if (!lead) return { lead: null, problem: null }
  const channelRows = await all<ChannelRow>(db, 'SELECT * FROM lead_contact_channels WHERE lead_id = ?', leadId)
  const permission = await getPermission(db, leadId)
  const facts = channelFacts(channelRows.map((row) => ({ kind: row.kind, verified: row.verified === 1 })))
  const qualified = isQualified({
    businessName: lead.business_name,
    location: lead.location,
    town: lead.town,
    hasWhatsApp: facts.hasWhatsApp,
    hasEmail: facts.hasEmail,
  })
  const problem = statusProblem(status, {
    businessName: lead.business_name,
    location: lead.location,
    town: lead.town,
    hasWhatsApp: facts.hasWhatsApp,
    hasEmail: facts.hasEmail,
    qualified,
    permissionStatus: permission.status,
    permissionChannels: permission.channels,
    permissionWithdrawnAt: permission.withdrawnAt,
  })
  if (problem) return { lead: null, problem }

  const now = nowIso()
  await run(
    db,
    'UPDATE leads SET status = ?, qualification = ?, archived_at = ?, updated_at = ? WHERE id = ?',
    status,
    qualified ? 'qualified' : 'incomplete',
    status === 'archived' ? (lead.archived_at ?? now) : null,
    now,
    leadId,
  )
  return { lead: await getLead(db, leadId), problem: null }
}

export async function archiveLead(db: D1Database, leadId: string): Promise<LeadDetail | null> {
  const lead = await first<{ status: LeadStatus }>(db, 'SELECT status FROM leads WHERE id = ?', leadId)
  if (!lead) return null
  const now = nowIso()
  await run(
    db,
    "UPDATE leads SET previous_status = CASE WHEN status = 'archived' THEN previous_status ELSE status END, status = 'archived', archived_at = ?, updated_at = ? WHERE id = ?",
    now,
    now,
    leadId,
  )
  return getLead(db, leadId)
}

/** Restores the status the lead had before it was archived. */
export async function restoreLead(db: D1Database, leadId: string): Promise<LeadDetail | null> {
  const lead = await first<{ previous_status: string | null }>(db, 'SELECT previous_status FROM leads WHERE id = ?', leadId)
  if (!lead) return null
  const now = nowIso()
  await run(
    db,
    "UPDATE leads SET status = COALESCE(previous_status, 'new'), archived_at = NULL, previous_status = NULL, updated_at = ? WHERE id = ?",
    now,
    leadId,
  )
  return getLead(db, leadId)
}

export async function addLeadNote(
  db: D1Database,
  leadId: string,
  adminId: string,
  note: { body: string; kind: 'research' | 'note'; source: string | null; sourceUrl: string | null },
): Promise<LeadNoteDto | null> {
  const exists = await first<{ id: string }>(db, 'SELECT id FROM leads WHERE id = ?', leadId)
  if (!exists) return null
  const row: LeadNoteDto = {
    id: newId(),
    kind: note.kind,
    body: note.body.slice(0, 4000),
    source: note.source,
    sourceUrl: note.sourceUrl,
    authorAdminId: adminId,
    createdAt: nowIso(),
  }
  await run(
    db,
    'INSERT INTO lead_notes (id, lead_id, kind, body, source, source_url, author_admin_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    row.id,
    leadId,
    row.kind,
    row.body,
    row.source,
    row.sourceUrl,
    adminId,
    row.createdAt,
  )
  await run(db, 'UPDATE leads SET updated_at = ? WHERE id = ?', row.createdAt, leadId)
  return row
}

export async function getLead(db: D1Database, leadId: string): Promise<LeadDetail | null> {
  const row = await first<LeadRow>(
    db,
    `SELECT l.*, c.label AS category_label,
            (SELECT GROUP_CONCAT(DISTINCT ch.kind) FROM lead_contact_channels ch WHERE ch.lead_id = l.id) AS channel_kinds,
            p.status AS permission_status
       FROM leads l
       LEFT JOIN lead_categories c ON c.slug = l.category AND c.kind = 'category'
       LEFT JOIN lead_permissions p ON p.lead_id = l.id
      WHERE l.id = ?`,
    leadId,
  )
  if (!row) return null

  const [channels, shopRows, contacts, attachments, notes, facts, permission, specialities] = await Promise.all([
    all<ChannelRow>(db, 'SELECT * FROM lead_contact_channels WHERE lead_id = ? ORDER BY is_primary DESC, created_at ASC', leadId),
    all<{ phone: string; branch: string }>(db, "SELECT phone, branch FROM whatsapp_contacts WHERE lead_id = ? AND branch <> ''", leadId),
    all<{ id: string; name: string; position: string | null; phone: string | null; email: string | null; preferred_channel: string | null }>(
      db,
      'SELECT * FROM lead_contacts WHERE lead_id = ? ORDER BY created_at ASC',
      leadId,
    ),
    all<{
      id: string
      category: string
      original_filename: string
      content_type: string
      size_bytes: number
      description: string | null
      uploaded_by: string
      created_at: string
    }>(db, 'SELECT * FROM lead_attachments WHERE lead_id = ? ORDER BY created_at DESC', leadId),
    all<{ id: string; kind: 'research' | 'note'; body: string; source: string | null; source_url: string | null; author_admin_id: string; created_at: string }>(
      db,
      'SELECT * FROM lead_notes WHERE lead_id = ? ORDER BY created_at DESC LIMIT 100',
      leadId,
    ),
    all<{ id: string; key: string; value: string; provenance: VerificationLevel; source_url: string | null; recorded_at: string }>(
      db,
      'SELECT * FROM lead_facts WHERE lead_id = ? ORDER BY key ASC',
      leadId,
    ),
    getPermission(db, leadId),
    all<{ slug: string; label: string }>(db, "SELECT slug, label FROM lead_categories WHERE kind = 'speciality'"),
  ])

  const specialityLabels = new Map(specialities.map((entry) => [entry.slug, entry.label]))
  const shopByPhone = new Map(shopRows.map((entry) => [entry.phone.replace(/\D+/g, ''), entry.branch]))
  const detail = toListItem(row)
  detail.offeringLabels = detail.offerings.map((slug) => specialityLabels.get(slug) ?? slug.replace(/_/g, ' '))
  detail.channels = channels.map((channel) => ({
    ...toChannel(channel),
    shopLabel:
      channel.kind === 'whatsapp' || channel.kind === 'phone'
        ? shopByPhone.get(channel.normalized.replace(/\D+/g, '')) ?? null
        : null,
  }))
  detail.contacts = contacts.map((contact) => ({
    id: contact.id,
    name: contact.name,
    position: contact.position,
    phone: contact.phone,
    email: contact.email,
    preferredChannel: contact.preferred_channel,
  }))
  detail.attachments = attachments.map(
    (attachment): LeadAttachmentDto => ({
      id: attachment.id,
      category: attachment.category,
      originalFilename: attachment.original_filename,
      contentType: attachment.content_type,
      sizeBytes: attachment.size_bytes,
      description: attachment.description,
      uploadedBy: attachment.uploaded_by,
      createdAt: attachment.created_at,
      previewable: attachment.content_type.startsWith('image/'),
    }),
  )
  detail.notes = notes.map((note) => ({
    id: note.id,
    kind: note.kind,
    body: note.body,
    source: note.source,
    sourceUrl: note.source_url,
    authorAdminId: note.author_admin_id,
    createdAt: note.created_at,
  }))
  detail.facts = facts.map((fact) => ({
    id: fact.id,
    key: fact.key,
    value: fact.value,
    provenance: fact.provenance,
    sourceUrl: fact.source_url,
    recordedAt: fact.recorded_at,
  }))
  detail.permission = permission
  return detail
}

export interface LeadListFilters {
  q?: string
  category?: string
  subcategory?: string
  county?: string
  town?: string
  mall?: string
  websiteStatus?: string
  status?: string
  permission?: string
  readiness?: string
  addedFrom?: string
  addedTo?: string
  sort?: string
  page?: number
  pageSize?: number
  includeArchived?: boolean
}

const SORTS: Record<string, string> = {
  newest: 'l.created_at DESC',
  oldest: 'l.created_at ASC',
  name: 'l.business_name COLLATE NOCASE ASC',
  updated: 'l.updated_at DESC',
  priority: 'l.priority DESC, l.updated_at DESC',
}

export async function listLeads(db: D1Database, filters: LeadListFilters): Promise<LeadListResponse> {
  const page = Math.max(1, Math.floor(filters.page ?? 1))
  const pageSize = Math.max(1, Math.min(Math.floor(filters.pageSize ?? 20), 100))
  const where: string[] = []
  const params: unknown[] = []

  if (filters.status === 'archived') filters.includeArchived = true
  if (!filters.includeArchived) where.push('l.archived_at IS NULL')

  if (filters.q?.trim()) {
    const term = filters.q.trim()
    const like = `%${term.toLowerCase()}%`
    const clause = [
      'lower(l.business_name) LIKE ?',
      "lower(COALESCE(l.town, '')) LIKE ?",
      "lower(COALESCE(l.county, '')) LIKE ?",
      'lower(l.location) LIKE ?',
      "lower(COALESCE(l.shopping_mall, '')) LIKE ?",
      "lower(COALESCE(l.website_url, '')) LIKE ?",
      "EXISTS (SELECT 1 FROM lead_contact_channels ch WHERE ch.lead_id = l.id AND (ch.normalized LIKE ? OR lower(ch.value) LIKE ?))",
    ]
    // Eight placeholders across seven comparisons.
    params.push(like, like, like, like, like, like, like, like)
    // A number written the local way (0733…) still matches its +254 form, and
    // the other way round, as an alternative to the text matches above.
    const phone = normalisePhone(term)
    if (phone) {
      clause.push('EXISTS (SELECT 1 FROM lead_contact_channels chp WHERE chp.lead_id = l.id AND chp.normalized = ?)')
      params.push(phone)
    }
    where.push(`(${clause.join(' OR ')})`)
  }

  for (const [key, column] of [
    ['category', 'l.category'],
    ['subcategory', 'l.subcategory'],
    ['county', 'l.county'],
    ['town', 'l.town'],
    ['mall', 'l.shopping_mall'],
    ['websiteStatus', 'l.website_status'],
    ['status', 'l.status'],
  ] as const) {
    const value = filters[key]
    if (value?.trim()) {
      where.push(`${column} = ?`)
      params.push(value.trim())
    }
  }

  if (filters.permission?.trim()) {
    where.push("COALESCE(p.status, 'not_obtained') = ?")
    params.push(filters.permission.trim())
  }
  if (filters.readiness === 'ready') where.push('l.outreach_ready = 1')
  if (filters.readiness === 'not_ready') where.push('l.outreach_ready = 0')
  if (filters.readiness === 'qualified') where.push("l.qualification = 'qualified'")
  if (filters.readiness === 'unqualified') where.push("l.qualification = 'incomplete'")
  if (filters.addedFrom) {
    where.push('l.created_at >= ?')
    params.push(filters.addedFrom)
  }
  if (filters.addedTo) {
    where.push('l.created_at <= ?')
    params.push(filters.addedTo)
  }

  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : ''
  const orderSql = SORTS[filters.sort ?? 'newest'] ?? SORTS.newest
  const from = 'FROM leads l LEFT JOIN lead_categories c ON c.slug = l.category AND c.kind = \'category\' LEFT JOIN lead_permissions p ON p.lead_id = l.id'

  const [rows, totalRow] = await Promise.all([
    all<LeadRow>(
      db,
      `SELECT l.*, c.label AS category_label,
              (SELECT GROUP_CONCAT(DISTINCT ch.kind) FROM lead_contact_channels ch WHERE ch.lead_id = l.id) AS channel_kinds,
              COALESCE(p.status, 'not_obtained') AS permission_status
         ${from} ${whereSql} ORDER BY ${orderSql} LIMIT ? OFFSET ?`,
      ...params,
      pageSize,
      (page - 1) * pageSize,
    ),
    first<{ n: number }>(db, `SELECT COUNT(*) AS n ${from} ${whereSql}`, ...params),
  ])

  const total = totalRow?.n ?? 0
  return {
    leads: rows.map((row) => {
      const item = toListItem(row)
      return {
        id: item.id,
        businessName: item.businessName,
        category: item.category,
        categoryLabel: item.categoryLabel,
        subcategory: item.subcategory,
        town: item.town,
        county: item.county,
        shoppingMall: item.shoppingMall,
        branch: item.branch,
        websiteStatus: item.websiteStatus,
        status: item.status,
        qualification: item.qualification,
        outreachReady: item.outreachReady,
        permissionStatus: item.permissionStatus,
        channelKinds: item.channelKinds,
        priority: item.priority,
        createdAt: item.createdAt,
        updatedAt: item.updatedAt,
      }
    }),
    total,
    page,
    pageSize,
    pages: Math.max(1, Math.ceil(total / pageSize)),
  }
}

export async function leadStats(db: D1Database): Promise<LeadStats> {
  const row = await first<{
    total: number
    draft: number
    new_leads: number
    no_website: number
    needs_improvement: number
    awaiting_research: number
    qualified: number
    permission_documented: number
    ready_for_outreach: number
  }>(
    db,
    `SELECT COUNT(*) AS total,
            SUM(CASE WHEN l.status = 'draft' THEN 1 ELSE 0 END) AS draft,
            SUM(CASE WHEN l.status = 'new' THEN 1 ELSE 0 END) AS new_leads,
            SUM(CASE WHEN l.website_status = 'none' THEN 1 ELSE 0 END) AS no_website,
            SUM(CASE WHEN l.website_status = 'needs_improvement' THEN 1 ELSE 0 END) AS needs_improvement,
            SUM(CASE WHEN l.status IN ('research_pending', 'research_in_progress') THEN 1 ELSE 0 END) AS awaiting_research,
            SUM(CASE WHEN l.qualification = 'qualified' THEN 1 ELSE 0 END) AS qualified,
            SUM(CASE WHEN COALESCE(p.status, 'not_obtained') <> 'not_obtained' THEN 1 ELSE 0 END) AS permission_documented,
            SUM(CASE WHEN l.outreach_ready = 1 THEN 1 ELSE 0 END) AS ready_for_outreach
       FROM leads l LEFT JOIN lead_permissions p ON p.lead_id = l.id
      WHERE l.archived_at IS NULL`,
  )

  const byCategory = await all<{ slug: string; label: string | null; count: number }>(
    db,
    `SELECT l.category AS slug, c.label AS label, COUNT(*) AS count
       FROM leads l LEFT JOIN lead_categories c ON c.slug = l.category AND c.kind = 'category'
      WHERE l.archived_at IS NULL AND l.category IS NOT NULL
      GROUP BY l.category ORDER BY count DESC, c.label ASC`,
  )

  return {
    total: row?.total ?? 0,
    draft: row?.draft ?? 0,
    newLeads: row?.new_leads ?? 0,
    noWebsite: row?.no_website ?? 0,
    needsImprovement: row?.needs_improvement ?? 0,
    awaitingResearch: row?.awaiting_research ?? 0,
    qualified: row?.qualified ?? 0,
    permissionDocumented: row?.permission_documented ?? 0,
    readyForOutreach: row?.ready_for_outreach ?? 0,
    byCategory: byCategory.map((entry) => ({ slug: entry.slug, label: entry.label ?? entry.slug, count: entry.count })),
  }
}

/**
 * Candidate duplicates, never automatic merges. Matches on the normalised name,
 * any shared phone/WhatsApp/email, the website domain, or a similar name in the
 * same town. Branches stay separate records unless a person decides otherwise.
 */
export async function findDuplicates(
  db: D1Database,
  parsed: Pick<ParsedLead, 'input' | 'channels'>,
  excludeId?: string,
): Promise<DuplicateCandidate[]> {
  const key = nameKey(parsed.input.businessName)
  const domain = parsed.input.websiteUrl ? new URL(parsed.input.websiteUrl).hostname.replace(/^www\./i, '').toLowerCase() : null
  const normalized = parsed.channels.map((channel) => channel.normalized)
  const phoneLike = normalized.filter((value) => value.startsWith('+254'))
  const town = parsed.input.town?.trim() ?? null
  const mall = parsed.input.shoppingMall?.trim() ?? null

  if (!key && !normalized.length && !domain) return []

  const clauses: string[] = []
  const params: unknown[] = []
  if (key) {
    clauses.push('l.name_key = ?')
    params.push(key)
  }
  if (domain) {
    clauses.push('l.website_domain = ?')
    params.push(domain)
  }
  if (town) {
    clauses.push("lower(COALESCE(l.town, '')) = lower(?)")
    params.push(town)
  }
  if (mall) {
    clauses.push("lower(COALESCE(l.shopping_mall, '')) = lower(?)")
    params.push(mall)
  }
  if (normalized.length) {
    clauses.push(
      `EXISTS (SELECT 1 FROM lead_contact_channels ch WHERE ch.lead_id = l.id AND ch.normalized IN (${normalized.map(() => '?').join(', ')}))`,
    )
    params.push(...normalized)
  }

  if (!clauses.length) return []

  const rows = await all<{
    id: string
    business_name: string
    name_key: string
    town: string | null
    county: string | null
    branch: string | null
    status: LeadStatus
    updated_at: string
    website_domain: string | null
    shopping_mall: string | null
  }>(
    db,
    `SELECT l.id, l.business_name, l.name_key, l.town, l.county, l.branch, l.status, l.updated_at, l.website_domain, l.shopping_mall
       FROM leads l
      WHERE l.archived_at IS NULL ${excludeId ? 'AND l.id <> ?' : ''} AND (${clauses.join(' OR ')})
      LIMIT 25`,
    ...(excludeId ? [excludeId] : []),
    ...params,
  )
  if (!rows.length) return []

  const channelsByLead = new Map<string, ChannelRow[]>()
  const ids = rows.map((row) => row.id)
  const channelRows = await all<ChannelRow & { lead_id: string }>(
    db,
    `SELECT * FROM lead_contact_channels WHERE lead_id IN (${ids.map(() => '?').join(', ')})`,
    ...ids,
  )
  for (const channel of channelRows) {
    const list = channelsByLead.get(channel.lead_id) ?? []
    list.push(channel)
    channelsByLead.set(channel.lead_id, list)
  }

  const candidates: DuplicateCandidate[] = []
  for (const row of rows) {
    const reasons: string[] = []
    if (key && row.name_key === key) reasons.push('Same normalised business name')
    const otherChannels = channelsByLead.get(row.id) ?? []
    const sharedPhone = phoneLike.some((value) => otherChannels.some((channel) => channel.kind === 'phone' && channel.normalized === value))
    if (sharedPhone) reasons.push('Same phone number')
    const sharedWhatsApp = phoneLike.some((value) => otherChannels.some((channel) => channel.kind === 'whatsapp' && channel.normalized === value))
    if (sharedWhatsApp) reasons.push('Same WhatsApp number')
    const emails = normalized.filter((value) => value.includes('@'))
    if (emails.some((value) => otherChannels.some((channel) => channel.kind === 'email' && channel.normalized === value))) {
      reasons.push('Same email address')
    }
    if (domain && row.website_domain === domain) reasons.push('Same website domain')
    // Never treat a missing or very short name as "similar": includes('')
    // would otherwise match every lead in the same town.
    if (town && row.town && row.town.toLowerCase() === town.toLowerCase() && row.name_key !== key && key.length >= 3 && row.name_key.length >= 3) {
      if (row.name_key.includes(key) || key.includes(row.name_key)) reasons.push('Similar name in the same town')
    }

    if (reasons.length) {
      candidates.push({
        id: row.id,
        businessName: row.business_name || 'Untitled lead',
        town: row.town,
        county: row.county,
        branch: row.branch,
        status: row.status,
        updatedAt: row.updated_at,
        reasons,
      })
    }
  }
  return candidates.sort((a, b) => b.reasons.length - a.reasons.length || a.businessName.localeCompare(b.businessName))
}

export async function leadCategories(db: D1Database) {
  return all<{ slug: string; label: string; kind: 'category' | 'subcategory' | 'speciality'; parent_slug: string | null }>(
    db,
    'SELECT slug, label, kind, parent_slug FROM lead_categories WHERE active = 1 ORDER BY kind, sort_order, label',
  )
}
