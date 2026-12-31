import type { IntelligenceSettingsDto } from '../../shared/intelligence'
import { first, nowIso, parseJson, run } from '../db/client'
import { ApiError } from '../http/errors'

export const INTELLIGENCE_LIMITS = {
  researchFrequencyMinutes: { min: 5, max: 43200 },
  maxAttempts: { min: 1, max: 10 },
  maxJobsPerTick: { min: 1, max: 50 },
  dailyResearchLimit: { min: 1, max: 500 },
  maxCostMicrosPerDay: { min: 0, max: 500_000_000 },
} as const

export const DEFAULT_INTELLIGENCE_SETTINGS = {
  engineEnabled: true,
  researchEnabled: true,
  autoPreviewEnabled: true,
  autoCommunicationEnabled: true,
  allowPaidAi: false,
  researchFrequencyMinutes: 720,
  maxAttempts: 3,
  maxJobsPerTick: 5,
  dailyResearchLimit: 20,
  maxCostMicrosPerDay: 0,
}

interface SettingsRow {
  engine_enabled: number
  research_enabled: number
  auto_preview_enabled: number
  auto_communication_enabled: number
  allow_paid_ai: number
  research_frequency_minutes: number
  max_attempts: number
  max_jobs_per_tick: number
  daily_research_limit: number
  max_cost_micros_per_day: number
  updated_at: string
  updated_by: string | null
}

const toDto = (row: SettingsRow): IntelligenceSettingsDto => ({
  engineEnabled: row.engine_enabled === 1,
  researchEnabled: row.research_enabled === 1,
  autoPreviewEnabled: row.auto_preview_enabled === 1,
  autoCommunicationEnabled: row.auto_communication_enabled === 1,
  allowPaidAi: row.allow_paid_ai === 1,
  researchFrequencyMinutes: row.research_frequency_minutes,
  maxAttempts: row.max_attempts,
  maxJobsPerTick: row.max_jobs_per_tick,
  dailyResearchLimit: row.daily_research_limit,
  maxCostMicrosPerDay: row.max_cost_micros_per_day,
  updatedAt: row.updated_at,
  updatedBy: row.updated_by,
})

export async function readIntelligenceSettings(db: D1Database): Promise<IntelligenceSettingsDto> {
  let row = await first<SettingsRow>(db, "SELECT * FROM intelligence_settings WHERE id = 'default'")
  if (!row) {
    // Seed the default row once. On the common path this function only reads,
    // so scheduler ticks do not attempt a write on every call.
    await run(db, "INSERT OR IGNORE INTO intelligence_settings (id, updated_at) VALUES ('default', ?)", nowIso())
    row = await first<SettingsRow>(db, "SELECT * FROM intelligence_settings WHERE id = 'default'")
  }
  if (!row) throw new Error('Intelligence settings row is missing.')
  return toDto(row)
}

const boolField = (value: unknown, fallback: boolean): boolean =>
  typeof value === 'boolean' ? value : value === 'true' ? true : value === 'false' ? false : fallback

const intField = (value: unknown, fallback: number, min: number, max: number): number => {
  const parsed = typeof value === 'number' ? value : Number(value)
  if (!Number.isFinite(parsed)) return fallback
  return Math.max(min, Math.min(max, Math.floor(parsed)))
}

export async function saveIntelligenceSettings(
  db: D1Database,
  adminId: string,
  patch: Record<string, unknown>,
): Promise<IntelligenceSettingsDto> {
  const current = await readIntelligenceSettings(db)
  const next = {
    engineEnabled: boolField(patch.engineEnabled, current.engineEnabled),
    researchEnabled: boolField(patch.researchEnabled, current.researchEnabled),
    autoPreviewEnabled: boolField(patch.autoPreviewEnabled, current.autoPreviewEnabled),
    autoCommunicationEnabled: boolField(patch.autoCommunicationEnabled, current.autoCommunicationEnabled),
    allowPaidAi: boolField(patch.allowPaidAi, current.allowPaidAi),
    researchFrequencyMinutes: intField(
      patch.researchFrequencyMinutes,
      current.researchFrequencyMinutes,
      INTELLIGENCE_LIMITS.researchFrequencyMinutes.min,
      INTELLIGENCE_LIMITS.researchFrequencyMinutes.max,
    ),
    maxAttempts: intField(patch.maxAttempts, current.maxAttempts, INTELLIGENCE_LIMITS.maxAttempts.min, INTELLIGENCE_LIMITS.maxAttempts.max),
    maxJobsPerTick: intField(
      patch.maxJobsPerTick,
      current.maxJobsPerTick,
      INTELLIGENCE_LIMITS.maxJobsPerTick.min,
      INTELLIGENCE_LIMITS.maxJobsPerTick.max,
    ),
    dailyResearchLimit: intField(
      patch.dailyResearchLimit,
      current.dailyResearchLimit,
      INTELLIGENCE_LIMITS.dailyResearchLimit.min,
      INTELLIGENCE_LIMITS.dailyResearchLimit.max,
    ),
    maxCostMicrosPerDay: intField(
      patch.maxCostMicrosPerDay,
      current.maxCostMicrosPerDay,
      INTELLIGENCE_LIMITS.maxCostMicrosPerDay.min,
      INTELLIGENCE_LIMITS.maxCostMicrosPerDay.max,
    ),
  }
  // Paid AI is a spending control: never let it become true through a malformed body.
  if ('allowPaidAi' in patch && typeof patch.allowPaidAi !== 'boolean' && patch.allowPaidAi !== 'true' && patch.allowPaidAi !== 'false') {
    throw new ApiError(422, 'validation_failed', 'allowPaidAi must be true or false.')
  }
  await run(
    db,
    `UPDATE intelligence_settings SET
       engine_enabled = ?, research_enabled = ?, auto_preview_enabled = ?, auto_communication_enabled = ?,
       allow_paid_ai = ?, research_frequency_minutes = ?, max_attempts = ?, max_jobs_per_tick = ?,
       daily_research_limit = ?, max_cost_micros_per_day = ?, updated_at = ?, updated_by = ?
     WHERE id = 'default'`,
    next.engineEnabled ? 1 : 0,
    next.researchEnabled ? 1 : 0,
    next.autoPreviewEnabled ? 1 : 0,
    next.autoCommunicationEnabled ? 1 : 0,
    next.allowPaidAi ? 1 : 0,
    next.researchFrequencyMinutes,
    next.maxAttempts,
    next.maxJobsPerTick,
    next.dailyResearchLimit,
    next.maxCostMicrosPerDay,
    nowIso(),
    adminId,
  )
  return readIntelligenceSettings(db)
}

export function settingsProblem(input: Record<string, unknown>): string | null {
  for (const key of ['engineEnabled', 'researchEnabled', 'autoPreviewEnabled', 'autoCommunicationEnabled', 'allowPaidAi']) {
    if (key in input && typeof input[key] !== 'boolean') return `${key} must be true or false.`
  }
  for (const key of ['researchFrequencyMinutes', 'maxAttempts', 'maxJobsPerTick', 'dailyResearchLimit', 'maxCostMicrosPerDay'] as const) {
    if (!(key in input)) continue
    const value = Number(input[key])
    const limits = INTELLIGENCE_LIMITS[key]
    if (!Number.isFinite(value) || !Number.isInteger(value) || value < limits.min || value > limits.max) {
      return `${key} must be a whole number between ${limits.min} and ${limits.max}.`
    }
  }
  return null
}

export function readStoredJson<T>(value: string | null | undefined, fallback: T): T {
  return parseJson<T>(value, fallback)
}
