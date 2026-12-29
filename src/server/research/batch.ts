// Optional batch research. This is deliberately the smallest possible
// mechanism: a setting (off by default), a bounded list of leads, and a durable
// job that queues ONE research request per tick while the batch is running and
// the configured limits allow it. It adds no paid service, no crawler and no
// send path. Manual research never depends on any of it.
import type {
  BatchResearchBlockedReason,
  BatchResearchCounts,
  BatchResearchDto,
  BatchResearchItemDto,
  BatchResearchPreview,
  BatchResearchSettings,
} from '../../shared/research'
import { readConfig } from '../config'
import { all, first, newId, nowIso, parseJson, run } from '../db/client'
import type { Env } from '../env'
import { routerConfigured } from '../ai'
import { ApiError } from '../http/errors'
import { enqueueJob } from '../jobs/queue'
import { createResearchJob } from './repository'

const SETTINGS_KEY = 'research.batch'

export const BATCH_LIMITS = {
  maxLeadsPerBatch: 50,
  maxRunsPerDay: 100,
  maxCostMicrosPerDay: 5_000_000,
} as const

export const DEFAULT_BATCH_SETTINGS: Omit<BatchResearchSettings, 'updatedAt' | 'updatedBy'> = {
  enabled: false,
  maxLeadsPerBatch: 10,
  maxRunsPerDay: 10,
  maxCostMicrosPerDay: 0,
  allowPaidRuns: false,
}

/** One hosted web-search call at $10 / 1,000 calls, the documented rate. */
export const OPENAI_SEARCH_COST_MICROS = 10_000

const clampInt = (value: unknown, fallback: number, min: number, max: number): number => {
  const parsed = typeof value === 'number' ? value : Number(value)
  if (!Number.isFinite(parsed)) return fallback
  return Math.max(min, Math.min(max, Math.floor(parsed)))
}

const bool = (value: unknown, fallback: boolean): boolean =>
  typeof value === 'boolean' ? value : value === 'true' ? true : value === 'false' ? false : fallback

const todayStart = (): string => `${new Date().toISOString().slice(0, 10)}T00:00:00.000Z`

interface SettingsRow {
  value: string
  updated_at: string
  updated_by: string | null
}

export async function readBatchSettings(db: D1Database): Promise<BatchResearchSettings> {
  const row = await first<SettingsRow>(db, 'SELECT value, updated_at, updated_by FROM system_settings WHERE key = ?', SETTINGS_KEY)
  const stored = parseJson<Record<string, unknown>>(row?.value, {})
  return {
    enabled: bool(stored.enabled, DEFAULT_BATCH_SETTINGS.enabled),
    maxLeadsPerBatch: clampInt(stored.maxLeadsPerBatch, DEFAULT_BATCH_SETTINGS.maxLeadsPerBatch, 1, BATCH_LIMITS.maxLeadsPerBatch),
    maxRunsPerDay: clampInt(stored.maxRunsPerDay, DEFAULT_BATCH_SETTINGS.maxRunsPerDay, 1, BATCH_LIMITS.maxRunsPerDay),
    maxCostMicrosPerDay: clampInt(stored.maxCostMicrosPerDay, DEFAULT_BATCH_SETTINGS.maxCostMicrosPerDay, 0, BATCH_LIMITS.maxCostMicrosPerDay),
    allowPaidRuns: bool(stored.allowPaidRuns, DEFAULT_BATCH_SETTINGS.allowPaidRuns),
    updatedAt: row?.updated_at ?? null,
    updatedBy: row?.updated_by ?? null,
  }
}

/** Validates an administrator's change. Unknown keys are ignored on purpose. */
export function batchSettingsProblem(input: Record<string, unknown>): string | null {
  if ('enabled' in input && typeof input.enabled !== 'boolean') return 'The enabled flag must be true or false.'
  if ('allowPaidRuns' in input && typeof input.allowPaidRuns !== 'boolean') return 'The paid-AI flag must be true or false.'
  for (const [key, max] of [
    ['maxLeadsPerBatch', BATCH_LIMITS.maxLeadsPerBatch],
    ['maxRunsPerDay', BATCH_LIMITS.maxRunsPerDay],
    ['maxCostMicrosPerDay', BATCH_LIMITS.maxCostMicrosPerDay],
  ] as const) {
    if (!(key in input)) continue
    const value = Number(input[key])
    if (!Number.isFinite(value) || !Number.isInteger(value) || value < 0 || value > max) {
      return `${key} must be a whole number between 0 and ${max}.`
    }
  }
  if ('maxLeadsPerBatch' in input && Number(input.maxLeadsPerBatch) < 1) return 'A batch must allow at least one lead.'
  if ('maxRunsPerDay' in input && Number(input.maxRunsPerDay) < 1) return 'The daily run limit must be at least one.'
  return null
}

export async function saveBatchSettings(
  db: D1Database,
  adminId: string,
  patch: Record<string, unknown>,
): Promise<BatchResearchSettings> {
  const current = await readBatchSettings(db)
  const next = {
    enabled: bool(patch.enabled, current.enabled),
    maxLeadsPerBatch: clampInt(patch.maxLeadsPerBatch, current.maxLeadsPerBatch, 1, BATCH_LIMITS.maxLeadsPerBatch),
    maxRunsPerDay: clampInt(patch.maxRunsPerDay, current.maxRunsPerDay, 1, BATCH_LIMITS.maxRunsPerDay),
    maxCostMicrosPerDay: clampInt(patch.maxCostMicrosPerDay, current.maxCostMicrosPerDay, 0, BATCH_LIMITS.maxCostMicrosPerDay),
    allowPaidRuns: bool(patch.allowPaidRuns, current.allowPaidRuns),
  }
  const now = nowIso()
  await run(
    db,
    `INSERT INTO system_settings (key, value, updated_at, updated_by) VALUES (?, ?, ?, ?)
     ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at, updated_by = excluded.updated_by`,
    SETTINGS_KEY,
    JSON.stringify(next),
    now,
    adminId,
  )
  // Turning the feature off must stop work that has not been queued yet.
  if (!next.enabled) {
    await run(
      db,
      "UPDATE research_batches SET status = 'paused', note = ?, updated_at = ? WHERE status = 'running'",
      'Paused because an administrator disabled batch research.',
      now,
    )
  }
  return readBatchSettings(db)
}

interface EligibleRow {
  id: string
  business_name: string
  category: string | null
}

const ELIGIBLE_SQL = `SELECT l.id, l.business_name, l.category
   FROM leads l
  WHERE l.archived_at IS NULL
    AND l.status NOT IN ('research_pending', 'research_in_progress')
    AND NOT EXISTS (SELECT 1 FROM research_jobs rj WHERE rj.lead_id = l.id)
    AND NOT EXISTS (
      SELECT 1 FROM research_batch_items i
        JOIN research_batches b ON b.id = i.batch_id
       WHERE i.lead_id = l.id AND b.status IN ('running', 'paused') AND i.status IN ('pending', 'started')
    )
  ORDER BY l.priority DESC, l.created_at ASC`

async function eligibleLeads(db: D1Database, limit: number): Promise<EligibleRow[]> {
  return all<EligibleRow>(db, `${ELIGIBLE_SQL} LIMIT ?`, Math.max(1, Math.min(limit, BATCH_LIMITS.maxLeadsPerBatch)))
}

async function eligibleTotal(db: D1Database): Promise<number> {
  const countSql = ELIGIBLE_SQL.replace(/\s+ORDER BY[\s\S]*$/, '')
  const row = await first<{ n: number }>(db, `SELECT COUNT(*) AS n FROM (${countSql})`)
  return row?.n ?? 0
}

async function runsToday(db: D1Database): Promise<number> {
  const row = await first<{ n: number }>(db, 'SELECT COUNT(*) AS n FROM research_jobs WHERE created_at >= ?', todayStart())
  return row?.n ?? 0
}

async function costTodayMicros(db: D1Database): Promise<number> {
  const row = await first<{ n: number }>(
    db,
    'SELECT COALESCE(SUM(estimated_cost_micros), 0) AS n FROM ai_usage WHERE created_at >= ?',
    todayStart(),
  )
  return row?.n ?? 0
}

interface BatchRow {
  id: string
  status: 'running' | 'paused' | 'cancelled' | 'completed'
  max_leads: number
  advance_seq: number
  note: string | null
  created_by: string
  created_at: string
  updated_at: string
  finished_at: string | null
}

interface ItemRow {
  id: string
  batch_id: string
  lead_id: string
  status: 'pending' | 'started' | 'skipped' | 'cancelled'
  research_job_id: string | null
  note: string | null
  business_name?: string
}

const EMPTY_COUNTS = (): BatchResearchCounts => ({ total: 0, pending: 0, started: 0, skipped: 0, cancelled: 0 })

async function countsFor(db: D1Database, batchId: string): Promise<BatchResearchCounts> {
  const rows = await all<{ status: keyof BatchResearchCounts; n: number }>(
    db,
    'SELECT status, COUNT(*) AS n FROM research_batch_items WHERE batch_id = ? GROUP BY status',
    batchId,
  )
  const counts = EMPTY_COUNTS()
  let total = 0
  for (const row of rows) {
    if (row.status in counts) counts[row.status] = row.n
    total += row.n
  }
  counts.total = total
  return counts
}

async function batchItems(db: D1Database, batchId: string): Promise<BatchResearchItemDto[]> {
  const rows = await all<ItemRow>(
    db,
    `SELECT i.*, l.business_name
       FROM research_batch_items i
       JOIN leads l ON l.id = i.lead_id
      WHERE i.batch_id = ?
      ORDER BY i.created_at ASC, l.business_name ASC`,
    batchId,
  )
  return rows.map((row) => ({
    id: row.id,
    leadId: row.lead_id,
    businessName: row.business_name ?? '',
    status: row.status,
    researchJobId: row.research_job_id,
    note: row.note,
  }))
}

export async function getBatch(db: D1Database, batchId: string): Promise<BatchResearchDto | null> {
  const row = await first<BatchRow>(db, 'SELECT * FROM research_batches WHERE id = ?', batchId)
  if (!row) return null
  return {
    id: row.id,
    status: row.status,
    maxLeads: row.max_leads,
    note: row.note,
    createdBy: row.created_by,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    finishedAt: row.finished_at,
    counts: await countsFor(db, row.id),
    items: await batchItems(db, row.id),
  }
}

export async function listBatches(db: D1Database, limit = 10): Promise<BatchResearchDto[]> {
  const rows = await all<BatchRow>(db, 'SELECT * FROM research_batches ORDER BY created_at DESC LIMIT ?', Math.max(1, Math.min(limit, 50)))
  const batches: BatchResearchDto[] = []
  for (const row of rows) {
    batches.push({
      id: row.id,
      status: row.status,
      maxLeads: row.max_leads,
      note: row.note,
      createdBy: row.created_by,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      finishedAt: row.finished_at,
      counts: await countsFor(db, row.id),
      items: [],
    })
  }
  return batches
}

async function activeBatch(db: D1Database): Promise<BatchRow | null> {
  return first<BatchRow>(db, "SELECT * FROM research_batches WHERE status IN ('running', 'paused') ORDER BY created_at DESC LIMIT 1")
}

export async function batchPreview(env: Env, db: D1Database): Promise<BatchResearchPreview> {
  const settings = await readBatchSettings(db)
  const config = readConfig(env)
  // Free Gemini/Groq routing is not a paid engine. Only the legacy paid OpenAI
  // mode (with no verified free router configured) needs explicit approval.
  const paid = config.ai.provider === 'openai' && !routerConfigured(env)
  const total = await eligibleTotal(db)
  const expectedLeads = Math.min(total, settings.maxLeadsPerBatch)
  const eligible = expectedLeads > 0 ? await eligibleLeads(db, expectedLeads) : []
  const [active, recent, runs, cost] = await Promise.all([
    activeBatch(db),
    listBatches(db, 5),
    runsToday(db),
    costTodayMicros(db),
  ])
  const estimatedCostMicrosPerRun = paid ? OPENAI_SEARCH_COST_MICROS : 0

  const blocked: BatchResearchBlockedReason | null = active
    ? {
        code: 'batch_active',
        message: 'A batch is already running or paused. Resume, cancel or finish it before starting another.',
      }
    : !settings.enabled
      ? {
          code: 'batch_disabled',
          message: 'Batch research is disabled. An authorised administrator must enable it before any batch can be started.',
        }
      : paid && !settings.allowPaidRuns
        ? {
            code: 'paid_ai_not_approved',
            message:
              'The OpenAI engine bills per run. Batch research will not create paid runs until paid batch use is explicitly allowed in these settings.',
          }
        : runs >= settings.maxRunsPerDay
          ? {
              code: 'daily_run_limit',
              message: `The daily research limit of ${settings.maxRunsPerDay} run${settings.maxRunsPerDay === 1 ? '' : 's'} has been reached. It resets at 00:00 UTC.`,
            }
          : settings.maxCostMicrosPerDay > 0 && cost >= settings.maxCostMicrosPerDay
            ? {
                code: 'cost_limit_reached',
                message: `Today's estimated AI cost has reached the configured cap of ${(settings.maxCostMicrosPerDay / 1_000_000).toFixed(4)} USD.`,
              }
            : expectedLeads === 0
              ? {
                  code: 'no_eligible_leads',
                  message: 'Every lead has already been researched or is already in a batch, so there is nothing to add.',
                }
              : null

  return {
    settings,
    expectedLeads,
    eligibleTotal: total,
    eligibleLeads: eligible.map((row) => ({ id: row.id, businessName: row.business_name, category: row.category })),
    activeBatch: active ? await getBatch(db, active.id) : null,
    recentBatches: recent,
    engine: { provider: config.ai.provider, model: config.ai.model, paid },
    limits: {
      runsToday: runs,
      maxRunsPerDay: settings.maxRunsPerDay,
      estimatedCostMicrosToday: cost,
      maxCostMicrosPerDay: settings.maxCostMicrosPerDay,
      estimatedCostMicrosPerRun,
    },
    canStart: blocked === null,
    blocked,
  }
}

/**
 * Creates a bounded batch. It queues no research itself: the durable
 * `research.batch` job queues one lead per tick, so pausing or disabling the
 * feature stops work before it starts.
 */
export async function startBatch(
  env: Env,
  db: D1Database,
  adminId: string,
  options: { maxLeads?: unknown } = {},
): Promise<BatchResearchDto> {
  const preview = await batchPreview(env, db)
  if (preview.blocked) throw new ApiError(409, preview.blocked.code, preview.blocked.message)

  const maxLeads = clampInt(options.maxLeads, preview.settings.maxLeadsPerBatch, 1, preview.settings.maxLeadsPerBatch)
  const leads = await eligibleLeads(db, maxLeads)
  if (!leads.length) throw new ApiError(409, 'no_eligible_leads', 'There are no unresearched leads to add to a batch.')

  const now = nowIso()
  const batchId = newId()
  await db
    .prepare(
      `INSERT INTO research_batches (id, status, max_leads, advance_seq, created_by, created_at, updated_at)
       VALUES (?, 'running', ?, 0, ?, ?, ?)`,
    )
    .bind(batchId, maxLeads, adminId, now, now)
    .run()

  let inserted = 0
  for (const lead of leads) {
    // INSERT OR IGNORE keeps the active-item unique index as the duplicate
    // guard when two administrators start a batch at the same moment.
    const result = await run(
      db,
      `INSERT OR IGNORE INTO research_batch_items (id, batch_id, lead_id, status, created_at, updated_at)
       VALUES (?, ?, ?, 'pending', ?, ?)`,
      newId(),
      batchId,
      lead.id,
      now,
      now,
    )
    inserted += result
  }
  if (!inserted) {
    await run(db, "UPDATE research_batches SET status = 'cancelled', note = ?, finished_at = ?, updated_at = ? WHERE id = ?", 'No leads could be added; they were already in another batch.', now, now, batchId)
    throw new ApiError(409, 'no_eligible_leads', 'Those leads were added to another batch at the same moment. Nothing was duplicated.')
  }

  await enqueueJob(db, {
    type: 'research.batch',
    payload: { batchId },
    idempotencyKey: `research.batch:${batchId}:1`,
    maxAttempts: 3,
    priority: 60,
    createdBy: adminId,
  })
  await run(db, 'UPDATE research_batches SET advance_seq = 1, updated_at = ? WHERE id = ?', now, batchId)

  const batch = await getBatch(db, batchId)
  if (!batch) throw new ApiError(500, 'batch_not_saved', 'The batch could not be read back after it was created.')
  return batch
}

async function queueAdvance(db: D1Database, batchId: string, adminId: string): Promise<void> {
  const next = await first<{ advance_seq: number }>(
    db,
    'UPDATE research_batches SET advance_seq = advance_seq + 1, updated_at = ? WHERE id = ? RETURNING advance_seq',
    nowIso(),
    batchId,
  )
  if (!next) return
  await enqueueJob(db, {
    type: 'research.batch',
    payload: { batchId },
    idempotencyKey: `research.batch:${batchId}:${next.advance_seq}`,
    maxAttempts: 3,
    priority: 60,
    createdBy: adminId,
  })
}

export async function pauseBatch(db: D1Database, batchId: string, note = 'Paused by an administrator.'): Promise<boolean> {
  const now = nowIso()
  const changes = await run(
    db,
    "UPDATE research_batches SET status = 'paused', note = ?, updated_at = ? WHERE id = ? AND status = 'running'",
    note,
    now,
    batchId,
  )
  return changes > 0
}

export async function resumeBatch(env: Env, db: D1Database, batchId: string): Promise<BatchResearchDto> {
  const batch = await first<BatchRow>(db, 'SELECT * FROM research_batches WHERE id = ?', batchId)
  if (!batch) throw new ApiError(404, 'not_found', 'That batch does not exist.')
  if (batch.status !== 'paused') throw new ApiError(409, 'not_paused', 'Only a paused batch can be resumed.')
  const settings = await readBatchSettings(db)
  if (!settings.enabled) {
    throw new ApiError(409, 'batch_disabled', 'Enable batch research before resuming this batch.')
  }
  const config = readConfig(env)
  if (config.ai.provider === 'openai' && !routerConfigured(env) && !settings.allowPaidRuns) {
    throw new ApiError(
      409,
      'paid_ai_not_approved',
      'The OpenAI engine bills per run. Allow paid batch use before resuming this batch.',
    )
  }
  const runs = await runsToday(db)
  if (runs >= settings.maxRunsPerDay) {
    throw new ApiError(
      409,
      'daily_run_limit',
      `The daily research limit of ${settings.maxRunsPerDay} run${settings.maxRunsPerDay === 1 ? '' : 's'} has been reached. It resets at 00:00 UTC.`,
    )
  }
  const cost = await costTodayMicros(db)
  if (settings.maxCostMicrosPerDay > 0 && cost >= settings.maxCostMicrosPerDay) {
    throw new ApiError(409, 'cost_limit_reached', "Today's estimated AI cost has reached the configured cap.")
  }
  const counts = await countsFor(db, batchId)
  if (counts.pending === 0) throw new ApiError(409, 'nothing_pending', 'This batch has no leads left to queue.')

  await run(db, "UPDATE research_batches SET status = 'running', note = NULL, updated_at = ? WHERE id = ?", nowIso(), batchId)
  await queueAdvance(db, batchId, batch.created_by)
  const resumed = await getBatch(db, batchId)
  if (!resumed) throw new ApiError(404, 'not_found', 'That batch does not exist.')
  return resumed
}

export async function cancelBatch(db: D1Database, batchId: string): Promise<BatchResearchDto> {
  const batch = await first<BatchRow>(db, 'SELECT * FROM research_batches WHERE id = ?', batchId)
  if (!batch) throw new ApiError(404, 'not_found', 'That batch does not exist.')
  if (batch.status === 'completed' || batch.status === 'cancelled') {
    throw new ApiError(409, 'not_cancellable', 'This batch has already finished.')
  }
  const now = nowIso()
  await db.batch([
    db
      .prepare("UPDATE research_batch_items SET status = 'cancelled', note = 'Batch cancelled before this lead was queued.', updated_at = ? WHERE batch_id = ? AND status = 'pending'")
      .bind(now, batchId),
    db
      .prepare("UPDATE research_batches SET status = 'cancelled', note = 'Cancelled by an administrator.', finished_at = ?, updated_at = ? WHERE id = ?")
      .bind(now, now, batchId),
  ])
  const cancelled = await getBatch(db, batchId)
  if (!cancelled) throw new ApiError(404, 'not_found', 'That batch does not exist.')
  return cancelled
}

export interface BatchAdvanceResult {
  action: string
  leadId?: string
  researchJobId?: string
}

/**
 * One step of a batch, executed inside the durable job. It queues at most one
 * research request, checks the feature flag and every configured limit first,
 * and never creates a second request for a lead that already has one.
 */
export async function advanceBatch(env: Env, db: D1Database, batchId: string): Promise<BatchAdvanceResult> {
  const batch = await first<BatchRow>(db, 'SELECT * FROM research_batches WHERE id = ?', batchId)
  if (!batch) return { action: 'missing' }
  if (batch.status !== 'running') return { action: `not_running:${batch.status}` }

  const settings = await readBatchSettings(db)
  if (!settings.enabled) {
    await pauseBatch(db, batchId, 'Paused because batch research was disabled.')
    return { action: 'paused_disabled' }
  }

  const config = readConfig(env)
  if (config.ai.provider === 'openai' && !routerConfigured(env) && !settings.allowPaidRuns) {
    await pauseBatch(db, batchId, 'Paused because the OpenAI engine bills per run and paid batch use is not allowed.')
    return { action: 'paused_paid_ai' }
  }

  const runs = await runsToday(db)
  if (runs >= settings.maxRunsPerDay) {
    await pauseBatch(db, batchId, `Paused at the daily limit of ${settings.maxRunsPerDay} research run${settings.maxRunsPerDay === 1 ? '' : 's'}.`)
    return { action: 'paused_daily_limit' }
  }
  const cost = await costTodayMicros(db)
  if (settings.maxCostMicrosPerDay > 0 && cost >= settings.maxCostMicrosPerDay) {
    await pauseBatch(db, batchId, 'Paused at the configured daily AI cost cap.')
    return { action: 'paused_cost_limit' }
  }

  const item = await first<ItemRow>(
    db,
    "SELECT * FROM research_batch_items WHERE batch_id = ? AND status = 'pending' ORDER BY created_at ASC, rowid ASC LIMIT 1",
    batchId,
  )
  if (!item) {
    await run(
      db,
      "UPDATE research_batches SET status = 'completed', note = ?, finished_at = ?, updated_at = ? WHERE id = ? AND status = 'running'",
      'Every lead in this batch was queued for research. Reports still need human review.',
      nowIso(),
      nowIso(),
      batchId,
    )
    return { action: 'completed' }
  }

  const now = nowIso()
  const skip = async (note: string, action: string): Promise<BatchAdvanceResult> => {
    await run(
      db,
      "UPDATE research_batch_items SET status = 'skipped', note = ?, updated_at = ? WHERE id = ?",
      note,
      now,
      item.id,
    )
    // A skipped item is finished work. If it was the last pending one there is
    // no next job to queue, so the batch must complete here; otherwise it would
    // stay `running` with nothing queued and block every future batch.
    if (await hasPending(db, batchId)) {
      await queueAdvance(db, batchId, batch.created_by)
    } else {
      await completeBatch(db, batchId, now)
    }
    return { action }
  }

  const lead = await first<{ id: string; business_name: string; archived_at: string | null }>(
    db,
    'SELECT id, business_name, archived_at FROM leads WHERE id = ?',
    item.lead_id,
  )
  if (!lead) return skip('The lead was removed before this batch reached it.', 'skipped_missing')
  if (lead.archived_at) return skip('The lead was archived before this batch reached it.', 'skipped_archived')

  const existing = await first<{ id: string }>(db, 'SELECT id FROM research_jobs WHERE lead_id = ? LIMIT 1', item.lead_id)
  if (existing) return skip('Research already existed for this lead; no duplicate request was created.', 'skipped_duplicate')

  const created = await createResearchJob(db, { leadId: item.lead_id, adminId: batch.created_by, kind: 'initial' })
  if (!created.created) {
    return skip('Another research request for this lead was already active; no duplicate was created.', 'skipped_duplicate')
  }

  await db.batch([
    db
      .prepare("UPDATE research_batch_items SET status = 'started', research_job_id = ?, updated_at = ? WHERE id = ?")
      .bind(created.job.id, now, item.id),
    db
      .prepare("UPDATE leads SET status = 'research_pending', updated_at = ? WHERE id = ? AND status IN ('draft', 'new')")
      .bind(now, item.lead_id),
  ])

  if (await hasPending(db, batchId)) {
    await queueAdvance(db, batchId, batch.created_by)
  } else {
    await completeBatch(db, batchId, now)
  }
  return { action: 'queued', leadId: item.lead_id, researchJobId: created.job.id }
}

/** Marks a running batch complete exactly once. */
async function completeBatch(db: D1Database, batchId: string, now: string): Promise<void> {
  await run(
    db,
    "UPDATE research_batches SET status = 'completed', note = ?, finished_at = ?, updated_at = ? WHERE id = ? AND status = 'running'",
    'Every lead in this batch was queued for research. Reports still need human review.',
    now,
    now,
    batchId,
  )
}

async function hasPending(db: D1Database, batchId: string): Promise<boolean> {
  const row = await first<{ n: number }>(
    db,
    "SELECT COUNT(*) AS n FROM research_batch_items WHERE batch_id = ? AND status = 'pending'",
    batchId,
  )
  return (row?.n ?? 0) > 0
}
