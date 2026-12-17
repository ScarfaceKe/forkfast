// Read model for the intelligence control centre. Every number comes from the
// database or queue tables, so the dashboard shows the real engine state even
// when it was not open while work ran.
import type { IntelligenceDashboardResponse } from '../../shared/intelligence'
import { readConfig } from '../config'
import { all, first } from '../db/client'
import type { Env } from '../env'
import { dueJobCount, jobCounts } from '../jobs/queue'
import { listProfilesWithNames, listRecentSourceFailures, outcomeCounts } from './repository'
import { readIntelligenceSettings } from './settings'

const todayStart = (): string => `${new Date().toISOString().slice(0, 10)}T00:00:00.000Z`

const count = async (db: D1Database, sql: string, ...params: unknown[]): Promise<number> => {
  const row = await first<{ n: number }>(db, sql, ...params)
  return row?.n ?? 0
}

export async function getIntelligenceDashboard(env: Env, db: D1Database): Promise<IntelligenceDashboardResponse> {
  const config = readConfig(env)
  const today = todayStart()

  const [
    settings,
    queueCounts,
    dueJobs,
    schedulerRow,
    discovered,
    qualificationRows,
    generating,
    previewRows,
    failedJobs,
    purchaseRow,
    engagementRows,
    aiToday,
    aiTotal,
    sourceFailures,
    recentProfiles,
    recentJobs,
    outcomes,
  ] = await Promise.all([
    readIntelligenceSettings(db),
    jobCounts(db),
    dueJobCount(db),
    first<{ next: string | null; active: number }>(
      db,
      `SELECT MIN(CASE WHEN status = 'queued' THEN run_at END) AS next,
              SUM(CASE WHEN status IN ('queued', 'running') THEN 1 ELSE 0 END) AS active
         FROM jobs WHERE type = 'intelligence.scheduler'`,
    ),
    count(db, 'SELECT COUNT(*) AS n FROM leads WHERE archived_at IS NULL'),
    all<{ qualification: string; n: number }>(db, 'SELECT qualification, COUNT(*) AS n FROM business_profiles GROUP BY qualification'),
    count(
      db,
      `SELECT COUNT(*) AS n FROM research_jobs rj
         JOIN leads l ON l.id = rj.lead_id
        WHERE l.autonomous = 1 AND rj.status IN ('queued', 'running')`,
    ),
    all<{ status: string; n: number }>(db, 'SELECT status, COUNT(*) AS n FROM demo_previews GROUP BY status'),
    count(
      db,
      `SELECT COUNT(*) AS n FROM research_jobs rj
         JOIN leads l ON l.id = rj.lead_id
        WHERE l.autonomous = 1 AND rj.status = 'failed'`,
    ),
    first<{ total: number; paid: number }>(
      db,
      "SELECT COUNT(*) AS total, COALESCE(SUM(CASE WHEN status = 'paid' THEN 1 ELSE 0 END), 0) AS paid FROM website_purchases",
    ),
    all<{ event_type: string; n: number }>(db, 'SELECT event_type, COUNT(*) AS n FROM preview_events GROUP BY event_type'),
    first<{ runs: number; cost: number }>(
      db,
      'SELECT COALESCE(SUM(requests), 0) AS runs, COALESCE(SUM(estimated_cost_micros), 0) AS cost FROM ai_usage WHERE created_at >= ?',
      today,
    ),
    first<{ cost: number }>(db, 'SELECT COALESCE(SUM(estimated_cost_micros), 0) AS cost FROM ai_usage'),
    listRecentSourceFailures(db, 20),
    listProfilesWithNames(db, 25),
    all<{
      id: string
      status: string
      lead_id: string
      business_name: string | null
      progress_stage: string
      progress_note: string | null
      updated_at: string
      error: string | null
    }>(
      db,
      `SELECT rj.id, rj.status, rj.lead_id, l.business_name, rj.progress_stage, rj.progress_note, rj.updated_at, rj.error
         FROM research_jobs rj
         JOIN leads l ON l.id = rj.lead_id
        WHERE l.autonomous = 1
        ORDER BY rj.updated_at DESC
        LIMIT 15`,
    ),
    outcomeCounts(db),
  ])

  const byQualification = new Map(qualificationRows.map((row) => [row.qualification, row.n]))
  const byPreviewStatus = new Map(previewRows.map((row) => [row.status, row.n]))
  const engagement: Record<string, number> = {}
  for (const row of engagementRows) engagement[row.event_type] = row.n

  return {
    engine: {
      running: settings.engineEnabled,
      schedulerQueued: (schedulerRow?.active ?? 0) > 0,
      nextTickAt: schedulerRow?.next ?? null,
      queue: { ...queueCounts },
      dueJobs,
      workerMode: 'D1 durable job queue; chained intelligence.scheduler job plus POST /api/internal/tick',
    },
    settings,
    counts: {
      discovered,
      qualified: byQualification.get('qualified') ?? 0,
      needsMoreResearch: byQualification.get('needs_more_research') ?? 0,
      needsClarification: byQualification.get('needs_clarification') ?? 0,
      notSuitable: byQualification.get('not_suitable') ?? 0,
      duplicate: byQualification.get('duplicate') ?? 0,
      alreadyHasWebsite: byQualification.get('already_has_website') ?? 0,
      websitesGenerating: generating,
      previewsReady: (byPreviewStatus.get('pending_review') ?? 0) + (byPreviewStatus.get('approved') ?? 0),
      previewsShared: byPreviewStatus.get('shared') ?? 0,
      previewsDraft: byPreviewStatus.get('draft') ?? 0,
      failedJobs,
      purchases: purchaseRow?.total ?? 0,
      paidPurchases: purchaseRow?.paid ?? 0,
    },
    engagement,
    ai: {
      provider: config.ai.provider,
      model: config.ai.model,
      runsToday: aiToday?.runs ?? 0,
      estimatedCostMicrosToday: aiToday?.cost ?? 0,
      estimatedCostMicrosTotal: aiTotal?.cost ?? 0,
      maxCostMicrosPerDay: settings.maxCostMicrosPerDay,
    },
    sourceFailures,
    recentProfiles,
    recentJobs: recentJobs.map((row) => ({
      id: row.id,
      type: 'research.run',
      status: row.status,
      businessId: row.lead_id,
      businessName: row.business_name,
      progress: [row.progress_stage, row.progress_note].filter(Boolean).join(' — ') || null,
      updatedAt: row.updated_at,
      lastError: row.error,
    })),
    outcomes,
    costs: {
      paidProvider: config.ai.provider === 'openai',
      perRunEstimateMicros: aiToday && aiToday.runs > 0 ? Math.round(aiToday.cost / aiToday.runs) : 0,
      note: config.ai.provider === 'openai'
        ? `OpenAI is the configured provider. Paid AI is allowed only when the administrator enables it and the daily budget limit is not reached.`
        : 'Rules engine only. No paid AI provider is called.',
    },
  }
}
