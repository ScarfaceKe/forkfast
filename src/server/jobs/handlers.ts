// Handler registry. Stage 2 ships only infrastructure handlers; research,
// drafting, email and WhatsApp handlers are added in their own stages.
import { nowIso, run } from '../db/client'
import { deliverMessage, processFollowup } from '../email/service'
import { deliverMessage as deliverWhatsApp, processFollowup as processWhatsAppFollowup } from '../whatsapp/service'
import type { Env } from '../env'
import { isAiProvidersUnavailable } from '../ai'
import { advanceBatch } from '../research/batch'
import { runResearchJob } from '../research/engine'
import { runScheduler } from '../intelligence/scheduler'
import { prepareLeadSales, processScreenshot } from '../intelligence/screenshot-service'
import { claimJobs, completeJob, deferJobForAi, failJob, jobPayload, type JobRow } from './queue'

export interface JobContext {
  job: JobRow
  env: Env
  db: D1Database
}

export type JobHandler = (context: JobContext) => Promise<unknown>

export const JOB_HANDLERS: Record<string, JobHandler> = {
  /** Diagnostic handler: proves the queue, lease and retry plumbing end to end. */
  'system.noop': async ({ job }) => ({ echoed: jobPayload(job), ranAt: nowIso() }),

  /**
   * One AI research run. The research request row is created first; this handler
   * only executes it, so a retry reuses the same request and never duplicates
   * the report.
   */
  'research.run': async ({ env, db, job }) => {
    const payload = jobPayload(job)
    const researchJobId = typeof payload.researchJobId === 'string' ? payload.researchJobId : ''
    if (!researchJobId) throw new Error('research.run is missing its researchJobId payload.')
    return runResearchJob(env, db, researchJobId)
  },

  /**
   * Durable autonomous scheduler wake-up. It recovers failed research, queues
   * due research for intake leads, and schedules its own next wake-up.
   */
  'intelligence.scheduler': async ({ env, db }) => runScheduler(env, db),

  /** Reads one stored screenshot with vision, links its contacts and queues sales preparation. */
  'lead.screenshot.process': async ({ env, db, job }) => {
    const payload = jobPayload(job)
    const screenshotId = typeof payload.screenshotId === 'string' ? payload.screenshotId : ''
    if (!screenshotId) throw new Error('lead.screenshot.process is missing its screenshotId payload.')
    return processScreenshot(env, db, screenshotId)
  },

  /** Audits the website, builds the personalised preview and prepares permitted WhatsApp contact for one lead. */
  'lead.sales.prepare': async ({ env, db, job }) => {
    const payload = jobPayload(job)
    const leadId = typeof payload.leadId === 'string' ? payload.leadId : ''
    if (!leadId) throw new Error('lead.sales.prepare is missing its leadId payload.')
    const screenshotId = typeof payload.screenshotId === 'string' ? payload.screenshotId : null
    return prepareLeadSales(env, db, leadId, screenshotId)
  },

  /**
   * One step of an optional batch: queue at most one research request, after
   * checking the feature flag, duplicate guard and configured usage limits.
   */
  'research.batch': async ({ env, db, job }) => {
    const payload = jobPayload(job)
    const batchId = typeof payload.batchId === 'string' ? payload.batchId : ''
    if (!batchId) throw new Error('research.batch is missing its batchId payload.')
    return advanceBatch(env, db, batchId)
  },

  /**
   * Sends one approved email. The provider call is idempotent by message state:
   * a retried job never sends a message the provider already accepted.
   */
  'email.send': async ({ env, db, job }) => {
    const payload = jobPayload(job)
    const messageId = typeof payload.messageId === 'string' ? payload.messageId : ''
    if (!messageId) throw new Error('email.send is missing its messageId payload.')
    return deliverMessage(env, db, messageId)
  },

  /** One due follow-up: permission, suppression and reply checks happen first. */
  'email.followup': async ({ env, db, job }) => {
    const payload = jobPayload(job)
    const followupId = typeof payload.followupId === 'string' ? payload.followupId : ''
    if (!followupId) throw new Error('email.followup is missing its followupId payload.')
    return processFollowup(env, db, followupId)
  },

  'whatsapp.send': async ({ env, db, job }) => {
    const payload = jobPayload(job)
    const messageId = typeof payload.messageId === 'string' ? payload.messageId : ''
    if (!messageId) throw new Error('whatsapp.send is missing its messageId payload.')
    const photoRetry = typeof payload.photoRetry === 'number' ? payload.photoRetry : 0
    const photoRetryChainId = typeof payload.photoRetryChainId === 'string' ? payload.photoRetryChainId : undefined
    return deliverWhatsApp(env, db, messageId, { photoRetry, photoRetryChainId })
  },

  'whatsapp.followup': async ({ env, db, job }) => {
    const payload = jobPayload(job)
    const followupId = typeof payload.followupId === 'string' ? payload.followupId : ''
    if (!followupId) throw new Error('whatsapp.followup is missing its followupId payload.')
    return processWhatsAppFollowup(env, db, followupId)
  },

  /**
   * Provisions a production website from onboarding data. Creates the website
   * configuration, runs quality checks, and moves to awaiting customer approval.
   */
  'website.provision': async ({ db, job }) => {
    const payload = jobPayload(job)
    const websiteId = typeof payload.websiteId === 'string' ? payload.websiteId : ''
    if (!websiteId) throw new Error('website.provision is missing its websiteId payload.')
    const { getWebsite, getOnboarding, updateWebsiteStatus, updateWebsite } = await import('../customers/repository')
    const { runQualityCheck } = await import('../customers/service')
    const website = await getWebsite(db, websiteId)
    if (!website) throw new Error('Website not found.')
    const onboarding = await getOnboarding(db, websiteId)
    if (!onboarding) throw new Error('Onboarding not found.')

    // Move to configuration in progress
    await updateWebsiteStatus(db, websiteId, 'configuration_in_progress', 'Provisioning started', 'system')

    // Build production URL (subdomain-based until custom domain configured)
    const productionUrl = `https://${website.subdomain}.forkfast.app`
    await updateWebsite(db, websiteId, { productionUrl, baseUrl: productionUrl })

    // Move to quality assurance
    await updateWebsiteStatus(db, websiteId, 'quality_assurance', 'Running quality checks', 'system')

    // Run quality check
    const qc = await runQualityCheck(db, websiteId)

    if (qc.passed) {
      await updateWebsiteStatus(db, websiteId, 'awaiting_customer_approval', 'Quality checks passed', 'system')
    } else {
      await updateWebsiteStatus(db, websiteId, 'awaiting_customer_info', `Quality check failed: ${qc.issues.join('; ')}`, 'system')
    }

    return { websiteId, passed: qc.passed, score: qc.score, issues: qc.issues }
  },

  /**
   * Daily database backup with read-back verification. This handler only
   * reads data and writes an encrypted-at-rest storage object; it never
   * initiates a payment.
   */
  'system.backup': async ({ env, db }) => {
    const { runBackup } = await import('../ops/backup')
    const run = await runBackup(db, env, { triggeredBy: 'job:system.backup' })
    if (run.status !== 'succeeded') throw new Error(run.error ?? 'Backup failed.')
    return { backupId: run.id, checksum: run.checksum, rows: run.row_count, verifiedAt: run.verified_at }
  },

  /** Daily renewal invoices and reminders. This handler never starts a payment. */
  'subscriptions.renewals': async ({ db }) => {
    const { runRenewalCycle } = await import('../commercial/renewals')
    return runRenewalCycle(db)
  },

  /** Releases jobs whose worker died mid-run so they can be retried. */
  'system.reap_expired_leases': async ({ db }) => {
    const now = nowIso()
    const requeued = await run(
      db,
      `UPDATE jobs SET status = 'queued', run_at = ?, locked_at = NULL, locked_by = NULL, lock_expires_at = NULL, updated_at = ?
        WHERE status = 'running' AND attempts < max_attempts AND lock_expires_at IS NOT NULL AND lock_expires_at <= ?`,
      now,
      now,
      now,
    )
    const failed = await run(
      db,
      `UPDATE jobs SET status = 'failed', finished_at = ?, locked_at = NULL, locked_by = NULL, lock_expires_at = NULL,
              updated_at = ?, last_error = COALESCE(last_error, 'Lease expired after the final attempt.')
        WHERE status = 'running' AND attempts >= max_attempts AND lock_expires_at IS NOT NULL AND lock_expires_at <= ?`,
      now,
      now,
      now,
    )
    return { requeued, failed }
  },
}

export interface TickSummary {
  claimed: number
  succeeded: number
  failed: number
  deferred: number
  durationMs: number
}

/**
 * Runs one batch of due jobs. Safe to call concurrently and repeatedly: work is
 * claimed with an expiring lease, and a job that is already running is not
 * handed out twice.
 */
export async function runDueJobs(
  db: D1Database,
  env: Env,
  options: { worker: string; limit?: number; handlerTimeoutMs?: number },
): Promise<TickSummary> {
  const startedAt = Date.now()
  const jobs = await claimJobs(db, { worker: options.worker, limit: options.limit })
  let succeeded = 0
  let failed = 0
  let deferred = 0

  for (const job of jobs) {
    const handler = JOB_HANDLERS[job.type]
    if (!handler) {
      // Unknown handler: retry a few times in case a newer deployment adds it,
      // then stop. The failure is visible in the admin monitor.
      await failJob(db, job, new Error(`No handler registered for job type "${job.type}".`))
      failed += 1
      continue
    }
    try {
      // Research performs several network reads and, when configured, an AI
      // call; the generic 20s budget is too small for it.
      const timeout =
        options.handlerTimeoutMs ??
        (job.type === 'research.run'
          ? 180_000
          : job.type === 'lead.screenshot.process'
            ? 200_000
            : job.type === 'lead.sales.prepare' || job.type === 'email.send' || job.type === 'email.followup' || job.type === 'whatsapp.send' || job.type === 'intelligence.scheduler'
              ? 90_000
              : 20_000)
      const result = await withTimeout(handler({ job, env, db }), timeout)
      await completeJob(db, job, result)
      succeeded += 1
    } catch (error) {
      if (isAiProvidersUnavailable(error)) {
        // Both AI providers are out of verified free capacity. Preserve the
        // job, its payload and the workflow rows; retry after backoff/reset.
        await deferJobForAi(db, job, error.retryAfterSeconds, error.message)
        deferred += 1
        continue
      }
      await failJob(db, job, error)
      failed += 1
    }
  }

  // Expired leases are reclaimed by the next claim (and by the reaper handler);
  // sweeping them again here would duplicate that logic.
  return { claimed: jobs.length, succeeded, failed, deferred, durationMs: Date.now() - startedAt }
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Handler timed out after ${ms}ms.`)), ms)
    promise.then(
      (value) => {
        clearTimeout(timer)
        resolve(value)
      },
      (error: unknown) => {
        clearTimeout(timer)
        reject(error)
      },
    )
  })
}
