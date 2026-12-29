// Thin client for the admin API. Sessions are cookies handled by the browser;
// nothing is stored in localStorage and no token is ever read by JavaScript.

import { playError, playSaveComplete, playWarning, sound } from '../../lib/sound'

export type ApiResult<T> = { ok: true; data: T } | ApiFailure

export interface ApiFailure {
  ok: false
  status: number
  code: string
  message: string
  details?: unknown
}

interface ErrorEnvelope {
  ok: false
  error: { code: string; message: string; details?: unknown }
}

export async function apiFetch<T>(path: string, init: RequestInit = {}): Promise<ApiResult<T>> {
  try {
    const response = await fetch(path, {
      ...init,
      credentials: 'same-origin',
      headers: { Accept: 'application/json', ...(init.headers ?? {}) },
    })
    const payload = (await response.json().catch(() => null)) as unknown
    const envelopeCandidate = payload as { ok?: boolean; data?: T } | null
    if (response.ok && envelopeCandidate?.ok === true) {
      return { ok: true, data: envelopeCandidate.data as T }
    }
    const envelope = payload as ErrorEnvelope | null
    return {
      ok: false,
      status: response.status,
      code: envelope?.error?.code ?? 'http_error',
      message: envelope?.error?.message ?? `Request failed with status ${response.status}.`,
      details: envelope?.error?.details,
    }
  } catch {
    return { ok: false, status: 0, code: 'network_error', message: 'Could not reach the server. Check your connection and try again.' }
  }
}

export const adminGet = <T>(path: string) => apiFetch<T>(path)

/** Play a gentle result sound after an administrator mutation. */
function withFeedback<T>(promise: Promise<ApiResult<T>>): Promise<ApiResult<T>> {
  return promise.then((result) => {
    try {
      sound.setContext('admin')
      if (result.ok) playSaveComplete()
      else if (result.status === 0 || result.status >= 500) playError()
      else playWarning()
    } catch {
      // Sound must never affect the API result.
    }
    return result
  })
}

export const adminPost = <T>(path: string, body?: unknown) =>
  withFeedback(
    apiFetch<T>(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body ?? {}),
    }),
  )

export const adminPut = <T>(path: string, body?: unknown) =>
  withFeedback(
    apiFetch<T>(path, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body ?? {}),
    }),
  )

export const adminPatch = <T>(path: string, body?: unknown) =>
  withFeedback(
    apiFetch<T>(path, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body ?? {}),
    }),
  )

export const adminDelete = <T>(path: string) => withFeedback(apiFetch<T>(path, { method: 'DELETE' }))

/** Multipart upload; the browser sets the boundary header itself. */
export const adminUpload = <T>(path: string, form: FormData) => withFeedback(apiFetch<T>(path, { method: 'POST', body: form }))

export function formatDateTime(iso: string | null | undefined, timeZone: string): string {
  if (!iso) return '—'
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return '—'
  return new Intl.DateTimeFormat('en-GB', {
    timeZone,
    day: '2-digit',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(date)
}

export function relativeTime(iso: string | null | undefined): string {
  if (!iso) return '—'
  const then = new Date(iso).getTime()
  if (Number.isNaN(then)) return '—'
  const seconds = Math.round((Date.now() - then) / 1000)
  if (seconds < 60) return 'just now'
  const minutes = Math.round(seconds / 60)
  if (minutes < 60) return `${minutes} min ago`
  const hours = Math.round(minutes / 60)
  if (hours < 24) return `${hours} h ago`
  return `${Math.round(hours / 24)} d ago`
}
