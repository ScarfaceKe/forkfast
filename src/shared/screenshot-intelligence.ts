// Shared vocabulary for screenshot intelligence, website audits and
// personalised sales preparation. Safe for the Worker and the admin UI.

export const SCREENSHOT_SOURCES = [
  { value: 'tiktok', label: 'TikTok' },
  { value: 'instagram', label: 'Instagram' },
  { value: 'facebook', label: 'Facebook' },
  { value: 'google_maps', label: 'Google Maps' },
  { value: 'website', label: 'Website' },
  { value: 'directory', label: 'Business directory' },
  { value: 'other', label: 'Other source' },
] as const
export type ScreenshotSource = (typeof SCREENSHOT_SOURCES)[number]['value']

export const SCREENSHOT_STATUSES = [
  { value: 'uploaded', label: 'Uploaded', tone: 'blue' },
  { value: 'queued', label: 'Queued', tone: 'neutral' },
  { value: 'processing', label: 'Processing', tone: 'amber' },
  { value: 'completed', label: 'Completed', tone: 'green' },
  { value: 'completed_with_warnings', label: 'Completed with warnings', tone: 'amber' },
  { value: 'failed', label: 'Failed', tone: 'red' },
  { value: 'retry_required', label: 'Retry required', tone: 'amber' },
] as const
export type ScreenshotStatus = (typeof SCREENSHOT_STATUSES)[number]['value']

export const WEBSITE_CLASSIFICATIONS = [
  { value: 'no_website_discovered', label: 'No website discovered' },
  { value: 'outdated_website', label: 'Website appears outdated' },
  { value: 'mobile_usability_problems', label: 'Website has mobile usability problems' },
  { value: 'lacks_online_ordering', label: 'Website lacks online ordering' },
  { value: 'difficult_ordering_experience', label: 'Website has a difficult ordering experience' },
  { value: 'incomplete_business_information', label: 'Website has incomplete business information' },
  { value: 'reasonably_good', label: 'Website is reasonably good' },
  { value: 'strong_online_ordering', label: 'Website already has strong online ordering' },
  { value: 'could_not_be_inspected', label: 'Website could not be inspected' },
] as const
export type WebsiteClassification = (typeof WEBSITE_CLASSIFICATIONS)[number]['value']

export const SALES_SCENARIOS = [
  { value: 'no_website', label: 'No website discovered' },
  { value: 'website_without_ordering', label: 'Website without online ordering' },
  { value: 'outdated_website', label: 'Outdated website' },
  { value: 'poor_mobile_experience', label: 'Poor mobile experience' },
  { value: 'good_website', label: 'Good website' },
  { value: 'excellent_online_ordering', label: 'Excellent website with online ordering' },
  { value: 'incomplete_business_information', label: 'Incomplete website information' },
  { value: 'difficult_ordering_experience', label: 'Difficult ordering experience' },
  { value: 'could_not_inspect', label: 'Website could not be inspected' },
] as const
export type SalesScenario = (typeof SALES_SCENARIOS)[number]['value']

export const SALES_PRIORITIES = [
  { value: 'high', label: 'High priority', tone: 'green' },
  { value: 'medium', label: 'Medium priority', tone: 'amber' },
  { value: 'low', label: 'Low priority', tone: 'neutral' },
  { value: 'unsuitable', label: 'Not suitable for outreach', tone: 'neutral' },
] as const
export type SalesPriority = (typeof SALES_PRIORITIES)[number]['value']

export interface ScreenshotVisionContact {
  phone: string
  whatsapp: boolean
  branchName: string
  town: string
  county: string
  estate: string
  address: string
  evidence: string
}

export interface ScreenshotVisionProduct {
  name: string
  price: string
  category: string
  variations: string[]
}

export interface ScreenshotVisionSocial {
  platform: 'tiktok' | 'instagram' | 'facebook' | 'other'
  value: string
  evidence: string
}

export interface ScreenshotVisionLocation {
  county: string
  town: string
  estate: string
  neighbourhood: string
  shoppingCentre: string
  street: string
  address: string
  branchName: string
  evidence: string
}

export interface ScreenshotVisionEvidence {
  field: string
  value: string
}

export interface ScreenshotVisionUnclear {
  field: string
  issue: string
}

/** The exact shape requested from the vision model in both passes. */
export interface ScreenshotExtractionData {
  ocrText: string
  businessName: string
  brandName: string
  category: string
  description: string
  contacts: ScreenshotVisionContact[]
  emails: string[]
  websites: string[]
  socialProfiles: ScreenshotVisionSocial[]
  locations: ScreenshotVisionLocation[]
  products: ScreenshotVisionProduct[]
  openingHours: string[]
  deliveryInfo: string
  collectionInfo: string
  promotions: string[]
  evidence: ScreenshotVisionEvidence[]
  unclear: ScreenshotVisionUnclear[]
}

export function emptyExtraction(): ScreenshotExtractionData {
  return {
    ocrText: '',
    businessName: '',
    brandName: '',
    category: '',
    description: '',
    contacts: [],
    emails: [],
    websites: [],
    socialProfiles: [],
    locations: [],
    products: [],
    openingHours: [],
    deliveryInfo: '',
    collectionInfo: '',
    promotions: [],
    evidence: [],
    unclear: [],
  }
}

export interface ScreenshotFieldSource {
  field: string
  screenshotId: string
  source: string
  confidence: 'high' | 'medium' | 'low'
}

export interface ScreenshotDto {
  id: string
  leadId: string
  attachmentId: string
  source: ScreenshotSource
  sourceUrl: string | null
  originalFilename: string
  contentType: string
  sizeBytes: number
  status: ScreenshotStatus
  extraction: ScreenshotExtractionData | null
  verification: Record<string, unknown>
  unclear: ScreenshotVisionUnclear[]
  evidence: ScreenshotVisionEvidence[]
  fieldSources: ScreenshotFieldSource[]
  error: string | null
  processedAt: string | null
  createdAt: string
  updatedAt: string
  linkedLeadIds: string[]
  contentUrl: string
}

export interface WebsiteAuditDto {
  id: string
  leadId: string
  requestedUrl: string | null
  finalUrl: string | null
  inspectionDate: string
  classification: WebsiteClassification
  pagesInspected: { url: string; title: string; httpStatus: number; role: string }[]
  strengths: string[]
  weaknesses: string[]
  missingFeatures: string[]
  orderingAssessment: Record<string, unknown>
  mobileAssessment: Record<string, unknown>
  designAssessment: Record<string, unknown>
  businessInfoAssessment: Record<string, unknown>
  technicalObservations: Record<string, unknown>
  recommendedImprovements: string[]
  evidenceUrls: string[]
  limitations: string[]
  httpStatus: number | null
  createdAt: string
}

export interface SalesIntelligenceDto {
  leadId: string
  parentBrandId: string | null
  branchLocation: string | null
  scenario: SalesScenario | string
  strategy: string
  introText: string
  priority: SalesPriority | string
  previewId: string | null
  previewUrl: string | null
  previewStatus: string | null
  auditId: string | null
  outreachStatus: string
  conversionStatus: string
  communicationSummary: Record<string, unknown>
  updatedAt: string
}

export interface IndependentLeadSummary {
  id: string
  businessName: string
  branch: string | null
  town: string | null
  county: string | null
  location: string | null
  primaryPhone: string | null
  status: string
  permissionStatus: string
  permissionChannels: string[]
  outreachReady: boolean
  websiteClassification: string | null
  salesPriority: string | null
  scenario: string | null
  previewId: string | null
  previewUrl: string | null
  conversationId: string | null
  conversationStatus: string | null
  conversationStage: string | null
  optedOut: boolean
  conversionStatus: string | null
}

export interface LeadIntelligenceResponse {
  lead: {
    id: string
    businessName: string
    category: string | null
    categoryLabel: string | null
    parentBrandId: string | null
    parentBrandName: string | null
    branch: string | null
    location: string | null
    town: string | null
    county: string | null
    shoppingMall: string | null
    locationConfirmed: boolean
    websiteUrl: string | null
    websiteStatus: string
    status: string
    primaryPhone: string | null
  }
  business: {
    businessName: string
    category: string | null
    description: string
    parentBrand: string | null
    branchLocation: string | null
  }
  screenshots: ScreenshotDto[]
  extracted: {
    businessNames: string[]
    brandNames: string[]
    categories: string[]
    descriptions: string[]
    phones: { phone: string; whatsapp: boolean; source: string; evidence: string; leadId: string | null; branch: string | null }[]
    emails: string[]
    websites: string[]
    socialProfiles: { platform: string; value: string; evidence: string }[]
    locations: ScreenshotVisionLocation[]
    products: ScreenshotVisionProduct[]
    openingHours: string[]
    deliveryInfo: string[]
    collectionInfo: string[]
    promotions: string[]
    unclear: ScreenshotVisionUnclear[]
    evidence: ScreenshotVisionEvidence[]
  }
  onlinePresence: {
    websites: string[]
    social: { kind: string; value: string }[]
  }
  websiteAudits: WebsiteAuditDto[]
  latestAudit: WebsiteAuditDto | null
  sales: SalesIntelligenceDto | null
  siblingLeads: IndependentLeadSummary[]
  conversations: {
    id: string
    leadId: string
    jid: string
    status: string
    stage: string
    unread: number
    optedOut: boolean
    messages: {
      id: string
      direction: string
      status: string
      body: string
      createdAt: string
      sentAt: string | null
      deliveredAt: string | null
    }[]
  }[]
  followups: {
    id: string
    conversationId: string
    sequence: number
    scheduledAt: string
    status: string
  }[]
}

export function classificationLabel(value: string): string {
  return WEBSITE_CLASSIFICATIONS.find((entry) => entry.value === value)?.label ?? value
}

export function scenarioLabel(value: string): string {
  return SALES_SCENARIOS.find((entry) => entry.value === value)?.label ?? value
}

export function priorityLabel(value: string): string {
  return SALES_PRIORITIES.find((entry) => entry.value === value)?.label ?? value
}

export function sourceLabel(value: string): string {
  return SCREENSHOT_SOURCES.find((entry) => entry.value === value)?.label ?? value
}

export function screenshotStatusLabel(value: string): string {
  return SCREENSHOT_STATUSES.find((entry) => entry.value === value)?.label ?? value
}

export function screenshotStatusTone(value: string): 'green' | 'amber' | 'red' | 'blue' | 'neutral' {
  return (SCREENSHOT_STATUSES.find((entry) => entry.value === value)?.tone ?? 'neutral') as 'green' | 'amber' | 'red' | 'blue' | 'neutral'
}
