// Shared vocabulary for the My Restaurant business intelligence engine. Type-only
// plus labels, safe for the Worker and the admin dashboard.

export const QUALIFICATION_STATUSES = [
  { value: 'qualified', label: 'Qualified', tone: 'green' },
  { value: 'needs_more_research', label: 'Needs more research', tone: 'amber' },
  { value: 'needs_clarification', label: 'Needs clarification', tone: 'blue' },
  { value: 'not_suitable', label: 'Not suitable', tone: 'neutral' },
  { value: 'duplicate', label: 'Duplicate', tone: 'neutral' },
  { value: 'already_has_website', label: 'Already has a suitable website', tone: 'neutral' },
] as const
export type QualificationStatus = (typeof QUALIFICATION_STATUSES)[number]['value']

export const EVIDENCE_VERIFICATION_STATUSES = [
  { value: 'verified', label: 'Verified' },
  { value: 'strongly_supported', label: 'Strongly supported' },
  { value: 'inferred', label: 'Inferred' },
  { value: 'unknown', label: 'Unknown' },
  { value: 'conflicting', label: 'Conflicting' },
] as const
export type EvidenceVerificationStatus = (typeof EVIDENCE_VERIFICATION_STATUSES)[number]['value']

export const SOURCE_FETCH_STATUSES = [
  'ok',
  'inaccessible',
  'blocked',
  'error',
  'rate_limited',
  'cached',
] as const
export type SourceFetchStatus = (typeof SOURCE_FETCH_STATUSES)[number]

export interface EvidenceValue {
  value: string
  source: string
  sourceUrl: string | null
  researchDate: string
  confidence: 'low' | 'medium' | 'high'
  verification: EvidenceVerificationStatus
  note?: string
}

export interface ConfirmedProduct {
  name: string
  evidence: string
  sourceUrl: string | null
  verification: EvidenceVerificationStatus
}

export interface InferredProduct {
  name: string
  reason: string
  verification: 'inferred'
}

export interface LocationEvidence {
  country?: EvidenceValue
  county?: EvidenceValue
  town?: EvidenceValue
  neighbourhood?: EvidenceValue
  shoppingMall?: EvidenceValue
  address?: EvidenceValue
  coordinates?: { latitude: number; longitude: number; source: string; sourceUrl: string | null; researchDate: string }
  deliveryCoverage?: EvidenceValue
  collection?: EvidenceValue
  conflicts?: { field: string; values: { value: string; source: string; sourceUrl: string | null }[] }[]
}

export interface ContactEvidence {
  kind: string
  value: string
  normalized: string | null
  source: string
  sourceUrl: string | null
  researchDate: string
  confidence: 'low' | 'medium' | 'high'
  verification: EvidenceVerificationStatus
  note: string
}

export interface BrandEvidence {
  logoUrl: string | null
  imageUrl: string | null
  colors: string[]
  images: string[]
  websiteQuality: string
  orderingExperience: string
  improvements: string[]
  sourceUrls: string[]
}

export interface BusinessProfileDto {
  leadId: string
  qualification: QualificationStatus
  qualificationReason: string
  identityName: string | null
  identitySource: string | null
  identityConfidence: 'low' | 'medium' | 'high' | null
  category: string | null
  demoCategory: string | null
  confirmedProducts: ConfirmedProduct[]
  inferredProducts: InferredProduct[]
  allProducts: string[]
  location: LocationEvidence
  contacts: ContactEvidence[]
  brand: BrandEvidence
  summary: Record<string, unknown>
  confidence: 'low' | 'medium' | 'high'
  qualityScore: number
  uncertainFindings: { key: string; statement: string; verification: string; sourceId: string | null }[]
  conflicts: { field: string; values: { value: string; source: string; sourceUrl: string | null }[] }[]
  latestReportId: string | null
  researchJobId: string | null
  researchedAt: string | null
  nextResearchAt: string | null
  updatedAt: string
}

export interface IntelligenceSettingsDto {
  engineEnabled: boolean
  researchEnabled: boolean
  autoPreviewEnabled: boolean
  autoCommunicationEnabled: boolean
  allowPaidAi: boolean
  researchFrequencyMinutes: number
  maxAttempts: number
  maxJobsPerTick: number
  dailyResearchLimit: number
  maxCostMicrosPerDay: number
  updatedAt: string | null
  updatedBy: string | null
}

export interface IntelligenceSourceFailureDto {
  id: string
  leadId: string | null
  businessName: string | null
  url: string
  host: string
  sourceType: string
  status: string
  httpStatus: number | null
  note: string | null
  fetchedAt: string
}

export interface IntelligenceDashboardResponse {
  engine: {
    running: boolean
    schedulerQueued: boolean
    nextTickAt: string | null
    queue: Record<string, number>
    dueJobs: number
    workerMode: string
  }
  settings: IntelligenceSettingsDto
  counts: {
    discovered: number
    qualified: number
    needsMoreResearch: number
    needsClarification: number
    notSuitable: number
    duplicate: number
    alreadyHasWebsite: number
    websitesGenerating: number
    previewsReady: number
    previewsShared: number
    previewsDraft: number
    failedJobs: number
    purchases: number
    paidPurchases: number
  }
  engagement: Record<string, number>
  ai: {
    provider: string
    model: string | null
    runsToday: number
    estimatedCostMicrosToday: number
    estimatedCostMicrosTotal: number
    maxCostMicrosPerDay: number
  }
  sourceFailures: IntelligenceSourceFailureDto[]
  recentProfiles: (BusinessProfileDto & { businessName: string })[]
  recentJobs: {
    id: string
    type: string
    status: string
    businessId: string | null
    businessName: string | null
    progress: string | null
    updatedAt: string
    lastError: string | null
  }[]
  outcomes: { outcomeType: string; count: number }[]
  costs: {
    paidProvider: boolean
    perRunEstimateMicros: number
    note: string
  }
}

export interface IntakeResponse {
  leadId: string
  merged: boolean
  researchJobId: string | null
  researchQueued: boolean
  lead: { id: string; businessName: string; status: string; category: string | null }
  startingPoint: string
}

export const qualificationLabel = (value: string): string =>
  QUALIFICATION_STATUSES.find((entry) => entry.value === value)?.label ?? value

export const verificationLabel = (value: string): string =>
  EVIDENCE_VERIFICATION_STATUSES.find((entry) => entry.value === value)?.label ?? value
