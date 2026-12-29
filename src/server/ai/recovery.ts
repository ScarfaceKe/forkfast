// Provider recovery and connection probing. Model-list calls are free metadata
// requests; no content generation is used just to refresh connection status.
import type { Env } from '../env'
import type { AiProviderStatus } from '../../shared/ai'
import { PROVIDER_ORDER, chooseModel } from './policy'
import { getProviderRow, parseModels, providerFreeTierConfirmed, providerKeyPresent, updateProvider } from './state'
import { listProviderModels, providerErrorMessage } from './adapters'
import { refreshProviderModels } from './router'

export interface ProbeSummary {
  provider: string
  ok: boolean
  status: string
  message: string
}

/**
 * Probes provider authentication and model availability using GET /models.
 * This is a free metadata call, does not create a completion, and never
 * changes a billing setting. Existing hard blocks (invalid credentials,
 * unapproved, insufficient credits) are re-checked only on explicit refresh.
 */
export async function probeProviderConnections(
  env: Env,
  db: D1Database,
  options: { onlyUnknown?: boolean; provider?: 'gemini' | 'groq' } = {},
): Promise<ProbeSummary[]> {
  const providers = options.provider ? [options.provider] : PROVIDER_ORDER
  const results: ProbeSummary[] = []
  for (const provider of providers) {
    const row = await getProviderRow(db, provider)
    if (!row) {
      results.push({ provider, ok: false, status: 'unknown', message: 'Provider state is not initialised.' })
      continue
    }
    if (options.onlyUnknown && row.status !== 'unknown' && row.last_model_refresh_at) continue
    if (!providerKeyPresent(env, provider)) {
      await updateProvider(db, provider, {
        status: 'not_configured',
        status_reason: `No API key configured (${provider === 'gemini' ? 'GOOGLE_GEMINI_KEY' : 'GROQ_API_KEY'}).`,
        free_tier_confirmed: 0,
        last_checked_at: new Date().toISOString(),
      })
      results.push({ provider, ok: false, status: 'not_configured', message: 'API key is not configured.' })
      continue
    }
    if (!providerFreeTierConfirmed(env, provider)) {
      await updateProvider(db, provider, {
        status: 'unapproved',
        status_reason: 'Free-tier use has not been confirmed; requests are blocked to prevent unintended charges.',
        free_tier_confirmed: 0,
        last_checked_at: new Date().toISOString(),
      })
      results.push({ provider, ok: false, status: 'unapproved', message: 'Free-tier use is not confirmed.' })
      continue
    }
    try {
      const listed = await listProviderModels(env, provider)
      const textModel = chooseModel(provider, listed.models, false)
      const visionModel = chooseModel(provider, listed.models, true)
      const eligible = Boolean(textModel || visionModel)
      const status: AiProviderStatus = eligible ? 'available' : 'unsupported_model'
      await updateProvider(db, provider, {
        models_json: JSON.stringify(listed.models),
        model: textModel,
        vision_model: visionModel,
        last_model_refresh_at: new Date().toISOString(),
        last_checked_at: new Date().toISOString(),
        status,
        status_reason: eligible
          ? `Authentication succeeded. ${listed.models.length} models exposed; eligible free models selected.`
          : 'Authentication succeeded, but no eligible free-tier model is available.',
        last_error: eligible ? null : 'No eligible free-tier model available.',
        last_error_at: eligible ? row.last_error_at : new Date().toISOString(),
        ...(eligible ? { blocked_until: null, quota_reset_at: row.quota_reset_at } : {}),
      })
      results.push({
        provider,
        ok: eligible,
        status,
        message: eligible
          ? `Authenticated. ${listed.models.length} models available; using ${textModel ?? visionModel}.`
          : 'Authenticated but no free-eligible model was found.',
      })
    } catch (error) {
      const info = providerErrorMessage(error)
      const now = new Date()
      const resetIso = new Date(now.getTime() + (info.retryAfterSeconds ?? 30) * 1000).toISOString()
      await updateProvider(db, provider, {
        status: (['daily_quota_exhausted', 'rate_limited', 'invalid_credentials', 'insufficient_credits', 'outage', 'unsupported_model', 'network_error'].includes(info.kind)
          ? info.kind
          : 'outage') as AiProviderStatus,
        status_reason: info.message,
        last_error: info.message,
        last_error_at: now.toISOString(),
        last_checked_at: now.toISOString(),
        blocked_until: ['invalid_credentials', 'insufficient_credits', 'unsupported_model', 'unapproved'].includes(info.kind)
          ? null
          : resetIso,
      })
      results.push({ provider, ok: false, status: info.kind, message: info.message })
    }
  }
  return results
}

/**
 * Clears a time-based backoff once it has elapsed. Called by the router and by
 * the dashboard so the displayed status matches real eligibility. Invalid
 * credentials and unconfirmed free-tier status remain blocked.
 */
export async function acknowledgeProviderState(env: Env, db: D1Database): Promise<void> {
  const now = new Date()
  for (const provider of PROVIDER_ORDER) {
    const row = await getProviderRow(db, provider)
    if (!row) continue
    if (!providerKeyPresent(env, provider) || !providerFreeTierConfirmed(env, provider)) continue
    if (row.status === 'rate_limited' || row.status === 'outage' || row.status === 'network_error') {
      if (!row.blocked_until || Date.parse(row.blocked_until) <= now.getTime()) {
        await updateProvider(db, provider, {
          status: 'available',
          status_reason: null,
          blocked_until: null,
          last_checked_at: now.toISOString(),
        })
      }
    }
    if (row.status === 'daily_quota_exhausted' && row.blocked_until && Date.parse(row.blocked_until) <= now.getTime()) {
      await updateProvider(db, provider, {
        status: 'available',
        status_reason: null,
        blocked_until: null,
        quota_reset_at: null,
        last_checked_at: now.toISOString(),
      })
    }
  }
  // Ensure model metadata exists after a fresh deployment or key rotation.
  for (const provider of PROVIDER_ORDER) {
    const row = await getProviderRow(db, provider)
    if (!row) continue
    if (providerKeyPresent(env, provider) && providerFreeTierConfirmed(env, provider) && !parseModels(row).length && row.status === 'available') {
      await refreshProviderModels(env, db, { provider, force: true }).catch(() => undefined)
    }
  }
}
