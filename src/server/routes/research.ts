// AI research API. Mounted at /api/admin/research behind the admin session
// middleware; every mutation is same-origin and role guarded by requireWrite.
// There is deliberately no route that sends a message: drafts leave the system
// only when a person copies them into their own channel.
import { Hono } from 'hono'

import { recordAudit } from '../audit/log'
import { requireWrite, type AdminEnv } from '../auth/guard'
import { readConfig } from '../config'
import { first, requireDb, run } from '../db/client'
import { ApiError, handleApiError } from '../http/errors'
import { jsonOk } from '../http/responses'
import { getLead } from '../leads/repository'
import {
  batchPreview,
  batchSettingsProblem,
  cancelBatch,
  getBatch,
  pauseBatch,
  resumeBatch,
  saveBatchSettings,
  startBatch,
} from '../research/batch'
import {
  createResearchJob,
  findActiveResearchJob,
  getReport,
  getResearchJob,
  listResearchCandidates,
  listResearchJobs,
  overrideAssessment,
  reportForJob,
  reportsForLead,
  requeueResearchJob,
  researchStats,
  type ResearchJobRow,
  reviewFinding,
  reviewReport,
  updateDraft,
  usageSummary,
} from '../research/repository'
import { nowIso } from '../db/client'
import {
  OPPORTUNITY_LEVELS,
  REPORT_DECISIONS,
  RESEARCH_JOB_STATUSES,
  type DraftStatus,
  type OpportunityLevel,
  type ReportDecision,
  type ResearchJobDetailResponse,
  type ResearchJobStatus,
  type ResearchQueueResponse,
} from '../../shared/research'
import { normaliseWebUrl } from '../../shared/leads'

async function readJson(request: { json: () => Promise<unknown> }): Promise<Record<string, unknown>> {
  const body = await request.json().catch(() => null)
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new ApiError(400, 'bad_request', 'Send a JSON object.')
  }
  return body as Record<string, unknown>
}

const aiInfo = (env: Parameters<typeof readConfig>[0]) => {
  const config = readConfig(env)
  return {
    configured: config.ai.configured,
    engine: config.ai.provider,
    model: config.ai.model,
    note: config.ai.note,
  }
}

const isOpportunity = (value: unknown): value is OpportunityLevel =>
  typeof value === 'string' && OPPORTUNITY_LEVELS.some((entry) => entry.value === value)

export function createResearchRoutes(): Hono<AdminEnv> {
  const routes = new Hono<AdminEnv>()

  /** Queue, statistics and leads that have never been researched. */
  routes.get('/', async (c) => {
    const db = requireDb(c.env)
    const statusParam = c.req.query('status')
    const status = RESEARCH_JOB_STATUSES.some((entry) => entry.value === statusParam)
      ? (statusParam as ResearchJobStatus)
      : undefined
    const [jobs, stats, candidates] = await Promise.all([
      listResearchJobs(db, { status, leadId: c.req.query('leadId'), limit: 100 }),
      researchStats(db),
      listResearchCandidates(db, 10),
    ])
    const body: ResearchQueueResponse = { jobs, stats, candidates, ai: aiInfo(c.env) }
    return jsonOk(body)
  })

  routes.get('/usage', async (c) => jsonOk(await usageSummary(requireDb(c.env))))

  /**
   * Starts a deliberate research run. Repeated requests return the existing
   * active run with 409 instead of creating a second report.
   */
  routes.post('/leads/:leadId', requireWrite, async (c) => {
    const db = requireDb(c.env)
    const admin = c.get('admin')
    const lead = await getLead(db, c.req.param('leadId'))
    if (!lead) throw new ApiError(404, 'not_found', 'That lead does not exist.')
    if (lead.archivedAt) throw new ApiError(409, 'lead_archived', 'Restore the lead before researching it.')

    const body = await readJson(c.req)
    const rawUrls = Array.isArray(body.additionalUrls) ? body.additionalUrls : []
    if (rawUrls.length > 3) throw new ApiError(422, 'too_many_urls', 'Add at most three extra URLs.')
    const additionalUrls: string[] = []
    for (const entry of rawUrls) {
      if (typeof entry !== 'string' || !entry.trim()) continue
      const normalised = normaliseWebUrl(entry)
      if (!normalised) throw new ApiError(422, 'invalid_url', `That is not a valid public URL: ${entry.slice(0, 120)}`)
      if (!additionalUrls.includes(normalised.url)) additionalUrls.push(normalised.url)
    }

    const existing = await findActiveResearchJob(db, lead.id)
    if (existing) {
      throw new ApiError(409, 'research_in_progress', 'Research is already queued or running for this lead.', {
        job: toJobDto(existing),
      })
    }

    const prior = await first<{ n: number }>(db, 'SELECT COUNT(*) AS n FROM research_jobs WHERE lead_id = ?', lead.id)
    const result = await createResearchJob(db, {
      leadId: lead.id,
      adminId: admin.id,
      kind: (prior?.n ?? 0) > 0 ? 'refresh' : 'initial',
      additionalUrls,
    })
    if (!result.created) {
      throw new ApiError(409, 'research_in_progress', 'Research is already queued or running for this lead.', {
        job: toJobDto(result.job),
      })
    }

    await run(
      db,
      "UPDATE leads SET status = 'research_pending', updated_at = ? WHERE id = ? AND status IN ('draft', 'new')",
      nowIso(),
      lead.id,
    )

    await recordAudit(db, {
      action: 'research.requested',
      actor: { id: admin.id, email: admin.email },
      entityType: 'lead',
      entityId: lead.id,
      metadata: {
        researchJobId: result.job.id,
        kind: result.job.request_kind,
        additionalUrls: additionalUrls.length,
        engine: readConfig(c.env).ai.provider,
      },
      request: c.req.raw,
    })

    return jsonOk({ job: toJobDto(result.job), engine: readConfig(c.env).ai.provider }, { status: 202 })
  })

  routes.get('/reports/:reportId', async (c) => {
    const db = requireDb(c.env)
    const report = await getReport(db, c.req.param('reportId'))
    if (!report) throw new ApiError(404, 'not_found', 'That research report does not exist.')
    const job = await getResearchJob(db, report.jobId)
    return jsonOk({ report, job })
  })

  /** Human review of the whole report. */
  routes.post('/reports/:reportId/review', requireWrite, async (c) => {
    const db = requireDb(c.env)
    const admin = c.get('admin')
    const body = await readJson(c.req)
    const decision = body.decision
    if (typeof decision !== 'string' || !REPORT_DECISIONS.includes(decision as ReportDecision)) {
      throw new ApiError(422, 'invalid_decision', 'Choose approve, reject or request changes.')
    }
    const reason = typeof body.reason === 'string' ? body.reason.trim().slice(0, 1000) : ''
    if ((decision === 'rejected' || decision === 'changes_requested') && reason.length < 3) {
      throw new ApiError(422, 'reason_required', 'Explain the decision so the history is useful.')
    }

    const report = await getReport(db, c.req.param('reportId'))
    if (!report) throw new ApiError(404, 'not_found', 'That research report does not exist.')

    const changed = await reviewReport(db, report.id, admin.id, decision as ReportDecision, reason || null)
    if (!changed) throw new ApiError(409, 'not_reviewable', 'Only a report awaiting review can be approved or rejected.')

    await recordAudit(db, {
      action:
        decision === 'approved'
          ? 'research.report_approved'
          : decision === 'rejected'
            ? 'research.report_rejected'
            : 'research.changes_requested',
      actor: { id: admin.id, email: admin.email },
      entityType: 'research_report',
      entityId: report.id,
      metadata: { leadId: report.leadId, version: report.version, reason },
      request: c.req.raw,
    })

    const job = await getResearchJob(db, report.jobId)
    return jsonOk({ report: await getReport(db, report.id), job })
  })

  /** Accept, reject or correct one finding. AI text is never auto-approved. */
  routes.post('/reports/:reportId/findings/:findingId/review', requireWrite, async (c) => {
    const db = requireDb(c.env)
    const admin = c.get('admin')
    const body = await readJson(c.req)
    const status = body.status
    if (status !== 'accepted' && status !== 'rejected') {
      throw new ApiError(422, 'invalid_status', 'Mark the finding accepted or rejected.')
    }
    const correctedValue =
      typeof body.correctedValue === 'string' && body.correctedValue.trim() ? body.correctedValue.trim().slice(0, 1000) : null

    const report = await getReport(db, c.req.param('reportId'))
    if (!report) throw new ApiError(404, 'not_found', 'That research report does not exist.')
    if (report.status !== 'draft') {
      throw new ApiError(409, 'report_locked', 'Approved and rejected reports are read-only. Request updated research instead.')
    }
    const finding = report.findings.find((entry) => entry.id === c.req.param('findingId'))
    if (!finding) throw new ApiError(404, 'not_found', 'That finding is not part of this report.')

    const changed = await reviewFinding(db, report.id, finding.id, admin.id, status, correctedValue)
    if (!changed) throw new ApiError(409, 'not_reviewable', 'That finding could not be updated.')

    await recordAudit(db, {
      action: 'research.finding_reviewed',
      actor: { id: admin.id, email: admin.email },
      entityType: 'research_report',
      entityId: report.id,
      metadata: { findingId: finding.id, status, corrected: Boolean(correctedValue), key: finding.key },
      request: c.req.raw,
    })
    return jsonOk({ report: await getReport(db, report.id) })
  })

  /** Human override keeps the AI assessment alongside the decision. */
  routes.post('/reports/:reportId/override', requireWrite, async (c) => {
    const db = requireDb(c.env)
    const admin = c.get('admin')
    const body = await readJson(c.req)
    if (!isOpportunity(body.opportunity)) {
      throw new ApiError(422, 'invalid_opportunity', 'Choose high, medium, low or insufficient.')
    }
    const reason = typeof body.reason === 'string' ? body.reason.trim().slice(0, 1000) : ''
    if (reason.length < 3) throw new ApiError(422, 'reason_required', 'Record why the assessment is being overridden.')

    const report = await getReport(db, c.req.param('reportId'))
    if (!report) throw new ApiError(404, 'not_found', 'That research report does not exist.')
    if (report.status !== 'draft') {
      throw new ApiError(409, 'report_locked', 'Approved and rejected reports are read-only. Request updated research instead.')
    }
    const changed = await overrideAssessment(db, report.id, admin.id, body.opportunity, reason)
    if (!changed) throw new ApiError(409, 'not_reviewable', 'That assessment could not be overridden.')

    await recordAudit(db, {
      action: 'research.assessment_overridden',
      actor: { id: admin.id, email: admin.email },
      entityType: 'research_report',
      entityId: report.id,
      metadata: {
        from: report.assessment.humanOverride?.opportunity ?? report.assessment.opportunity,
        to: body.opportunity,
        reason,
      },
      request: c.req.raw,
    })
    return jsonOk({ report: await getReport(db, report.id) })
  })

  /** Editing or approving one draft. Approval is refused without permission. */
  routes.post('/reports/:reportId/drafts/:draftId', requireWrite, async (c) => {
    const db = requireDb(c.env)
    const admin = c.get('admin')
    const body = await readJson(c.req)
    const report = await getReport(db, c.req.param('reportId'))
    if (!report) throw new ApiError(404, 'not_found', 'That research report does not exist.')
    if (report.status !== 'draft') {
      throw new ApiError(409, 'report_locked', 'Approved and rejected reports are read-only. Request updated research instead.')
    }
    const draft = report.drafts.find((entry) => entry.id === c.req.param('draftId'))
    if (!draft) throw new ApiError(404, 'not_found', 'That draft is not part of this report.')

    const text = typeof body.body === 'string' ? body.body.trim() : ''
    if (text.length < 10) throw new ApiError(422, 'validation_failed', 'Write the draft before saving it.', {
      fieldErrors: { body: 'At least 10 characters.' },
    })
    if (text.length > 4000) throw new ApiError(422, 'validation_failed', 'Keep the draft under 4,000 characters.')

    const allowed: DraftStatus[] = ['draft', 'approved', 'rejected']
    const status = typeof body.status === 'string' && allowed.includes(body.status as DraftStatus) ? (body.status as DraftStatus) : null
    if (status === 'approved' && draft.permissionRequired) {
      throw new ApiError(
        409,
        'permission_required',
        'Communication permission is not recorded for this channel, so this draft cannot be approved for sending.',
      )
    }

    const changed = await updateDraft(db, report.id, draft.id, text, status, admin.id)
    if (!changed) throw new ApiError(409, 'not_updated', 'That draft could not be updated.')

    await recordAudit(db, {
      action: status === 'approved' ? 'research.draft_approved' : 'research.draft_updated',
      actor: { id: admin.id, email: admin.email },
      entityType: 'research_report',
      entityId: report.id,
      metadata: {
        draftId: draft.id,
        channel: draft.channel,
        status: status ?? draft.status,
        permissionRequired: draft.permissionRequired,
        chars: text.length,
      },
      request: c.req.raw,
    })
    return jsonOk({ report: await getReport(db, report.id) })
  })

  // --- Optional batch research -------------------------------------------
  // Declared before `/:jobId` so the literal path is not read as a job id.
  routes.get('/batch', async (c) => jsonOk(await batchPreview(c.env, requireDb(c.env))))

  /** Only an administrator with write access may change these settings. */
  routes.put('/batch/settings', requireWrite, async (c) => {
    const db = requireDb(c.env)
    const admin = c.get('admin')
    const body = await readJson(c.req)
    const problem = batchSettingsProblem(body)
    if (problem) throw new ApiError(422, 'validation_failed', problem)
    const settings = await saveBatchSettings(db, admin.id, body)
    await recordAudit(db, {
      action: 'research.batch_settings_updated',
      actor: { id: admin.id, email: admin.email },
      entityType: 'system_settings',
      entityId: 'research.batch',
      metadata: {
        enabled: settings.enabled,
        maxLeadsPerBatch: settings.maxLeadsPerBatch,
        maxRunsPerDay: settings.maxRunsPerDay,
        maxCostMicrosPerDay: settings.maxCostMicrosPerDay,
        allowPaidRuns: settings.allowPaidRuns,
      },
      request: c.req.raw,
    })
    return jsonOk(await batchPreview(c.env, db))
  })

  routes.post('/batch/start', requireWrite, async (c) => {
    const db = requireDb(c.env)
    const admin = c.get('admin')
    const body = await readJson(c.req)
    const batch = await startBatch(c.env, db, admin.id, { maxLeads: body.maxLeads })
    await recordAudit(db, {
      action: 'research.batch_started',
      actor: { id: admin.id, email: admin.email },
      entityType: 'research_batch',
      entityId: batch.id,
      metadata: { leads: batch.counts.total, maxLeads: batch.maxLeads },
      request: c.req.raw,
    })
    return jsonOk({ batch, preview: await batchPreview(c.env, db) }, { status: 202 })
  })

  routes.post('/batch/:batchId/pause', requireWrite, async (c) => {
    const db = requireDb(c.env)
    const admin = c.get('admin')
    const batchId = c.req.param('batchId')
    const changed = await pauseBatch(db, batchId)
    if (!changed) throw new ApiError(409, 'not_running', 'Only a running batch can be paused.')
    await recordAudit(db, {
      action: 'research.batch_paused',
      actor: { id: admin.id, email: admin.email },
      entityType: 'research_batch',
      entityId: batchId,
      request: c.req.raw,
    })
    return jsonOk({ batch: await getBatch(db, batchId) })
  })

  routes.post('/batch/:batchId/resume', requireWrite, async (c) => {
    const db = requireDb(c.env)
    const admin = c.get('admin')
    const batch = await resumeBatch(c.env, db, c.req.param('batchId'))
    await recordAudit(db, {
      action: 'research.batch_resumed',
      actor: { id: admin.id, email: admin.email },
      entityType: 'research_batch',
      entityId: batch.id,
      request: c.req.raw,
    })
    return jsonOk({ batch })
  })

  routes.post('/batch/:batchId/cancel', requireWrite, async (c) => {
    const db = requireDb(c.env)
    const admin = c.get('admin')
    const batch = await cancelBatch(db, c.req.param('batchId'))
    await recordAudit(db, {
      action: 'research.batch_cancelled',
      actor: { id: admin.id, email: admin.email },
      entityType: 'research_batch',
      entityId: batch.id,
      metadata: { queued: batch.counts.started, pending: batch.counts.pending },
      request: c.req.raw,
    })
    return jsonOk({ batch })
  })

  /** Retry a failed run. The same research request is reused. */
  routes.post('/:jobId/retry', requireWrite, async (c) => {
    const db = requireDb(c.env)
    const admin = c.get('admin')
    const job = await getResearchJob(db, c.req.param('jobId'))
    if (!job) throw new ApiError(404, 'not_found', 'That research request does not exist.')
    if (job.status !== 'failed') throw new ApiError(409, 'not_retryable', 'Only a failed research request can be retried.')
    // A retry is an explicit human decision, not part of the automatic retry
    // policy, so it is always allowed and records a fresh attempt.
    await requeueResearchJob(db, job, admin.id)
    await recordAudit(db, {
      action: 'research.retried',
      actor: { id: admin.id, email: admin.email },
      entityType: 'research_job',
      entityId: job.id,
      metadata: { leadId: job.lead_id, attempts: job.attempts },
      request: c.req.raw,
    })
    return jsonOk({ job: await getResearchJob(db, job.id) }, { status: 202 })
  })

  /** One research request, its report and the earlier versions. */
  routes.get('/:jobId', async (c) => {
    const db = requireDb(c.env)
    const job = await getResearchJob(db, c.req.param('jobId'))
    if (!job) throw new ApiError(404, 'not_found', 'That research request does not exist.')
    const [report, history] = await Promise.all([
      job.report_id ? getReport(db, job.report_id) : reportForJob(db, job.id),
      reportsForLead(db, job.lead_id),
    ])
    const body: ResearchJobDetailResponse = { job: toJobDto(job), report, history, ai: aiInfo(c.env) }
    return jsonOk(body)
  })

  routes.all('*', () => {
    throw new ApiError(404, 'not_found', 'Unknown research endpoint.')
  })

  routes.onError((error) => handleApiError(error))

  return routes
}

/** Local copy of the row-to-DTO shape used by the queue. */
function toJobDto(row: ResearchJobRow) {
  return {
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
  }
}
