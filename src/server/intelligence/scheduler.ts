// Durable autonomous scheduler. A chained `intelligence.scheduler` job wakes
// up on an interval, queues due research for leads submitted through intake,
// retries recoverable research failures with backoff, and enqueues its next
// wake-up. It works from database rows, so it continues with no dashboard open.
import { all, first, run } from '../db/client'
import type { Env } from '../env'
import { enqueueJob, retryDelaySeconds } from '../jobs/queue'
import { createResearchJob, requeueResearchJob, type ResearchJobRow } from '../research/repository'
import { readIntelligenceSettings } from './settings'

// Each wake-up writes job rows and an audit row. Fifteen minutes keeps lead
// research moving without spending D1 writes on empty scans every five minutes.
const SCHEDULER_INTERVAL_MS = 15 * 60_000
const SCHEDULER_TYPE = 'intelligence.scheduler'

const todayStart = (): string => `${new Date().toISOString().slice(0, 10)}T00:00:00.000Z`

export async function ensureSchedulerQueued(db: D1Database, options: { force?: boolean } = {}): Promise<boolean> {
  const settings = await readIntelligenceSettings(db)
  if (!settings.engineEnabled) return false
  const existing = await first<{ id: string }>(
    db,
    "SELECT id FROM jobs WHERE type = ? AND status IN ('queued', 'running') LIMIT 1",
    SCHEDULER_TYPE,
  )
  if (existing) return false
  // Also treat a very recent scheduler job (queued/failed/succeeded) as enough
  // to avoid a burst of duplicate schedulers from overlapping ticks. A resume
  // must force a new wake-up even when a completed job used the same bucket.
  const bucket = Math.floor(Date.now() / 60_000)
  const key = `intelligence.scheduler:ensure:${bucket}`
  if (!options.force) {
    const recent = await first<{ id: string }>(db, 'SELECT id FROM jobs WHERE idempotency_key = ?', key)
    if (recent) return false
  }
  const result = await enqueueJob(db, {
    type: SCHEDULER_TYPE,
    payload: { reason: options.force ? 'resume' : 'ensure' },
    idempotencyKey: options.force ? `${key}:resume:${Date.now()}` : key,
    maxAttempts: 3,
    priority: 10,
    createdBy: 'system',
  })
  return result.created
}

async function scheduleNext(db: D1Database): Promise<void> {
  // One queued wake-up is enough. The currently running scheduler job is not
  // counted, so a normal run always queues its successor.
  const existing = await first<{ id: string }>(
    db,
    "SELECT id FROM jobs WHERE type = ? AND status = 'queued' LIMIT 1",
    SCHEDULER_TYPE,
  )
  if (existing) return
  const next = new Date(Date.now() + SCHEDULER_INTERVAL_MS)
  await enqueueJob(db, {
    type: SCHEDULER_TYPE,
    payload: { reason: 'scheduled' },
    idempotencyKey: `intelligence.scheduler:next:${next.toISOString()}`,
    runAt: next.toISOString(),
    maxAttempts: 3,
    priority: 10,
    createdBy: 'system',
  })
}

export interface SchedulerResult {
  action: string
  retried: number
  queued: number
  dailyRuns: number
  dailyLimit: number
  skippedReason?: string
}

export async function runScheduler(env: Env, db: D1Database): Promise<SchedulerResult> {
  void env
  const settings = await readIntelligenceSettings(db)
  if (!settings.engineEnabled) {
    return { action: 'engine_paused', retried: 0, queued: 0, dailyRuns: 0, dailyLimit: settings.dailyResearchLimit, skippedReason: 'engine_paused' }
  }
  const result: SchedulerResult = {
    action: 'ok',
    retried: 0,
    queued: 0,
    dailyRuns: 0,
    dailyLimit: settings.dailyResearchLimit,
  }

  if (!settings.researchEnabled) {
    result.action = 'research_paused'
    result.skippedReason = 'research_paused'
    await scheduleNext(db)
    return result
  }

  const now = new Date()
  const nowIsoString = now.toISOString()

  // 1. Recover failed autonomous research with exponential backoff until the
  // configured attempt limit. An exhausted failure is not looped forever.
  const failedJobs = await all<ResearchJobRow>(
    db,
    `SELECT rj.* FROM research_jobs rj
       JOIN leads l ON l.id = rj.lead_id
      WHERE l.autonomous = 1 AND l.archived_at IS NULL
        AND rj.status = 'failed'
        AND rj.attempts < ?
        AND NOT EXISTS (SELECT 1 FROM research_jobs active WHERE active.lead_id = rj.lead_id AND active.status IN ('queued', 'running'))
      ORDER BY rj.updated_at ASC LIMIT 5`,
    settings.maxAttempts,
  )
  for (const job of failedJobs) {
    const delayMs = retryDelaySeconds(Math.max(1, job.attempts)) * 1000
    if (Date.parse(job.updated_at) + delayMs > now.getTime()) continue
    if (result.retried >= settings.maxJobsPerTick) break
    const active = await first<{ id: string }>(
      db,
      "SELECT id FROM research_jobs WHERE lead_id = ? AND status IN ('queued', 'running') LIMIT 1",
      job.lead_id,
    )
    if (active) continue
    await requeueResearchJob(db, job, 'system')
    await run(db, "UPDATE leads SET status = 'research_pending', updated_at = ? WHERE id = ? AND status IN ('research_in_progress', 'new', 'draft')", nowIsoString, job.lead_id)
    result.retried += 1
  }

  // 2. Queue due autonomous leads: new intake leads and scheduled rechecks.
  const todayRuns = await first<{ n: number }>(db, 'SELECT COUNT(*) AS n FROM research_jobs WHERE created_at >= ?', todayStart())
  const dailyRuns = todayRuns?.n ?? 0
  result.dailyRuns = dailyRuns
  let remaining = Math.max(0, settings.dailyResearchLimit - dailyRuns)
  if (remaining === 0) {
    result.skippedReason = 'daily_limit_reached'
    await scheduleNext(db)
    return result
  }

  const slots = Math.min(remaining, settings.maxJobsPerTick)
  const dueLeads = await all<{
    id: string
    priority: number
    research_count: number
    next_research_at: string | null
  }>(
    db,
    `SELECT l.id, l.priority,
            (SELECT COUNT(*) FROM research_jobs rj WHERE rj.lead_id = l.id) AS research_count,
            bp.next_research_at
       FROM leads l
       LEFT JOIN business_profiles bp ON bp.lead_id = l.id
      WHERE l.autonomous = 1
        AND l.archived_at IS NULL
        AND NOT EXISTS (SELECT 1 FROM research_jobs rj WHERE rj.lead_id = l.id AND rj.status IN ('queued', 'running'))
        AND NOT EXISTS (
          SELECT 1 FROM research_jobs failed
           WHERE failed.lead_id = l.id AND failed.status = 'failed' AND failed.attempts >= ?
             AND NOT EXISTS (SELECT 1 FROM research_jobs newer WHERE newer.lead_id = l.id AND newer.created_at > failed.created_at)
        )
        AND (bp.lead_id IS NULL OR (bp.next_research_at IS NOT NULL AND bp.next_research_at <= ?))
      ORDER BY l.priority DESC, COALESCE(bp.next_research_at, l.created_at) ASC
      LIMIT ?`,
    settings.maxAttempts,
    nowIsoString,
    slots,
  )

  for (const lead of dueLeads) {
    const created = await createResearchJob(db, {
      leadId: lead.id,
      adminId: 'system',
      kind: lead.research_count > 0 ? 'refresh' : 'initial',
    })
    if (!created.created) continue
    await run(db, "UPDATE leads SET status = 'research_pending', updated_at = ? WHERE id = ? AND status IN ('draft', 'new')", nowIsoString, lead.id)
    // Keep the bounded run count accurate inside this tick.
    await run(db, 'UPDATE research_jobs SET max_attempts = ? WHERE id = ? AND max_attempts > ?', settings.maxAttempts, created.job.id, settings.maxAttempts)
    result.queued += 1
    if (result.queued >= slots) break
  }

  // Always schedule the next wake-up so the engine keeps running without the
  // dashboard. A paused engine stops the chain until an administrator resumes it.
  await scheduleNext(db)
  return result
}

/** Re-queues failed research requests after an explicit administrator retry. */
export async function retryFailedResearchJobs(db: D1Database, adminId: string, limit = 20): Promise<number> {
  const rows = await all<ResearchJobRow>(
    db,
    `SELECT rj.* FROM research_jobs rj
      WHERE rj.status = 'failed'
        AND NOT EXISTS (SELECT 1 FROM research_jobs active WHERE active.lead_id = rj.lead_id AND active.status IN ('queued', 'running'))
      ORDER BY rj.updated_at DESC LIMIT ?`,
    Math.max(1, Math.min(limit, 100)),
  )
  let retried = 0
  for (const job of rows) {
    await requeueResearchJob(db, job, adminId)
    await run(db, 'UPDATE research_jobs SET attempts = 0, max_attempts = ? WHERE id = ?', Math.max(3, job.max_attempts), job.id)
    retried += 1
  }
  return retried
}
