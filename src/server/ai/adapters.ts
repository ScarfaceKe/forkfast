// Provider adapters for Gemini and Groq. Only called by the central router.
// Every request uses the existing GOOGLE_GEMINI_KEY / GROQ_API_KEY bindings.
// Keys are sent in headers only and are never logged or returned.
import type { Env } from '../env'
import type { AiProviderName } from '../../shared/ai'
import {
  ProviderCallError,
  classifyHttpError,
  safeProviderMessage,
  type ProviderErrorKind,
} from './policy'

export interface AiImageInput {
  mimeType: string
  base64: string
}

export interface ProviderGenerateRequest {
  model: string
  system: string
  prompt: string
  images?: AiImageInput[]
  /** JSON schema is used for prompt instructions; response is JSON-only. */
  jsonSchema?: Record<string, unknown>
  schemaName?: string
  maxOutputTokens?: number
  temperature?: number
  timeoutMs?: number
}

export interface ProviderGenerateResult {
  text: string
  inputTokens: number
  outputTokens: number
  totalTokens: number
  httpStatus: number
  providerRequestId: string | null
  model: string
  headers: Headers
}

export interface ProviderModelsResult {
  models: string[]
  httpStatus: number
}

const GEMINI_BASE = 'https://generativelanguage.googleapis.com/v1beta'
const GROQ_BASE = 'https://api.groq.com/openai/v1'

function keyFor(env: Env, provider: AiProviderName): string {
  return provider === 'gemini' ? (env.GOOGLE_GEMINI_KEY ?? '').trim() : (env.GROQ_API_KEY ?? '').trim()
}

async function fetchWithTimeout(url: string, init: RequestInit, timeoutMs = 45_000): Promise<Response> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    return await fetch(url, { ...init, signal: controller.signal })
  } catch (error) {
    const name = error instanceof Error ? error.name : ''
    const aborted = name === 'AbortError' || (error instanceof Error && /abort|timed? ?out/i.test(error.message))
    const message = aborted ? 'The provider request timed out.' : 'The network request failed before the provider answered.'
    throw new ProviderCallError('network_error', message, { retryAfterSeconds: 30, safeDetail: message })
  } finally {
    clearTimeout(timer)
  }
}

export async function listProviderModels(env: Env, provider: AiProviderName): Promise<ProviderModelsResult> {
  const key = keyFor(env, provider)
  if (!key) throw new ProviderCallError('invalid_credentials', `${provider === 'gemini' ? 'GOOGLE_GEMINI_KEY' : 'GROQ_API_KEY'} is not configured.`)
  const url =
    provider === 'gemini'
      ? `${GEMINI_BASE}/models?pageSize=200`
      : `${GROQ_BASE}/models`
  const headers: Record<string, string> = provider === 'gemini'
    ? { 'x-goog-api-key': key }
    : { Authorization: `Bearer ${key}` }
  const response = await fetchWithTimeout(url, { method: 'GET', headers }, 20_000)
  if (!response.ok) {
    const body = await response.text().catch(() => '')
    throw classifyHttpError(provider, response.status, body, response.headers)
  }
  const payload = (await response.json().catch(() => null)) as
    | { models?: { name?: string; supportedGenerationMethods?: string[] }[]; data?: { id?: string }[] }
    | null
  if (provider === 'gemini') {
    const models = (payload?.models ?? [])
      .filter((entry) => !entry.supportedGenerationMethods || entry.supportedGenerationMethods.includes('generateContent'))
      .map((entry) => (entry.name ?? '').replace(/^models\//, ''))
      .filter(Boolean)
    if (!models.length) {
      throw new ProviderCallError('unsupported_model', 'Gemini returned no usable generateContent models for this key.', { httpStatus: response.status })
    }
    return { models, httpStatus: response.status }
  }
  const models = (payload?.data ?? []).map((entry) => entry.id ?? '').filter(Boolean)
  if (!models.length) {
    throw new ProviderCallError('unsupported_model', 'Groq returned no available models for this key.', { httpStatus: response.status })
  }
  return { models, httpStatus: response.status }
}

/** Removes JSON-schema keywords Gemini's responseSchema subset rejects. */
function sanitiseGeminiSchema(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sanitiseGeminiSchema)
  if (!value || typeof value !== 'object') return value
  const out: Record<string, unknown> = {}
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    if (['additionalProperties', 'strict', '$schema', 'maxItems', 'minItems', 'maxLength', 'minLength'].includes(key)) continue
    if (key === 'type' && entry === 'integer') {
      out.type = 'number'
      continue
    }
    out[key] = sanitiseGeminiSchema(entry)
  }
  return out
}

function stripCodeFence(text: string): string {
  const trimmed = text.trim()
  const fenced = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(trimmed)
  return fenced ? fenced[1].trim() : trimmed
}

export function parseJsonText(text: string): unknown {
  const cleaned = stripCodeFence(text)
  try {
    return JSON.parse(cleaned)
  } catch {
    // Some models add a short prefix before the JSON object.
    const start = cleaned.indexOf('{')
    const end = cleaned.lastIndexOf('}')
    if (start >= 0 && end > start) {
      try {
        return JSON.parse(cleaned.slice(start, end + 1))
      } catch {
        // Fall through to the error below.
      }
    }
    throw new ProviderCallError('invalid_response', 'The AI provider returned output that was not valid JSON.', { retryAfterSeconds: 10 })
  }
}

async function generateWithGemini(key: string, req: ProviderGenerateRequest): Promise<ProviderGenerateResult> {
  const started = Date.now()
  void started
  const parts: Record<string, unknown>[] = [{ text: req.prompt }]
  for (const image of req.images ?? []) {
    parts.push({ inlineData: { mimeType: image.mimeType, data: image.base64 } })
  }
  const wantsJson = Boolean(req.jsonSchema)
  const generationConfig: Record<string, unknown> = {
    temperature: req.temperature ?? 0,
    maxOutputTokens: Math.max(128, Math.min(req.maxOutputTokens ?? (wantsJson ? 4096 : 1024), 8192)),
  }
  if (wantsJson) {
    generationConfig.responseMimeType = 'application/json'
    if (req.jsonSchema) generationConfig.responseSchema = sanitiseGeminiSchema(req.jsonSchema)
  }
  const response = await fetchWithTimeout(
    `${GEMINI_BASE}/models/${encodeURIComponent(req.model)}:generateContent`,
    {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-goog-api-key': key },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: req.system }] },
        contents: [{ role: 'user', parts }],
        generationConfig,
      }),
    },
    req.timeoutMs ?? 60_000,
  )
  if (!response.ok) {
    const body = await response.text().catch(() => '')
    throw classifyHttpError('gemini', response.status, body, response.headers)
  }
  const payload = (await response.json().catch(() => null)) as {
    candidates?: { content?: { parts?: { text?: string; thought?: boolean }[] }; finishReason?: string }[]
    usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number; totalTokenCount?: number; thoughtsTokenCount?: number }
    responseId?: string
    modelVersion?: string
  } | null
  const candidate = payload?.candidates?.[0]
  const text = (candidate?.content?.parts ?? [])
    .filter((part) => !part.thought && typeof part.text === 'string')
    .map((part) => part.text ?? '')
    .join('')
    .trim()
  if (!text) {
    const reason = candidate?.finishReason ?? 'no output'
    throw new ProviderCallError('invalid_response', `Gemini returned no text (${reason}).`, { httpStatus: response.status, retryAfterSeconds: 10 })
  }
  const inputTokens = payload?.usageMetadata?.promptTokenCount ?? 0
  const outputTokens = payload?.usageMetadata?.candidatesTokenCount ?? 0
  const thoughts = payload?.usageMetadata?.thoughtsTokenCount ?? 0
  const totalTokens = payload?.usageMetadata?.totalTokenCount ?? inputTokens + outputTokens + thoughts
  return {
    text,
    inputTokens,
    outputTokens,
    totalTokens,
    httpStatus: response.status,
    providerRequestId: payload?.responseId ?? null,
    model: payload?.modelVersion ?? req.model,
    headers: response.headers,
  }
}

function groqContentText(message: { content?: unknown; reasoning?: unknown } | undefined): string {
  const content = message?.content
  if (typeof content === 'string') return content.trim()
  if (Array.isArray(content)) {
    return content
      .map((part) => (part && typeof part === 'object' && typeof (part as { text?: unknown }).text === 'string' ? (part as { text: string }).text : ''))
      .join('')
      .trim()
  }
  // Do not treat reasoning text as the answer; it is not structured output.
  return ''
}

async function generateWithGroq(key: string, req: ProviderGenerateRequest): Promise<ProviderGenerateResult> {
  const wantsJson = Boolean(req.jsonSchema)
  const content: unknown = req.images?.length
    ? [
        { type: 'text', text: req.prompt },
        ...req.images.map((image) => ({
          type: 'image_url',
          image_url: { url: `data:${image.mimeType};base64,${image.base64}` },
        })),
      ]
    : req.prompt
  const body: Record<string, unknown> = {
    model: req.model,
    messages: [
      { role: 'system', content: req.system },
      { role: 'user', content },
    ],
    temperature: req.temperature ?? 0,
    max_tokens: Math.max(128, Math.min(req.maxOutputTokens ?? (wantsJson ? 4096 : 1024), 8192)),
  }
  if (wantsJson) body.response_format = { type: 'json_object' }
  // Reasoning models need a modest effort budget and enough max_tokens for the answer.
  if (/^openai\/gpt-oss/.test(req.model)) body.reasoning_effort = 'low'
  const response = await fetchWithTimeout(
    `${GROQ_BASE}/chat/completions`,
    {
      method: 'POST',
      headers: { 'content-type': 'application/json', Authorization: `Bearer ${key}` },
      body: JSON.stringify(body),
    },
    req.timeoutMs ?? 60_000,
  )
  if (!response.ok) {
    const text = await response.text().catch(() => '')
    throw classifyHttpError('groq', response.status, text, response.headers)
  }
  const payload = (await response.json().catch(() => null)) as {
    choices?: { message?: { content?: unknown; reasoning?: unknown }; finish_reason?: string }[]
    usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number }
    id?: string
    model?: string
    error?: unknown
  } | null
  if (payload?.error) {
    throw new ProviderCallError('invalid_response', 'Groq returned an error payload instead of a completion.', { httpStatus: response.status })
  }
  const text = groqContentText(payload?.choices?.[0]?.message).replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '').trim()
  if (!text) {
    const reason = payload?.choices?.[0]?.finish_reason ?? 'no output'
    throw new ProviderCallError('invalid_response', `Groq returned no answer text (${reason}).`, { httpStatus: response.status, retryAfterSeconds: 10 })
  }
  return {
    text,
    inputTokens: payload?.usage?.prompt_tokens ?? 0,
    outputTokens: payload?.usage?.completion_tokens ?? 0,
    totalTokens: payload?.usage?.total_tokens ?? 0,
    httpStatus: response.status,
    providerRequestId: payload?.id ?? null,
    model: payload?.model ?? req.model,
    headers: response.headers,
  }
}

export async function generateWithProvider(
  env: Env,
  provider: AiProviderName,
  req: ProviderGenerateRequest,
): Promise<ProviderGenerateResult> {
  const key = keyFor(env, provider)
  if (!key) {
    throw new ProviderCallError('invalid_credentials', `${provider === 'gemini' ? 'GOOGLE_GEMINI_KEY' : 'GROQ_API_KEY'} is not configured.`)
  }
  if (provider === 'gemini') return generateWithGemini(key, req)
  return generateWithGroq(key, req)
}

export function providerErrorMessage(error: unknown): { kind: ProviderErrorKind; message: string; httpStatus: number | null; retryAfterSeconds: number | null; safeDetail: string } {
  if (error instanceof ProviderCallError) {
    return {
      kind: error.kind,
      message: error.message,
      httpStatus: error.httpStatus,
      retryAfterSeconds: error.retryAfterSeconds,
      safeDetail: error.safeDetail,
    }
  }
  if (error instanceof Error) {
    return { kind: 'network_error', message: 'The provider call failed before a response was received.', httpStatus: null, retryAfterSeconds: 30, safeDetail: error.message.slice(0, 200) }
  }
  return { kind: 'network_error', message: 'The provider call failed before a response was received.', httpStatus: null, retryAfterSeconds: 30, safeDetail: '' }
}

export { safeProviderMessage, stripCodeFence }

export function geminiKey(env: Env): string {
  return keyFor(env, 'gemini')
}
