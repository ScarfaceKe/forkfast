// Fetches and inspects a publicly accessible website. This is the only module
// that touches a business's site: one page at a time, same-origin links only,
// no login, no CAPTCHA workaround, no scraping of search engines or maps.
// A refusal (401/403/429) is recorded as a limitation, never bypassed.
import type { WebsiteSnapshot } from '../../shared/research'
import { isPrivateHost } from '../intelligence/sources'

const MAX_BYTES = 400_000
const TIMEOUT_MS = 8_000
const MAX_PAGES = 3
const USER_AGENT = 'My RestaurantResearchBot/1.0 (business research; contact the site owner to opt out)'

const textOf = (html: string): string =>
  html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/\s+/g, ' ')
    .trim()

async function fetchPage(url: string): Promise<{ response: Response; html: string; truncated: boolean } | { error: string }> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS)
  try {
    const response = await fetch(url, {
      redirect: 'follow',
      signal: controller.signal,
      headers: { 'User-Agent': USER_AGENT, Accept: 'text/html,application/xhtml+xml' },
    })
    const contentType = response.headers.get('content-type') ?? ''
    if (!/text\/html|application\/xhtml/i.test(contentType)) {
      return { error: `Not an HTML page (content type: ${contentType || 'unknown'}).` }
    }
    const text = await response.text()
    return { response, html: text.slice(0, MAX_BYTES), truncated: text.length > MAX_BYTES }
  } catch (error) {
    const message = error instanceof Error && error.name === 'AbortError' ? `No response within ${TIMEOUT_MS / 1000}s.` : 'The site could not be reached.'
    return { error: message }
  } finally {
    clearTimeout(timer)
  }
}

const sameOrigin = (candidate: string, base: string): boolean => {
  try {
    return new URL(candidate).origin === new URL(base).origin
  } catch {
    return false
  }
}

/** Menu / order / shop links are the pages most likely to show products. */
function productLinks(html: string, baseUrl: string, finalUrl: string): string[] {
  const links = new Set<string>()
  const pattern = /<a[^>]+href=["']([^"'#]+)["'][^>]*>([\s\S]{0,200}?)<\/a>/gi
  let match: RegExpExecArray | null
  while ((match = pattern.exec(html))) {
    const target = new URL(match[1], baseUrl).toString()
    const label = textOf(match[2]).toLowerCase()
    const path = new URL(target).pathname.toLowerCase()
    if (!sameOrigin(target, finalUrl)) continue
    if (/(menu|order|shop|catalog|products|food)/.test(`${label} ${path}`)) links.add(target)
    if (links.size >= MAX_PAGES - 1) break
  }
  return [...links]
}

export async function inspectWebsiteDetailed(requestedUrl: string): Promise<{ snapshot: WebsiteSnapshot; combinedHtml: string }> {
  const fetchedAt = new Date().toISOString()
  const empty: WebsiteSnapshot = {
    requestedUrl,
    finalUrl: null,
    reachable: false,
    httpStatus: null,
    fetchedAt,
    pages: [],
    signals: {
      https: requestedUrl.startsWith('https://'),
      mobileViewport: false,
      menuDetected: false,
      pricesVisible: false,
      cartDetected: false,
      checkoutDetected: false,
      orderOnlineDetected: false,
      contactDetected: false,
      phoneDetected: false,
      addressDetected: false,
      hoursDetected: false,
      deliveryDetected: false,
      collectionDetected: false,
      imageCount: 0,
      imageAltCount: 0,
      formCount: 0,
    },
    notes: [],
    limitations: [],
  }

  let parsedUrl: URL | null = null
  try {
    parsedUrl = new URL(requestedUrl)
    if (!/^https?:$/.test(parsedUrl.protocol)) throw new Error('bad scheme')
  } catch {
    return { snapshot: { ...empty, limitations: ['The recorded website address is not a valid HTTP or HTTPS URL.'] }, combinedHtml: '' }
  }
  if (isPrivateHost(parsedUrl.hostname)) {
    return { snapshot: { ...empty, limitations: ['Private and local network addresses are not inspected.'] }, combinedHtml: '' }
  }

  const first = await fetchPage(requestedUrl)
  if ('error' in first) {
    return { snapshot: { ...empty, limitations: [first.error] }, combinedHtml: '' }
  }

  const { response, html, truncated } = first
  const finalUrl = response.url || requestedUrl
  const pages: WebsiteSnapshot['pages'] = [{ url: finalUrl, title: '', httpStatus: response.status, textLength: textOf(html).length }]
  const combined = [html]

  if (response.status >= 400) {
    return {
      snapshot: {
        ...empty,
        finalUrl,
        httpStatus: response.status,
        pages: [{ ...pages[0], title: '' }],
        limitations: [
          response.status === 403 || response.status === 429
            ? `The website refused automated access (HTTP ${response.status}). No content was read and the restriction was not bypassed.`
            : `The website returned HTTP ${response.status}, so its content could not be assessed.`,
        ],
      },
      combinedHtml: '',
    }
  }

  for (const link of productLinks(html, finalUrl, finalUrl)) {
    const page = await fetchPage(link)
    if ('error' in page) continue
    if (page.response.status >= 400) continue
    pages.push({ url: page.response.url || link, title: '', httpStatus: page.response.status, textLength: textOf(page.html).length })
    combined.push(page.html)
  }

  const htmlAll = combined.join('\n')
  const lower = htmlAll.toLowerCase()
  const visible = textOf(htmlAll).toLowerCase()
  const titles = [...htmlAll.matchAll(/<title[^>]*>([\s\S]*?)<\/title>/gi)].map((entry) => textOf(entry[1]))
  pages[0].title = titles[0] ?? ''

  const images = [...htmlAll.matchAll(/<img\b[^>]*>/gi)]
  const imageAltCount = images.filter((tag) => /\balt\s*=\s*["'][^"']+["']/i.test(tag[0])).length
  const formCount = (htmlAll.match(/<form\b/gi) ?? []).length
  const has = (pattern: RegExp) => pattern.test(lower)

  const signals: WebsiteSnapshot['signals'] = {
    https: finalUrl.startsWith('https://'),
    mobileViewport: /<meta[^>]+name\s*=\s*["']viewport["']/i.test(htmlAll),
    menuDetected: has(/\b(menu|our food|products|catalogue|catalog)\b/),
    pricesVisible: /(?:kes|ksh|sh)\s?\d[\d,]*|(?:[$£€₹])\s?\d[\d,]*|\b\d{2,4}\s?(?:kes|ksh)\b/i.test(visible),
    cartDetected: has(/\b(add to (cart|basket|bag)|your (cart|basket)|shopping (cart|bag))\b/),
    checkoutDetected: has(/\bcheckout\b/),
    orderOnlineDetected: has(/\b(order online|order now|place (an )?order|start (an )?order)\b/),
    contactDetected: has(/\b(contact us|contact|get in touch)\b/),
    phoneDetected: /href\s*=\s*["']tel:/i.test(htmlAll) || /\b0[17]\d{8}\b/.test(visible),
    addressDetected: has(/\b(address|location|directions|find us|visit us)\b/),
    hoursDetected: has(/\b(opening hours|opening times|open (mon|daily|today)|business hours)\b/),
    deliveryDetected: has(/\b(delivery|deliver)\b/),
    collectionDetected: has(/\b(collection|pick ?up|collect)\b/),
    imageCount: images.length,
    imageAltCount,
    formCount,
  }

  const notes = [`Fetched ${pages.length} page${pages.length === 1 ? '' : 's'}; the homepage returned HTTP ${response.status}.`]
  if (signals.imageCount > 0) notes.push(`${signals.imageCount} images found (${signals.imageAltCount} with alternative text).`)
  if (truncated) notes.push('The homepage was longer than the 400 KB review limit; only the first part was read.')

  const limitations: string[] = []
  if (!signals.mobileViewport) limitations.push('No mobile viewport meta tag was found, so the mobile layout could not be confirmed.')
  limitations.push('This is a read of the public HTML, not a functional test: cart, checkout and payment flows were not exercised.')
  limitations.push('Loading speed, real-device rendering and JavaScript behaviour were not measured.')

  return {
    snapshot: { requestedUrl, finalUrl, reachable: true, httpStatus: response.status, fetchedAt, pages, signals, notes, limitations },
    combinedHtml: htmlAll,
  }
}

export async function inspectWebsite(requestedUrl: string): Promise<WebsiteSnapshot> {
  return (await inspectWebsiteDetailed(requestedUrl)).snapshot
}
