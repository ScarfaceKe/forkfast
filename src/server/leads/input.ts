// Turns an untrusted request body into a typed, normalised lead. Validation is
// deliberately forgiving for drafts and strict for anything that claims to be
// qualified or ready for outreach.
import {
  BUSINESS_MODELS,
  CHANNEL_KINDS,
  LEAD_STATUSES,
  PERMISSION_CHANNELS,
  PERMISSION_METHODS,
  PERMISSION_STATUSES,
  RESEARCH_SOURCES,
  VERIFICATION_LEVELS,
  WEBSITE_ISSUES,
  WEBSITE_STATUSES,
  emptyLeadInput,
  normaliseEmail,
  normalisePhone,
  normaliseWebUrl,
  type BusinessModel,
  type ChannelKind,
  type LeadInput,
  type LeadStatus,
  type PermissionInput,
  type PermissionStatus,
  type VerificationLevel,
  type WebsiteStatus,
} from '../../shared/leads'

export type FieldErrors = Record<string, string>

const str = (value: unknown, max = 500): string => (typeof value === 'string' ? value.trim().slice(0, max) : '')
const nullable = (value: unknown, max = 500): string | null => {
  const text = str(value, max)
  return text ? text : null
}
const oneOf = <T extends string>(value: unknown, allowed: readonly T[], fallback: T): T =>
  typeof value === 'string' && allowed.includes(value as T) ? (value as T) : fallback
const stringList = (value: unknown, allowed?: readonly string[], max = 30): string[] => {
  if (!Array.isArray(value)) return []
  const out: string[] = []
  for (const item of value.slice(0, max)) {
    if (typeof item !== 'string') continue
    const text = item.trim().slice(0, 120)
    if (!text) continue
    if (allowed && !allowed.includes(text)) continue
    if (!out.includes(text)) out.push(text)
  }
  return out
}

export interface ParsedLead {
  input: LeadInput
  errors: FieldErrors
  /** Normalised channel values, ready to insert. */
  channels: { kind: ChannelKind; value: string; normalized: string; isPrimary: boolean; verified: boolean }[]
}

const statusValues = LEAD_STATUSES.map((entry) => entry.value)
const websiteValues = WEBSITE_STATUSES.map((entry) => entry.value)
const modelValues = BUSINESS_MODELS.map((entry) => entry.value)
const verificationValues = VERIFICATION_LEVELS.map((entry) => entry.value)

export function parseLeadInput(body: unknown): ParsedLead {
  const source = (body ?? {}) as Record<string, unknown>
  const errors: FieldErrors = {}
  const input = emptyLeadInput()

  input.businessName = str(source.businessName, 200)
  input.category = nullable(source.category, 80)
  input.subcategory = nullable(source.subcategory, 80)
  input.description = str(source.description, 4000)
  input.businessModel = oneOf(source.businessModel, modelValues, 'unknown' as BusinessModel)
  input.offerings = stringList(source.offerings)
  input.location = str(source.location, 300)
  input.town = nullable(source.town, 120)
  input.county = nullable(source.county, 120)
  input.shoppingMall = nullable(source.shoppingMall, 160)
  input.branch = nullable(source.branch, 160)

  const maps = normaliseWebUrl(nullable(source.mapsUrl, 1000))
  if (nullable(source.mapsUrl, 1000) && !maps) errors.mapsUrl = 'Enter a valid Google Maps link.'
  input.mapsUrl = maps?.url ?? null

  const websiteStatus = oneOf(source.websiteStatus, websiteValues, 'unknown' as WebsiteStatus)
  input.websiteStatus = websiteStatus
  const website = normaliseWebUrl(nullable(source.websiteUrl, 1000))
  if (nullable(source.websiteUrl, 1000) && !website) errors.websiteUrl = 'Enter a valid website address.'
  input.websiteUrl = website?.url ?? null
  input.websiteIssues = stringList(source.websiteIssues, WEBSITE_ISSUES)
  if (input.websiteStatus === 'needs_improvement' && input.websiteIssues.length === 0) {
    errors.websiteIssues = 'Choose at least one reason the website needs improvement.'
  }

  // --- Channels -----------------------------------------------------------
  const channels: ParsedLead['channels'] = []
  const seen = new Set<string>()
  const rawChannels = Array.isArray(source.channels) ? source.channels.slice(0, 20) : []
  for (const raw of rawChannels) {
    if (!raw || typeof raw !== 'object') continue
    const channel = raw as Record<string, unknown>
    const kind = oneOf(channel.kind, CHANNEL_KINDS, 'phone' as ChannelKind)
    const value = str(channel.value, 320)
    if (!value) continue
    let normalized: string | null = null
    if (kind === 'phone' || kind === 'whatsapp') normalized = normalisePhone(value)
    else if (kind === 'email') normalized = normaliseEmail(value)
    else {
      const web = normaliseWebUrl(value)
      normalized = web?.url ?? null
    }
    if (!normalized) {
      errors[`channel.${kind}`] = kind === 'email' ? 'Enter a valid email address.' : kind === 'phone' || kind === 'whatsapp' ? 'Enter a valid Kenyan phone number.' : 'Enter a valid link.'
      continue
    }
    const key = `${kind}:${normalized}`
    if (seen.has(key)) continue
    seen.add(key)
    channels.push({
      kind,
      // Store and display the canonical form: +2547XXXXXXXX / +2541XXXXXXXX.
      value: normalized,
      normalized,
      isPrimary: channel.isPrimary === true,
      verified: channel.verified === true,
    })
  }
  input.channels = channels.map(({ kind, value, isPrimary, verified }) => ({ kind, value, isPrimary, verified }))

  // --- Contacts -----------------------------------------------------------
  const rawContacts = Array.isArray(source.contacts) ? source.contacts.slice(0, 10) : []
  input.contacts = rawContacts
    .map((raw) => {
      const contact = (raw ?? {}) as Record<string, unknown>
      return {
        name: str(contact.name, 160),
        position: nullable(contact.position, 160),
        phone: nullable(contact.phone, 40),
        email: nullable(contact.email, 320),
        preferredChannel: nullable(contact.preferredChannel, 40),
      }
    })
    .filter((contact) => contact.name)

  input.sources = stringList(source.sources, RESEARCH_SOURCES, 12)
  input.sourceUrl = normaliseWebUrl(nullable(source.sourceUrl, 1000))?.url ?? null
  input.verification = oneOf(source.verification, verificationValues, 'unverified' as VerificationLevel)
  input.physicallyVisited = source.physicallyVisited === true
  input.contacted = source.contacted === true
  input.notes = str(source.notes, 4000)

  if (Array.isArray(source.facts)) {
    input.facts = source.facts
      .slice(0, 20)
      .map((raw) => {
        const fact = (raw ?? {}) as Record<string, unknown>
        return {
          key: str(fact.key, 80),
          value: str(fact.value, 1000),
          provenance: oneOf(fact.provenance, verificationValues, 'unverified' as VerificationLevel),
          sourceUrl: normaliseWebUrl(nullable(fact.sourceUrl, 1000))?.url ?? null,
        }
      })
      .filter((fact) => fact.key && fact.value)
  }

  input.status = oneOf(source.status, statusValues, 'draft' as LeadStatus)
  input.priority = Math.max(0, Math.min(Number(source.priority ?? 0) || 0, 100))
  input.duplicateAcknowledged = source.duplicateAcknowledged === true

  if (input.businessName.length > 200) errors.businessName = 'Keep the business name under 200 characters.'
  if (input.category && !input.subcategory) input.subcategory = null

  return { input, errors, channels }
}

export function parsePermissionInput(body: unknown): { input: PermissionInput; errors: FieldErrors } {
  const source = (body ?? {}) as Record<string, unknown>
  const errors: FieldErrors = {}
  const statusValues = PERMISSION_STATUSES.map((entry) => entry.value)
  const status = oneOf(source.status, statusValues, 'not_obtained' as PermissionStatus)

  const channels = (Array.isArray(source.channels) ? source.channels : []).filter((value): value is 'email' | 'whatsapp' | 'phone' =>
    typeof value === 'string' && (PERMISSION_CHANNELS as readonly string[]).includes(value),
  )
  const uniqueChannels = [...new Set(channels)]

  if (status === 'email' && !uniqueChannels.includes('email')) uniqueChannels.push('email')
  if (status === 'whatsapp' && !uniqueChannels.includes('whatsapp')) uniqueChannels.push('whatsapp')
  if (status === 'phone' && !uniqueChannels.includes('phone')) uniqueChannels.push('phone')
  if (status === 'do_not_contact') uniqueChannels.length = 0

  const method = nullable(source.method, 200)
  if (status !== 'not_obtained' && status !== 'do_not_contact' && !method) {
    errors.method = 'Record how permission was obtained.'
  }
  if (method && !PERMISSION_METHODS.includes(method as (typeof PERMISSION_METHODS)[number]) && method !== 'Other documented permission') {
    // Free-text methods are allowed; the preset list is a convenience.
  }

  const obtainedAt = nullable(source.obtainedAt, 40)
  if (obtainedAt && Number.isNaN(Date.parse(obtainedAt))) errors.obtainedAt = 'Enter a valid date.'

  return {
    input: {
      status,
      channels: uniqueChannels,
      obtainedAt: obtainedAt ? new Date(obtainedAt).toISOString() : null,
      method,
      evidence: nullable(source.evidence, 2000),
      withdrawn: source.withdrawn === true,
    },
    errors,
  }
}
