// Provider concurrency leases. Each provider has an independent in-flight cap
// and token reservation so simultaneous screenshot and research tasks cannot
// exceed the verified free-tier limits. Leases live in D1 so every isolate
// sees the same slots; an expired lease is removed automatically after a
// crashed worker.
import { newId, run } from '../db/client'
import type { AiProviderName } from '../../shared/ai'
import { jitteredDelayMs, policyFor } from './policy'

export interface LeaseRequest {
  provider: AiProviderName
  task: string
  jobId?: string | null
  /** Worst-case tokens this request may use (input estimate + output cap). */
  tokenReservation: number
  /** Request tokens already used in the last minute from recorded usage. */
  tokensLastMinute: number
  requestsLastMinute: number
  /** How long to wait for a free slot before returning busy. */
  maxWaitMs?: number
}

export type LeaseResult =
  | { ok: true; leaseId: string; tokenReservation: number }
  | { ok: false; reason: 'concurrency_limit' | 'token_limit'; message: string; retryAfterSeconds: number }

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

async function purgeExpired(db: D1Database, provider: AiProviderName, nowIso: string): Promise<void> {
  await run(db, 'DELETE FROM ai_provider_leases WHERE provider = ? AND expires_at <= ?', provider, nowIso)
}

/**
 * Acquires a provider slot. Waits a short bounded time for a busy slot so
 * concurrent jobs finish in order instead of immediately failing over; if the
 * token window is full the caller is told to queue the task instead.
 *
 * The INSERT ... SELECT ... WHERE is a single atomic statement, so two
 * workers cannot both take the last slot.
 */
export async function acquireProviderLease(db: D1Database, req: LeaseRequest): Promise<LeaseResult> {
  const policy = policyFor(req.provider)
  const now = new Date()
  const nowIsoString = now.toISOString()
  const maxWaitMs = Math.max(0, Math.min(req.maxWaitMs ?? 2500, 5000))
  const leaseMs = policy.requestTimeoutMs + 10_000
  const deadline = Date.now() + maxWaitMs

  const tokensRemaining = Math.max(0, policy.tokensPerMinuteCap - req.tokensLastMinute)
  const requestsRemaining = Math.max(0, policy.perMinuteRequestCap - req.requestsLastMinute)
  if (req.tokenReservation > tokensRemaining || requestsRemaining < 1) {
    return {
      ok: false,
      reason: 'token_limit',
      message: `${policy.displayName} local per-minute ${req.tokenReservation > tokensRemaining ? 'token' : 'request'} allowance cannot fit this request (${req.tokenReservation} tokens reserved). The task will wait for the free window.`,
      retryAfterSeconds: 60,
    }
  }

  let attempt = 0
  while (true) {
    const expires = new Date(now.getTime() + leaseMs).toISOString()
    const leaseId = newId()
    await purgeExpired(db, req.provider, nowIsoString)
    const result = await db
      .prepare(
        `INSERT INTO ai_provider_leases (id, provider, task, job_id, token_reservation, acquired_at, expires_at)
         SELECT ?, ?, ?, ?, ?, ?, ?
          WHERE (SELECT COUNT(*) FROM ai_provider_leases WHERE provider = ? AND expires_at > ?) < ?
            AND (SELECT COUNT(*) FROM ai_provider_leases WHERE provider = ? AND expires_at > ?) < ?
            AND (SELECT COALESCE(SUM(token_reservation), 0) FROM ai_provider_leases WHERE provider = ? AND expires_at > ?) + ? <= ?`,
      )
      .bind(
        leaseId,
        req.provider,
        req.task,
        req.jobId ?? null,
        req.tokenReservation,
        nowIsoString,
        expires,
        req.provider,
        nowIsoString,
        policy.maxConcurrentRequests,
        req.provider,
        nowIsoString,
        requestsRemaining,
        req.provider,
        nowIsoString,
        req.tokenReservation,
        tokensRemaining,
      )
      .run()
    if ((result.meta?.changes ?? 0) > 0) return { ok: true, leaseId, tokenReservation: req.tokenReservation }

    const stats = await db
      .prepare(
        `SELECT COUNT(*) AS n, COALESCE(SUM(token_reservation), 0) AS tokens
           FROM ai_provider_leases WHERE provider = ? AND expires_at > ?`,
      )
      .bind(req.provider, nowIsoString)
      .first<{ n: number; tokens: number }>()
    if (req.tokenReservation > Math.max(0, tokensRemaining - (stats?.tokens ?? 0))) {
      return {
        ok: false,
        reason: 'token_limit',
        message: `${policy.displayName} per-minute token allowance is reserved by in-flight requests. The task will wait for the free window.`,
        retryAfterSeconds: 60,
      }
    }
    if (Date.now() >= deadline) {
      return {
        ok: false,
        reason: 'concurrency_limit',
        message: `${policy.displayName} is at its concurrency limit (${stats?.n ?? 0}/${policy.maxConcurrentRequests} requests in flight). The task will be queued or use the fallback provider.`,
        retryAfterSeconds: 15,
      }
    }
    attempt += 1
    await sleep(jitteredDelayMs(Math.min(120 + attempt * 40, 350), 600))
  }
}

export async function releaseProviderLease(db: D1Database, leaseId: string): Promise<void> {
  if (!leaseId) return
  await run(db, 'DELETE FROM ai_provider_leases WHERE id = ?', leaseId).catch(() => undefined)
}
