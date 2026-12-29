// Public surface of the central AI router. Application modules import only
// from here; provider-specific HTTP code stays inside adapters.ts.
export {
  runAiTask,
  refreshProviderModels,
  aiCapacitySummary,
  routerConfigured,
  aiRetryDelaySeconds,
  isAiProvidersUnavailable,
  ProviderCallError,
} from './router'
export { compareProviderExtractions, compareProviderResults, compareExtractions, compareBusinessFields, compareProviders } from './comparison'
export type { ProviderComparisonResult, FieldDiff, ProviderResultEnvelope } from './comparison'
export { getAiDashboard } from './dashboard'
export { probeProviderConnections } from './recovery'
export {
  ensureAiProviderRows,
  listSwitches,
  providerKeyPresent,
  providerFreeTierConfirmed,
  updateProvider,
} from './state'
export type { AiTaskRequest, AiTaskResult } from './router'
export type { AiImageInput } from './adapters'
export { acquireProviderLease, releaseProviderLease } from './concurrency'
