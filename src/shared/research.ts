// Shared research vocabulary. Type-only plus pure helpers, safe to import from
// both the Worker and the dashboard. The server remains the only place a
// research report is produced or a review decision is accepted.

export const RESEARCH_JOB_STATUSES = [
  { value: 'queued', label: 'Queued', tone: 'neutral' },
  { value: 'running', label: 'In progress', tone: 'amber' },
  { value: 'awaiting_review', label: 'Awaiting review', tone: 'blue' },
  { value: 'approved', label: 'Approved', tone: 'green' },
  { value: 'rejected', label: 'Rejected', tone: 'red' },
  { value: 'failed', label: 'Failed', tone: 'red' },
] as const
export type ResearchJobStatus = (typeof RESEARCH_JOB_STATUSES)[number]['value']

export const RESEARCH_PROGRESS_STAGES = [
  { value: 'queued', label: 'Waiting for a worker' },
  { value: 'collecting', label: 'Collecting evidence from recorded sources' },
  { value: 'auditing', label: 'Auditing the public website' },
  { value: 'analysing', label: 'Assembling findings and assessment' },
  { value: 'drafting', label: 'Preparing message drafts' },
  { value: 'saving', label: 'Saving the report' },
  { value: 'done', label: 'Finished' },
] as const
export type ResearchProgressStage = (typeof RESEARCH_PROGRESS_STAGES)[number]['value']

export const REPORT_STATUSES = [
  { value: 'draft', label: 'Awaiting review', tone: 'blue' },
  { value: 'approved', label: 'Approved', tone: 'green' },
  { value: 'rejected', label: 'Rejected', tone: 'red' },
  { value: 'superseded', label: 'Superseded', tone: 'neutral' },
] as const
export type ReportStatus = (typeof REPORT_STATUSES)[number]['value']

export const SOURCE_TYPES = [
  { value: 'official_website', label: 'Official website' },
  { value: 'admin_input', label: 'Administrator record' },
  { value: 'admin_document', label: 'Administrator document' },
  { value: 'admin_url', label: 'Administrator-supplied URL' },
  { value: 'public_directory', label: 'Public directory' },
  { value: 'social_media', label: 'Public social media' },
  { value: 'search_result', label: 'Search result' },
  { value: 'other', label: 'Other' },
] as const
export type SourceType = (typeof SOURCE_TYPES)[number]['value']

export const FINDING_KINDS = [
  { value: 'fact', label: 'Observed fact' },
  { value: 'inference', label: 'Inference' },
  { value: 'missing', label: 'Missing information' },
] as const
export type FindingKind = (typeof FINDING_KINDS)[number]['value']

export const CONFIDENCE_LEVELS = ['low', 'medium', 'high'] as const
export type Confidence = (typeof CONFIDENCE_LEVELS)[number]

export const OPPORTUNITY_LEVELS = [
  { value: 'high', label: 'High opportunity', tone: 'green' },
  { value: 'medium', label: 'Medium opportunity', tone: 'amber' },
  { value: 'low', label: 'Low opportunity', tone: 'neutral' },
  { value: 'insufficient', label: 'Insufficient evidence', tone: 'neutral' },
] as const
export type OpportunityLevel = (typeof OPPORTUNITY_LEVELS)[number]['value']

export const DRAFT_CHANNELS = [
  { value: 'whatsapp', label: 'WhatsApp introduction', permissionChannel: 'whatsapp' },
  { value: 'email', label: 'Email introduction', permissionChannel: 'email' },
  { value: 'follow_up', label: 'Short follow-up', permissionChannel: 'whatsapp' },
  { value: 'enquiry_response', label: 'Response to an enquiry', permissionChannel: 'email' },
  { value: 'talking_points', label: 'Phone / visit talking points', permissionChannel: 'phone' },
] as const
export type DraftChannel = (typeof DRAFT_CHANNELS)[number]['value']

export const DRAFT_STATUSES = [
  { value: 'draft', label: 'Draft for review' },
  { value: 'approved', label: 'Approved draft' },
  { value: 'not_authorized', label: 'Not authorised for sending' },
  { value: 'rejected', label: 'Rejected' },
] as const
export type DraftStatus = (typeof DRAFT_STATUSES)[number]['value']

export const REPORT_DECISIONS = ['approved', 'rejected', 'changes_requested'] as const
export type ReportDecision = (typeof REPORT_DECISIONS)[number]

export const FINDING_REVIEW_STATUSES = ['pending', 'accepted', 'rejected'] as const
export type FindingReviewStatus = (typeof FINDING_REVIEW_STATUSES)[number]

export const RESEARCH_ENGINES = ['rules', 'openai'] as const
export type ResearchEngine = (typeof RESEARCH_ENGINES)[number]

export interface ResearchSourceDto {
  id: string
  name: string
  url: string | null
  sourceType: SourceType
  official: boolean
  accessedAt: string
  evidence: string
  confidence: Confidence
  verified: boolean
}

export interface ResearchFindingDto {
  id: string
  sourceId: string | null
  section: string
  key: string
  statement: string
  kind: FindingKind
  confidence: Confidence
  verified: boolean
  value: string | null
  verificationStatus: string
  conflictNote: string | null
  researchDate: string | null
  reviewStatus: FindingReviewStatus
  correctedValue: string | null
  reviewedBy: string | null
  reviewedAt: string | null
}

export interface AssessmentCriterion {
  key: string
  label: string
  weight: number
  points: number
  evidence: string
}

export interface ReadinessAssessmentDto {
  readinessScore: number | null
  criteria: AssessmentCriterion[]
  opportunity: OpportunityLevel
  opportunityReason: string
  confidence: Confidence
  methodology: string
  insufficientEvidence: boolean
  humanOverride: { opportunity: OpportunityLevel; reason: string; adminId: string; at: string } | null
}

export interface WebsiteSnapshot {
  requestedUrl: string
  finalUrl: string | null
  reachable: boolean
  httpStatus: number | null
  fetchedAt: string
  pages: { url: string; title: string; httpStatus: number; textLength: number }[]
  signals: {
    https: boolean
    mobileViewport: boolean
    menuDetected: boolean
    pricesVisible: boolean
    cartDetected: boolean
    checkoutDetected: boolean
    orderOnlineDetected: boolean
    contactDetected: boolean
    phoneDetected: boolean
    addressDetected: boolean
    hoursDetected: boolean
    deliveryDetected: boolean
    collectionDetected: boolean
    imageCount: number
    imageAltCount: number
    formCount: number
  }
  notes: string[]
  limitations: string[]
}

export interface ReportSections {
  businessOverview: {
    name: string
    category: string
    location: string
    branch: string | null
    businessModel: string
    products: string[]
    summary: string
  }
  onlinePresence: {
    websiteStatus: string
    /** Recommendation only; the recorded status above is never overwritten. */
    recommendedWebsiteStatus: string
    recommendationReason: string
    websiteUrl: string | null
    websiteReachable: boolean | null
    socialProfiles: { kind: string; value: string }[]
    publicInformation: string[]
  }
  websiteAssessment: {
    strengths: string[]
    weaknesses: string[]
    missingOrdering: string[]
    mobileExperience: string
    productPresentation: string
    limitations: string[]
  }
  opportunities: {
    problems: string[]
    improvements: string[]
    recommendedFeatures: string[]
    orderingRequirements: string[]
  }
  evidenceSummary: {
    verifiedFacts: number
    inferences: number
    missing: number
    sources: number
    limitations: string[]
  }
  salesIntelligence: {
    opportunity: OpportunityLevel
    explanation: string
    objections: string[]
    nextAction: string
  }
  demoPreparation: {
    categories: string[]
    heroImage: { attachmentId: string | null; description: string } | null
    features: string[]
    orderingWorkflow: string[]
    specialRequirements: string[]
  }
}

export interface ResearchDraftDto {
  id: string
  channel: DraftChannel
  language: string
  body: string
  status: DraftStatus
  permissionChannel: string | null
  permissionRequired: boolean
  permissionNote: string
  reviewedBy: string | null
  reviewedAt: string | null
  createdAt: string
}

export interface ResearchReportDto {
  id: string
  jobId: string
  leadId: string
  version: number
  status: ReportStatus
  engine: ResearchEngine
  provider: string
  model: string | null
  createdAt: string
  approvedAt: string | null
  approvedBy: string | null
  sections: ReportSections
  assessment: ReadinessAssessmentDto
  sources: ResearchSourceDto[]
  findings: ResearchFindingDto[]
  drafts: ResearchDraftDto[]
  websiteSnapshot: WebsiteSnapshot | null
}

export interface ResearchJobDto {
  id: string
  leadId: string
  leadName: string
  status: ResearchJobStatus
  requestKind: 'initial' | 'refresh' | 'retry'
  progressStage: ResearchProgressStage
  progressNote: string | null
  attempts: number
  maxAttempts: number
  error: string | null
  reportId: string | null
  requestedBy: string | null
  createdAt: string
  startedAt: string | null
  finishedAt: string | null
}

export interface ResearchQueueStats {
  awaiting: number
  inProgress: number
  awaitingReview: number
  approved: number
  failed: number
  highOpportunity: number
  insufficientEvidence: number
  draftsToReview: number
}

export interface ResearchCandidateDto {
  id: string
  businessName: string
  category: string | null
  websiteStatus: string
  status: string
}

export interface ResearchQueueResponse {
  jobs: ResearchJobDto[]
  stats: ResearchQueueStats
  /** Leads with no research request yet (deliberately not auto-researched). */
  candidates: ResearchCandidateDto[]
  ai: { configured: boolean; engine: string; model: string | null; note: string }
}

export interface ResearchJobDetailResponse {
  job: ResearchJobDto
  report: ResearchReportDto | null
  history: ResearchReportDto[]
  ai: { configured: boolean; engine: string; model: string | null; note: string }
}

export const draftLabel = (channel: string): string =>
  DRAFT_CHANNELS.find((entry) => entry.value === channel)?.label ?? channel

export const opportunityLabel = (value: string): string =>
  OPPORTUNITY_LEVELS.find((entry) => entry.value === value)?.label ?? value

export const progressLabel = (value: string): string =>
  RESEARCH_PROGRESS_STAGES.find((entry) => entry.value === value)?.label ?? value

// --- Optional batch research ----------------------------------------------
// Batch research is off unless an administrator enables it. A batch is a
// bounded list of leads that a durable job may research one at a time; it is
// never a paid background service and it never sends anything.

export const BATCH_STATUSES = [
  { value: 'running', label: 'Running', tone: 'amber' },
  { value: 'paused', label: 'Paused', tone: 'neutral' },
  { value: 'cancelled', label: 'Cancelled', tone: 'red' },
  { value: 'completed', label: 'Completed', tone: 'green' },
] as const
export type BatchStatus = (typeof BATCH_STATUSES)[number]['value']

export interface BatchResearchSettings {
  enabled: boolean
  maxLeadsPerBatch: number
  maxRunsPerDay: number
  /** 0 means no separate cost cap; the daily run limit still applies. */
  maxCostMicrosPerDay: number
  /** Paid AI is never switched on by a batch; this must be approved separately. */
  allowPaidRuns: boolean
  updatedAt: string | null
  updatedBy: string | null
}

export interface BatchResearchCounts {
  total: number
  pending: number
  started: number
  skipped: number
  cancelled: number
}

export interface BatchResearchItemDto {
  id: string
  leadId: string
  businessName: string
  status: 'pending' | 'started' | 'skipped' | 'cancelled'
  researchJobId: string | null
  note: string | null
}

export interface BatchResearchDto {
  id: string
  status: BatchStatus
  maxLeads: number
  note: string | null
  createdBy: string
  createdAt: string
  updatedAt: string
  finishedAt: string | null
  counts: BatchResearchCounts
  items: BatchResearchItemDto[]
}

export interface BatchResearchBlockedReason {
  code: string
  message: string
}

export interface BatchResearchPreview {
  settings: BatchResearchSettings
  /** Leads this batch would queue now (already capped by the configured limit). */
  expectedLeads: number
  /** Every lead that currently qualifies, before the per-batch cap. */
  eligibleTotal: number
  eligibleLeads: { id: string; businessName: string; category: string | null }[]
  activeBatch: BatchResearchDto | null
  recentBatches: BatchResearchDto[]
  engine: { provider: string; model: string | null; paid: boolean }
  limits: {
    runsToday: number
    maxRunsPerDay: number
    estimatedCostMicrosToday: number
    maxCostMicrosPerDay: number
    estimatedCostMicrosPerRun: number
  }
  canStart: boolean
  blocked: BatchResearchBlockedReason | null
}
