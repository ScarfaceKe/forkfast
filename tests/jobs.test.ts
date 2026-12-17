import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { first, nowIso } from '../src/server/db/client'
import { runMigrations } from '../src/server/db/migrator'
import { runDueJobs } from '../src/server/jobs/handlers'
import { claimJobs, enqueueJob, failJob, jobCounts, listJobs, retryDelaySeconds, retryJob } from '../src/server/jobs/queue'
import { createTestEnv, type TestEnv } from './helpers'

let context: TestEnv
const db = () => context.env.DB!

beforeAll(async () => {
  context = await createTestEnv()
  await runMigrations(db())
})

afterAll(async () => {
  await context.dispose()
})

describe('job queue', () => {
  it('creates one job per idempotency key', async () => {
    const first = await enqueueJob(db(), { type: 'system.noop', idempotencyKey: 'same-key', payload: { n: 1 } })
    const second = await enqueueJob(db(), { type: 'system.noop', idempotencyKey: 'same-key', payload: { n: 2 } })
    expect(first.created).toBe(true)
    expect(second.created).toBe(false)
    expect(second.job.id).toBe(first.job.id)

    const rows = await listJobs(db(), { limit: 100 })
    expect(rows.filter((job) => job.idempotency_key === 'same-key')).toHaveLength(1)
  })

  it('allows many jobs without an idempotency key', async () => {
    const a = await enqueueJob(db(), { type: 'system.noop' })
    const b = await enqueueJob(db(), { type: 'system.noop' })
    expect(a.job.id).not.toBe(b.job.id)
  })

  it('claims due work once, even when two workers ask at the same time', async () => {
    await enqueueJob(db(), { type: 'system.noop', payload: { tag: 'race-a' } })
    await enqueueJob(db(), { type: 'system.noop', payload: { tag: 'race-b' } })

    const [left, right] = await Promise.all([
      claimJobs(db(), { worker: 'worker-a', limit: 50 }),
      claimJobs(db(), { worker: 'worker-b', limit: 50 }),
    ])
    const ids = [...left, ...right].map((job) => job.id)
    expect(new Set(ids).size).toBe(ids.length)
    expect(ids.length).toBeGreaterThan(0)

    const running = await first<{ n: number }>(db(), "SELECT COUNT(*) AS n FROM jobs WHERE status = 'running'")
    expect(running?.n).toBe(ids.length)
  })

  it('does not hand out a job whose lease is still valid', async () => {
    const { job } = await enqueueJob(db(), { type: 'system.noop', idempotencyKey: 'lease-held' })
    const before = await claimJobs(db(), { worker: 'worker-c', limit: 50 })
    expect(before.map((row) => row.id)).toContain(job.id)

    const after = await claimJobs(db(), { worker: 'worker-d', limit: 50 })
    expect(after).toHaveLength(0)
  })

  it('requeues a failed attempt with backoff, then fails it permanently', async () => {
    const { job } = await enqueueJob(db(), { type: 'system.noop', maxAttempts: 2, idempotencyKey: 'retry-job' })

    // Make it due, claim it, fail it.
    await db().prepare("UPDATE jobs SET run_at = '2020-01-01T00:00:00.000Z' WHERE id = ?").bind(job.id).run()
    const firstClaim = (await claimJobs(db(), { worker: 'w1', limit: 1 })).find((row) => row.id === job.id)
    expect(firstClaim?.attempts).toBe(1)
    const status = await failJob(db(), firstClaim!, new Error('boom'))
    expect(status).toBe('queued')

    const requeued = await first<{ status: string; run_at: string; last_error: string }>(
      db(),
      'SELECT status, run_at, last_error FROM jobs WHERE id = ?',
      job.id,
    )
    expect(requeued?.status).toBe('queued')
    expect(requeued?.last_error).toBe('boom')
    expect(Date.parse(requeued!.run_at)).toBeGreaterThan(Date.now() - 1000)
    expect(retryDelaySeconds(1)).toBe(30)

    // Second attempt exhausts max_attempts.
    await db().prepare("UPDATE jobs SET run_at = '2020-01-01T00:00:00.000Z' WHERE id = ?").bind(job.id).run()
    const secondClaim = (await claimJobs(db(), { worker: 'w2', limit: 1 })).find((row) => row.id === job.id)
    expect(secondClaim?.attempts).toBe(2)
    expect(await failJob(db(), secondClaim!, new Error('boom again'))).toBe('failed')

    const failed = await first<{ status: string; finished_at: string | null }>(
      db(),
      'SELECT status, finished_at FROM jobs WHERE id = ?',
      job.id,
    )
    expect(failed?.status).toBe('failed')
    expect(failed?.finished_at).toBeTruthy()

    const attempts = await db().prepare('SELECT status, error FROM job_attempts WHERE job_id = ? ORDER BY attempt').bind(job.id).all()
    expect(attempts.results).toHaveLength(2)

    // A failed job can be retried explicitly, which resets the counter.
    const retried = await retryJob(db(), job.id, 'admin-test')
    expect(retried?.status).toBe('queued')
    expect(retried?.attempts).toBe(0)
  })

  it('reclaims work from a worker whose lease expired', async () => {
    const { job } = await enqueueJob(db(), { type: 'system.noop', idempotencyKey: 'expired-lease' })
    await db().prepare("UPDATE jobs SET run_at = '2020-01-01T00:00:00.000Z' WHERE id = ?").bind(job.id).run()
    const claimed = (await claimJobs(db(), { worker: 'dead-worker', limit: 1 })).find((row) => row.id === job.id)
    expect(claimed).toBeTruthy()

    await db().prepare("UPDATE jobs SET lock_expires_at = '2020-01-01T00:00:00.000Z' WHERE id = ?").bind(job.id).run()
    const reclaimed = (await claimJobs(db(), { worker: 'rescuer', limit: 1 })).find((row) => row.id === job.id)
    expect(reclaimed?.id).toBe(job.id)
    expect(reclaimed?.attempts).toBe(2)
  })

  it('runs a due job through the tick runner and records success', async () => {
    const { job } = await enqueueJob(db(), { type: 'system.noop', payload: { hello: 'world' }, idempotencyKey: 'tick-success' })
    await db().prepare("UPDATE jobs SET run_at = '2020-01-01T00:00:00.000Z' WHERE id = ?").bind(job.id).run()

    const summary = await runDueJobs(db(), context.env, { worker: 'tick-test', limit: 10 })
    expect(summary.claimed).toBeGreaterThan(0)
    expect(summary.succeeded).toBeGreaterThan(0)

    const done = await first<{ status: string; result: string }>(db(), 'SELECT status, result FROM jobs WHERE id = ?', job.id)
    expect(done?.status).toBe('succeeded')
    expect(JSON.parse(done!.result).echoed).toEqual({ hello: 'world' })
  })

  it('fails a job whose handler is not registered, without retrying forever', async () => {
    const { job } = await enqueueJob(db(), { type: 'not.a-real.handler', maxAttempts: 1, idempotencyKey: 'no-handler' })
    await db().prepare("UPDATE jobs SET run_at = '2020-01-01T00:00:00.000Z' WHERE id = ?").bind(job.id).run()
    await runDueJobs(db(), context.env, { worker: 'tick-test', limit: 10 })

    const failed = await first<{ status: string; last_error: string }>(db(), 'SELECT status, last_error FROM jobs WHERE id = ?', job.id)
    expect(failed?.status).toBe('failed')
    expect(failed?.last_error).toMatch(/No handler registered/)
  })

  it('reports counts by status', async () => {
    const counts = await jobCounts(db())
    const totalRows = await first<{ n: number }>(db(), 'SELECT COUNT(*) AS n FROM jobs')
    expect(counts.queued + counts.running + counts.succeeded + counts.failed + counts.canceled).toBe(totalRows?.n)
    expect(nowIso()).toMatch(/^\d{4}-\d{2}-\d{2}T/)
  })
})
