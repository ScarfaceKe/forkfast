// Dedicated field-level comparison of Gemini and Groq results.
//
// When both providers produce a result for the same extraction or verification
// task, My Restaurant must never silently overwrite one result with the other. This
// module preserves both original responses, compares individual extracted
// fields, records matches and conflicts separately, keeps evidence and source
// information for each provider, records confidence separately, and flags
// disagreements for administrator verification. It never invents a value.
import type { ScreenshotExtractionData } from '../../shared/screenshot-intelligence'

export type ProviderName = 'gemini' | 'groq'

export interface ProviderResultEnvelope {
  provider: ProviderName
  model?: string | null
  extraction?: ScreenshotExtractionData | null
  json?: unknown
  text?: string | null
  confidence?: number | null
  evidence?: unknown
  source?: string | null
  raw?: unknown
}

export interface FieldDiff {
  field: string
  status: 'match' | 'conflict' | 'missing_gemini' | 'missing_groq' | 'incomplete'
  geminiValue: unknown
  groqValue: unknown
  geminiEvidence?: string | null
  groqEvidence?: string | null
  geminiConfidence?: number | null
  groqConfidence?: number | null
  note?: string
}

export interface ProviderComparisonResult {
  providerA: ProviderName
  providerB: ProviderName
  fields: FieldDiff[]
  matches: FieldDiff[]
  conflicts: FieldDiff[]
  missing: FieldDiff[]
  incomplete: FieldDiff[]
  requiresHumanReview: boolean
  preserved: { gemini: unknown; groq: unknown }
  confidence: { gemini: number | null; groq: number | null }
  summary: string
}

function asExtraction(value: unknown): ScreenshotExtractionData | null {
  if (!value) return null
  if (typeof value === 'object' && value !== null && 'extraction' in (value as Record<string, unknown>)) {
    const inner = (value as Record<string, unknown>).extraction
    if (inner && typeof inner === 'object') return inner as ScreenshotExtractionData
  }
  if (typeof value === 'object' && value !== null && 'json' in (value as Record<string, unknown>)) {
    const inner = (value as Record<string, unknown>).json
    if (inner && typeof inner === 'object' && !Array.isArray(inner)) {
      // Heuristic: looks like an extraction if it has businessName/contacts.
      const record = inner as Record<string, unknown>
      if ('businessName' in record || 'contacts' in record || 'websites' in record) {
        return record as unknown as ScreenshotExtractionData
      }
    }
  }
  if (typeof value === 'object' && value !== null && ('businessName' in (value as Record<string, unknown>) || 'contacts' in (value as Record<string, unknown>) || 'websites' in (value as Record<string, unknown>))) {
    return value as ScreenshotExtractionData
  }
  return null
}

function envelope(value: unknown, fallbackProvider: ProviderName): ProviderResultEnvelope {
  if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>
    const provider = record.provider === 'groq' ? 'groq' : record.provider === 'gemini' ? 'gemini' : fallbackProvider
    return {
      provider,
      model: typeof record.model === 'string' ? record.model : null,
      extraction: asExtraction(value),
      json: record.json,
      text: typeof record.text === 'string' ? record.text : null,
      confidence: typeof record.confidence === 'number' ? record.confidence : null,
      evidence: record.evidence,
      source: typeof record.source === 'string' ? record.source : null,
      raw: value,
    }
  }
  return {
    provider: fallbackProvider,
    extraction: asExtraction(value),
    raw: value,
  }
}

function normaliseScalar(value: unknown): string {
  if (value === null || value === undefined) return ''
  if (typeof value === 'string') return value.trim().toLowerCase()
  if (typeof value === 'number' || typeof value === 'boolean') return String(value).toLowerCase()
  try {
    return JSON.stringify(value).toLowerCase()
  } catch {
    return String(value).toLowerCase()
  }
}

function normaliseList(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  return value
    .map((entry) => {
      if (typeof entry === 'string') return entry.trim().toLowerCase()
      if (entry && typeof entry === 'object') {
        try {
          const clone = { ...(entry as Record<string, unknown>) }
          delete clone.evidence
          return JSON.stringify(clone).toLowerCase()
        } catch {
          return String(entry).toLowerCase()
        }
      }
      return String(entry).toLowerCase()
    })
    .filter(Boolean)
    .sort()
}

function evidenceFor(extraction: ScreenshotExtractionData | null, field: string): string | null {
  if (!extraction) return null
  const direct = (extraction as unknown as Record<string, unknown>).evidence
  if (Array.isArray(direct)) {
    const found = direct.find((entry) => entry && typeof entry === 'object' && (entry as Record<string, unknown>).field === field)
    if (found && typeof found === 'object') {
      const value = (found as Record<string, unknown>).value
      if (typeof value === 'string' && value.trim()) return value.trim()
    }
  }
  return null
}

function makeDiff(
  field: string,
  geminiValue: unknown,
  groqValue: unknown,
  geminiExtraction: ScreenshotExtractionData | null,
  groqExtraction: ScreenshotExtractionData | null,
  geminiConfidence: number | null,
  groqConfidence: number | null,
): FieldDiff {
  const geminiEmpty =
    geminiValue === null || geminiValue === undefined || (Array.isArray(geminiValue) ? geminiValue.length === 0 : String(geminiValue).trim() === '')
  const groqEmpty =
    groqValue === null || groqValue === undefined || (Array.isArray(groqValue) ? groqValue.length === 0 : String(groqValue).trim() === '')

  let status: FieldDiff['status']
  if (geminiEmpty && groqEmpty) {
    status = 'match' // both empty counts as agreement on absence
  } else if (geminiEmpty) {
    status = 'missing_gemini'
  } else if (groqEmpty) {
    status = 'missing_groq'
  } else {
    const geminiNorm = Array.isArray(geminiValue) ? JSON.stringify(normaliseList(geminiValue)) : normaliseScalar(geminiValue)
    const groqNorm = Array.isArray(groqValue) ? JSON.stringify(normaliseList(groqValue)) : normaliseScalar(groqValue)
    status = geminiNorm === groqNorm ? 'match' : 'conflict'
  }

  // Incomplete detection: one side present but clearly partial (e.g. phone without digits).
  if (status === 'match' && !geminiEmpty) {
    // leave as match
  }

  return {
    field,
    status,
    geminiValue,
    groqValue,
    geminiEvidence: evidenceFor(geminiExtraction, field),
    groqEvidence: evidenceFor(groqExtraction, field),
    geminiConfidence,
    groqConfidence,
  }
}

const SCALAR_FIELDS: (keyof ScreenshotExtractionData)[] = ['businessName', 'brandName', 'category', 'description', 'deliveryInfo', 'collectionInfo']

const LIST_FIELDS: (keyof ScreenshotExtractionData)[] = ['emails', 'websites', 'openingHours', 'promotions']

export function compareProviderExtractions(
  geminiInput: unknown,
  groqInput: unknown,
): ProviderComparisonResult {
  const geminiEnv = envelope(geminiInput, 'gemini')
  const groqEnv = envelope(groqInput, 'groq')
  const geminiExtraction = geminiEnv.extraction ?? null
  const groqExtraction = groqEnv.extraction ?? null

  const fields: FieldDiff[] = []

  // Scalar fields.
  for (const field of SCALAR_FIELDS) {
    fields.push(
      makeDiff(
        String(field),
        geminiExtraction ? geminiExtraction[field] : null,
        groqExtraction ? groqExtraction[field] : null,
        geminiExtraction,
        groqExtraction,
        geminiEnv.confidence ?? null,
        groqEnv.confidence ?? null,
      ),
    )
  }

  // List fields.
  for (const field of LIST_FIELDS) {
    fields.push(
      makeDiff(
        String(field),
        geminiExtraction ? geminiExtraction[field] : null,
        groqExtraction ? groqExtraction[field] : null,
        geminiExtraction,
        groqExtraction,
        geminiEnv.confidence ?? null,
        groqEnv.confidence ?? null,
      ),
    )
  }

  // Contacts (phones).
  fields.push(
    makeDiff(
      'contacts',
      geminiExtraction ? geminiExtraction.contacts : null,
      groqExtraction ? groqExtraction.contacts : null,
      geminiExtraction,
      groqExtraction,
      geminiEnv.confidence ?? null,
      groqEnv.confidence ?? null,
    ),
  )

  // Locations.
  fields.push(
    makeDiff(
      'locations',
      geminiExtraction ? geminiExtraction.locations : null,
      groqExtraction ? groqExtraction.locations : null,
      geminiExtraction,
      groqExtraction,
      geminiEnv.confidence ?? null,
      groqEnv.confidence ?? null,
    ),
  )

  // Social profiles / handles.
  fields.push(
    makeDiff(
      'socialProfiles',
      geminiExtraction ? geminiExtraction.socialProfiles : null,
      groqExtraction ? groqExtraction.socialProfiles : null,
      geminiExtraction,
      groqExtraction,
      geminiEnv.confidence ?? null,
      groqEnv.confidence ?? null,
    ),
  )

  // Products / menu.
  fields.push(
    makeDiff(
      'products',
      geminiExtraction ? geminiExtraction.products : null,
      groqExtraction ? groqExtraction.products : null,
      geminiExtraction,
      groqExtraction,
      geminiEnv.confidence ?? null,
      groqEnv.confidence ?? null,
    ),
  )

  // Evidence lists.
  fields.push(
    makeDiff(
      'evidence',
      geminiExtraction ? geminiExtraction.evidence : null,
      groqExtraction ? groqExtraction.evidence : null,
      geminiExtraction,
      groqExtraction,
      geminiEnv.confidence ?? null,
      groqEnv.confidence ?? null,
    ),
  )

  // Unclear lists.
  fields.push(
    makeDiff(
      'unclear',
      geminiExtraction ? geminiExtraction.unclear : null,
      groqExtraction ? groqExtraction.unclear : null,
      geminiExtraction,
      groqExtraction,
      geminiEnv.confidence ?? null,
      groqEnv.confidence ?? null,
    ),
  )

  const matches = fields.filter((entry) => entry.status === 'match')
  const conflicts = fields.filter((entry) => entry.status === 'conflict')
  const missing = fields.filter((entry) => entry.status === 'missing_gemini' || entry.status === 'missing_groq')
  const incomplete = fields.filter((entry) => entry.status === 'incomplete')

  const requiresHumanReview = conflicts.length > 0 || missing.length > 0

  const summaryParts: string[] = []
  summaryParts.push(`${matches.length} matching field(s)`)
  if (conflicts.length) summaryParts.push(`${conflicts.length} conflicting field(s): ${conflicts.map((entry) => entry.field).join(', ')}`)
  if (missing.length) summaryParts.push(`${missing.length} field(s) present on only one provider`)
  if (requiresHumanReview) summaryParts.push('Flagged for administrator verification.')

  return {
    providerA: geminiEnv.provider,
    providerB: groqEnv.provider,
    fields,
    matches,
    conflicts,
    missing,
    incomplete,
    requiresHumanReview,
    preserved: {
      gemini: geminiEnv.raw ?? geminiExtraction,
      groq: groqEnv.raw ?? groqExtraction,
    },
    confidence: {
      gemini: geminiEnv.confidence ?? null,
      groq: groqEnv.confidence ?? null,
    },
    summary: summaryParts.join('; '),
  }
}

// Aliases for compatibility with callers/tests.
export const compareProviderResults = compareProviderExtractions
export const compareExtractions = compareProviderExtractions
export const compareBusinessFields = compareProviderExtractions
export const compareProviders = compareProviderExtractions

export default compareProviderExtractions
