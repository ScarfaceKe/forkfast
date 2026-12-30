// Public website audit for a lead. It reads only public HTML with normal HTTP
// GET requests, respects robots.txt and records honest limitations. It never
// logs in, bypasses a CAPTCHA, exercises a checkout or claims a visual review
// that did not happen.
import type {
  WebsiteAuditDto,
  WebsiteClassification,
} from '../../shared/screenshot-intelligence'
import { newId, nowIso } from '../db/client'
import { isPrivateHost } from './sources'
import { COUNTY_BY_TOWN, findLocationMention } from './foods'

const MAX_BYTES = 400_000
const TIMEOUT_MS = 8_000
const MAX_PAGES = 8
const USER_AGENT = 'My RestaurantResearchBot/1.0 (business research; contact the site owner to opt out)'

export interface WebsiteAuditResult extends Omit<WebsiteAuditDto, 'id' | 'leadId' | 'createdAt'> {}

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

interface FetchedPage {
  url: string
  finalUrl: string
  status: number | null
  contentType: string
  html: string
  text: string
  durationMs: number
  error: string | null
  limitation: string | null
}

async function fetchPage(url: string): Promise<FetchedPage> {
  const startedAt = Date.now()
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS)
  try {
    const response = await fetch(url, {
      redirect: 'follow',
      signal: controller.signal,
      headers: { 'User-Agent': USER_AGENT, Accept: 'text/html,application/xhtml+xml' },
    })
    const contentType = (response.headers.get('content-type') ?? '').toLowerCase()
    const durationMs = Date.now() - startedAt
    const finalUrl = response.url || url
    if (!/text\/html|application\/xhtml/.test(contentType)) {
      return {
        url,
        finalUrl,
        status: response.status,
        contentType,
        html: '',
        text: '',
        durationMs,
        error: null,
        limitation: `The response was not an HTML page (content type: ${contentType || 'unknown'}).`,
      }
    }
    const raw = await response.text()
    const html = raw.slice(0, MAX_BYTES)
    return {
      url,
      finalUrl,
      status: response.status,
      contentType,
      html,
      text: textOf(html),
      durationMs,
      error: null,
      limitation: raw.length > MAX_BYTES ? 'The page was longer than the 400 KB review limit; only the first part was read.' : null,
    }
  } catch (error) {
    const message = error instanceof Error && error.name === 'AbortError' ? `No response within ${TIMEOUT_MS / 1000}s.` : 'The site could not be reached.'
    return {
      url,
      finalUrl: url,
      status: null,
      contentType: '',
      html: '',
      text: '',
      durationMs: Date.now() - startedAt,
      error: message,
      limitation: message,
    }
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

interface RobotsPolicy {
  disallow: string[]
  blockedAll: boolean
  limitation: string | null
}

async function readRobots(url: string): Promise<RobotsPolicy> {
  try {
    const origin = new URL(url).origin
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 5_000)
    try {
      const response = await fetch(`${origin}/robots.txt`, {
        redirect: 'follow',
        signal: controller.signal,
        headers: { 'User-Agent': USER_AGENT, Accept: 'text/plain' },
      })
      if (!response.ok) return { disallow: [], blockedAll: false, limitation: null }
      const text = (await response.text()).slice(0, 100_000)
      const disallow: string[] = []
      let applies = false
      let sawRules = false
      for (const rawLine of text.split(/\r?\n/)) {
        const line = rawLine.replace(/#.*$/, '').trim()
        if (!line) {
          if (applies && sawRules) break
          continue
        }
        const [rawKey, ...rest] = line.split(':')
        const key = (rawKey ?? '').trim().toLowerCase()
        const value = rest.join(':').trim()
        if (key === 'user-agent') {
          if (applies && sawRules) break
          applies = value === '*' || /forkfast/i.test(value)
          sawRules = false
        } else if (applies && key === 'disallow') {
          sawRules = true
          if (value) disallow.push(value)
        }
      }
      return {
        disallow,
        blockedAll: disallow.includes('/'),
        limitation: disallow.length ? `robots.txt rules were read for automated clients: ${disallow.slice(0, 4).join(', ')}.` : null,
      }
    } finally {
      clearTimeout(timer)
    }
  } catch {
    return { disallow: [], blockedAll: false, limitation: null }
  }
}

function robotsAllows(policy: RobotsPolicy, target: string): boolean {
  if (policy.blockedAll) return false
  try {
    const path = new URL(target).pathname
    return !policy.disallow.some((rule) => path !== '/' && (path === rule || path.startsWith(rule)))
  } catch {
    return false
  }
}

function titleOf(html: string): string {
  const raw = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] ?? ''
  return textOf(raw).slice(0, 180)
}

function discoverLinks(html: string, baseUrl: string): { href: string; role: string }[] {
  const links = new Map<string, { href: string; role: string }>()
  const pattern = /<a[^>]+href=["']([^"'#]+)["'][^>]*>([\s\S]{0,200}?)<\/a>/gi
  let match: RegExpExecArray | null
  while ((match = pattern.exec(html))) {
    let target: URL
    try {
      target = new URL(match[1], baseUrl)
    } catch {
      continue
    }
    if (!sameOrigin(target.toString(), baseUrl)) continue
    if (/\.(jpg|jpeg|png|webp|gif|svg|pdf|zip|mp4|css|js)(\?|$)/i.test(target.pathname)) continue
    target.hash = ''
    const label = textOf(match[2]).toLowerCase()
    const path = target.pathname.toLowerCase()
    const combined = `${label} ${path}`
    let role = ''
    if (/(menu|our food|dishes|products|catalogue|catalog|shop)/.test(combined)) role = 'menu'
    else if (/(order|checkout|cart|basket)/.test(combined)) role = 'ordering'
    else if (/(contact|get in touch)/.test(combined)) role = 'contact'
    else if (/(location|find us|directions|visit us|branches)/.test(combined)) role = 'location'
    else if (/(about|story|who we are)/.test(combined)) role = 'about'
    else if (/(delivery|collection|pickup|pick up)/.test(combined)) role = 'delivery'
    if (!role) continue
    const key = target.toString()
    if (!links.has(key)) links.set(key, { href: key, role })
    if (links.size >= 24) break
  }
  const priority: Record<string, number> = { ordering: 0, menu: 1, contact: 2, location: 3, delivery: 4, about: 5 }
  return [...links.values()].sort((a, b) => priority[a.role] - priority[b.role])
}

function unavailableAudit(
  requestedUrl: string | null,
  classification: WebsiteClassification,
  limitation: string,
  options: { pages?: { url: string; title: string; httpStatus: number; role: string }[]; httpStatus?: number | null; finalUrl?: string | null } = {},
): WebsiteAuditResult {
  const limitations = [limitation]
  if (requestedUrl) {
    limitations.push('Public HTML was requested with a normal HTTP GET only; login walls, CAPTCHAs and access restrictions were not bypassed.')
  }
  if (classification === 'could_not_be_inspected') {
    limitations.push('No quality judgment is made about a website that could not be inspected.')
  }
  return {
    requestedUrl,
    finalUrl: options.finalUrl ?? null,
    inspectionDate: nowIso(),
    classification,
    pagesInspected: options.pages ?? [],
    strengths: [],
    weaknesses: [],
    missingFeatures: [],
    orderingAssessment: {
      status: classification === 'no_website_discovered' ? 'not_applicable' : 'not_inspected',
      summary: classification === 'no_website_discovered' ? 'No website URL was supplied or found in the submitted information.' : 'The website could not be inspected, so ordering capability was not judged.',
      testedFunctionally: false,
    },
    mobileAssessment: {
      status: 'not_inspected',
      renderedOnDevice: false,
      summary: 'Mobile rendering was not assessed because the website could not be inspected.',
    },
    designAssessment: {
      status: 'not_inspected',
      visualReview: false,
      summary: 'Design quality was not assessed because the website could not be inspected.',
    },
    businessInfoAssessment: {
      status: classification === 'no_website_discovered' ? 'not_applicable' : 'not_inspected',
      missing: [],
      summary: classification === 'no_website_discovered' ? 'No website was available to check for business information.' : 'Business information on the website was not judged.',
    },
    technicalObservations: {
      reachable: false,
      https: requestedUrl ? requestedUrl.startsWith('https://') : null,
      httpStatus: options.httpStatus ?? null,
      pagesFetched: options.pages?.length ?? 0,
      brokenLinks: [],
      robotsRespected: true,
      limitations,
    },
    recommendedImprovements: classification === 'no_website_discovered' ? ['Create a professional online-ordering website with the verified menu, location and contact details.'] : [],
    evidenceUrls: (options.pages ?? []).map((page) => page.url),
    limitations,
    httpStatus: options.httpStatus ?? null,
  }
}

function isOutdatedYear(text: string, currentYear: number): number | null {
  const matches = [...text.matchAll(/(?:©|\(c\)|copyright)\s*(?:[^0-9]{0,20})?((?:19|20)\d{2})/gi)]
  for (const match of matches) {
    const year = Number(match[1])
    if (Number.isFinite(year) && year <= currentYear - 5) return year
  }
  return null
}

export async function auditWebsite(rawUrl: string | null | undefined): Promise<WebsiteAuditResult> {
  const requestedUrl = (rawUrl ?? '').trim() || null
  if (!requestedUrl) {
    return unavailableAudit(
      null,
      'no_website_discovered',
      'No website URL was found in the submitted lead information or screenshots. This does not prove the business has no website elsewhere; a public search provider was not used to guess one.',
    )
  }
  let parsed: URL
  try {
    parsed = new URL(requestedUrl)
    if (!/^https?:$/.test(parsed.protocol)) throw new Error('unsupported scheme')
  } catch {
    return unavailableAudit(requestedUrl, 'could_not_be_inspected', 'The recorded website address is not a valid HTTP or HTTPS URL, so it was not inspected.')
  }
  if (isPrivateHost(parsed.hostname)) {
    return unavailableAudit(requestedUrl, 'could_not_be_inspected', 'Private and local network addresses are not inspected.')
  }

  const limitations: string[] = []
  const robots = await readRobots(parsed.toString())
  if (robots.limitation) limitations.push(robots.limitation)
  if (!robotsAllows(robots, parsed.toString())) {
    return unavailableAudit(
      requestedUrl,
      'could_not_be_inspected',
      'robots.txt asks automated clients not to fetch this website. The restriction was respected and the site was not classified as poor.',
    )
  }

  const homepage = await fetchPage(parsed.toString())
  if (homepage.error || homepage.status === null) {
    return unavailableAudit(requestedUrl, 'could_not_be_inspected', `The website could not be reached: ${homepage.error ?? 'no response'}. The site was not classified as poor.`, {
      finalUrl: homepage.finalUrl,
      pages: [{ url: parsed.toString(), title: '', httpStatus: 0, role: 'homepage' }],
    })
  }
  if (homepage.limitation && !homepage.html) {
    return unavailableAudit(requestedUrl, 'could_not_be_inspected', homepage.limitation, {
      finalUrl: homepage.finalUrl,
      httpStatus: homepage.status,
      pages: [{ url: parsed.toString(), title: '', httpStatus: homepage.status, role: 'homepage' }],
    })
  }
  if (homepage.status >= 400) {
    const reason = homepage.status === 403 || homepage.status === 429
      ? `The website refused automated access (HTTP ${homepage.status}). The restriction was not bypassed and the site was not classified as poor.`
      : `The website returned HTTP ${homepage.status} on the homepage, so its content could not be inspected.`
    return unavailableAudit(requestedUrl, 'could_not_be_inspected', reason, {
      finalUrl: homepage.finalUrl,
      httpStatus: homepage.status,
      pages: [{ url: parsed.toString(), title: titleOf(homepage.html), httpStatus: homepage.status, role: 'homepage' }],
    })
  }

  const pages: FetchedPage[] = [homepage]
  const pagesInspected: WebsiteAuditDto['pagesInspected'] = [
    { url: homepage.finalUrl, title: titleOf(homepage.html), httpStatus: homepage.status, role: 'homepage' },
  ]
  const brokenLinks: { url: string; status: number | null }[] = []
  const visited = new Set<string>([parsed.toString(), homepage.finalUrl])
  const candidates = discoverLinks(homepage.html, homepage.finalUrl)
  for (const candidate of candidates) {
    if (pages.length >= MAX_PAGES) break
    if (visited.has(candidate.href)) continue
    if (!robotsAllows(robots, candidate.href)) {
      limitations.push(`robots.txt disallowed ${new URL(candidate.href).pathname}; that page was skipped.`)
      continue
    }
    visited.add(candidate.href)
    const page = await fetchPage(candidate.href)
    if (page.limitation && page.html) limitations.push(page.limitation)
    if (page.error || page.status === null) {
      brokenLinks.push({ url: candidate.href, status: null })
      limitations.push(`A linked ${candidate.role} page could not be reached: ${candidate.href}.`)
      continue
    }
    if (page.status >= 400) {
      brokenLinks.push({ url: page.finalUrl, status: page.status })
      pagesInspected.push({ url: page.finalUrl, title: titleOf(page.html), httpStatus: page.status, role: candidate.role })
      continue
    }
    if (!page.html) {
      limitations.push(`A linked ${candidate.role} page was not HTML: ${page.finalUrl}.`)
      continue
    }
    pages.push(page)
    pagesInspected.push({ url: page.finalUrl, title: titleOf(page.html), httpStatus: page.status, role: candidate.role })
  }

  const htmlAll = pages.map((page) => page.html).join('\n')
  const lowerHtml = htmlAll.toLowerCase()
  const visible = pages.map((page) => page.text).join(' ').replace(/\s+/g, ' ').trim()
  const lowerVisible = visible.toLowerCase()
  const hasHtml = (pattern: RegExp) => pattern.test(lowerHtml)
  const hasText = (pattern: RegExp) => pattern.test(lowerVisible)
  const currentYear = new Date().getFullYear()

  const images = [...htmlAll.matchAll(/<img\b[^>]*>/gi)]
  const imageAltCount = images.filter((tag) => /\balt\s*=\s*["'][^"']+["']/i.test(tag[0])).length
  const semanticTags = ['header', 'nav', 'main', 'footer', 'section', 'article'].filter((tag) => new RegExp(`<${tag}\\b`, 'i').test(htmlAll))
  const legacyMarkers: string[] = []
  if (hasHtml(/<font\b/)) legacyMarkers.push('obsolete <font> tags')
  if (hasHtml(/<center\b/)) legacyMarkers.push('obsolete <center> tags')
  if (hasHtml(/<marquee\b/)) legacyMarkers.push('marquee elements')
  if (hasHtml(/<frameset\b/)) legacyMarkers.push('framesets')
  if (hasHtml(/<table\b[^>]*(width=|cellpadding=|cellspacing=|border=)/)) legacyMarkers.push('table-based layout markup')
  const oldCopyrightYear = isOutdatedYear(visible, currentYear)
  if (oldCopyrightYear) legacyMarkers.push(`copyright year ${oldCopyrightYear}`)
  const modernMarkup = semanticTags.length >= 2 && legacyMarkers.length === 0
  const viewport = /<meta[^>]+name\s*=\s*["']viewport["']/i.test(htmlAll) && /width\s*=\s*device-width/i.test(htmlAll)
  const responsiveMarkup = viewport || /@media\s*\(/i.test(htmlAll) || /\bsrcset\s*=/i.test(htmlAll)

  const menuDetected = hasText(/\b(menu|our food|dishes|products|catalogue|catalog)\b/) || pagesInspected.some((page) => page.role === 'menu')
  const pricesVisible = /(?:kes|ksh|sh)\s?\d[\d,]*|(?:[$£€₹])\s?\d[\d,]*|\b\d{2,4}\s?(?:kes|ksh)\b/i.test(visible)
  const cartDetected = hasHtml(/\b(add to (cart|basket|bag)|your (cart|basket)|shopping (cart|bag)|view cart|basket)\b/) || hasText(/\b(add to (cart|basket|bag)|your (cart|basket)|shopping (cart|bag))\b/)
  const checkoutDetected = hasText(/\bcheckout\b/) || /\/checkout\b/i.test(lowerHtml)
  const orderOnlineDetected = hasText(/\b(order online|order now|place (an )?order|start (an )?order|online ordering)\b/)
  const customiseDetected = hasText(/\b(customi[sz]e|customi[sz]ation|options|extras|add-ons|choose size|variations)\b/)
  const paymentDetected = hasText(/\b(m-?pesa|mpesa|card payment|pay now|online payment)\b/)
  const deliveryDetected = hasText(/\b(delivery|deliver|delivered)\b/)
  const collectionDetected = hasText(/\b(collection|pick ?up|pickup|collect)\b/)
  const phoneDetected = hasHtml(/href\s*=\s*["']tel:/i) || /(?:\+?254|0)[17]\d{8}\b/.test(visible)
  const addressDetected = hasText(/\b(address|location|directions|find us|visit us|located at|located in)\b/) || Boolean(findLocationMention(visible.slice(0, 10_000)))
  const hoursDetected = hasText(/\b(opening hours|opening times|business hours|open (mon|daily|today)|mon(day)?\s*[-–to]+\s*(sun|sat))\b/) || /\b([01]?\d|2[0-3]):[0-5]\d\s*(am|pm)?\s*[-–to]+\s*([01]?\d|2[0-3]):[0-5]\d/i.test(visible)
  const contactDetected = hasText(/\b(contact us|contact|get in touch)\b/) || pagesInspected.some((page) => page.role === 'contact')
  const loginWall = hasHtml(/<input[^>]+type\s*=\s*["']password["']/i) || hasText(/\bcaptcha\b|verify you are human|sign in to continue/i)
  if (loginWall) {
    limitations.push('A login, password or CAPTCHA prompt was observed on a public page; it was not bypassed and its protected content was not read.')
  }

  const orderSignals = cartDetected || checkoutDetected || orderOnlineDetected
  const completeOrdering = cartDetected && checkoutDetected && orderOnlineDetected
  const strongOrdering = completeOrdering && menuDetected && viewport && (deliveryDetected || collectionDetected || contactDetected)

  const missingInfo: string[] = []
  if (!menuDetected) missingInfo.push('menu')
  if (!pricesVisible) missingInfo.push('visible prices')
  if (!phoneDetected) missingInfo.push('phone number')
  if (!addressDetected) missingInfo.push('location or address')
  if (!hoursDetected) missingInfo.push('opening hours')
  const missingFeatures: string[] = []
  if (!strongOrdering && !completeOrdering) missingFeatures.push('Online ordering with cart and checkout')
  if (!menuDetected) missingFeatures.push('Published menu')
  if (!pricesVisible) missingFeatures.push('Visible menu prices')
  if (!viewport) missingFeatures.push('Mobile viewport')
  if (!hoursDetected) missingFeatures.push('Opening hours')
  if (!deliveryDetected) missingFeatures.push('Delivery information')
  if (!collectionDetected) missingFeatures.push('Collection information')
  if (!phoneDetected) missingFeatures.push('Visible phone number')
  if (!addressDetected) missingFeatures.push('Visible location or address')
  if (!customiseDetected && completeOrdering) missingFeatures.push('Product customisation wording')

  const strengths: string[] = []
  const weaknesses: string[] = []
  if (homepage.finalUrl.startsWith('https://')) strengths.push('HTTPS is enabled on the inspected homepage.')
  strengths.push(`The homepage responded with HTTP ${homepage.status}.`)
  if (pages.length > 1) strengths.push(`${pages.length} relevant public pages were inspected.`)
  if (viewport) strengths.push('A mobile viewport tag is present (markup check only; not rendered on a device).')
  if (menuDetected) strengths.push('Menu or product wording is present on the public pages.')
  if (pricesVisible) strengths.push('Menu prices are visible in the public HTML.')
  if (cartDetected) strengths.push('Add-to-cart wording is present.')
  if (checkoutDetected) strengths.push('Checkout wording is present.')
  if (orderOnlineDetected) strengths.push('Online-ordering wording is present.')
  if (deliveryDetected) strengths.push('Delivery information is mentioned.')
  if (collectionDetected) strengths.push('Collection or pickup information is mentioned.')
  if (phoneDetected) strengths.push('A phone number or telephone link is visible.')
  if (addressDetected) strengths.push('Location or address information is visible.')
  if (hoursDetected) strengths.push('Opening-hours information is visible.')
  if (images.length && imageAltCount === images.length) strengths.push(`All ${images.length} images have alternative text.`)

  if (legacyMarkers.length) weaknesses.push(`Older design or code markers were found in the public HTML: ${legacyMarkers.join(', ')}.`)
  if (!viewport) weaknesses.push('No mobile viewport tag was found, so phones may show the desktop layout.')
  if (!orderSignals) weaknesses.push('No cart, checkout or online-ordering wording was found in the public HTML.')
  else if (!completeOrdering) {
    const missingOrder: string[] = []
    if (!cartDetected) missingOrder.push('add-to-cart')
    if (!checkoutDetected) missingOrder.push('checkout')
    if (!orderOnlineDetected) missingOrder.push('online-order wording')
    weaknesses.push(`Some ordering signals were present, but ${missingOrder.join(', ')} was not found in the inspected pages.`)
  }
  if (!menuDetected) weaknesses.push('No menu or product wording was found on the inspected public pages.')
  if (!pricesVisible) weaknesses.push('No menu prices were found in the inspected public HTML.')
  if (!phoneDetected) weaknesses.push('No phone number or telephone link was found on the inspected public pages.')
  if (!addressDetected) weaknesses.push('No location or address wording was found on the inspected public pages.')
  if (!hoursDetected) weaknesses.push('No opening-hours information was found on the inspected public pages.')
  for (const link of brokenLinks.slice(0, 4)) {
    weaknesses.push(`A linked page returned ${link.status === null ? 'no response' : `HTTP ${link.status}`}: ${link.url}`)
  }

  let classification: WebsiteClassification
  if (strongOrdering) classification = 'strong_online_ordering'
  else if (legacyMarkers.length > 0) classification = 'outdated_website'
  else if (!viewport) classification = 'mobile_usability_problems'
  else if (!orderSignals) classification = 'lacks_online_ordering'
  else if (!completeOrdering) classification = 'difficult_ordering_experience'
  else if (missingInfo.length >= 2) classification = 'incomplete_business_information'
  else classification = 'reasonably_good'

  const recommendedImprovements: string[] = []
  if (classification === 'strong_online_ordering') {
    recommendedImprovements.length = 0
  } else {
    if (!orderSignals) recommendedImprovements.push('Add direct online ordering: menu browsing, add-to-cart, checkout and a delivery or collection choice.')
    else if (!completeOrdering) recommendedImprovements.push('Simplify the ordering path so customers can add items to a cart and complete checkout without extra steps.')
    if (legacyMarkers.length) recommendedImprovements.push('Refresh the website with a modern, mobile-friendly layout while keeping the business’s own branding and content.')
    if (!viewport) recommendedImprovements.push('Add a responsive mobile layout with a viewport tag so text and buttons work on phones.')
    if (!menuDetected) recommendedImprovements.push('Publish a clear, categorised menu.')
    if (!pricesVisible) recommendedImprovements.push('Show clear prices or quotation guidance for menu items.')
    if (!phoneDetected) recommendedImprovements.push('Make the phone number visible on every main page.')
    if (!addressDetected) recommendedImprovements.push('Publish the branch address or location.')
    if (!hoursDetected) recommendedImprovements.push('Publish opening hours.')
    if (!deliveryDetected) recommendedImprovements.push('Explain delivery areas and arrangements.')
    if (!collectionDetected) recommendedImprovements.push('Explain collection or pickup arrangements.')
    if (!recommendedImprovements.length && missingInfo.length) recommendedImprovements.push(`Complete the missing business information: ${missingInfo.join(', ')}.`)
  }
  if (recommendedImprovements.length > 6) recommendedImprovements.length = 6

  limitations.push('This audit read public HTML and linked pages with normal HTTP GET requests only; login walls, CAPTCHAs and access restrictions were not bypassed.')
  limitations.push('Cart, checkout, payment, customisation and mobile rendering were not functionally tested. No payment was attempted.')
  limitations.push('Loading speed was not benchmarked; request duration is not a performance score.')
  if (homepage.limitation) limitations.push(homepage.limitation)
  if (pages.length >= MAX_PAGES) limitations.push(`The audit stopped after ${MAX_PAGES} pages.`)

  const orderingSummary = strongOrdering
    ? 'Menu, add-to-cart, checkout and online-ordering wording were observed. The ordering flow was not functionally tested.'
    : completeOrdering
      ? 'Cart, checkout and online-ordering wording were observed, but the site did not also show a complete mobile/menu/fulfilment combination.'
      : orderSignals
        ? 'Some ordering wording was observed, but the full cart and checkout path was not found.'
        : 'No cart, checkout or online-ordering wording was found in the inspected public HTML.'

  return {
    requestedUrl,
    finalUrl: homepage.finalUrl,
    inspectionDate: nowIso(),
    classification,
    pagesInspected,
    strengths,
    weaknesses,
    missingFeatures,
    orderingAssessment: {
      status: classification,
      menuAvailable: menuDetected,
      pricesVisible,
      addToCart: cartDetected,
      checkout: checkoutDetected,
      onlineOrdering: orderOnlineDetected,
      customisationWording: customiseDetected,
      paymentWording: paymentDetected,
      delivery: deliveryDetected,
      collection: collectionDetected,
      summary: orderingSummary,
      testedFunctionally: false,
    },
    mobileAssessment: {
      status: !viewport ? 'problem_observed' : 'viewport_present',
      viewportPresent: viewport,
      responsiveMarkup,
      legacyTableLayout: legacyMarkers.includes('table-based layout markup'),
      summary: viewport
        ? 'A mobile viewport tag is present. Real-device rendering and tap-target testing were not performed.'
        : 'No mobile viewport tag was found, so phones may show the desktop layout. Real-device rendering was not tested.',
      renderedOnDevice: false,
    },
    designAssessment: {
      status: legacyMarkers.length ? 'older_markers_observed' : modernMarkup ? 'modern_markup_present' : 'limited_evidence',
      modernMarkup,
      legacyMarkers,
      semanticTags,
      imagesCount: images.length,
      imagesWithAlt: imageAltCount,
      summary: legacyMarkers.length
        ? `Older markers observed in public HTML: ${legacyMarkers.join(', ')}. No visual review or insult is implied.`
        : modernMarkup
          ? 'Modern semantic HTML structure is present. This is a markup observation, not a full visual design review.'
          : 'Limited structural evidence was available; visual design was not reviewed.',
      visualReview: false,
    },
    businessInfoAssessment: {
      phoneVisible: phoneDetected,
      addressVisible: addressDetected,
      hoursVisible: hoursDetected,
      menuVisible: menuDetected,
      pricesVisible,
      contactPage: contactDetected,
      missing: missingInfo,
      summary: missingInfo.length
        ? `Missing from inspected public pages: ${missingInfo.join(', ')}.`
        : 'Phone, address, hours, menu and prices were all found in the inspected public pages.',
    },
    technicalObservations: {
      reachable: true,
      https: homepage.finalUrl.startsWith('https://'),
      httpStatus: homepage.status,
      pagesFetched: pages.length,
      brokenLinks,
      robotsRespected: true,
      loginWallObserved: loginWall,
      loadDurationMs: homepage.durationMs,
      limitations,
    },
    recommendedImprovements,
    evidenceUrls: pagesInspected.map((page) => page.url),
    limitations,
    httpStatus: homepage.status,
  }
}

export async function saveWebsiteAudit(db: D1Database, leadId: string, audit: WebsiteAuditResult): Promise<WebsiteAuditDto> {
  const id = newId()
  const createdAt = nowIso()
  await db
    .prepare(
      `INSERT INTO website_audits (
         id, lead_id, requested_url, final_url, inspection_date, classification, pages_inspected, strengths, weaknesses,
         missing_features, ordering_assessment, mobile_assessment, design_assessment, business_info_assessment,
         technical_observations, recommended_improvements, evidence_urls, limitations, http_status, created_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      id,
      leadId,
      audit.requestedUrl,
      audit.finalUrl,
      audit.inspectionDate,
      audit.classification,
      JSON.stringify(audit.pagesInspected),
      JSON.stringify(audit.strengths),
      JSON.stringify(audit.weaknesses),
      JSON.stringify(audit.missingFeatures),
      JSON.stringify(audit.orderingAssessment),
      JSON.stringify(audit.mobileAssessment),
      JSON.stringify(audit.designAssessment),
      JSON.stringify(audit.businessInfoAssessment),
      JSON.stringify(audit.technicalObservations),
      JSON.stringify(audit.recommendedImprovements),
      JSON.stringify(audit.evidenceUrls),
      JSON.stringify(audit.limitations),
      audit.httpStatus,
      createdAt,
    )
    .run()
  return { ...audit, id, leadId, createdAt }
}

export async function latestWebsiteAudit(db: D1Database, leadId: string): Promise<WebsiteAuditDto | null> {
  const row = await db
    .prepare('SELECT * FROM website_audits WHERE lead_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1')
    .bind(leadId)
    .first<Record<string, unknown>>()
  if (!row) return null
  const parse = <T>(value: unknown, fallback: T): T => {
    try {
      return JSON.parse(String(value ?? '')) as T
    } catch {
      return fallback
    }
  }
  return {
    id: String(row.id),
    leadId: String(row.lead_id),
    requestedUrl: (row.requested_url as string | null) ?? null,
    finalUrl: (row.final_url as string | null) ?? null,
    inspectionDate: String(row.inspection_date),
    classification: row.classification as WebsiteClassification,
    pagesInspected: parse(row.pages_inspected, []),
    strengths: parse(row.strengths, []),
    weaknesses: parse(row.weaknesses, []),
    missingFeatures: parse(row.missing_features, []),
    orderingAssessment: parse(row.ordering_assessment, {}),
    mobileAssessment: parse(row.mobile_assessment, {}),
    designAssessment: parse(row.design_assessment, {}),
    businessInfoAssessment: parse(row.business_info_assessment, {}),
    technicalObservations: parse(row.technical_observations, {}),
    recommendedImprovements: parse(row.recommended_improvements, []),
    evidenceUrls: parse(row.evidence_urls, []),
    limitations: parse(row.limitations, []),
    httpStatus: typeof row.http_status === 'number' ? row.http_status : null,
    createdAt: String(row.created_at),
  }
}

export function countyForTown(town: string | null | undefined): string | null {
  if (!town) return null
  const key = town.trim().toLowerCase().replace(/\s+/g, ' ')
  return COUNTY_BY_TOWN[key] ?? null
}
