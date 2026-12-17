import type {
  BusinessProfileDto,
  InferredProduct,
  LocationEvidence,
  ConfirmedProduct,
  ContactEvidence,
  BrandEvidence,
  QualificationStatus,
  IntelligenceSourceFailureDto,
} from '../../shared/intelligence'
import { all, first, newId, nowIso, parseJson, run } from '../db/client'
import type { InvestigationProfile } from './investigate'

interface ProfileRow {
  lead_id: string
  qualification: QualificationStatus
  qualification_reason: string
  identity_name: string | null
  identity_source: string | null
  identity_confidence: 'low' | 'medium' | 'high' | null
  category: string | null
  demo_category: string | null
  confirmed_products: string
  inferred_products: string
  all_products: string
  location_json: string
  contacts_json: string
  brand_json: string
  summary_json: string
  confidence: 'low' | 'medium' | 'high'
  quality_score: number
  uncertain_findings: string
  conflicts: string
  latest_report_id: string | null
  research_job_id: string | null
  researched_at: string | null
  next_research_at: string | null
  updated_at: string
  created_at: string
  business_name?: string | null
}

const EMPTY_BRAND: BrandEvidence = {
  logoUrl: null,
  imageUrl: null,
  colors: [],
  images: [],
  websiteQuality: '',
  orderingExperience: 'unknown',
  improvements: [],
  sourceUrls: [],
}

export function toProfileDto(row: ProfileRow): BusinessProfileDto {
  return {
    leadId: row.lead_id,
    qualification: row.qualification,
    qualificationReason: row.qualification_reason,
    identityName: row.identity_name,
    identitySource: row.identity_source,
    identityConfidence: row.identity_confidence,
    category: row.category,
    demoCategory: row.demo_category,
    confirmedProducts: parseJson<ConfirmedProduct[]>(row.confirmed_products, []),
    inferredProducts: parseJson<InferredProduct[]>(row.inferred_products, []),
    allProducts: parseJson<string[]>(row.all_products, []),
    location: parseJson<LocationEvidence>(row.location_json, {}),
    contacts: parseJson<ContactEvidence[]>(row.contacts_json, []),
    brand: { ...EMPTY_BRAND, ...parseJson<Partial<BrandEvidence>>(row.brand_json, {}) },
    summary: parseJson<Record<string, unknown>>(row.summary_json, {}),
    confidence: row.confidence,
    qualityScore: row.quality_score,
    uncertainFindings: parseJson<BusinessProfileDto['uncertainFindings']>(row.uncertain_findings, []),
    conflicts: parseJson<BusinessProfileDto['conflicts']>(row.conflicts, []),
    latestReportId: row.latest_report_id,
    researchJobId: row.research_job_id,
    researchedAt: row.researched_at,
    nextResearchAt: row.next_research_at,
    updatedAt: row.updated_at,
  }
}

export async function getBusinessProfile(db: D1Database, leadId: string): Promise<BusinessProfileDto | null> {
  const row = await first<ProfileRow>(db, 'SELECT * FROM business_profiles WHERE lead_id = ?', leadId)
  return row ? toProfileDto(row) : null
}

export async function upsertBusinessProfile(
  db: D1Database,
  input: {
    leadId: string
    jobId: string | null
    reportId: string | null
    profile: InvestigationProfile
    nextResearchAt: string | null
  },
): Promise<BusinessProfileDto> {
  const now = nowIso()
  await run(
    db,
    `INSERT INTO business_profiles (
       lead_id, qualification, qualification_reason, identity_name, identity_source, identity_confidence,
       category, demo_category, confirmed_products, inferred_products, all_products, location_json, contacts_json,
       brand_json, summary_json, confidence, quality_score, uncertain_findings, conflicts, latest_report_id,
       research_job_id, researched_at, next_research_at, updated_at, created_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (lead_id) DO UPDATE SET
       qualification = excluded.qualification, qualification_reason = excluded.qualification_reason,
       identity_name = excluded.identity_name, identity_source = excluded.identity_source,
       identity_confidence = excluded.identity_confidence, category = excluded.category, demo_category = excluded.demo_category,
       confirmed_products = excluded.confirmed_products, inferred_products = excluded.inferred_products,
       all_products = excluded.all_products, location_json = excluded.location_json, contacts_json = excluded.contacts_json,
       brand_json = excluded.brand_json, summary_json = excluded.summary_json, confidence = excluded.confidence,
       quality_score = excluded.quality_score, uncertain_findings = excluded.uncertain_findings, conflicts = excluded.conflicts,
       latest_report_id = excluded.latest_report_id, research_job_id = excluded.research_job_id,
       researched_at = excluded.researched_at, next_research_at = excluded.next_research_at, updated_at = excluded.updated_at`,
    input.leadId,
    input.profile.qualification,
    input.profile.qualificationReason,
    input.profile.identityName,
    input.profile.identitySource,
    input.profile.identityConfidence,
    input.profile.category,
    input.profile.demoCategory,
    JSON.stringify(input.profile.confirmedProducts),
    JSON.stringify(input.profile.inferredProducts),
    JSON.stringify(input.profile.allProducts),
    JSON.stringify(input.profile.location),
    JSON.stringify(input.profile.contacts),
    JSON.stringify(input.profile.brand),
    JSON.stringify(input.profile.summary),
    input.profile.confidence,
    input.profile.qualityScore,
    JSON.stringify(input.profile.uncertainFindings),
    JSON.stringify(input.profile.conflicts),
    input.reportId,
    input.jobId,
    now,
    input.nextResearchAt,
    now,
    now,
  )
  const saved = await getBusinessProfile(db, input.leadId)
  if (!saved) throw new Error('Business profile could not be read after saving.')
  return saved
}

export async function recordOutcome(
  db: D1Database,
  input: { leadId: string | null; researchJobId?: string | null; outcomeType: string; details?: Record<string, unknown>; createdBy?: string | null },
): Promise<void> {
  await run(
    db,
    'INSERT INTO research_outcomes (id, lead_id, research_job_id, outcome_type, details, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
    newId(),
    input.leadId,
    input.researchJobId ?? null,
    input.outcomeType,
    JSON.stringify(input.details ?? {}),
    input.createdBy ?? null,
    nowIso(),
  )
}

export async function savePreviewQualityCheck(
  db: D1Database,
  input: {
    previewId: string
    leadId: string
    passed: boolean
    score: number
    checks: { key: string; label: string; passed: boolean; detail: string }[]
    issues: string[]
  },
): Promise<void> {
  await run(
    db,
    'INSERT INTO preview_quality_checks (id, preview_id, lead_id, passed, score, checks, issues, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    newId(),
    input.previewId,
    input.leadId,
    input.passed ? 1 : 0,
    input.score,
    JSON.stringify(input.checks),
    JSON.stringify(input.issues),
    nowIso(),
  )
}

export async function latestQualityCheck(db: D1Database, previewId: string): Promise<{ passed: boolean; score: number; issues: string[]; checks: { key: string; label: string; passed: boolean; detail: string }[] } | null> {
  const row = await first<{ passed: number; score: number; issues: string; checks: string }>(
    db,
    'SELECT passed, score, issues, checks FROM preview_quality_checks WHERE preview_id = ? ORDER BY created_at DESC LIMIT 1',
    previewId,
  )
  if (!row) return null
  return {
    passed: row.passed === 1,
    score: row.score,
    issues: parseJson<string[]>(row.issues, []),
    checks: parseJson<{ key: string; label: string; passed: boolean; detail: string }[]>(row.checks, []),
  }
}

export async function listRecentSourceFailures(db: D1Database, limit = 20): Promise<IntelligenceSourceFailureDto[]> {
  const rows = await all<{
    id: string
    lead_id: string | null
    business_name: string | null
    url: string
    host: string
    source_type: string
    status: string
    http_status: number | null
    note: string | null
    fetched_at: string
  }>(
    db,
    `SELECT sf.id, sf.lead_id, l.business_name, sf.url, sf.host, sf.source_type, sf.status, sf.http_status, sf.note, sf.fetched_at
       FROM source_fetches sf
       LEFT JOIN leads l ON l.id = sf.lead_id
      WHERE sf.status <> 'ok'
      ORDER BY sf.fetched_at DESC
      LIMIT ?`,
    Math.max(1, Math.min(limit, 100)),
  )
  return rows.map((row) => ({
    id: row.id,
    leadId: row.lead_id,
    businessName: row.business_name,
    url: row.url,
    host: row.host,
    sourceType: row.source_type,
    status: row.status,
    httpStatus: row.http_status,
    note: row.note,
    fetchedAt: row.fetched_at,
  }))
}

export async function listProfilesWithNames(db: D1Database, limit = 50): Promise<(BusinessProfileDto & { businessName: string })[]> {
  const rows = await all<ProfileRow>(
    db,
    `SELECT bp.*, COALESCE(NULLIF(l.business_name, ''), bp.identity_name, '') AS business_name
       FROM business_profiles bp
       JOIN leads l ON l.id = bp.lead_id
      ORDER BY bp.updated_at DESC
      LIMIT ?`,
    Math.max(1, Math.min(limit, 200)),
  )
  return rows.map((row) => ({ ...toProfileDto(row), businessName: row.business_name ?? '' }))
}

export async function outcomeCounts(db: D1Database): Promise<{ outcomeType: string; count: number }[]> {
  const rows = await all<{ outcome_type: string; n: number }>(db, 'SELECT outcome_type, COUNT(*) AS n FROM research_outcomes GROUP BY outcome_type ORDER BY n DESC')
  return rows.map((row) => ({ outcomeType: row.outcome_type, count: row.n }))
}
