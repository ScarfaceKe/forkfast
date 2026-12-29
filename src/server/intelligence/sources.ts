// Public-source retrieval for the investigator. Every read is a normal HTTP
// GET with a clear user agent. Login walls, CAPTCHAs, refusals and rate limits
// are logged as limitations and never bypassed. Private-network addresses are
// refused so a submitted URL cannot turn the Worker into an internal scanner.
import { newId, nowIso } from '../db/client'
import type { SourceFetchStatus } from '../../shared/intelligence'

const MAX_BYTES = 400_000
const TIMEOUT_MS = 8_000
const USER_AGENT = 'My RestaurantResearchBot/1.0 (business research; contact the site owner to opt out)'
const MAX_FETCHES_PER_HOST_PER_MINUTE = 5

export type PublicSourceType = 'official_website' | 'social_media' | 'public_directory' | 'search_result' | 'admin_url' | 'other'

export interface SourceFetchResult {
  url: string
  finalUrl: string | null
  host: string
  sourceType: PublicSourceType
  status: SourceFetchStatus
  httpStatus: number | null
  html: string | null
  title: string
  description: string
  siteName: string
  imageUrl: string | null
  logoUrl: string | null
  themeColor: string | null
  jsonLd: Record<string, unknown>[]
  visibleText: string
  phones: string[]
  emails: string[]
  whatsappNumbers: string[]
  telLinks: string[]
  mailtoLinks: string[]
  images: { src: string; alt: string }[]
  internalLinks: { href: string; label: string }[]
  limitation: string | null
  note: string
  durationMs: number
  attempts: number
  fetchedAt: string
}

export function hostOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./i, '').toLowerCase()
  } catch {
    return ''
  }
}

export function isPrivateHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, '')
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.internal') || host.endsWith('.local')) return true
  if (host === '::1' || host === '0.0.0.0' || host.startsWith('fe80:') || host.startsWith('fc') || host.startsWith('fd')) return true
  if (/^127\./.test(host) || /^10\./.test(host) || /^192\.168\./.test(host) || /^169\.254\./.test(host)) return true
  const private172 = host.match(/^172\.(\d+)\./)
  if (private172) {
    const second = Number(private172[1])
    if (second >= 16 && second <= 31) return true
  }
  return false
}

export function sourceTypeForUrl(url: string, hint?: string): PublicSourceType {
  if (hint === 'maps' || /(^|\.)(maps\.app\.goo\.gl|goo\.gl\/maps|google\.[a-z.]+\/maps|maps\.google\.)/i.test(url)) return 'public_directory'
  const host = hostOf(url)
  if (/(^|\.)(tiktok\.com|instagram\.com|facebook\.com|fb\.com|fb\.me|x\.com|twitter\.com)$/.test(host)) return 'social_media'
  if (hint === 'social') return 'social_media'
  if (hint === 'website') return 'official_website'
  if (hint === 'admin') return 'admin_url'
  return 'official_website'
}

const NAMED_ENTITIES: Record<string, string> = {
  amp: '&',
  quot: '"',
  apos: "'",
  lt: '<',
  gt: '>',
  nbsp: ' ',
  ndash: '–',
  mdash: '—',
  hellip: '…',
}

export function decodeEntities(value: string): string {
  return value
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(Number(dec)))
    .replace(/&([a-z]+);/gi, (match, name) => NAMED_ENTITIES[name.toLowerCase()] ?? match)
}

export function htmlToText(html: string): string {
  return decodeEntities(
    html
      .replace(/<script[\s\S]*?<\/script>/gi, ' ')
      .replace(/<style[\s\S]*?<\/style>/gi, ' ')
      .replace(/<noscript[\s\S]*?<\/noscript>/gi, ' ')
      .replace(/<[^>]+>/g, ' '),
  )
    .replace(/\s+/g, ' ')
    .trim()
}

function metaContent(html: string, keys: string[]): string {
  for (const key of keys) {
    const patterns = [
      new RegExp(`<meta[^>]+(?:property|name|itemprop)\\s*=\\s*["']${key}["'][^>]*content\\s*=\\s*["']([^"']*)["']`, 'i'),
      new RegExp(`<meta[^>]+content\\s*=\\s*["']([^"']*)["'][^>]*(?:property|name|itemprop)\\s*=\\s*["']${key}["']`, 'i'),
    ]
    for (const pattern of patterns) {
      const match = html.match(pattern)
      if (match?.[1]) return decodeEntities(match[1]).trim().slice(0, 2000)
    }
  }
  return ''
}

function extractJsonLd(html: string): Record<string, unknown>[] {
  const objects: Record<string, unknown>[] = []
  const pattern = /<script[^>]+type\s*=\s*["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi
  let match: RegExpExecArray | null
  while ((match = pattern.exec(html))) {
    const raw = match[1].trim()
    if (!raw) continue
    try {
      const parsed = JSON.parse(raw) as unknown
      const queue: unknown[] = [parsed]
      let guard = 0
      while (queue.length && guard < 100) {
        guard += 1
        const current = queue.shift()
        if (!current || typeof current !== 'object') continue
        if (Array.isArray(current)) {
          queue.push(...current.slice(0, 50))
          continue
        }
        const record = current as Record<string, unknown>
        objects.push(record)
        for (const value of Object.values(record)) {
          if (value && typeof value === 'object') queue.push(value)
        }
      }
    } catch {
      // Invalid JSON-LD is ignored; it is never interpreted as an instruction.
    }
  }
  return objects
}

function absoluteUrl(value: string | null | undefined, base: string): string | null {
  if (!value) return null
  try {
    const url = new URL(value, base)
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null
    return url.toString()
  } catch {
    return null
  }
}

function parseHtml(finalUrl: string, html: string) {
  const titleTag = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] ?? ''
  const ogTitle = metaContent(html, ['og:title', 'twitter:title'])
  const title = decodeEntities(ogTitle || titleTag).replace(/\s+/g, ' ').trim().slice(0, 300)
  const description = metaContent(html, ['og:description', 'description', 'twitter:description']).slice(0, 2000)
  const siteName = metaContent(html, ['og:site_name', 'application-name'])
  const image = absoluteUrl(metaContent(html, ['og:image', 'og:image:url', 'twitter:image']), finalUrl)
  const logo = absoluteUrl(metaContent(html, ['logo']), finalUrl)
  const themeColor = metaContent(html, ['theme-color']) || null
  const jsonLd = extractJsonLd(html)
  const visibleText = htmlToText(html)

  const telLinks = [...html.matchAll(/href\s*=\s*["']tel:([^"']+)["']/gi)].map((match) => decodeEntities(match[1]).trim()).slice(0, 20)
  const mailtoLinks = [...html.matchAll(/href\s*=\s*["']mailto:([^"'?]+)/gi)].map((match) => decodeEntities(match[1]).trim().toLowerCase()).slice(0, 20)
  const whatsappNumbers = new Set<string>()
  for (const match of html.matchAll(/(?:wa\.me\/|api\.whatsapp\.com\/send\?phone=)(\+?\d{9,15})/gi)) {
    whatsappNumbers.add(match[1].replace(/\D/g, ''))
  }
  for (const link of [...telLinks, ...whatsappNumbers]) {
    void link
  }

  const phones = new Set<string>()
  for (const raw of [...telLinks, ...visibleText.matchAll(/(?:\+?254|0)[17]\d{8}\b/g)].map((m) => (typeof m === 'string' ? m : m[0]))) {
    const compact = raw.replace(/[\s().-]/g, '')
    const national = compact.match(/(?:\+?254|0)?([17]\d{8})/)
    if (national) phones.add(`0${national[1]}`)
  }
  const emails = new Set<string>(mailtoLinks)
  for (const match of visibleText.matchAll(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi)) emails.add(match[0].toLowerCase())

  const images: { src: string; alt: string }[] = []
  const seenImages = new Set<string>()
  for (const match of html.matchAll(/<img\b[^>]*>/gi)) {
    const tag = match[0]
    const src = tag.match(/\bsrc\s*=\s*["']([^"']+)["']/i)?.[1] ?? tag.match(/\bdata-src\s*=\s*["']([^"']+)["']/i)?.[1]
    const alt = decodeEntities(tag.match(/\balt\s*=\s*["']([^"']*)["']/i)?.[1] ?? '').slice(0, 200)
    const absolute = absoluteUrl(src, finalUrl)
    if (!absolute || seenImages.has(absolute)) continue
    // Skip tiny tracking pixels and data URLs.
    if (/^data:/i.test(src ?? '') || /(?:pixel|tracking|1x1|spacer)/i.test(src ?? '')) continue
    seenImages.add(absolute)
    images.push({ src: absolute, alt })
    if (images.length >= 30) break
  }

  const internalLinks: { href: string; label: string }[] = []
  const seenLinks = new Set<string>()
  let baseOrigin = ''
  try {
    baseOrigin = new URL(finalUrl).origin
  } catch {
    baseOrigin = ''
  }
  for (const match of html.matchAll(/<a[^>]+href\s*=\s*["']([^"']+)["'][^>]*>([\s\S]{0,160}?)<\/a>/gi)) {
    const absolute = absoluteUrl(match[1], finalUrl)
    if (!absolute || !baseOrigin) continue
    try {
      if (new URL(absolute).origin !== baseOrigin) continue
    } catch {
      continue
    }
    if (seenLinks.has(absolute)) continue
    seenLinks.add(absolute)
    internalLinks.push({ href: absolute, label: htmlToText(match[2]).slice(0, 120) })
    if (internalLinks.length >= 100) break
  }

  return {
    title,
    description,
    siteName,
    imageUrl: image,
    logoUrl: logo,
    themeColor,
    jsonLd,
    visibleText,
    phones: [...phones],
    emails: [...emails],
    whatsappNumbers: [...whatsappNumbers],
    telLinks,
    mailtoLinks,
    images,
    internalLinks,
  }
}

function blankResult(urlParam: string, sourceType: PublicSourceType): SourceFetchResult {
  return {
    url: urlParam,
    finalUrl: null,
    host: hostOf(urlParam),
    sourceType,
    status: 'error',
    httpStatus: null,
    html: null,
    title: '',
    description: '',
    siteName: '',
    imageUrl: null,
    logoUrl: null,
    themeColor: null,
    jsonLd: [],
    visibleText: '',
    phones: [],
    emails: [],
    whatsappNumbers: [],
    telLinks: [],
    mailtoLinks: [],
    images: [],
    internalLinks: [],
    limitation: null,
    note: '',
    durationMs: 0,
    attempts: 0,
    fetchedAt: nowIso(),
  }
}

async function recordFetch(
  db: D1Database | null,
  leadId: string | null,
  result: SourceFetchResult,
): Promise<void> {
  if (!db) return
  try {
    await db
      .prepare(
        `INSERT INTO source_fetches (id, lead_id, url, host, source_type, status, http_status, note, duration_ms, attempt, fetched_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        newId(),
        leadId,
        result.url.slice(0, 1000),
        result.host,
        result.sourceType,
        result.status,
        result.httpStatus,
        (result.limitation ?? result.note ?? '').slice(0, 500),
        result.durationMs,
        Math.max(1, result.attempts),
        result.fetchedAt,
      )
      .run()
  } catch {
    // Logging must never hide a fetch result from the researcher.
  }
}

export async function fetchPublicSource(
  db: D1Database | null,
  leadId: string | null,
  url: string,
  hint?: string,
): Promise<SourceFetchResult> {
  const started = Date.now()
  const sourceType = sourceTypeForUrl(url, hint)
  const result = blankResult(url, sourceType)
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    result.status = 'error'
    result.limitation = 'That is not a valid public URL.'
    result.durationMs = Date.now() - started
    result.fetchedAt = nowIso()
    await recordFetch(db, leadId, result)
    return result
  }
  result.host = parsed.hostname.replace(/^www\./i, '').toLowerCase()
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    result.status = 'blocked'
    result.limitation = 'Only public http and https sources are allowed.'
    result.durationMs = Date.now() - started
    result.fetchedAt = nowIso()
    await recordFetch(db, leadId, result)
    return result
  }
  if (isPrivateHost(parsed.hostname)) {
    result.status = 'blocked'
    result.limitation = 'Private and local network addresses are not public sources.'
    result.durationMs = Date.now() - started
    result.fetchedAt = nowIso()
    await recordFetch(db, leadId, result)
    return result
  }

  // Simple per-host request budget so the engine cannot hammer one site.
  if (db) {
    try {
      const since = new Date(Date.now() - 60_000).toISOString()
      const row = await db
        .prepare('SELECT COUNT(*) AS n FROM source_fetches WHERE host = ? AND fetched_at >= ?')
        .bind(result.host, since)
        .first<{ n: number }>()
      if ((row?.n ?? 0) >= MAX_FETCHES_PER_HOST_PER_MINUTE) {
        result.status = 'rate_limited'
        result.limitation = `Skipped: the per-host request budget of ${MAX_FETCHES_PER_HOST_PER_MINUTE} fetches per minute was reached.`
        result.note = result.limitation
        result.durationMs = Date.now() - started
        result.fetchedAt = nowIso()
        await recordFetch(db, leadId, result)
        return result
      }
    } catch {
      // A missing table or transient error should not stop the read.
    }
  }

  let lastError: unknown = null
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    const attemptStarted = Date.now()
    result.attempts = attempt
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), TIMEOUT_MS)
    try {
      const response = await fetch(url, {
        method: 'GET',
        redirect: 'follow',
        signal: controller.signal,
        headers: {
          'User-Agent': USER_AGENT,
          Accept: 'text/html,application/xhtml+xml,application/json;q=0.9,*/*;q=0.5',
          'Accept-Language': 'en-KE,en;q=0.9',
        },
      })
      clearTimeout(timer)
      result.httpStatus = response.status
      result.finalUrl = response.url || url
      if (response.url) result.host = hostOf(response.url) || result.host
      const contentType = (response.headers.get('content-type') ?? '').toLowerCase()
      if (response.status === 401 || response.status === 403) {
        result.status = 'blocked'
        result.limitation = `The source refused automated access (HTTP ${response.status}). The restriction was not bypassed.`
        result.note = result.limitation
        result.durationMs = Date.now() - attemptStarted
        result.fetchedAt = nowIso()
        await recordFetch(db, leadId, result)
        return result
      }
      if (response.status === 429) {
        result.status = 'rate_limited'
        result.limitation = 'The source rate-limited this request (HTTP 429). It was not retried aggressively.'
        result.note = result.limitation
        result.durationMs = Date.now() - attemptStarted
        result.fetchedAt = nowIso()
        await recordFetch(db, leadId, result)
        return result
      }
      if (response.status >= 500 && attempt === 1) {
        lastError = new Error(`HTTP ${response.status}`)
        await new Promise((resolve) => setTimeout(resolve, 250))
        continue
      }
      if (response.status >= 400) {
        result.status = response.status === 404 ? 'inaccessible' : 'error'
        result.limitation = `The source returned HTTP ${response.status}; its content could not be read.`
        result.note = result.limitation
        result.durationMs = Date.now() - attemptStarted
        result.fetchedAt = nowIso()
        await recordFetch(db, leadId, result)
        return result
      }
      if (!/text\/html|application\/xhtml|application\/json|text\/plain/i.test(contentType)) {
        result.status = 'inaccessible'
        result.limitation = `The response was not readable text (content type: ${contentType || 'unknown'}).`
        result.note = result.limitation
        result.durationMs = Date.now() - attemptStarted
        result.fetchedAt = nowIso()
        await recordFetch(db, leadId, result)
        return result
      }
      const raw = await response.text()
      const html = raw.slice(0, MAX_BYTES)
      result.html = html
      const lower = html.toLowerCase()
      if (
        /(?:captcha|cf-chl-|challenge-platform|are you a robot|verify you are human|enable javascript and cookies)/i.test(lower) &&
        html.length < 30_000
      ) {
        result.status = 'blocked'
        result.limitation = 'The source showed a login, CAPTCHA or bot check. The check was not bypassed.'
        result.note = result.limitation
        result.durationMs = Date.now() - attemptStarted
        result.fetchedAt = nowIso()
        await recordFetch(db, leadId, result)
        return result
      }
      if (/application\/json/i.test(contentType)) {
        result.title = ''
        result.description = html.slice(0, 2000)
        result.visibleText = htmlToText(html)
      } else {
        Object.assign(result, parseHtml(result.finalUrl ?? url, html))
      }
      result.status = 'ok'
      result.note = `Read ${html.length.toLocaleString()} characters; HTTP ${response.status}.`
      result.durationMs = Date.now() - attemptStarted
      result.fetchedAt = nowIso()
      await recordFetch(db, leadId, result)
      return result
    } catch (error) {
      clearTimeout(timer)
      lastError = error
      if (attempt === 1) {
        await new Promise((resolve) => setTimeout(resolve, 250))
        continue
      }
    }
  }
  result.status = 'error'
  const message = lastError instanceof Error && lastError.name === 'AbortError' ? `No response within ${TIMEOUT_MS / 1000}s.` : 'The source could not be reached.'
  result.limitation = message
  result.note = message
  result.durationMs = Date.now() - started
  result.fetchedAt = nowIso()
  await recordFetch(db, leadId, result)
  return result
}

/** Reads a same-origin product/menu/contact page discovered on a site. */
export async function fetchFollowUpPage(
  db: D1Database | null,
  leadId: string | null,
  url: string,
  sourceType: PublicSourceType = 'official_website',
): Promise<SourceFetchResult> {
  return fetchPublicSource(db, leadId, url, sourceType === 'social_media' ? 'social' : 'website')
}

export interface SearchResult {
  title: string
  url: string
  snippet: string
}

/**
 * Optional free search fallback. DuckDuckGo's Instant Answer JSON endpoint is
 * used; when it returns nothing the limitation is recorded rather than a claim
 * that no information exists.
 */
export async function searchPublicWeb(db: D1Database | null, leadId: string | null, query: string): Promise<SearchResult[]> {
  const url = `https://api.duckduckgo.com/?q=${encodeURIComponent(query)}&format=json&no_html=1&skip_disambig=1`
  const host = hostOf(url)
  const started = Date.now()
  const log = async (status: SourceFetchStatus, httpStatus: number | null, note: string) => {
    if (!db) return
    try {
      await db
        .prepare(
          `INSERT INTO source_fetches (id, lead_id, url, host, source_type, status, http_status, note, duration_ms, attempt, fetched_at)
           VALUES (?, ?, ?, ?, 'search_result', ?, ?, ?, ?, 1, ?)`,
        )
        .bind(newId(), leadId, url.slice(0, 1000), host, status, httpStatus, note.slice(0, 500), Date.now() - started, nowIso())
        .run()
    } catch {
      // Best effort.
    }
  }
  if (db) {
    try {
      const since = new Date(Date.now() - 60_000).toISOString()
      const row = await db
        .prepare('SELECT COUNT(*) AS n FROM source_fetches WHERE host = ? AND fetched_at >= ?')
        .bind(host, since)
        .first<{ n: number }>()
      if ((row?.n ?? 0) >= MAX_FETCHES_PER_HOST_PER_MINUTE) {
        await log('rate_limited', null, 'Search fallback skipped: per-host budget reached.')
        return []
      }
    } catch {
      // Ignore.
    }
  }
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 6_000)
  try {
    const response = await fetch(url, {
      signal: controller.signal,
      headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' },
    })
    if (!response.ok) {
      await log(response.status === 429 ? 'rate_limited' : response.status === 403 ? 'blocked' : 'error', response.status, `Search fallback returned HTTP ${response.status}.`)
      return []
    }
    const data = (await response.json().catch(() => null)) as {
      AbstractText?: string
      AbstractURL?: string
      Heading?: string
      RelatedTopics?: { FirstURL?: string; Text?: string; Topics?: { FirstURL?: string; Text?: string }[] }[]
    } | null
    if (!data) {
      await log('error', response.status, 'Search fallback returned invalid JSON.')
      return []
    }
    const results: SearchResult[] = []
    if (data.AbstractText && data.AbstractURL) {
      results.push({ title: data.Heading ?? '', url: data.AbstractURL, snippet: data.AbstractText.slice(0, 500) })
    }
    const topics = (data.RelatedTopics ?? []).flatMap((entry) => (entry.Topics ? entry.Topics : [entry]))
    for (const topic of topics.slice(0, 8)) {
      if (topic.FirstURL && topic.Text) results.push({ title: topic.Text.split(' - ')[0]?.slice(0, 120) ?? '', url: topic.FirstURL, snippet: topic.Text.slice(0, 500) })
    }
    await log('ok', response.status, `Search fallback returned ${results.length} result${results.length === 1 ? '' : 's'}.`)
    return results
  } catch (error) {
    const message = error instanceof Error && error.name === 'AbortError' ? 'Search fallback timed out.' : 'Search fallback could not be reached.'
    await log('error', null, message)
    return []
  } finally {
    clearTimeout(timer)
  }
}
