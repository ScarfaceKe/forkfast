// Internal machine endpoints. These are not part of the public API and are
// never called by the browser dashboard.
import { Hono } from 'hono'

import { recordAudit } from '../audit/log'
import { readConfig } from '../config'
import { nowIso, requireDb } from '../db/client'
import { ensureSchema } from '../db/migrator'
import type { Env } from '../env'
import { handleApiError } from '../http/errors'
import { jsonError, jsonOk } from '../http/responses'
import { runDueJobs } from '../jobs/handlers'
import { ensureSchedulerQueued } from '../intelligence/scheduler'
import { readIntelligenceSettings } from '../intelligence/settings'
import type { TickResponse } from '../../shared/sales-api'

export const internalRoutes = new Hono<{ Bindings: Env }>()

/**
 * Compares fixed-length digests, so neither the secret's value nor its length
 * can be learned from response timing.
 */
async function secretMatches(provided: string, expected: string): Promise<boolean> {
  const encoder = new TextEncoder()
  const [left, right] = await Promise.all([
    crypto.subtle.digest('SHA-256', encoder.encode(provided)),
    crypto.subtle.digest('SHA-256', encoder.encode(expected)),
  ])
  const a = new Uint8Array(left)
  const b = new Uint8Array(right)
  let diff = 0
  for (let i = 0; i < a.length; i += 1) diff |= a[i] ^ b[i]
  return diff === 0
}

/**
 * Runs due background jobs. Sites deploys a fetch handler only, so an external
 * scheduler (or a manual `curl`) drives this. Enabled only when
 * JOBS_TICK_SECRET is set; the same tick can safely run many times a minute.
 */
internalRoutes.post('/tick', async (c) => {
  try {
    const config = readConfig(c.env)
    if (!config.jobsTickSecret) {
      return jsonError(
        503,
        'tick_disabled',
        'No JOBS_TICK_SECRET is configured, so scheduled job execution is disabled.',
      )
    }
    const header = c.req.header('Authorization') ?? ''
    const provided = header.startsWith('Bearer ') ? header.slice(7).trim() : (c.req.header('X-Tick-Secret') ?? '').trim()
    if (!(await secretMatches(provided, config.jobsTickSecret))) {
      // Auditing is best-effort: a missing database must not turn a rejected
      // credential into a different status code.
      if (c.env.DB) await recordAudit(c.env.DB, {
        action: 'system.tick_denied',
        outcome: 'denied',
        metadata: { reason: 'bad_secret' },
        request: c.req.raw,
      })
      return jsonError(401, 'unauthorized', 'Invalid scheduler credentials.')
    }

    const db = requireDb(c.env)
    await ensureSchema(db)
    const summary = await runDueJobs(db, c.env, { worker: `tick:${crypto.randomUUID().slice(0, 8)}`, limit: 10 })
    // Keep the autonomous engine chain alive across restarts: if the engine is
    // enabled and no scheduler job is queued, queue one now.
    const settings = await readIntelligenceSettings(db)
    if (settings.engineEnabled) {
      try {
        await ensureSchedulerQueued(db)
      } catch {
        // A scheduler enqueue failure must not fail the tick response.
      }
    }
    // Keep the daily backup chain alive even when the AI engine is disabled.
    try {
      const { ensureDailyBackupQueued } = await import('../ops/backup')
      await ensureDailyBackupQueued(db)
    } catch {
      // A backup enqueue failure must not fail the tick response.
    }
    // Daily renewal invoice/reminder pass. It never initiates a payment.
    try {
      const { ensureRenewalCycleQueued } = await import('../commercial/renewals')
      await ensureRenewalCycleQueued(db)
    } catch {
      // A renewal enqueue failure must not fail the tick response.
    }
    if (summary.claimed > 0) {
      await recordAudit(db, { action: 'system.tick', metadata: { ...summary, at: nowIso() }, request: c.req.raw })
    }

    const body: TickResponse = summary
    return jsonOk(body)
  } catch (error) {
    return handleApiError(error)
  }
})

internalRoutes.all('*', () => jsonError(404, 'not_found', 'Unknown internal endpoint.'))
