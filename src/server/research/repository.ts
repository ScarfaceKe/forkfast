// Persistence for research jobs, reports, sources, findings, drafts and human
// reviews. Reports are immutable: a refresh writes a new version and history is
// never overwritten. Every multi-table write is one D1 batch.
import type { LeadDetail, PermissionStatus } from '../../shared/leads'
import type {
  AssessmentCriterion,
  Confidence,
  DraftChannel,
  DraftStatus,
  FindingKind,
  FindingReviewStatus,
  OpportunityLevel,
  ReadinessAssessmentDto,
  ReportSections,
  ReportStatus,
  ResearchDraftDto,
  ResearchFindingDto,
  ResearchJobDto,
  ResearchJobStatus,
  ResearchProgressStage,
  ResearchQueueStats,
  ResearchReportDto,
  ResearchSourceDto,
  SourceType,
  WebsiteSnapshot,
} from '../../shared/research'
import { all, first, newId, nowIso, parseJson, run } from '../db/client'
import { enqueueJob } from '../jobs/queue'
import { getLead } from '../leads/repository'

/** Reads the lead through the lead repository so research sees the same record. */
export const getLeadForResearch = (db: D1Database, leadId: string) => getLead(db, leadId)

export interface ResearchJobRow {
  id: string
  lead_id: string
  status: ResearchJobStatus
  request_kind: 'initial' | 'refresh' | 'retry'
  progress_stage: ResearchProgressStage
  progress_note: string | null
  attempts: number
  max_attempts: number
  engine: string
  context: string
  error: string | null
  report_id: string | null
  requested_by: string
  created_at: string
  started_at: string | null
  finished_at: string | null
  updated_at: string
  lead_name?: string | null
}

export interface ReportRow {
  id: string
  job_id: string
  lead_id: string
  version: number
  status: ReportStatus
  engine: 'rules' | 'openai'
  provider: string
  model: string | null
  sections: string
  website_snapshot: string | null
  created_at: string
  approved_at: string | null
  approved_by: string | null
}

const toJob = (row: ResearchJobRow): ResearchJobDto => ({
  id: row.id,
  leadId: row.lead_id,
  leadName: row.lead_name ?? '',
  status: row.status,
  requestKind: row.request_kind,
  progressStage: row.progress_stage,
  progressNote: row.progress_note,
  attempts: row.attempts,
  maxAttempts: row.max_attempts,
  error: row.error,
  reportId: row.report_id,
  requestedBy: row.requested_by,
  createdAt: row.created_at,
  startedAt: row.started_at,
  finishedAt: row.finished_at,
})

export async function findActiveResearchJob(db: D1Database, leadId: string): Promise<ResearchJobRow | null> {
  return first<ResearchJobRow>(
    db,
    "SELECT * FROM research_jobs WHERE lead_id = ? AND status IN ('queued', 'running') ORDER BY created_at DESC LIMIT 1",
    leadId,
  )
}

export interface CreateResearchJobResult {
  job: ResearchJobRow
  created: boolean
}

/**
 * Creates one research request and its worker job. The partial unique index on
 * active jobs is the real duplicate guard; on a lost race the winner is
 * returned instead of a second report being started.
 */
export async function createResearchJob(
  db: D1Database,
  options: { leadId: string; adminId: string; kind: 'initial' | 'refresh' | 'retry'; additionalUrls?: string[] },
): Promise<CreateResearchJobResult> {
  const existing = await findActiveResearchJob(db, options.leadId)
  if (existing) return { job: existing, created: false }

  const now = nowIso()
  const id = newId()
  try {
    await db
      .prepare(
        `INSERT INTO research_jobs (id, lead_id, status, request_kind, progress_stage, context, requested_by, created_at, updated_at)
         VALUES (?, ?, 'queued', ?, 'queued', ?, ?, ?, ?)`,
      )
      .bind(
        id,
        options.leadId,
        options.kind,
        JSON.stringify({ additionalUrls: (options.additionalUrls ?? []).slice(0, 3) }),
        options.adminId,
        now,
        now,
      )
      .run()
  } catch {
    const raced = await findActiveResearchJob(db, options.leadId)
    if (raced) return { job: raced, created: false }
    throw new Error('Could not create the research request.')
  }

  await enqueueJob(db, {
    type: 'research.run',
    payload: { researchJobId: id, leadId: options.leadId },
    idempotencyKey: `research.run:${id}`,
    maxAttempts: 1,
    createdBy: options.adminId,
    priority: 50,
  })

  const job = await first<ResearchJobRow>(db, 'SELECT * FROM research_jobs WHERE id = ?', id)
  if (!job) throw new Error('Research request insert did not produce a row.')
  return { job, created: true }
}

export async function requeueResearchJob(db: D1Database, job: ResearchJobRow, adminId: string): Promise<void> {
  const now = nowIso()
  await db
    .prepare(
      `UPDATE research_jobs SET status = 'queued', error = NULL, progress_stage = 'queued', progress_note = 'Retry requested', updated_at = ? WHERE id = ?`,
    )
    .bind(now, job.id)
    .run()
  await enqueueJob(db, {
    type: 'research.run',
    payload: { researchJobId: job.id, leadId: job.lead_id },
    idempotencyKey: `research.run:${job.id}:retry:${Date.now()}`,
    maxAttempts: 1,
    createdBy: adminId,
    priority: 40,
  })
}

export async function markJobRunning(db: D1Database, jobId: string): Promise<void> {
  const now = nowIso()
  await run(
    db,
    "UPDATE research_jobs SET status = 'running', started_at = COALESCE(started_at, ?), attempts = attempts + 1, progress_stage = 'collecting', progress_note = 'Collecting evidence', updated_at = ? WHERE id = ?",
    now,
    now,
    jobId,
  )
}

export async function setJobProgress(
  db: D1Database,
  jobId: string,
  stage: ResearchProgressStage,
  note: string | null,
): Promise<void> {
  await run(
    db,
    'UPDATE research_jobs SET progress_stage = ?, progress_note = ?, updated_at = ? WHERE id = ?',
    stage,
    note,
    nowIso(),
    jobId,
  )
}

export async function markJobFailed(db: D1Database, jobId: string, message: string): Promise<void> {
  const now = nowIso()
  await run(
    db,
    "UPDATE research_jobs SET status = 'failed', error = ?, progress_stage = 'done', progress_note = 'Failed', finished_at = ?, updated_at = ? WHERE id = ?",
    message.slice(0, 1000),
    now,
    now,
    jobId,
  )
}

export interface NewResearchReport {
  jobId: string
  leadId: string
  engine: 'rules' | 'openai'
  provider: string
  model: string | null
  sections: ReportSections
  snapshot: WebsiteSnapshot | null
  assessment: ReadinessAssessmentDto
  sources: ResearchSourceDto[]
  findings: ResearchFindingDto[]
  drafts: ResearchDraftDto[]
  usage: { requests: number; inputTokens: number; outputTokens: number; estimatedCostMicros: number } | null
}

export async function saveResearchReport(db: D1Database, input: NewResearchReport): Promise<string> {
  const versionRow = await first<{ version: number }>(
    db,
    'SELECT COALESCE(MAX(version), 0) + 1 AS version FROM research_reports WHERE lead_id = ?',
    input.leadId,
  )
  const version = versionRow?.version ?? 1
  const reportId = newId()
  const now = nowIso()

  const statements: D1PreparedStatement[] = [
    db
      .prepare(
        `INSERT INTO research_reports (id, job_id, lead_id, version, status, engine, provider, model, sections, website_snapshot, created_at)
         VALUES (?, ?, ?, ?, 'draft', ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        reportId,
        input.jobId,
        input.leadId,
        version,
        input.engine,
        input.provider,
        input.model,
        JSON.stringify(input.sections),
        input.snapshot ? JSON.stringify(input.snapshot) : null,
        now,
      ),
    db
      .prepare(
        `INSERT INTO research_assessments (report_id, readiness_score, criteria, opportunity, opportunity_reason, confidence, methodology, insufficient_evidence)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        reportId,
        input.assessment.readinessScore,
        JSON.stringify(input.assessment.criteria),
        input.assessment.opportunity,
        input.assessment.opportunityReason,
        input.assessment.confidence,
        input.assessment.methodology,
        input.assessment.insufficientEvidence ? 1 : 0,
      ),
  ]

  for (const source of input.sources) {
    statements.push(
      db
        .prepare(
          `INSERT INTO research_sources (id, report_id, name, url, source_type, official, accessed_at, evidence, confidence, verified, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(
          source.id,
          reportId,
          source.name,
          source.url,
          source.sourceType,
          source.official ? 1 : 0,
          source.accessedAt,
          source.evidence,
          source.confidence,
          source.verified ? 1 : 0,
          now,
        ),
    )
  }

  for (const finding of input.findings) {
    statements.push(
      db
        .prepare(
          `INSERT INTO research_findings (id, report_id, source_id, section, key, statement, kind, confidence, verified, review_status, value, verification_status, conflict_note, research_date, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?, ?, ?)`,
        )
        .bind(
          finding.id,
          reportId,
          finding.sourceId,
          finding.section,
          finding.key,
          finding.statement,
          finding.kind,
          finding.confidence,
          finding.verified ? 1 : 0,
          finding.value ?? null,
          finding.verificationStatus ?? 'unknown',
          finding.conflictNote ?? null,
          finding.researchDate ?? null,
          now,
        ),
    )
  }

  for (const draft of input.drafts) {
    statements.push(
      db
        .prepare(
          `INSERT INTO research_drafts (id, report_id, channel, language, body, status, permission_channel, permission_required, permission_note, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(
          draft.id,
          reportId,
          draft.channel,
          draft.language,
          draft.body,
          draft.status,
          draft.permissionChannel,
          draft.permissionRequired ? 1 : 0,
          draft.permissionNote,
          now,
        ),
    )
  }

  if (input.usage) {
    statements.push(
      db
        .prepare(
          `INSERT INTO ai_usage (id, job_id, report_id, provider, model, requests, input_tokens, output_tokens, estimated_cost_micros, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(
          newId(),
          input.jobId,
          reportId,
          input.provider,
          input.model,
          input.usage.requests,
          input.usage.inputTokens,
          input.usage.outputTokens,
          input.usage.estimatedCostMicros,
          now,
        ),
    )
  }

  statements.push(
    db
      .prepare(
        "UPDATE research_jobs SET status = 'awaiting_review', report_id = ?, progress_stage = 'done', progress_note = 'Report ready for review', finished_at = ?, updated_at = ? WHERE id = ?",
      )
      .bind(reportId, now, now, input.jobId),
  )

  await db.batch(statements)
  return reportId
}

export async function getResearchJob(db: D1Database, jobId: string): Promise<ResearchJobRow | null> {
  return first<ResearchJobRow>(
    db,
    `SELECT rj.*, l.business_name AS lead_name
       FROM research_jobs rj
       JOIN leads l ON l.id = rj.lead_id
      WHERE rj.id = ?`,
    jobId,
  )
}

export async function listResearchJobs(
  db: D1Database,
  filters: { status?: ResearchJobStatus; leadId?: string; limit?: number } = {},
): Promise<ResearchJobDto[]> {
  const where: string[] = []
  const params: unknown[] = []
  if (filters.status) {
    where.push('rj.status = ?')
    params.push(filters.status)
  }
  if (filters.leadId) {
    where.push('rj.lead_id = ?')
    params.push(filters.leadId)
  }
  const limit = Math.max(1, Math.min(filters.limit ?? 100, 200))
  const rows = await all<ResearchJobRow>(
    db,
    `SELECT rj.*, l.business_name AS lead_name
       FROM research_jobs rj
       JOIN leads l ON l.id = rj.lead_id
       ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
      ORDER BY rj.created_at DESC
      LIMIT ?`,
    ...params,
    limit,
  )
  return rows.map(toJob)
}

export async function researchStats(db: D1Database): Promise<ResearchQueueStats> {
  const [jobs, high, insufficient, drafts, awaiting] = await Promise.all([
    all<{ status: ResearchJobStatus; n: number }>(db, 'SELECT status, COUNT(*) AS n FROM research_jobs GROUP BY status'),
    first<{ n: number }>(
      db,
      "SELECT COUNT(DISTINCT r.lead_id) AS n FROM research_reports r JOIN research_assessments a ON a.report_id = r.id WHERE r.status IN ('draft', 'approved') AND COALESCE(a.override_opportunity, a.opportunity) = 'high'",
    ),
    first<{ n: number }>(
      db,
      "SELECT COUNT(DISTINCT r.lead_id) AS n FROM research_reports r JOIN research_assessments a ON a.report_id = r.id WHERE r.status IN ('draft', 'approved') AND COALESCE(a.override_opportunity, a.opportunity) = 'insufficient'",
    ),
    first<{ n: number }>(
      db,
      "SELECT COUNT(*) AS n FROM research_drafts d JOIN research_reports r ON r.id = d.report_id WHERE d.status = 'draft' AND r.status = 'draft'",
    ),
    first<{ n: number }>(
      db,
      "SELECT COUNT(*) AS n FROM leads l WHERE l.archived_at IS NULL AND NOT EXISTS (SELECT 1 FROM research_jobs rj WHERE rj.lead_id = l.id)",
    ),
  ])
  const byStatus = new Map(jobs.map((row) => [row.status, row.n]))
  return {
    awaiting: awaiting?.n ?? 0,
    inProgress: (byStatus.get('running') ?? 0) + (byStatus.get('queued') ?? 0),
    awaitingReview: byStatus.get('awaiting_review') ?? 0,
    approved: byStatus.get('approved') ?? 0,
    failed: byStatus.get('failed') ?? 0,
    highOpportunity: high?.n ?? 0,
    insufficientEvidence: insufficient?.n ?? 0,
    draftsToReview: drafts?.n ?? 0,
  }
}

export async function listResearchCandidates(
  db: D1Database,
  limit = 10,
): Promise<{ id: string; businessName: string; category: string | null; websiteStatus: string; status: string }[]> {
  const rows = await all<{ id: string; business_name: string; category: string | null; website_status: string; status: string }>(
    db,
    `SELECT l.id, l.business_name, l.category, l.website_status, l.status
       FROM leads l
      WHERE l.archived_at IS NULL
        AND NOT EXISTS (SELECT 1 FROM research_jobs rj WHERE rj.lead_id = l.id)
      ORDER BY l.created_at DESC
      LIMIT ?`,
    Math.max(1, Math.min(limit, 50)),
  )
  return rows.map((row) => ({
    id: row.id,
    businessName: row.business_name,
    category: row.category,
    websiteStatus: row.website_status,
    status: row.status,
  }))
}

interface AssessmentRow {
  report_id: string
  readiness_score: number | null
  criteria: string
  opportunity: OpportunityLevel
  opportunity_reason: string
  confidence: Confidence
  methodology: string
  insufficient_evidence: number
  override_opportunity: OpportunityLevel | null
  override_reason: string | null
  override_admin_id: string | null
  override_at: string | null
}

const toReport = async (db: D1Database, row: ReportRow): Promise<ResearchReportDto> => {
  const [assessmentRow, sources, findings, drafts] = await Promise.all([
    first<AssessmentRow>(db, 'SELECT * FROM research_assessments WHERE report_id = ?', row.id),
    all<{
      id: string
      name: string
      url: string | null
      source_type: SourceType
      official: number
      accessed_at: string
      evidence: string
      confidence: Confidence
      verified: number
    }>(db, 'SELECT * FROM research_sources WHERE report_id = ? ORDER BY created_at ASC', row.id),
    all<{
      id: string
      source_id: string | null
      section: string
      key: string
      statement: string
      kind: FindingKind
      confidence: Confidence
      verified: number
      review_status: FindingReviewStatus
      corrected_value: string | null
      reviewed_by: string | null
      reviewed_at: string | null
      value: string | null
      verification_status: string | null
      conflict_note: string | null
      research_date: string | null
    }>(db, 'SELECT * FROM research_findings WHERE report_id = ? ORDER BY section ASC, created_at ASC', row.id),
    all<{
      id: string
      channel: DraftChannel
      language: string
      body: string
      status: DraftStatus
      permission_channel: string | null
      permission_required: number
      permission_note: string
      reviewed_by: string | null
      reviewed_at: string | null
      created_at: string
    }>(db, 'SELECT * FROM research_drafts WHERE report_id = ? ORDER BY created_at ASC', row.id),
  ])

  const criteria: AssessmentCriterion[] = parseJson<AssessmentCriterion[]>(assessmentRow?.criteria, [])
  const assessment: ReadinessAssessmentDto = {
    readinessScore: assessmentRow?.readiness_score ?? null,
    criteria,
    opportunity: assessmentRow?.opportunity ?? 'insufficient',
    opportunityReason: assessmentRow?.opportunity_reason ?? '',
    confidence: assessmentRow?.confidence ?? 'low',
    methodology: assessmentRow?.methodology ?? 'forkfast-readiness-v1',
    insufficientEvidence: Boolean(assessmentRow?.insufficient_evidence),
    humanOverride:
      assessmentRow?.override_opportunity && assessmentRow.override_reason && assessmentRow.override_at
        ? {
            opportunity: assessmentRow.override_opportunity,
            reason: assessmentRow.override_reason,
            adminId: assessmentRow.override_admin_id ?? '',
            at: assessmentRow.override_at,
          }
        : null,
  }

  return {
    id: row.id,
    jobId: row.job_id,
    leadId: row.lead_id,
    version: row.version,
    status: row.status,
    engine: row.engine,
    provider: row.provider,
    model: row.model,
    createdAt: row.created_at,
    approvedAt: row.approved_at,
    approvedBy: row.approved_by,
    sections: parseJson<ReportSections>(row.sections, {} as ReportSections),
    assessment,
    sources: sources.map(
      (source): ResearchSourceDto => ({
        id: source.id,
        name: source.name,
        url: source.url,
        sourceType: source.source_type,
        official: Boolean(source.official),
        accessedAt: source.accessed_at,
        evidence: source.evidence,
        confidence: source.confidence,
        verified: Boolean(source.verified),
      }),
    ),
    findings: findings.map(
      (finding): ResearchFindingDto => ({
        id: finding.id,
        sourceId: finding.source_id,
        section: finding.section,
        key: finding.key,
        statement: finding.statement,
        kind: finding.kind,
        confidence: finding.confidence,
        verified: Boolean(finding.verified),
        value: finding.value,
        verificationStatus: (finding.verification_status ?? 'unknown') as ResearchFindingDto['verificationStatus'],
        conflictNote: finding.conflict_note,
        researchDate: finding.research_date,
        reviewStatus: finding.review_status,
        correctedValue: finding.corrected_value,
        reviewedBy: finding.reviewed_by,
        reviewedAt: finding.reviewed_at,
      }),
    ),
    drafts: drafts.map(
      (draft): ResearchDraftDto => ({
        id: draft.id,
        channel: draft.channel,
        language: draft.language,
        body: draft.body,
        status: draft.status,
        permissionChannel: draft.permission_channel,
        permissionRequired: Boolean(draft.permission_required),
        permissionNote: draft.permission_note,
        reviewedBy: draft.reviewed_by,
        reviewedAt: draft.reviewed_at,
        createdAt: draft.created_at,
      }),
    ),
    websiteSnapshot: row.website_snapshot ? parseJson<WebsiteSnapshot | null>(row.website_snapshot, null) : null,
  }
}

export async function getReport(db: D1Database, reportId: string): Promise<ResearchReportDto | null> {
  const row = await first<ReportRow>(db, 'SELECT * FROM research_reports WHERE id = ?', reportId)
  return row ? toReport(db, row) : null
}

export async function reportForJob(db: D1Database, jobId: string): Promise<ResearchReportDto | null> {
  const row = await first<ReportRow>(db, 'SELECT * FROM research_reports WHERE job_id = ?', jobId)
  return row ? toReport(db, row) : null
}

export async function reportsForLead(db: D1Database, leadId: string): Promise<ResearchReportDto[]> {
  const rows = await all<ReportRow>(db, 'SELECT * FROM research_reports WHERE lead_id = ? ORDER BY version DESC', leadId)
  return Promise.all(rows.map((row) => toReport(db, row)))
}

export async function reviewReport(
  db: D1Database,
  reportId: string,
  adminId: string,
  decision: 'approved' | 'rejected' | 'changes_requested',
  reason: string | null,
): Promise<boolean> {
  const report = await first<ReportRow>(db, 'SELECT * FROM research_reports WHERE id = ?', reportId)
  if (!report) return false
  if (report.status !== 'draft' && decision !== 'changes_requested') return false
  const now = nowIso()
  const statements: D1PreparedStatement[] = [
    db
      .prepare(
        'INSERT INTO research_reviews (id, report_id, job_id, admin_id, decision, reason, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
      )
      .bind(newId(), reportId, report.job_id, adminId, decision, reason, now),
  ]

  if (decision === 'approved') {
    // Earlier approved versions stay in history, marked superseded.
    statements.push(
      db
        .prepare(
          "UPDATE research_reports SET status = 'superseded' WHERE lead_id = ? AND id <> ? AND status = 'approved'",
        )
        .bind(report.lead_id, reportId),
    )
    statements.push(
      db
        .prepare("UPDATE research_reports SET status = 'approved', approved_at = ?, approved_by = ? WHERE id = ?")
        .bind(now, adminId, reportId),
    )
    statements.push(
      db.prepare("UPDATE research_jobs SET status = 'approved', updated_at = ? WHERE id = ?").bind(now, report.job_id),
    )
  } else if (decision === 'rejected') {
    statements.push(
      db.prepare("UPDATE research_reports SET status = 'rejected' WHERE id = ?").bind(reportId),
    )
    statements.push(
      db.prepare("UPDATE research_jobs SET status = 'rejected', updated_at = ? WHERE id = ?").bind(now, report.job_id),
    )
  }
  await db.batch(statements)
  return true
}

export async function reviewFinding(
  db: D1Database,
  reportId: string,
  findingId: string,
  adminId: string,
  status: 'accepted' | 'rejected',
  correctedValue: string | null,
): Promise<boolean> {
  const changes = await run(
    db,
    `UPDATE research_findings
        SET review_status = ?, verified = ?, corrected_value = ?, reviewed_by = ?, reviewed_at = ?,
            value = COALESCE(?, value),
            verification_status = CASE WHEN ? IS NOT NULL THEN 'verified' ELSE verification_status END
      WHERE id = ? AND report_id = ?`,
    status,
    status === 'accepted' ? 1 : 0,
    correctedValue,
    adminId,
    nowIso(),
    correctedValue,
    correctedValue,
    findingId,
    reportId,
  )
  return changes > 0
}

/** Usage is exposed only as aggregates; prompts and completions are not stored. */

export async function overrideAssessment(
  db: D1Database,
  reportId: string,
  adminId: string,
  opportunity: OpportunityLevel,
  reason: string,
): Promise<boolean> {
  const changes = await run(
    db,
    `UPDATE research_assessments
        SET override_opportunity = ?, override_reason = ?, override_admin_id = ?, override_at = ?
      WHERE report_id = ?`,
    opportunity,
    reason,
    adminId,
    nowIso(),
    reportId,
  )
  return changes > 0
}

export async function updateDraft(
  db: D1Database,
  reportId: string,
  draftId: string,
  body: string,
  status: DraftStatus | null,
  adminId: string,
): Promise<boolean> {
  const draft = await first<{ permission_required: number; status: DraftStatus }>(
    db,
    'SELECT permission_required, status FROM research_drafts WHERE id = ? AND report_id = ?',
    draftId,
    reportId,
  )
  if (!draft) return false
  // A draft without recorded permission can never be flipped to approved by
  // editing it; permission is checked when the draft is produced.
  if (status === 'approved' && draft.permission_required) return false
  const changes = await run(
    db,
    'UPDATE research_drafts SET body = ?, status = ?, reviewed_by = ?, reviewed_at = ? WHERE id = ? AND report_id = ?',
    body,
    status ?? draft.status,
    adminId,
    nowIso(),
    draftId,
    reportId,
  )
  return changes > 0
}

/** Usage is exposed only as aggregates; prompts and completions are not stored. */
export async function usageSummary(db: D1Database): Promise<{ runs: number; inputTokens: number; outputTokens: number; estimatedCostMicros: number }> {
  const row = await first<{ runs: number; input: number; output: number; cost: number }>(
    db,
    'SELECT COUNT(*) AS runs, COALESCE(SUM(input_tokens), 0) AS input, COALESCE(SUM(output_tokens), 0) AS output, COALESCE(SUM(estimated_cost_micros), 0) AS cost FROM ai_usage',
  )
  return {
    runs: row?.runs ?? 0,
    inputTokens: row?.input ?? 0,
    outputTokens: row?.output ?? 0,
    estimatedCostMicros: row?.cost ?? 0,
  }
}

/** Adds the review history for the report page; audits stay in audit_log. */
export async function reviewHistory(
  db: D1Database,
  reportId: string,
): Promise<{ decision: string; reason: string | null; adminId: string; at: string }[]> {
  const rows = await all<{ decision: string; reason: string | null; admin_id: string; created_at: string }>(
    db,
    'SELECT decision, reason, admin_id, created_at FROM research_reviews WHERE report_id = ? ORDER BY created_at DESC',
    reportId,
  )
  return rows.map((row) => ({ decision: row.decision, reason: row.reason, adminId: row.admin_id, at: row.created_at }))
}

/** Convenience for the engine: the permission state a draft must respect. */
export type { LeadDetail, PermissionStatus }
