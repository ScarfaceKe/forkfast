// D1-backed job queue. Cloudflare Sites deploys a fetch handler only (no Cron
// Triggers, no Queues), so scheduling is durable rows plus an authenticated
// tick endpoint: a job is due when run_at has passed, and a tick executes what
// is due. Nothing here talks to the outside world; handlers arrive in later
// stages.
import { all, first, isoIn, newId, nowIso, parseJson } from '../db/client'

export type JobStatus = 'queued' | 'running' | 'succeeded' | 'failed' | 'canceled'

export interface JobRow {
  id: string
  type: string
  status: JobStatus
  priority: number
  payload: string
  idempotency_key: string | null
  attempts: number
  max_attempts: number
  run_at: string
  locked_at: string | null
  locked_by: string | null
  lock_expires_at: string | null
  last_error: string | null
  result: string | null
  created_by: string | null
  created_at: string
  updated_at: string
  finished_at: string | null
}

export interface EnqueueOptions {
  type: string
  payload?: Record<string, unknown>
  /** Two enqueues with the same key produce one job. */
  idempotencyKey?: string | null
  runAt?: string
  maxAttempts?: number
  priority?: number
  createdBy?: string | null
}

export interface EnqueueResult {
  job: JobRow
  created: boolean
}

/** Deterministic exponential backoff: 30s, 60s, 120s … capped at one hour. */
export function retryDelaySeconds(attempts: number): number {
  const base = 30 * 2 ** Math.max(0, attempts - 1)
  return Math.min(3600, base)
}

export async function enqueueJob(db: D1Database, options: EnqueueOptions): Promise<EnqueueResult> {
  const { type, payload = {}, idempotencyKey = null } = options
  if (idempotencyKey) {
    const existing = await first<JobRow>(db, 'SELECT * FROM jobs WHERE idempotency_key = ?', idempotencyKey)
    if (existing) return { job: existing, created: false }
  }

  const now = nowIso()
  const id = newId()
  try {
    await db
      .prepare(
        `INSERT INTO jobs (id, type, status, priority, payload, idempotency_key, attempts, max_attempts, run_at, created_by, created_at, updated_at)
         VALUES (?, ?, 'queued', ?, ?, ?, 0, ?, ?, ?, ?, ?)`,
      )
      .bind(
        id,
        type,
        options.priority ?? 100,
        JSON.stringify(payload),
        idempotencyKey,
        Math.max(1, options.maxAttempts ?? 5),
        options.runAt ?? now,
        options.createdBy ?? null,
        now,
        now,
      )
      .run()
  } catch (error) {
    // Lost a race on the idempotency key: return the winner's job.
    if (idempotencyKey) {
      const existing = await first<JobRow>(db, 'SELECT * FROM jobs WHERE idempotency_key = ?', idempotencyKey)
      if (existing) return { job: existing, created: false }
    }
    throw error
  }

  const created = await first<JobRow>(db, 'SELECT * FROM jobs WHERE id = ?', id)
  if (!created) throw new Error('Job insert did not produce a row.')
  return { job: created, created: true }
}

/**
 * Claims due work in one statement. The UPDATE ... RETURNING is the lock: two
 * workers asking at the same moment cannot both receive the same row, and a
 * crashed worker's lease expires so the job is retried instead of lost.
 */
export async function claimJobs(
  db: D1Database,
  options: { worker: string; limit?: number; leaseSeconds?: number },
): Promise<JobRow[]> {
  const now = nowIso()
  const lease = isoIn(options.leaseSeconds ?? 120)
  const result = await db
    .prepare(
      `UPDATE jobs
          SET status = 'running',
              attempts = attempts + 1,
              locked_at = ?,
              locked_by = ?,
              lock_expires_at = ?,
              updated_at = ?
        WHERE id IN (
          SELECT id FROM jobs
           WHERE (status = 'queued' AND run_at <= ?)
              OR (status = 'running' AND lock_expires_at IS NOT NULL AND lock_expires_at <= ?)
           ORDER BY priority ASC, run_at ASC
           LIMIT ?
        )
        RETURNING *`,
    )
    .bind(now, options.worker, lease, now, now, now, Math.max(1, Math.min(options.limit ?? 10, 50)))
    .all<JobRow>()

  const claimed = result.results ?? []
  if (claimed.length) {
    await db.batch(
      claimed.map((job) =>
        db
          .prepare('INSERT INTO job_attempts (id, job_id, attempt, worker, status, started_at) VALUES (?, ?, ?, ?, ?, ?)')
          .bind(newId(), job.id, job.attempts, options.worker, 'running', now),
      ),
    )
  }
  return claimed
}

export async function completeJob(db: D1Database, job: JobRow, result: unknown): Promise<void> {
  const now = nowIso()
  // Conditional on the worker lease: a stale worker whose lease expired must not
  // overwrite a result produced by the worker that re-claimed the job.
  const owner = job.locked_by
  await db.batch([
    db
      .prepare("UPDATE jobs SET status = 'succeeded', result = ?, last_error = NULL, locked_at = NULL, locked_by = NULL, lock_expires_at = NULL, updated_at = ?, finished_at = ? WHERE id = ? AND (locked_by IS ? OR locked_by = ?)")
      .bind(JSON.stringify(result ?? null), now, now, job.id, owner, owner),
    db
      .prepare("UPDATE job_attempts SET status = 'succeeded', finished_at = ?, duration_ms = ? WHERE job_id = ? AND attempt = ? AND (worker = ? OR ? IS NULL)")
      .bind(now, Date.now() - Date.parse(job.locked_at ?? now), job.id, job.attempts, owner, owner),
  ])
}

export async function failJob(db: D1Database, job: JobRow, error: unknown): Promise<'queued' | 'failed'> {
  const message = (error instanceof Error ? error.message : String(error)).slice(0, 1000)
  const now = nowIso()
  const exhausted = job.attempts >= job.max_attempts
  const nextStatus: 'queued' | 'failed' = exhausted ? 'failed' : 'queued'
  const runAt = exhausted ? job.run_at : isoIn(retryDelaySeconds(job.attempts))
  const owner = job.locked_by

  await db.batch([
    db
      .prepare(
        `UPDATE jobs SET status = ?, last_error = ?, run_at = ?, locked_at = NULL, locked_by = NULL,
                lock_expires_at = NULL, updated_at = ?, finished_at = ? WHERE id = ? AND (locked_by IS ? OR locked_by = ?)`,
      )
      .bind(nextStatus, message, runAt, now, exhausted ? now : null, job.id, owner, owner),
    db
      .prepare("UPDATE job_attempts SET status = 'failed', finished_at = ?, duration_ms = ?, error = ? WHERE job_id = ? AND attempt = ? AND (worker = ? OR ? IS NULL)")
      .bind(now, Date.now() - Date.parse(job.locked_at ?? now), message, job.id, job.attempts, owner, owner),
  ])
  return nextStatus
}

/**
 * Defers a job whose AI task is waiting for verified free provider capacity.
 * The job keeps its payload and identity, does not consume an attempt, and
 * becomes runnable again at runAt. Survives browser/Worker restarts because it
 * is stored in the durable jobs table.
 */
export async function deferJobForAi(
  db: D1Database,
  job: JobRow,
  delaySeconds: number,
  message: string,
): Promise<void> {
  const now = nowIso()
  // Jittered deferral spreads resumed work so a recovered provider is not
  // hammered by every queued job at the same instant.
  const jitter = Math.floor(Math.random() * Math.max(1, Math.ceil(delaySeconds * 0.2)))
  const runAt = isoIn(Math.max(1, Math.min(Math.ceil(delaySeconds) + jitter, 3600)))
  const safeMessage = message.slice(0, 1000)
  const owner = job.locked_by
  await db.batch([
    db
      .prepare(
        `UPDATE jobs SET status = 'queued', attempts = CASE WHEN attempts > 0 THEN attempts - 1 ELSE 0 END,
                last_error = ?, run_at = ?, locked_at = NULL, locked_by = NULL,
                lock_expires_at = NULL, updated_at = ?, finished_at = NULL WHERE id = ? AND (locked_by IS ? OR locked_by = ?)`,
      )
      .bind(safeMessage, runAt, now, job.id, owner, owner),
    db
      .prepare("UPDATE job_attempts SET status = 'failed', finished_at = ?, duration_ms = ?, error = ? WHERE job_id = ? AND attempt = ? AND (worker = ? OR ? IS NULL)")
      .bind(now, Date.now() - Date.parse(job.locked_at ?? now), safeMessage, job.id, job.attempts, owner, owner),
  ])
}

export async function retryJob(db: D1Database, jobId: string, actorId: string): Promise<JobRow | null> {
  const now = nowIso()
  const changes = await db
    .prepare(
      `UPDATE jobs
          SET status = 'queued', attempts = 0, run_at = ?, locked_at = NULL, locked_by = NULL,
              lock_expires_at = NULL, finished_at = NULL, updated_at = ?
        WHERE id = ? AND status IN ('failed', 'canceled')`,
    )
    .bind(now, now, jobId)
    .run()
  if (!(changes.meta?.changes ?? 0)) return null
  await db
    .prepare('INSERT INTO job_attempts (id, job_id, attempt, worker, status, started_at) VALUES (?, ?, 0, ?, ?, ?)')
    .bind(newId(), jobId, `retry:${actorId}`, 'running', now)
    .run()
  return first<JobRow>(db, 'SELECT * FROM jobs WHERE id = ?', jobId)
}

export async function listJobs(db: D1Database, options: { status?: JobStatus; limit?: number } = {}): Promise<JobRow[]> {
  const limit = Math.max(1, Math.min(options.limit ?? 50, 200))
  if (options.status) {
    return all<JobRow>(db, 'SELECT * FROM jobs WHERE status = ? ORDER BY updated_at DESC LIMIT ?', options.status, limit)
  }
  return all<JobRow>(db, 'SELECT * FROM jobs ORDER BY created_at DESC LIMIT ?', limit)
}

export async function jobCounts(db: D1Database): Promise<Record<JobStatus, number>> {
  const rows = await all<{ status: JobStatus; n: number }>(db, 'SELECT status, COUNT(*) AS n FROM jobs GROUP BY status')
  const counts: Record<JobStatus, number> = { queued: 0, running: 0, succeeded: 0, failed: 0, canceled: 0 }
  for (const row of rows) counts[row.status] = row.n
  return counts
}

export async function dueJobCount(db: D1Database): Promise<number> {
  const now = nowIso()
  const row = await first<{ n: number }>(
    db,
    "SELECT COUNT(*) AS n FROM jobs WHERE (status = 'queued' AND run_at <= ?) OR (status = 'running' AND lock_expires_at IS NOT NULL AND lock_expires_at <= ?)",
    now,
    now,
  )
  return row?.n ?? 0
}

export const jobPayload = (job: JobRow): Record<string, unknown> => parseJson<Record<string, unknown>>(job.payload, {})
