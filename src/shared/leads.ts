// Shared lead vocabulary and rules. Type-only plus pure functions, safe to use
// on both the Worker and the dashboard: the server is still the only place a
// lead is validated, but the form can apply the same rules before it submits.

export const LEAD_STATUSES = [
  { value: 'draft', label: 'Draft', tone: 'neutral' },
  { value: 'new', label: 'New', tone: 'blue' },
  { value: 'research_pending', label: 'Research pending', tone: 'amber' },
  { value: 'research_in_progress', label: 'Research in progress', tone: 'amber' },
  { value: 'ready_for_review', label: 'Ready for review', tone: 'blue' },
  { value: 'qualified', label: 'Qualified', tone: 'green' },
  { value: 'not_qualified', label: 'Not qualified', tone: 'red' },
  { value: 'contact_permission_pending', label: 'Contact permission pending', tone: 'amber' },
  { value: 'ready_for_outreach', label: 'Ready for outreach', tone: 'green' },
  { value: 'contacted', label: 'Contacted manually', tone: 'blue' },
  { value: 'interested', label: 'Interested', tone: 'green' },
  { value: 'not_interested', label: 'Not interested', tone: 'red' },
  { value: 'follow_up', label: 'Follow-up required', tone: 'amber' },
  { value: 'converted', label: 'Converted', tone: 'green' },
  { value: 'archived', label: 'Archived', tone: 'neutral' },
] as const

export type LeadStatus = (typeof LEAD_STATUSES)[number]['value']
export type StatusTone = 'neutral' | 'blue' | 'amber' | 'green' | 'red'

export const statusLabel = (status: string): string =>
  LEAD_STATUSES.find((entry) => entry.value === status)?.label ?? status
export const statusTone = (status: string): StatusTone =>
  (LEAD_STATUSES.find((entry) => entry.value === status)?.tone ?? 'neutral') as StatusTone

export const WEBSITE_STATUSES = [
  { value: 'none', label: 'No website' },
  { value: 'has', label: 'Has website' },
  { value: 'needs_improvement', label: 'Website needs improvement' },
  { value: 'unknown', label: 'Unknown / not yet checked' },
] as const
export type WebsiteStatus = (typeof WEBSITE_STATUSES)[number]['value']

export const WEBSITE_ISSUES = [
  'Poor mobile experience',
  'No online ordering',
  'No product catalogue',
  'Poor design',
  'Broken website',
  'Poor contact information',
  'Difficult checkout',
  'No online payment options',
  'Outdated content',
  'Other',
] as const

export const BUSINESS_MODELS = [
  { value: 'unknown', label: 'Not known yet' },
  { value: 'ready_made', label: 'Ready-made products' },
  { value: 'made_to_order', label: 'Made-to-order products' },
  { value: 'both', label: 'Both ready-made and made-to-order' },
] as const
export type BusinessModel = (typeof BUSINESS_MODELS)[number]['value']

export const PERMISSION_STATUSES = [
  { value: 'not_obtained', label: 'Not yet obtained' },
  { value: 'email', label: 'Permission to contact by email' },
  { value: 'whatsapp', label: 'Permission to contact through WhatsApp' },
  { value: 'phone', label: 'Permission to contact by phone' },
  { value: 'multiple', label: 'Permission for multiple channels' },
  { value: 'do_not_contact', label: 'Do not contact' },
] as const
export type PermissionStatus = (typeof PERMISSION_STATUSES)[number]['value']

export const PERMISSION_METHODS = [
  'Physical visit',
  'Phone conversation',
  'Written permission',
  'Referral with permission',
  'Other documented permission',
] as const

export const PERMISSION_CHANNELS = ['email', 'whatsapp', 'phone'] as const
export type PermissionChannel = (typeof PERMISSION_CHANNELS)[number]

export const RESEARCH_SOURCES = [
  'Google Maps',
  'Shopping mall directory',
  'Business website',
  'Instagram',
  'Facebook',
  'TikTok',
  'Personal referral',
  'Physical visit',
  'Phone conversation',
  'Other',
] as const

export const VERIFICATION_LEVELS = [
  { value: 'unverified', label: 'Not yet verified' },
  { value: 'manual', label: 'Manually entered' },
  { value: 'personally_verified', label: 'Personally verified' },
  { value: 'supplied_by_business', label: 'Supplied by the business' },
  { value: 'public_source', label: 'Observed from a public source' },
] as const
export type VerificationLevel = (typeof VERIFICATION_LEVELS)[number]['value']

export const ATTACHMENT_CATEGORIES = [
  { value: 'logo', label: 'Business logo' },
  { value: 'food', label: 'Food photograph' },
  { value: 'cake', label: 'Cake photograph' },
  { value: 'product', label: 'Product photograph' },
  { value: 'menu', label: 'Menu' },
  { value: 'website_screenshot', label: 'Website screenshot' },
  { value: 'exterior', label: 'Exterior photograph' },
  { value: 'interior', label: 'Interior photograph' },
  { value: 'social_screenshot', label: 'Social media screenshot' },
  { value: 'document', label: 'Other document' },
] as const

export const CHANNEL_KINDS = ['phone', 'whatsapp', 'email', 'instagram', 'facebook', 'tiktok', 'website'] as const
export type ChannelKind = (typeof CHANNEL_KINDS)[number]

export const FACT_KEYS = [
  { key: 'products_services', label: 'Products and services offered' },
  { key: 'accepts_online_orders', label: 'Accepts online orders' },
  { key: 'uses_whatsapp_orders', label: 'Uses WhatsApp for orders' },
  { key: 'existing_ordering_platform', label: 'Existing ordering platform' },
  { key: 'observed_website_problems', label: 'Observed website problems' },
  { key: 'potential_improvements', label: 'Potential website improvements' },
] as const

export const MAX_ATTACHMENT_BYTES = 8 * 1024 * 1024
export const MAX_ATTACHMENTS_PER_UPLOAD = 10

/** Normalises Kenyan numbers to +2547XXXXXXXX / +2541XXXXXXXX; null when invalid. */
export function normalisePhone(input: string | null | undefined): string | null {
  if (!input) return null
  const compact = input.replace(/[\s().-]/g, '')
  let national: string | null = null
  if (/^\+254[17]\d{8}$/.test(compact)) national = compact.slice(4)
  else if (/^254[17]\d{8}$/.test(compact)) national = compact.slice(3)
  else if (/^0[17]\d{8}$/.test(compact)) national = compact.slice(1)
  else if (/^[17]\d{8}$/.test(compact)) national = compact
  return national ? `+254${national}` : null
}

export function normaliseEmail(input: string | null | undefined): string | null {
  if (!input) return null
  const value = input.trim().toLowerCase()
  if (value.length > 320 || !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(value)) return null
  return value
}

/** Adds https:// when no scheme is given and validates the result. */
export function normaliseWebUrl(input: string | null | undefined): { url: string; domain: string } | null {
  if (!input?.trim()) return null
  let raw = input.trim()
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(raw)) raw = `https://${raw}`
  try {
    const url = new URL(raw)
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null
    if (!url.hostname.includes('.') && url.hostname !== 'localhost') return null
    return { url: url.toString(), domain: url.hostname.replace(/^www\./i, '').toLowerCase() }
  } catch {
    return null
  }
}

const LEGAL_SUFFIXES = /\b(ltd|limited|llc|inc|incorporated|company|co|enterprise|enterprises)\b/g

/** Comparison key for duplicate detection; never shown to anyone. */
export function nameKey(input: string | null | undefined): string {
  return (input ?? '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(LEGAL_SUFFIXES, ' ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .replace(/\s+/g, ' ')
}

export interface QualificationInput {
  businessName: string
  location: string
  town?: string | null
  hasWhatsApp: boolean
  hasEmail: boolean
}

/** Name + location + one confirmed channel is what makes a lead contactable. */
export function isQualified(input: QualificationInput): boolean {
  const named = input.businessName.trim().length > 0
  const located = input.location.trim().length > 0 || Boolean(input.town?.trim())
  const reachable = input.hasWhatsApp || input.hasEmail
  return named && located && reachable
}

/** A public number or address is never marketing consent by itself. */
export function permissionAllowsOutreach(
  status: PermissionStatus,
  channels: readonly string[],
  withdrawnAt: string | null | undefined,
): boolean {
  if (withdrawnAt) return false
  if (status === 'do_not_contact' || status === 'not_obtained') return false
  if (status === 'multiple') return channels.length > 0
  return status === 'email' || status === 'whatsapp' || status === 'phone'
}

const NEEDS_QUALIFICATION: LeadStatus[] = [
  'ready_for_review',
  'qualified',
  'contact_permission_pending',
  'ready_for_outreach',
  'contacted',
  'interested',
  'not_interested',
  'follow_up',
  'converted',
]

const NEEDS_PERMISSION: LeadStatus[] = [
  'ready_for_outreach',
  'contacted',
  'interested',
  'not_interested',
  'follow_up',
  'converted',
]

export interface StatusRulesInput extends QualificationInput {
  qualified: boolean
  permissionStatus: PermissionStatus
  permissionChannels: readonly string[]
  permissionWithdrawnAt?: string | null
}

/** The one place both the API and the UI ask "may this status be set?". */
export function statusProblem(status: LeadStatus, input: StatusRulesInput): string | null {
  if (status === 'archived' || status === 'draft') return null
  if (NEEDS_QUALIFICATION.includes(status) && !input.qualified) {
    return 'Add the business name, a location and at least one confirmed WhatsApp number or email before moving past research.'
  }
  if (NEEDS_PERMISSION.includes(status) && !permissionAllowsOutreach(input.permissionStatus, input.permissionChannels, input.permissionWithdrawnAt)) {
    return 'This status needs documented communication permission for at least one channel. Public contact details are not consent.'
  }
  return null
}

// --- DTOs -----------------------------------------------------------------

export interface LeadChannelDto {
  id: string
  kind: ChannelKind
  value: string
  normalized: string
  isPrimary: boolean
  verified: boolean
  /** Shop this number belongs to when one lead has shops with different numbers. */
  shopLabel?: string | null
}

export interface LeadContactDto {
  id: string
  name: string
  position: string | null
  phone: string | null
  email: string | null
  preferredChannel: string | null
}

export interface LeadAttachmentDto {
  id: string
  category: string
  originalFilename: string
  contentType: string
  sizeBytes: number
  description: string | null
  uploadedBy: string | null
  createdAt: string
  previewable: boolean
}

export interface LeadNoteDto {
  id: string
  kind: 'research' | 'note'
  body: string
  source: string | null
  sourceUrl: string | null
  authorAdminId: string
  createdAt: string
}

export interface LeadFactDto {
  id: string
  key: string
  value: string
  provenance: VerificationLevel
  sourceUrl: string | null
  recordedAt: string
}

export interface LeadPermissionDto {
  status: PermissionStatus
  channels: PermissionChannel[]
  obtainedAt: string | null
  method: string | null
  evidence: string | null
  obtainedBy: string | null
  withdrawnAt: string | null
  updatedAt: string | null
}

export interface LeadListItem {
  id: string
  businessName: string
  category: string | null
  categoryLabel: string | null
  subcategory: string | null
  town: string | null
  county: string | null
  shoppingMall: string | null
  branch: string | null
  websiteStatus: WebsiteStatus
  status: LeadStatus
  qualification: 'incomplete' | 'qualified'
  outreachReady: boolean
  permissionStatus: PermissionStatus
  channelKinds: string[]
  priority: number
  createdAt: string
  updatedAt: string
}

export interface LeadDetail extends LeadListItem {
  description: string
  businessModel: BusinessModel
  offerings: string[]
  /** Display labels for the selected specialities, resolved server-side. */
  offeringLabels: string[]
  websiteUrl: string | null
  websiteDomain: string | null
  websiteIssues: string[]
  location: string
  mapsUrl: string | null
  sources: string[]
  sourceUrl: string | null
  verification: VerificationLevel
  physicallyVisited: boolean
  contacted: boolean
  archivedAt: string | null
  duplicateOf: string | null
  createdBy: string
  channels: LeadChannelDto[]
  contacts: LeadContactDto[]
  attachments: LeadAttachmentDto[]
  notes: LeadNoteDto[]
  facts: LeadFactDto[]
  permission: LeadPermissionDto
}

export interface LeadListResponse {
  leads: LeadListItem[]
  total: number
  page: number
  pageSize: number
  pages: number
}

export interface LeadStats {
  total: number
  draft: number
  newLeads: number
  noWebsite: number
  needsImprovement: number
  awaitingResearch: number
  qualified: number
  permissionDocumented: number
  readyForOutreach: number
  byCategory: { slug: string; label: string; count: number }[]
}

export interface DuplicateCandidate {
  id: string
  businessName: string
  town: string | null
  county: string | null
  branch: string | null
  status: LeadStatus
  updatedAt: string
  reasons: string[]
}

export interface DuplicateCheckResponse {
  candidates: DuplicateCandidate[]
}

export interface LeadCategoryDto {
  slug: string
  label: string
  kind: 'category' | 'subcategory' | 'speciality'
  parentSlug: string | null
}

export interface LeadMetaResponse {
  categories: LeadCategoryDto[]
  subcategories: LeadCategoryDto[]
  specialities: LeadCategoryDto[]
}

export interface LeadChannelInput {
  kind: ChannelKind
  value: string
  isPrimary?: boolean
  verified?: boolean
}

export interface LeadContactInput {
  name: string
  position?: string | null
  phone?: string | null
  email?: string | null
  preferredChannel?: string | null
}

export interface LeadFactInput {
  key: string
  value: string
  provenance?: VerificationLevel
  sourceUrl?: string | null
}

export interface LeadInput {
  businessName: string
  category: string | null
  subcategory: string | null
  description: string
  businessModel: BusinessModel
  offerings: string[]
  location: string
  town: string | null
  county: string | null
  shoppingMall: string | null
  branch: string | null
  mapsUrl: string | null
  websiteUrl: string | null
  websiteStatus: WebsiteStatus
  websiteIssues: string[]
  channels: LeadChannelInput[]
  contacts: LeadContactInput[]
  sources: string[]
  sourceUrl: string | null
  verification: VerificationLevel
  physicallyVisited: boolean
  contacted: boolean
  facts: LeadFactInput[]
  notes?: string
  status: LeadStatus
  priority: number
  duplicatedOf?: string | null
  duplicateAcknowledged?: boolean
}

export interface PermissionInput {
  status: PermissionStatus
  channels: PermissionChannel[]
  obtainedAt: string | null
  method: string | null
  evidence: string | null
  withdrawn: boolean
}

export const emptyLeadInput = (): LeadInput => ({
  businessName: '',
  category: null,
  subcategory: null,
  description: '',
  businessModel: 'unknown',
  offerings: [],
  location: '',
  town: null,
  county: null,
  shoppingMall: null,
  branch: null,
  mapsUrl: null,
  websiteUrl: null,
  websiteStatus: 'unknown',
  websiteIssues: [],
  channels: [],
  contacts: [],
  sources: [],
  sourceUrl: null,
  verification: 'unverified',
  physicallyVisited: false,
  contacted: false,
  facts: [],
  notes: '',
  status: 'draft',
  priority: 0,
})
