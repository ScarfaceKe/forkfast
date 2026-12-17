// The multi-step business investigator. It turns incomplete lead data and
// accessible public sources into a sourced business profile, then qualifies
// the business for the automatic preview pipeline.
import type { LeadDetail } from '../../shared/leads'
import { nameKey, normaliseEmail, normalisePhone } from '../../shared/leads'
import type { Confidence, FindingKind, ResearchSourceDto, WebsiteSnapshot } from '../../shared/research'
import type {
  BrandEvidence,
  ConfirmedProduct,
  ContactEvidence,
  EvidenceValue,
  EvidenceVerificationStatus,
  InferredProduct,
  LocationEvidence,
  QualificationStatus,
} from '../../shared/intelligence'
import { first, newId, nowIso } from '../db/client'
import {
  COUNTY_BY_TOWN,
  FOOD_IDENTITY_PATTERN,
  FOOD_PRODUCTS,
  NON_FOOD_PATTERN,
  categoryFromProductKeys,
  findLocationMention,
  normaliseLocationValue,
  productFromSpeciality,
} from './foods'
import {
  fetchFollowUpPage,
  fetchPublicSource,
  hostOf,
  searchPublicWeb,
  type SourceFetchResult,
} from './sources'

export interface EvidenceFindingSeed {
  section: string
  key: string
  statement: string
  kind: FindingKind
  confidence: Confidence
  sourceId: string | null
  verified: boolean
  value: string | null
  verificationStatus: EvidenceVerificationStatus
  conflictNote: string | null
  researchDate: string
}

export interface InvestigationProfile {
  qualification: QualificationStatus
  qualificationReason: string
  identityName: string | null
  identitySource: string | null
  identityConfidence: Confidence | null
  category: string | null
  demoCategory: string | null
  confirmedProducts: ConfirmedProduct[]
  inferredProducts: InferredProduct[]
  allProducts: string[]
  location: LocationEvidence
  contacts: ContactEvidence[]
  brand: BrandEvidence
  summary: Record<string, unknown>
  confidence: Confidence
  qualityScore: number
  uncertainFindings: { key: string; statement: string; verification: string; sourceId: string | null }[]
  conflicts: { field: string; values: { value: string; source: string; sourceUrl: string | null }[] }[]
  openingHours: EvidenceValue[]
  website: {
    reachable: boolean
    hasOrdering: boolean
    suitable: boolean
    quality: string
    orderingExperience: string
    improvements: string[]
    sourceUrl: string | null
    finalUrl: string | null
    httpStatus: number | null
    accessedAt: string | null
    limitation: string | null
  }
}

export interface InvestigationResult {
  sources: ResearchSourceDto[]
  findings: EvidenceFindingSeed[]
  profile: InvestigationProfile
  sourceFailures: string[]
}

interface ProductCandidate {
  name: string
  evidence: string
  sourceUrl: string | null
  verification: EvidenceVerificationStatus
  key: string
  sourceRank: number
}

const GENERIC_SOURCE_NAMES = new Set([
  'tiktok',
  'instagram',
  'facebook',
  'google maps',
  'google',
  'home',
  'login',
  'welcome',
  'menu',
  'our menu',
])

const rankVerification = (value: EvidenceVerificationStatus): number =>
  ({ verified: 4, strongly_supported: 3, inferred: 2, unknown: 1, conflicting: 0 })[value] ?? 0

export function cleanBusinessName(raw: string | null | undefined): string {
  if (!raw) return ''
  let text = raw.replace(/\s+/g, ' ').trim()
  // Profile titles often look like "Name (@handle) | TikTok" or "Name - Google Maps".
  text = text.replace(/\s*[|•]\s*TikTok.*$/i, '')
  text = text.replace(/\s*[|•]\s*Instagram.*$/i, '')
  text = text.replace(/\s*[|•]\s*Facebook.*$/i, '')
  text = text.replace(/\s*[-–—|]\s*Google Maps.*$/i, '')
  text = text.replace(/\s*[-–—|]\s*Google maps.*$/i, '')
  text = text.replace(/\s*\(\s*@[^)]+\)\s*/g, ' ')
  text = text.replace(/\s*[|•]\s*Linktree.*$/i, '')
  text = text.replace(/\s*[-–—|]\s*(Home|Official Website|Official Site|Welcome)\s*$/i, '')
  text = text.trim()
  if (!text) return ''
  if (GENERIC_SOURCE_NAMES.has(text.toLowerCase())) return ''
  // "Sunset Shawarma — Kitengela" → take the part before the separator if the
  // remainder looks like a location/tagline.
  const parts = text.split(/\s+[-–—|]\s+/).map((part) => part.trim()).filter(Boolean)
  if (parts.length > 1) {
    const firstPart = parts[0]
    const rest = parts.slice(1).join(' ')
    if (firstPart.length >= 3 && !/^(home|menu|order|contact|about)$/i.test(firstPart) && firstPart.length <= rest.length + 20) {
      text = firstPart
    }
  }
  return text.slice(0, 200)
}

export function nameFromHandle(urlOrHandle: string | null | undefined): string | null {
  if (!urlOrHandle) return null
  let handle = urlOrHandle.trim()
  if (/^https?:\/\//i.test(handle)) {
    try {
      const path = new URL(handle).pathname.split('/').filter(Boolean)[0] ?? ''
      handle = path
    } catch {
      return null
    }
  }
  handle = handle.replace(/^@/, '').split(/[?#/]/)[0] ?? ''
  if (!handle || /^(p|reel|video|explore|pages|profile\.php)$/i.test(handle)) return null
  handle = handle.replace(/[._-]+/g, ' ').replace(/([a-z])([A-Z])/g, '$1 $2').trim()
  if (handle.length < 3) return null
  return handle
    .split(/\s+/)
    .map((word) => (word ? word.charAt(0).toUpperCase() + word.slice(1) : word))
    .join(' ')
}

const compatibleNames = (a: string, b: string): boolean => {
  const left = nameKey(a)
  const right = nameKey(b)
  if (!left || !right) return true
  if (left === right) return true
  const shorter = left.length <= right.length ? left : right
  const longer = left.length <= right.length ? right : left
  if (shorter.length >= 4 && longer.includes(shorter)) return true
  // Ignore a leading/trailing location word such as "Nairobi".
  const leftWords = new Set(left.split(' '))
  const rightWords = new Set(right.split(' '))
  let shared = 0
  for (const word of leftWords) if (rightWords.has(word) && word.length >= 3) shared += 1
  const minSize = Math.min(leftWords.size, rightWords.size)
  return minSize >= 2 && shared / minSize >= 0.8
}

const compatibleLocations = (a: string, b: string): boolean => {
  const left = normaliseLocationValue(a)
  const right = normaliseLocationValue(b)
  if (!left || !right) return true
  if (left === right || left.includes(right) || right.includes(left)) return true
  const countyLeft = COUNTY_BY_TOWN[left]
  const countyRight = COUNTY_BY_TOWN[right]
  return Boolean(countyLeft && countyRight && countyLeft.toLowerCase() === countyRight.toLowerCase())
}

function addLocationCandidate(
  candidates: { field: 'town' | 'county' | 'address' | 'area'; value: string; source: string; sourceUrl: string | null; date: string }[],
  field: 'town' | 'county' | 'address' | 'area',
  value: string | null | undefined,
  source: string,
  sourceUrl: string | null,
  date: string,
) {
  const text = (value ?? '').replace(/\s+/g, ' ').trim()
  if (!text || text.length > 200) return
  if (!candidates.some((entry) => entry.field === field && normaliseLocationValue(entry.value) === normaliseLocationValue(text))) {
    candidates.push({ field, value: text, source, sourceUrl, date })
  }
}

function jsonLdObjectsWithTypes(records: Record<string, unknown>[], types: string[]): Record<string, unknown>[] {
  const wanted = types.map((type) => type.toLowerCase())
  return records.filter((record) => {
    const type = record['@type']
    const list = Array.isArray(type) ? type : [type]
    return list.some((entry) => typeof entry === 'string' && wanted.includes(entry.toLowerCase()))
  })
}

interface JsonLdFindings {
  names: string[]
  cuisines: string[]
  menuItems: string[]
  address: { street?: string; town?: string; county?: string; country?: string; mall?: string }
  phones: string[]
  emails: string[]
  hours: string[]
  geo: { latitude: number; longitude: number } | null
  images: string[]
  logos: string[]
  links: string[]
}

function readJsonLd(records: Record<string, unknown>[]): JsonLdFindings {
  const out: JsonLdFindings = {
    names: [],
    cuisines: [],
    menuItems: [],
    address: {},
    phones: [],
    emails: [],
    hours: [],
    geo: null,
    images: [],
    logos: [],
    links: [],
  }
  const pushUnique = (target: string[], value: unknown) => {
    if (typeof value === 'string') {
      const trimmed = value.replace(/\s+/g, ' ').trim()
      if (trimmed && !target.includes(trimmed)) target.push(trimmed.slice(0, 300))
    }
  }
  const addAddress = (value: unknown) => {
    if (typeof value === 'string') {
      if (!out.address.street && value.trim()) out.address.street = value.trim().slice(0, 200)
      return
    }
    if (!value || typeof value !== 'object') return
    const address = value as Record<string, unknown>
    if (!out.address.street) pushUnique([out.address.street = ''], '')
    if (typeof address.streetAddress === 'string' && !out.address.street) out.address.street = address.streetAddress.trim().slice(0, 200)
    if (typeof address.addressLocality === 'string' && !out.address.town) out.address.town = address.addressLocality.trim().slice(0, 120)
    if (typeof address.addressRegion === 'string' && !out.address.county) out.address.county = address.addressRegion.trim().slice(0, 120)
    if (typeof address.addressCountry === 'string' && !out.address.country) out.address.country = address.addressCountry.trim().slice(0, 80)
    const combined = [address.streetAddress, address.name].filter((entry): entry is string => typeof entry === 'string').join(' ')
    const mall = combined.match(/([A-Z][A-Za-z0-9'&.-]*(?:\s+[A-Z][A-Za-z0-9'&.-]*){0,4}\s+(?:Mall|Plaza|Centre|Center|Building|Arcade|Square))/)
    if (mall && !out.address.mall) out.address.mall = mall[1].trim()
  }
  const addMenu = (value: unknown, depth = 0) => {
    if (!value || depth > 4) return
    if (Array.isArray(value)) {
      for (const entry of value.slice(0, 100)) addMenu(entry, depth + 1)
      return
    }
    if (typeof value === 'string') return
    if (typeof value !== 'object') return
    const record = value as Record<string, unknown>
    const type = record['@type']
    const types = (Array.isArray(type) ? type : [type]).filter((entry): entry is string => typeof entry === 'string').map((entry) => entry.toLowerCase())
    if (typeof record.name === 'string' && (types.includes('menuitem') || types.includes('product') || types.includes('offer'))) {
      pushUnique(out.menuItems, record.name)
    }
    if (record.hasMenu) addMenu(record.hasMenu, depth + 1)
    if (record.hasMenuSection) addMenu(record.hasMenuSection, depth + 1)
    if (record.menu) addMenu(record.menu, depth + 1)
    if (record.hasPart) addMenu(record.hasPart, depth + 1)
    if (record.hasMenuItem) addMenu(record.hasMenuItem, depth + 1)
    if (record.itemListElement) addMenu(record.itemListElement, depth + 1)
    if (record.mainEntity) addMenu(record.mainEntity, depth + 1)
  }

  for (const record of records) {
    pushUnique(out.names, record.name)
    pushUnique(out.cuisines, record.servesCuisine)
    if (Array.isArray(record.servesCuisine)) for (const cuisine of record.servesCuisine) pushUnique(out.cuisines, cuisine)
    if (record.address) addAddress(record.address)
    if (record.telephone) pushUnique(out.phones, record.telephone)
    if (record.email) pushUnique(out.emails, record.email)
    const hours = record.openingHours ?? record.openingHoursSpecification
    if (typeof hours === 'string') pushUnique(out.hours, hours)
    else if (Array.isArray(hours)) for (const entry of hours) if (typeof entry === 'string') pushUnique(out.hours, entry)
    if (record.geo && typeof record.geo === 'object') {
      const geo = record.geo as Record<string, unknown>
      const latitude = Number(geo.latitude)
      const longitude = Number(geo.longitude)
      if (Number.isFinite(latitude) && Number.isFinite(longitude) && !out.geo) out.geo = { latitude, longitude }
    }
    const image = record.image
    if (typeof image === 'string') pushUnique(out.images, image)
    else if (Array.isArray(image)) for (const entry of image) pushUnique(out.images, typeof entry === 'string' ? entry : (entry as { url?: unknown })?.url)
    else if (image && typeof image === 'object') pushUnique(out.images, (image as { url?: unknown }).url)
    const logo = record.logo
    if (typeof logo === 'string') pushUnique(out.logos, logo)
    else if (logo && typeof logo === 'object') pushUnique(out.logos, (logo as { url?: unknown }).url)
    if (typeof record.url === 'string') pushUnique(out.links, record.url)
    if (typeof record.sameAs === 'string') pushUnique(out.links, record.sameAs)
    if (Array.isArray(record.sameAs)) for (const link of record.sameAs) if (typeof link === 'string') pushUnique(out.links, link)
    addMenu(record.hasMenu)
    addMenu(record.hasMenuSection)
    addMenu(record.menu)
    addMenu(record.hasMenuSection)
    addMenu(record['@graph'])
  }
  void jsonLdObjectsWithTypes
  return out
}

function detectProductsFromText(
  text: string,
  source: string,
  sourceUrl: string | null,
  date: string,
  verification: EvidenceVerificationStatus,
  sourceRank: number,
  target: ProductCandidate[],
) {
  const lowerText = text.replace(/\s+/g, ' ')
  for (const product of FOOD_PRODUCTS) {
    for (const pattern of product.patterns) {
      const match = lowerText.match(pattern)
      if (!match) continue
      const index = match.index ?? 0
      const snippet = lowerText.slice(Math.max(0, index - 60), Math.min(lowerText.length, index + match[0].length + 80)).trim()
      target.push({
        key: product.key,
        name: product.label,
        evidence: `${snippet} [${source}]`,
        sourceUrl,
        verification,
        sourceRank,
      })
      break
    }
  }
  void date
}

export async function investigateBusiness(
  db: D1Database,
  lead: LeadDetail,
  options: {
    recordSourceId: string
    websiteSnapshot: WebsiteSnapshot | null
    websiteHtml: string | null
  },
): Promise<InvestigationResult> {
  
  const now = nowIso()
  const sources: ResearchSourceDto[] = []
  const findings: EvidenceFindingSeed[] = []
  const sourceFailures: string[] = []
  const conflicts: InvestigationProfile['conflicts'] = []
  const addConflict = (field: string, values: { value: string; source: string; sourceUrl: string | null }[]) => {
    if (values.length < 2) return
    const existing = conflicts.find((entry) => entry.field === field)
    if (existing) {
      for (const value of values) {
        if (!existing.values.some((entry) => normaliseLocationValue(entry.value) === normaliseLocationValue(value.value) && entry.source === value.source)) {
          existing.values.push(value)
        }
      }
    } else {
      conflicts.push({ field, values })
    }
  }

  const addFinding = (finding: Omit<EvidenceFindingSeed, 'researchDate' | 'value' | 'verificationStatus' | 'conflictNote'> & Partial<Pick<EvidenceFindingSeed, 'researchDate' | 'value' | 'verificationStatus' | 'conflictNote'>>) => {
    findings.push({
      researchDate: now,
      value: null,
      verificationStatus: finding.verified ? 'verified' : 'unknown',
      conflictNote: null,
      ...finding,
    })
  }

  // --- Product candidates ---------------------------------------------------
  const productCandidates: ProductCandidate[] = []
  const adminText = [lead.businessName, lead.description, lead.location, lead.town, lead.county, lead.shoppingMall, ...lead.notes.map((note) => note.body)].filter(Boolean).join(' \n ')

  for (const slug of lead.offeringLabels) {
    const product = productFromSpeciality(slug)
    productCandidates.push({
      key: slug,
      name: product.label,
      evidence: `Administrator recorded speciality: ${slug.replace(/_/g, ' ')}.`,
      sourceUrl: null,
      verification: 'strongly_supported',
      sourceRank: 2,
    })
  }
  detectProductsFromText(adminText, 'administrator record', null, now, 'strongly_supported', 2, productCandidates)

  // --- Public sources -------------------------------------------------------
  interface SourceContext {
    result: SourceFetchResult
    sourceId: string
    label: string
    html: string
    visibleText: string
    jsonLd: JsonLdFindings
  }
  const contexts: SourceContext[] = []
  const fetchedUrls = new Set<string>()
  const addSourceContext = (result: SourceFetchResult, label: string, sourceTypeLabel?: string) => {
    const sourceId = newId()
    const isOk = result.status === 'ok' && result.html !== null
    const evidenceParts: string[] = []
    if (isOk) {
      evidenceParts.push(`HTTP ${result.httpStatus}; ${result.html!.length.toLocaleString()} characters read`)
      if (result.title) evidenceParts.push(`title: ${result.title}`)
      if (result.description) evidenceParts.push(`description: ${result.description.slice(0, 240)}`)
      if (result.jsonLd.length) evidenceParts.push(`${result.jsonLd.length} JSON-LD record(s)`)
      if (result.phones.length) evidenceParts.push(`phones: ${result.phones.slice(0, 3).join(', ')}`)
      if (result.emails.length) evidenceParts.push(`emails: ${result.emails.slice(0, 2).join(', ')}`)
    } else {
      evidenceParts.push(result.limitation ?? 'The source could not be read.')
    }
    const source: ResearchSourceDto = {
      id: sourceId,
      name: `${label}${result.finalUrl ? `: ${hostOf(result.finalUrl) || result.finalUrl}` : ''}`,
      url: result.finalUrl ?? result.url,
      sourceType: (result.sourceType === 'social_media' ? 'social_media' : result.sourceType === 'public_directory' ? 'public_directory' : result.sourceType === 'official_website' ? 'official_website' : 'admin_url') as ResearchSourceDto['sourceType'],
      official: result.sourceType === 'official_website',
      accessedAt: result.fetchedAt,
      evidence: evidenceParts.join('; ').slice(0, 1000),
      confidence: isOk ? (result.sourceType === 'official_website' ? 'high' : 'medium') : 'low',
      verified: false,
    }
    sources.push(source)
    if (!isOk) {
      sourceFailures.push(`${label}: ${result.limitation ?? result.status}`)
      addFinding({
        section: 'evidenceSummary',
        key: `source_inaccessible_${result.sourceType}_${sourceId.slice(0, 6)}`,
        statement: `${label} could not be read: ${result.limitation ?? result.status}. No claim is made from it.`,
        kind: 'missing',
        confidence: 'high',
        sourceId: source.id,
        verified: false,
        value: result.url,
        verificationStatus: 'unknown',
      })
    }
    if (!isOk) return null
    const ctx: SourceContext = {
      result,
      sourceId,
      label,
      html: result.html ?? '',
      visibleText: result.visibleText,
      jsonLd: readJsonLd(result.jsonLd),
    }
    contexts.push(ctx)
    void sourceTypeLabel
    return ctx
  }

  // Official website HTML comes from the engine snapshot read when available.
  if (lead.websiteUrl) {
    if (options.websiteSnapshot?.reachable && options.websiteHtml) {
      const base = options.websiteSnapshot.finalUrl ?? lead.websiteUrl
      const fake: SourceFetchResult = {
        url: lead.websiteUrl,
        finalUrl: base,
        host: hostOf(base),
        sourceType: 'official_website',
        status: 'ok',
        httpStatus: options.websiteSnapshot.httpStatus ?? 200,
        html: options.websiteHtml,
        title: '',
        description: '',
        siteName: '',
        imageUrl: null,
        logoUrl: null,
        themeColor: null,
        jsonLd: [],
        visibleText: options.websiteHtml
          .replace(/<script[\s\S]*?<\/script>/gi, ' ')
          .replace(/<style[\s\S]*?<\/style>/gi, ' ')
          .replace(/<[^>]+>/g, ' ')
          .replace(/\s+/g, ' ')
          .trim(),
        phones: [],
        emails: [],
        whatsappNumbers: [],
        telLinks: [],
        mailtoLinks: [],
        images: [],
        internalLinks: [],
        limitation: null,
        note: 'Read through the website audit.',
        durationMs: 0,
        attempts: 1,
        fetchedAt: options.websiteSnapshot.fetchedAt,
      }
      // Parse metadata from the already-read HTML without another network call.
      const parsedMeta = {
        title: (options.websiteHtml.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] ?? '')
          .replace(/<[^>]+>/g, ' ')
          .replace(/\s+/g, ' ')
          .trim(),
        description: options.websiteHtml.match(/<meta[^>]+name\s*=\s*["']description["'][^>]*content\s*=\s*["']([^"']*)["']/i)?.[1] ?? '',
        siteName: options.websiteHtml.match(/<meta[^>]+property\s*=\s*["']og:site_name["'][^>]*content\s*=\s*["']([^"']*)["']/i)?.[1] ?? '',
        imageUrl: options.websiteHtml.match(/<meta[^>]+property\s*=\s*["']og:image["'][^>]*content\s*=\s*["']([^"']*)["']/i)?.[1] ?? null,
      }
      fake.title = parsedMeta.title
      fake.description = parsedMeta.description
      fake.siteName = parsedMeta.siteName
      fake.imageUrl = parsedMeta.imageUrl
      const jsonScripts = [...options.websiteHtml.matchAll(/<script[^>]+type\s*=\s*["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)]
      for (const script of jsonScripts) {
        try {
          const parsed = JSON.parse(script[1]) as unknown
          const queue: unknown[] = [parsed]
          let guard = 0
          while (queue.length && guard < 100) {
            const current = queue.shift()
            guard += 1
            if (!current || typeof current !== 'object') continue
            if (Array.isArray(current)) {
              queue.push(...current.slice(0, 50))
              continue
            }
            fake.jsonLd.push(current as Record<string, unknown>)
            for (const value of Object.values(current as Record<string, unknown>)) {
              if (value && typeof value === 'object') queue.push(value)
            }
          }
        } catch {
          // Ignore malformed JSON-LD.
        }
      }
      fake.phones = [...new Set([...options.websiteHtml.matchAll(/(?:\+?254|0)[17]\d{8}\b/g)].map((match) => match[0]))]
      fake.emails = [...new Set([...options.websiteHtml.matchAll(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi)].map((match) => match[0].toLowerCase()))]
      fake.telLinks = [...options.websiteHtml.matchAll(/href\s*=\s*["']tel:([^"']+)["']/gi)].map((match) => match[1])
      fake.mailtoLinks = [...options.websiteHtml.matchAll(/href\s*=\s*["']mailto:([^"'?]+)/gi)].map((match) => match[1].toLowerCase())
      fake.whatsappNumbers = [...new Set([...options.websiteHtml.matchAll(/(?:wa\.me\/|api\.whatsapp\.com\/send\?phone=)(\+?\d{9,15})/gi)].map((match) => match[1].replace(/\D/g, '')))]
      fake.images = [...options.websiteHtml.matchAll(/<img\b[^>]*\bsrc\s*=\s*["']([^"']+)["'][^>]*>/gi)].slice(0, 20).map((match) => ({ src: match[1], alt: '' }))
      fake.logoUrl = options.websiteHtml.match(/<link[^>]+rel\s*=\s*["'][^"']*icon[^"']*["'][^>]*href\s*=\s*["']([^"']+)["']/i)?.[1] ?? null
      fake.themeColor = options.websiteHtml.match(/<meta[^>]+name\s*=\s*["']theme-color["'][^>]*content\s*=\s*["']([^"']+)["']/i)?.[1] ?? null
      fake.internalLinks = [...options.websiteHtml.matchAll(/<a[^>]+href\s*=\s*["']([^"']+)["'][^>]*>([\s\S]{0,120}?)<\/a>/gi)].map((match) => ({ href: match[1], label: match[2].replace(/<[^>]+>/g, ' ').trim() }))
      const ctx = addSourceContext(fake, 'Official website')
      // Read up to two internal product/contact pages that were not already
      // read by the audit (the engine already followed the same links).
      if (ctx) {
        const origin = (() => {
          try {
            return new URL(base).origin
          } catch {
            return ''
          }
        })()
        let followUps = 0
        for (const link of fake.internalLinks) {
          if (followUps >= 2) break
          if (!/(menu|order|shop|catalog|product|food|about|contact)/i.test(`${link.label} ${link.href}`)) continue
          try {
            const absolute = new URL(link.href, base).toString()
            if (new URL(absolute).origin !== origin) continue
            if (options.websiteHtml.includes(absolute)) continue
            if (fetchedUrls.has(absolute)) continue
            fetchedUrls.add(absolute)
            const page = await fetchFollowUpPage(db, lead.id, absolute, 'official_website')
            addSourceContext(page, `Website page (${link.label || 'linked page'})`)
            followUps += 1
          } catch {
            // Ignore malformed links.
          }
        }
      }
    } else if (lead.websiteUrl && !options.websiteSnapshot) {
      fetchedUrls.add(lead.websiteUrl)
      const result = await fetchPublicSource(db, lead.id, lead.websiteUrl, 'website')
      addSourceContext(result, 'Official website')
    } else if (options.websiteSnapshot) {
      // Snapshot existed but was not reachable: record the limitation once.
      const sourceId = newId()
      const limitation = options.websiteSnapshot.limitations[0] ?? 'The website could not be read.'
      sources.push({
        id: sourceId,
        name: `Official website: ${lead.websiteDomain ?? hostOf(lead.websiteUrl)}`,
        url: options.websiteSnapshot.finalUrl ?? lead.websiteUrl,
        sourceType: 'official_website',
        official: true,
        accessedAt: options.websiteSnapshot.fetchedAt,
        evidence: limitation,
        confidence: 'low',
        verified: false,
      })
      sourceFailures.push(`Official website: ${limitation}`)
      addFinding({
        section: 'evidenceSummary',
        key: 'website_source_inaccessible',
        statement: `The recorded website could not be read: ${limitation} No claim is made from it.`,
        kind: 'missing',
        confidence: 'high',
        sourceId,
        verified: false,
        value: lead.websiteUrl,
        verificationStatus: 'unknown',
      })
    }
  }

  // Maps link.
  if (lead.mapsUrl && !fetchedUrls.has(lead.mapsUrl)) {
    fetchedUrls.add(lead.mapsUrl)
    const result = await fetchPublicSource(db, lead.id, lead.mapsUrl, 'maps')
    addSourceContext(result, 'Google Maps listing')
  }

  // Social profiles are the primary source for social-only submissions.
  const socialChannels = lead.channels.filter((channel) => ['tiktok', 'instagram', 'facebook'].includes(channel.kind))
  for (const channel of socialChannels) {
    const url = /^https?:\/\//i.test(channel.value) ? channel.value : channel.normalized
    if (!/^https?:\/\//i.test(url) || fetchedUrls.has(url)) continue
    fetchedUrls.add(url)
    const result = await fetchPublicSource(db, lead.id, url, 'social')
    addSourceContext(result, `${channel.kind[0].toUpperCase()}${channel.kind.slice(1)} profile`)
  }

  // Optional free search fallback when the first source is insufficient.
  const primarySourcesOk = contexts.some((ctx) => ctx.result.status === 'ok')
  const hasSocialButFailed = socialChannels.length > 0 && !contexts.some((ctx) => ctx.result.sourceType === 'social_media')
  const hasWebsiteUrl = Boolean(lead.websiteUrl)
  const candidateNameForSearch = lead.businessName || nameFromHandle(socialChannels[0]?.value) || ''
  if (candidateNameForSearch && (!primarySourcesOk || hasSocialButFailed) && (hasSocialButFailed || !hasWebsiteUrl)) {
    const query = [candidateNameForSearch, lead.town ?? lead.location ?? '', 'Kenya food'].filter(Boolean).join(' ').slice(0, 180)
    const searchResults = await searchPublicWeb(db, lead.id, query)
    if (searchResults.length) {
      const sourceId = newId()
      sources.push({
        id: sourceId,
        name: `Public search fallback: ${query}`,
        url: null,
        sourceType: 'search_result',
        official: false,
        accessedAt: now,
        evidence: searchResults
          .slice(0, 5)
          .map((entry) => `${entry.title} (${entry.url})`)
          .join('; ')
          .slice(0, 1000),
        confidence: 'low',
        verified: false,
      })
      for (const result of searchResults.slice(0, 5)) {
        if (!compatibleNames(candidateNameForSearch, `${result.title} ${result.snippet}`)) continue
        addFinding({
          section: 'businessOverview',
          key: 'search_candidate',
          statement: `A public search result mentions "${result.title}" (${result.url}). This is a candidate source and was not merged automatically.`,
          kind: 'inference',
          confidence: 'low',
          sourceId,
          verified: false,
          value: result.url,
          verificationStatus: 'inferred',
        })
      }
    }
  }

  // --- Extract facts from every accessible source ---------------------------
  const identityCandidates: { value: string; source: string; sourceUrl: string | null; verification: EvidenceVerificationStatus; date: string }[] = []
  if (lead.businessName) {
    identityCandidates.push({ value: lead.businessName, source: 'administrator record', sourceUrl: null, verification: 'strongly_supported', date: now })
  }
  const locationCandidates: { field: 'town' | 'county' | 'address' | 'area'; value: string; source: string; sourceUrl: string | null; date: string; verification: EvidenceVerificationStatus }[] = []
  const contactCandidates: ContactEvidence[] = []
  const openingHours: EvidenceValue[] = []
  const brand: BrandEvidence = {
    logoUrl: null,
    imageUrl: null,
    colors: [],
    images: [],
    websiteQuality: 'No readable website was found.',
    orderingExperience: 'unknown',
    improvements: [],
    sourceUrls: [],
  }
  const geo: LocationEvidence['coordinates'] | undefined = undefined
  let coordinates: LocationEvidence['coordinates'] | undefined = geo
  let deliveryCoverage: EvidenceValue | undefined
  let collection: EvidenceValue | undefined
  const cuisines = new Set<string>()

  addLocationCandidate(locationCandidates as never, 'town', lead.town, 'administrator record', null, now)
  addLocationCandidate(locationCandidates as never, 'county', lead.county, 'administrator record', null, now)
  addLocationCandidate(locationCandidates as never, 'area', lead.location, 'administrator record', null, now)
  addLocationCandidate(locationCandidates as never, 'town', lead.town, 'administrator record', null, now)
  if (lead.location) {
    const mention = findLocationMention(lead.location)
    if (mention && mention.kind !== 'area') addLocationCandidate(locationCandidates as never, mention.kind, mention.value, 'administrator record', null, now)
  }
  addLocationCandidate(locationCandidates as never, 'address', lead.shoppingMall, 'administrator record', null, now)
  if (lead.channels.length) {
    for (const channel of lead.channels) {
      // Only direct contact channels count as contact evidence. A website or a
      // social profile is an identity source, not a way to reach the owner.
      if (!['phone', 'whatsapp', 'email'].includes(channel.kind)) continue
      const value = channel.normalized || channel.value
      const kind = channel.kind
      const normalized = kind === 'phone' || kind === 'whatsapp' ? normalisePhone(value) : kind === 'email' ? normaliseEmail(value) : value
      contactCandidates.push({
        kind,
        value: channel.value,
        normalized: normalized ?? value,
        source: 'administrator record',
        sourceUrl: null,
        researchDate: now,
        confidence: 'medium',
        verification: 'strongly_supported',
        note: 'Recorded by an administrator. A public contact detail is not marketing permission.',
      })
    }
  }

  for (const ctx of contexts) {
    const { result, sourceId, label } = ctx
    const sourceUrl = result.finalUrl ?? result.url
    const date = result.fetchedAt
    const isOfficial = result.sourceType === 'official_website'
    const verificationBase: EvidenceVerificationStatus = isOfficial ? 'verified' : 'strongly_supported'
    if (result.sourceType === 'official_website' || result.sourceType === 'public_directory' || result.sourceType === 'social_media') {
      if (!brand.sourceUrls.includes(sourceUrl)) brand.sourceUrls.push(sourceUrl)
      if (result.imageUrl && !brand.imageUrl) brand.imageUrl = result.imageUrl
      if (result.logoUrl && !brand.logoUrl) brand.logoUrl = result.logoUrl
      if (result.themeColor && /^#[0-9a-f]{3,8}$/i.test(result.themeColor) && !brand.colors.includes(result.themeColor)) brand.colors.push(result.themeColor)
      for (const image of ctx.result.images) {
        if (brand.images.length >= 12) break
        if (/logo|icon|badge|sprite/i.test(image.src)) continue
        if (!brand.images.includes(image.src)) brand.images.push(image.src)
      }
      for (const name of ctx.jsonLd.names) {
        const cleaned = cleanBusinessName(name)
        if (cleaned) identityCandidates.push({ value: cleaned, source: label, sourceUrl, verification: verificationBase, date })
      }
      if (result.siteName && result.sourceType !== 'social_media' && result.sourceType !== 'public_directory') {
        const cleaned = cleanBusinessName(result.siteName)
        if (cleaned && !GENERIC_SOURCE_NAMES.has(cleaned.toLowerCase())) identityCandidates.push({ value: cleaned, source: label, sourceUrl, verification: verificationBase, date })
      }
      if (result.title) {
        const cleaned = cleanBusinessName(result.title)
        if (cleaned) identityCandidates.push({ value: cleaned, source: `${label} title`, sourceUrl, verification: result.sourceType === 'social_media' ? 'strongly_supported' : verificationBase, date })
      }
      for (const cuisine of ctx.jsonLd.cuisines) cuisines.add(cuisine)
      for (const address of [ctx.jsonLd.address]) {
        if (address.town) addLocationCandidate(locationCandidates as never, 'town', address.town, `${label} structured data`, sourceUrl, date)
        if (address.county) addLocationCandidate(locationCandidates as never, 'county', address.county, `${label} structured data`, sourceUrl, date)
        if (address.street) addLocationCandidate(locationCandidates as never, 'address', address.street, `${label} structured data`, sourceUrl, date)
        if (address.mall) addLocationCandidate(locationCandidates as never, 'address', address.mall, `${label} structured data`, sourceUrl, date)
      }
      if (ctx.jsonLd.geo && !coordinates) {
        coordinates = { latitude: ctx.jsonLd.geo.latitude, longitude: ctx.jsonLd.geo.longitude, source: label, sourceUrl, researchDate: date }
      }
      // Text location mentions.
      const textForLocation = `${result.description} ${ctx.visibleText.slice(0, 6000)}`
      const mention = findLocationMention(textForLocation)
      if (mention) {
        addLocationCandidate(locationCandidates as never, mention.kind === 'area' ? 'area' : mention.kind, mention.value, label, sourceUrl, date)
        addFinding({
          section: 'businessOverview',
          key: `location_evidence_${sourceId.slice(0, 6)}`,
          statement: `Location wording "${mention.value}" appears in ${label}: "${mention.snippet.slice(0, 220)}".`,
          kind: 'fact',
          confidence: 'medium',
          sourceId,
          verified: false,
          value: mention.value,
          verificationStatus: verificationBase,
        })
      }
      const addressMatch = textForLocation.match(/\b(?:Address|Location|Located at|Find us at|Visit us at)\s*[:\-]?\s*([^.\n]{5,120})/i)
      if (addressMatch) {
        addLocationCandidate(locationCandidates as never, 'address', addressMatch[1].trim(), `${label} address text`, sourceUrl, date)
      }
      if (/\b(deliver(y|ies|ed)|delivery)\b/i.test(textForLocation) && !deliveryCoverage) {
        const snippet = textForLocation.match(/.{0,80}\bdeliver(y|ies|ed|y)\b.{0,100}/i)?.[0]?.trim() ?? 'Delivery wording present.'
        deliveryCoverage = { value: 'Delivery mentioned; exact coverage was not confirmed.', source: label, sourceUrl, researchDate: date, confidence: 'low', verification: 'inferred', note: snippet.slice(0, 220) }
      }
      if (/\b(collection|pick\s*up|pickup|collect)\b/i.test(textForLocation) && !collection) {
        collection = { value: 'Collection or pickup mentioned.', source: label, sourceUrl, researchDate: date, confidence: 'low', verification: 'inferred' }
      }
      // Menu items from structured data.
      for (const item of ctx.jsonLd.menuItems.slice(0, 40)) {
        const cleaned = item.replace(/\s+/g, ' ').trim()
        if (!cleaned || cleaned.length > 120) continue
        const matched = FOOD_PRODUCTS.find((product) => product.patterns.some((pattern) => pattern.test(cleaned)))
        productCandidates.push({
          key: matched?.key ?? `item:${cleaned.toLowerCase()}`,
          name: cleaned,
          evidence: `Structured menu item in ${label}.`,
          sourceUrl,
          verification: 'verified',
          sourceRank: 5,
        })
      }
      detectProductsFromText(
        `${result.title} ${result.description} ${ctx.visibleText.slice(0, 12000)} ${ctx.jsonLd.cuisines.join(' ')} ${ctx.jsonLd.menuItems.join(' ')}`,
        label,
        sourceUrl,
        date,
        verificationBase,
        isOfficial ? 4 : 3,
        productCandidates,
      )
      // Contacts observed on the source.
      const phones = new Set<string>()
      for (const raw of [...ctx.jsonLd.phones, ...result.phones, ...result.telLinks, ...result.whatsappNumbers]) {
        const phone = normalisePhone(raw)
        if (phone) phones.add(phone)
      }
      // Re-scan visible text for phones that did not have a tel: link.
      for (const match of ctx.visibleText.matchAll(/(?:\+?254|0)[17]\d{8}\b/g)) {
        const phone = normalisePhone(match[0])
        if (phone) phones.add(phone)
      }
      for (const phone of phones) {
        const isWhatsApp = result.whatsappNumbers.some((raw) => normalisePhone(raw) === phone) || Boolean(result.telLinks.length) === false
        contactCandidates.push({
          kind: isWhatsApp && result.whatsappNumbers.length ? 'whatsapp' : 'phone',
          value: phone,
          normalized: phone,
          source: label,
          sourceUrl,
          researchDate: date,
          confidence: isOfficial ? 'high' : 'medium',
          verification: isOfficial ? 'verified' : 'strongly_supported',
          note: 'Observed in public source. Not assumed to be authorised for marketing.',
        })
        if (isWhatsApp && result.whatsappNumbers.length) {
          contactCandidates.push({
            kind: 'phone',
            value: phone,
            normalized: phone,
            source: label,
            sourceUrl,
            researchDate: date,
            confidence: 'medium',
            verification: isOfficial ? 'verified' : 'strongly_supported',
            note: 'Observed in public source.',
          })
        }
      }
      const emails = new Set<string>()
      for (const raw of [...ctx.jsonLd.emails, ...result.emails]) {
        const email = normaliseEmail(raw)
        if (email) emails.add(email)
      }
      for (const email of emails) {
        contactCandidates.push({
          kind: 'email',
          value: email,
          normalized: email,
          source: label,
          sourceUrl,
          researchDate: date,
          confidence: isOfficial ? 'high' : 'medium',
          verification: isOfficial ? 'verified' : 'strongly_supported',
          note: 'Observed in public source. Not assumed to be authorised for marketing.',
        })
      }
      if (ctx.jsonLd.hours.length) {
        for (const hours of ctx.jsonLd.hours.slice(0, 5)) {
          if (!openingHours.some((entry) => entry.value === hours)) openingHours.push({ value: hours, source: label, sourceUrl, researchDate: date, confidence: isOfficial ? 'high' : 'medium', verification: isOfficial ? 'verified' : 'strongly_supported' })
        }
      } else {
        const hoursMatch = ctx.visibleText.match(/\b(?:open(?:ing)?\s+(?:hours|daily|today)|hours)\s*[:\-]?\s*([^.]{4,100})/i)
        if (hoursMatch && !openingHours.length) openingHours.push({ value: hoursMatch[1].trim(), source: label, sourceUrl, researchDate: date, confidence: 'low', verification: 'inferred' })
      }
      if (isOfficial) {
        const lower = ctx.html.toLowerCase()
        const mobile = /<meta[^>]+name\s*=\s*["']viewport["']/i.test(ctx.html)
        const menu = /\b(menu|our food|catalog|products)\b/.test(lower)
        const order = /\b(order online|add to cart|checkout|place (an )?order|order now)\b/.test(lower)
        const prices = /(?:kes|ksh|sh)\s?\d[\d,]*|\b\d{2,4}\s?(?:kes|ksh)\b/i.test(ctx.visibleText)
        brand.websiteQuality = `Reachable official website: ${mobile ? 'mobile viewport present' : 'no mobile viewport'}, ${menu ? 'menu wording present' : 'no menu wording'}, ${order ? 'online ordering wording present' : 'no online ordering wording'}, ${prices ? 'prices visible' : 'no prices visible'}.`
        brand.orderingExperience = order ? 'online ordering signals present' : 'no online ordering observed'
        if (!order) brand.improvements.push('Add online ordering with cart and checkout.')
        if (!mobile) brand.improvements.push('Use a mobile-first layout.')
        if (!prices) brand.improvements.push('Publish clear prices or quotation guidance.')
        if (!menu) brand.improvements.push('Add a categorised menu with photographs.')
      }
    }
  }

  // --- Resolve identity -----------------------------------------------------
  let identityName: string | null = null
  let identitySource: string | null = null
  let identityConfidence: Confidence | null = null
  if (identityCandidates.length) {
    // Prefer a public source name when the administrator supplied none; keep a
    // recorded name when it is compatible with public sources.
    const ranked = [...identityCandidates].sort((a, b) => rankVerification(b.verification) - rankVerification(a.verification))
    const adminCandidate = identityCandidates.find((entry) => entry.source === 'administrator record')
    const best = ranked[0]
    // Check for genuine conflicts among names.
    const uniqueNames: { value: string; source: string; sourceUrl: string | null }[] = []
    for (const candidate of identityCandidates) {
      if (!uniqueNames.some((entry) => compatibleNames(entry.value, candidate.value))) {
        if (uniqueNames.length === 0 || !uniqueNames.some((entry) => compatibleNames(entry.value, candidate.value))) uniqueNames.push({ value: candidate.value, source: candidate.source, sourceUrl: candidate.sourceUrl })
      }
    }
    const conflictingNames = identityCandidates.filter((entry) => !compatibleNames(entry.value, best.value))
    if (conflictingNames.length && conflictingNames.some((entry) => !compatibleNames(entry.value, adminCandidate?.value ?? best.value))) {
      addConflict('name', identityCandidates.map((entry) => ({ value: entry.value, source: entry.source, sourceUrl: entry.sourceUrl })))
    }
    if (adminCandidate) {
      identityName = adminCandidate.value
      identitySource = adminCandidate.source
      identityConfidence = 'high'
    } else {
      identityName = best.value
      identitySource = best.source
      identityConfidence = best.verification === 'verified' ? 'high' : best.verification === 'strongly_supported' ? 'medium' : 'low'
    }
  } else {
    // Derive a probable name from a social handle, clearly marked inferred.
    for (const channel of socialChannels) {
      const derived = nameFromHandle(channel.value)
      if (derived) {
        identityName = derived
        identitySource = `Derived from ${channel.kind} handle (inferred)`
        identityConfidence = 'low'
        break
      }
    }
  }

  // --- Resolve locations ----------------------------------------------------
  const conflictFields = new Set(conflicts.map((entry) => entry.field))
  const resolveField = (field: 'town' | 'county' | 'address' | 'area'): EvidenceValue | undefined => {
    const entries = locationCandidates.filter((entry) => entry.field === field)
    if (!entries.length) return undefined
    const values: { value: string; source: string; sourceUrl: string | null }[] = []
    for (const entry of entries) {
      if (values.some((existing) => compatibleLocations(existing.value, entry.value))) continue
      values.push({ value: entry.value, source: entry.source, sourceUrl: entry.sourceUrl })
    }
    if (values.length > 1) {
      addConflict(field === 'town' || field === 'county' ? field : 'location', entries.map((entry) => ({ value: entry.value, source: entry.source, sourceUrl: entry.sourceUrl })))
      conflictFields.add(field === 'town' || field === 'county' ? field : 'location')
      return undefined
    }
    // Prefer public evidence over the admin record when compatible, because it
    // is independently observed, but keep the admin's more specific value if present.
    const publicEntry = entries.find((entry) => entry.source !== 'administrator record')
    const chosen = publicEntry ?? entries[0]
    const verification = entries.some((entry) => entry.source !== 'administrator record' && entry.source.startsWith('Official website')) ? 'verified' : entries.some((entry) => entry.source !== 'administrator record') ? 'strongly_supported' : 'strongly_supported'
    return {
      value: chosen.value,
      source: chosen.source,
      sourceUrl: chosen.sourceUrl,
      researchDate: chosen.date,
      confidence: verification === 'verified' ? 'high' : 'medium',
      verification,
    }
  }
  const townEvidence = conflictFields.has('town') ? undefined : resolveField('town')
  const countyEvidence = conflictFields.has('county') ? undefined : resolveField('county')
  const addressEvidence = conflictFields.has('location') ? undefined : resolveField('address')
  const areaEvidence = conflictFields.has('location') ? undefined : resolveField('area')
  let countryEvidence: EvidenceValue | undefined
  for (const ctx of contexts) {
    if (ctx.jsonLd.address.country) {
      countryEvidence = { value: ctx.jsonLd.address.country, source: `${ctx.label} structured data`, sourceUrl: ctx.result.finalUrl ?? ctx.result.url, researchDate: ctx.result.fetchedAt, confidence: 'medium', verification: 'verified' }
      break
    }
  }
  if (!countryEvidence && (townEvidence || countyEvidence || lead.county || lead.town)) {
    countryEvidence = { value: 'Kenya', source: 'Inferred from Kenyan location evidence', sourceUrl: null, researchDate: now, confidence: 'medium', verification: 'inferred' }
  }
  if (countyEvidence?.value) {
    const mapped = COUNTY_BY_TOWN[normaliseLocationValue(countyEvidence.value)] ?? COUNTY_BY_TOWN[normaliseLocationValue(townEvidence?.value ?? '')]
    if (mapped && normaliseLocationValue(mapped) !== normaliseLocationValue(countyEvidence.value) && compatibleLocations(mapped, countyEvidence.value)) {
      // Keep the explicit county value; mapping is only a recognition helper.
    }
  }
  const location: LocationEvidence = {
    country: countryEvidence,
    county: countyEvidence,
    town: townEvidence,
    neighbourhood: areaEvidence && areaEvidence.value !== townEvidence?.value ? areaEvidence : undefined,
    shoppingMall: lead.shoppingMall ? { value: lead.shoppingMall, source: 'administrator record', sourceUrl: null, researchDate: now, confidence: 'medium', verification: 'strongly_supported' } : undefined,
    address: addressEvidence,
    coordinates: coordinates ?? undefined,
    deliveryCoverage,
    collection,
    conflicts,
  }

  // --- Resolve contacts -----------------------------------------------------
  const contacts: ContactEvidence[] = []
  const seenContacts = new Set<string>()
  for (const contact of contactCandidates) {
    const key = `${contact.kind}:${contact.normalized}`
    if (seenContacts.has(key)) continue
    seenContacts.add(key)
    contacts.push(contact)
  }

  // --- Resolve products -----------------------------------------------------
  const bestByKey = new Map<string, ProductCandidate>()
  for (const candidate of productCandidates) {
    const key = candidate.key
    const existing = bestByKey.get(key)
    if (!existing) {
      bestByKey.set(key, candidate)
      continue
    }
    if (rankVerification(candidate.verification) > rankVerification(existing.verification) || (rankVerification(candidate.verification) === rankVerification(existing.verification) && candidate.sourceRank > existing.sourceRank)) {
      // Keep existing evidence snippet when compatible, but take the stronger verification/name.
      bestByKey.set(key, { ...candidate, evidence: `${candidate.evidence} Also seen in ${existing.evidence}`.slice(0, 500) })
    }
  }
  const confirmedProducts: ConfirmedProduct[] = [...bestByKey.values()]
    .filter((entry) => entry.verification === 'verified' || entry.verification === 'strongly_supported')
    .map((entry) => ({ name: entry.name, evidence: entry.evidence.slice(0, 400), sourceUrl: entry.sourceUrl, verification: entry.verification }))
    .slice(0, 30)
  const productKeys = [...new Set([...bestByKey.values()].map((entry) => entry.key))]
  // Category comes from admin category first, then food evidence.
  const categoryFromLead = lead.category
  let demoCategory = categoryFromLead ? mapLeadCategoryToDemo(categoryFromLead) : null
  if (!demoCategory) {
    const fromProducts = categoryFromProductKeys(productKeys.map((key) => (key.startsWith('item:') ? FOOD_PRODUCTS.find((p) => p.patterns.some((pattern) => pattern.test(key.slice(5))))?.key ?? '' : key)).filter(Boolean))
    if (fromProducts) demoCategory = fromProducts
  }
  if (!demoCategory && cuisines.size) {
    const cuisineText = [...cuisines].join(' ').toLowerCase()
    const matched = FOOD_PRODUCTS.find((product) => product.patterns.some((pattern) => pattern.test(cuisineText)))
    if (matched) demoCategory = matched.category
  }
  if (!demoCategory && identityName) {
    const matched = FOOD_PRODUCTS.find((product) => product.patterns.some((pattern) => pattern.test(identityName ?? '')))
    if (matched) demoCategory = matched.category
  }
  const inferredProducts: InferredProduct[] = []
  if (!confirmedProducts.length && demoCategory) {
    for (const product of FOOD_PRODUCTS.filter((entry) => entry.category === demoCategory).slice(0, 3)) {
      inferredProducts.push({ name: product.label, reason: `Typical for a ${demoCategory} business; not observed on a public source.`, verification: 'inferred' })
    }
  }
  const allProducts = [...new Set([...confirmedProducts.map((p) => p.name), ...inferredProducts.map((p) => p.name)])]

  // --- Findings with evidence status ---------------------------------------
  if (identityName) {
    const identityVerified = identityCandidates.some((entry) => entry.source !== 'administrator record' && compatibleNames(entry.value, identityName!) && entry.verification === 'verified')
    addFinding({
      section: 'businessOverview',
      key: 'identity_evidence',
      statement: `Business identity: ${identityName}. Source: ${identitySource ?? 'unknown'}.`,
      kind: identityCandidates.length ? 'fact' : 'inference',
      confidence: identityConfidence ?? 'low',
      sourceId: identityCandidates.length ? contexts.find((ctx) => identitySource?.includes(ctx.label) || identitySource?.includes(ctx.result.sourceType.replace(/_/g, ' ')) || identitySource?.includes(ctx.label))?.sourceId ?? options.recordSourceId : options.recordSourceId,
      verified: identityVerified,
      value: identityName,
      verificationStatus: identityVerified ? 'verified' : identityCandidates.length ? 'strongly_supported' : 'inferred',
      conflictNote: conflicts.find((entry) => entry.field === 'name') ? conflicts.find((entry) => entry.field === 'name')!.values.map((v) => `${v.value} (${v.source})`).join(' vs ') : null,
    })
  } else {
    addFinding({
      section: 'businessOverview',
      key: 'identity_missing',
      statement: 'No business name was recorded or discovered. A public source or the owner must establish the identity before a preview can be accurate.',
      kind: 'missing',
      confidence: 'high',
      sourceId: options.recordSourceId,
      verified: false,
      verificationStatus: 'unknown',
    })
  }
  if (location.conflicts?.length) {
    for (const conflict of location.conflicts) {
      addFinding({
        section: 'businessOverview',
        key: `conflicting_${conflict.field}`,
        statement: `Conflicting ${conflict.field} evidence: ${conflict.values.map((entry) => `"${entry.value}" (${entry.source})`).join(' vs ')}. Neither value was chosen silently.`,
        kind: 'inference',
        confidence: 'medium',
        sourceId: null,
        verified: false,
        value: conflict.values.map((entry) => entry.value).join(' | '),
        verificationStatus: 'conflicting',
        conflictNote: conflict.values.map((entry) => `${entry.value} — ${entry.source}`).join('; '),
      })
    }
  }
  if (townEvidence || countyEvidence || addressEvidence) {
    const locationSource = townEvidence ?? countyEvidence ?? addressEvidence!
    addFinding({
      section: 'businessOverview',
      key: 'location_evidence',
      statement: `Location evidence: ${[addressEvidence?.value, townEvidence?.value, countyEvidence?.value].filter(Boolean).join(', ')}. Source: ${locationSource.source}.`,
      kind: 'fact',
      confidence: locationSource.confidence,
      sourceId: contexts.find((ctx) => ctx.label === locationSource.source || locationSource.source.startsWith(ctx.label))?.sourceId ?? options.recordSourceId,
      verified: locationSource.verification === 'verified',
      value: [addressEvidence?.value, townEvidence?.value, countyEvidence?.value].filter(Boolean).join(', '),
      verificationStatus: locationSource.verification,
    })
  } else if (!location.conflicts?.length) {
    addFinding({
      section: 'businessOverview',
      key: 'location_missing',
      statement: 'No reliable location evidence was found in the recorded data or accessible public sources. No address was invented.',
      kind: 'missing',
      confidence: 'high',
      sourceId: null,
      verified: false,
      verificationStatus: 'unknown',
    })
  }
  for (const product of confirmedProducts) {
    addFinding({
      section: 'businessOverview',
      key: `product_${product.name.toLowerCase().replace(/[^a-z0-9]+/g, '_')}`,
      statement: `Product evidence: ${product.name} — ${product.evidence}`,
      kind: 'fact',
      confidence: product.verification === 'verified' ? 'high' : 'medium',
      sourceId: options.recordSourceId,
      verified: product.verification === 'verified',
      value: product.name,
      verificationStatus: product.verification,
    })
  }
  if (inferredProducts.length) {
    addFinding({
      section: 'businessOverview',
      key: 'products_inferred',
      statement: `Inferred product list (not confirmed): ${inferredProducts.map((p) => p.name).join(', ')}. ${inferredProducts[0]?.reason ?? ''}`,
      kind: 'inference',
      confidence: 'low',
      sourceId: null,
      verified: false,
      value: inferredProducts.map((p) => p.name).join(', '),
      verificationStatus: 'inferred',
    })
  }
  if (!confirmedProducts.length) {
    addFinding({
      section: 'businessOverview',
      key: 'products_missing',
      statement: 'No products were confirmed from the recorded data or accessible public sources. Category-typical items are labelled inferred only.',
      kind: 'missing',
      confidence: 'high',
      sourceId: null,
      verified: false,
      verificationStatus: 'unknown',
    })
  }
  for (const contact of contacts) {
    addFinding({
      section: 'salesIntelligence',
      key: `contact_${contact.kind}_${contact.normalized?.replace(/[^a-z0-9]/gi, '_') ?? contact.value.toLowerCase().replace(/[^a-z0-9]+/g, '_')}`.slice(0, 100),
      statement: `Contact evidence: ${contact.kind} ${contact.value} from ${contact.source}. Not assumed to be marketing permission.`,
      kind: 'fact',
      confidence: contact.confidence,
      sourceId: contexts.find((ctx) => ctx.label === contact.source)?.sourceId ?? options.recordSourceId,
      verified: contact.verification === 'verified',
      value: contact.value,
      verificationStatus: contact.verification,
    })
  }
  if (openingHours.length) {
    addFinding({
      section: 'businessOverview',
      key: 'opening_hours',
      statement: `Opening hours evidence: ${openingHours.map((entry) => `${entry.value} (${entry.source})`).join('; ')}.`,
      kind: openingHours.every((entry) => entry.verification === 'inferred') ? 'inference' : 'fact',
      confidence: openingHours.some((entry) => entry.verification === 'verified') ? 'high' : 'medium',
      sourceId: contexts[0]?.sourceId ?? options.recordSourceId,
      verified: openingHours.some((entry) => entry.verification === 'verified'),
      value: openingHours.map((entry) => entry.value).join('; '),
      verificationStatus: openingHours.some((entry) => entry.verification === 'verified') ? 'verified' : openingHours.every((entry) => entry.verification === 'inferred') ? 'inferred' : 'strongly_supported',
    })
  }

  // --- Website suitability --------------------------------------------------
  const snapshot = options.websiteSnapshot
  const websiteReachable = Boolean(snapshot?.reachable)
  const hasOrdering = Boolean(snapshot?.reachable && (snapshot.signals.cartDetected || snapshot.signals.checkoutDetected || snapshot.signals.orderOnlineDetected))
  const websiteSuitable = Boolean(
    snapshot?.reachable &&
      snapshot.signals.mobileViewport &&
      snapshot.signals.menuDetected &&
      hasOrdering &&
      (snapshot.signals.phoneDetected || snapshot.signals.addressDetected || snapshot.signals.contactDetected),
  )


  const website = {
    reachable: websiteReachable,
    hasOrdering,
    suitable: websiteSuitable,
    quality: brand.websiteQuality,
    orderingExperience: brand.orderingExperience,
    improvements: brand.improvements,
    sourceUrl: snapshot?.requestedUrl ?? lead.websiteUrl ?? null,
    finalUrl: snapshot?.finalUrl ?? null,
    httpStatus: snapshot?.httpStatus ?? null,
    accessedAt: snapshot?.fetchedAt ?? null,
    limitation: snapshot && !snapshot.reachable ? snapshot.limitations[0] ?? 'The website could not be read.' : null,
  }

  // --- Duplicate check across other leads -----------------------------------
  let duplicateLeadId: string | null = null
  const strongIdentifiers = contacts
    .filter((entry) => ['phone', 'whatsapp', 'email'].includes(entry.kind) && entry.normalized)
    .map((entry) => ({ kind: entry.kind, value: entry.normalized as string }))
  if (strongIdentifiers.length || lead.websiteDomain) {
    const clauses: string[] = []
    const params: unknown[] = []
    if (lead.websiteDomain) {
      clauses.push('l.website_domain = ?')
      params.push(lead.websiteDomain)
    }
    for (const identifier of strongIdentifiers) {
      clauses.push('EXISTS (SELECT 1 FROM lead_contact_channels c WHERE c.lead_id = l.id AND c.normalized = ?)')
      params.push(identifier.value)
    }
    if (clauses.length) {
      const row = await first<{ id: string }>(
        db,
        `SELECT l.id FROM leads l WHERE l.id <> ? AND l.archived_at IS NULL AND (${clauses.join(' OR ')}) LIMIT 1`,
        lead.id,
        ...params,
      )
      if (row) duplicateLeadId = row.id
    }
  }
  if (!duplicateLeadId && lead.websiteDomain) {
    const row = await first<{ id: string }>(
      db,
      "SELECT id FROM leads WHERE id <> ? AND website_domain = ? AND website_domain IS NOT NULL AND archived_at IS NULL LIMIT 1",
      lead.id,
      lead.websiteDomain,
    )
    if (row) duplicateLeadId = row.id
  }

  // --- Qualification ---
  const identityEstablished = Boolean(identityName && identityName.trim().length >= 2)
  const foodIdentity = Boolean(
    lead.category ||
      confirmedProducts.length > 0 ||
      cuisines.size > 0 ||
      FOOD_IDENTITY_PATTERN.test(`${identityName ?? ''} ${lead.description} ${adminText} ${brand.sourceUrls.join(' ')}`),
  )
  const nonFoodEvidence = NON_FOOD_PATTERN.test(`${identityName ?? ''} ${lead.description} ${adminText}`) && !confirmedProducts.length && !lead.category
  const productsUnderstood = confirmedProducts.length > 0 || lead.offeringLabels.length > 0
  const locationKnown = Boolean(addressEvidence || townEvidence || countyEvidence || areaEvidence || lead.shoppingMall)
  const hasContact = contacts.length > 0
  const criticalConflicts = conflicts.filter((entry) => ['name', 'town', 'county', 'location'].includes(entry.field))

  let qualification: QualificationStatus = 'needs_more_research'
  let qualificationReason = ''
  if (duplicateLeadId) {
    qualification = 'duplicate'
    qualificationReason = `Another lead (${duplicateLeadId}) shares a strong identifier (phone, email, website or social profile). It was not duplicated or merged automatically.`
  } else if (nonFoodEvidence) {
    qualification = 'not_suitable'
    qualificationReason = 'The available evidence describes a non-food business, so a food-ordering website is not suitable.'
  } else if (websiteSuitable) {
    qualification = 'already_has_website'
    qualificationReason = 'The business already has a reachable mobile website with a menu, online ordering and contact details. A new website may not add enough value.'
  } else if (criticalConflicts.length) {
    qualification = 'needs_clarification'
    qualificationReason = `Conflicting evidence needs a person to confirm: ${criticalConflicts.map((entry) => entry.field).join(', ')}. No conflicting value was chosen silently.`
  } else if (!foodIdentity) {
    qualification = 'needs_more_research'
    qualificationReason = 'Could not establish that this is a food business from the available evidence. No food category was invented.'
  } else if (!identityEstablished) {
    qualification = 'needs_more_research'
    qualificationReason = 'The business identity is not established yet. Add a public profile, website, phone or business name.'
  } else if (!productsUnderstood) {
    qualification = 'needs_more_research'
    qualificationReason = 'No products were confirmed or recorded, so a preview menu could not be accurate yet.'
  } else if (!locationKnown) {
    qualification = 'needs_more_research'
    qualificationReason = 'The location is not sufficiently established. Add an area, map link or public source with location evidence.'
  } else if (!hasContact) {
    qualification = 'needs_more_research'
    qualificationReason = 'No contact channel was found or recorded. Add a phone, WhatsApp, email or social profile.'
  } else {
    qualification = 'qualified'
    qualificationReason = `The business is a food business with an established identity, evidence-backed products (${confirmedProducts.map((p) => p.name).slice(0, 5).join(', ')}), location evidence and at least one contact channel.`
  }

  // If the source was inaccessible and there are no products, say so honestly.
  if (qualification === 'needs_more_research' && sourceFailures.length && !confirmedProducts.length) {
    qualificationReason = `${qualificationReason} Source access failed: ${sourceFailures[0]}`
  }

  // Quality score (0–100) and confidence.
  let qualityScore = 0
  if (identityEstablished) qualityScore += 20
  if (productsUnderstood) qualityScore += 20
  if (locationKnown) qualityScore += 20
  if (hasContact) qualityScore += 15
  if (primarySourcesOk) qualityScore += 15
  if (!criticalConflicts.length) qualityScore += 10
  const confidence: Confidence = qualityScore >= 70 ? 'high' : qualityScore >= 45 ? 'medium' : 'low'

  const uncertainFindings = findings
    .filter((finding) => ['inferred', 'unknown', 'conflicting'].includes(finding.verificationStatus) && finding.kind !== 'fact')
    .slice(0, 20)
    .map((finding) => ({ key: finding.key, statement: finding.statement, verification: finding.verificationStatus, sourceId: finding.sourceId }))

  // A compact summary used by the dashboard and preview generator.
  const summary: Record<string, unknown> = {
    identity: identityName,
    identitySource,
    category: demoCategory,
    confirmedProducts: confirmedProducts.map((p) => p.name),
    inferredProducts: inferredProducts.map((p) => p.name),
    location: location,
    contacts: contacts.map((c) => ({ kind: c.kind, value: c.value, source: c.source, verification: c.verification })),
    brand,
    openingHours,
    website,
    duplicateLeadId,
    sourcesRead: contexts.map((ctx) => ({ label: ctx.label, status: ctx.result.status, httpStatus: ctx.result.httpStatus, finalUrl: ctx.result.finalUrl, fetchedAt: ctx.result.fetchedAt })),
    sourceFailures,
    qualification,
    qualificationReason,
  }

  return {
    sources,
    findings,
    sourceFailures,
    profile: {
      qualification,
      qualificationReason,
      identityName,
      identitySource,
      identityConfidence,
      category: categoryFromLead ?? null,
      demoCategory,
      confirmedProducts,
      inferredProducts,
      allProducts,
      location,
      contacts,
      brand,
      summary,
      confidence,
      qualityScore,
      uncertainFindings,
      conflicts,
      openingHours,
      website,
    },
  }
}

export function mapLeadCategoryToDemo(category: string | null | undefined): string | null {
  const c = (category ?? '').toLowerCase()
  if (!c) return null
  if (c.includes('pizza')) return 'pizza'
  if (c.includes('chicken') || c.includes('fast')) return 'chicken'
  if (c.includes('shawarma')) return 'shawarma'
  if (c.includes('nyama') || c.includes('bbq') || c.includes('choma') || c.includes('barbecue')) return 'nyama-choma'
  if (c.includes('bakery') || c.includes('bread')) return 'bakery'
  if (c.includes('cake')) return 'cake-studio'
  if (c.includes('pastry') || c.includes('cupcake') || c.includes('doughnut') || c.includes('donut')) return 'pastry'
  if (c.includes('cafe') || c.includes('coffee') || c.includes('dessert')) return 'cafe'
  if (c.includes('burger')) return 'burger'
  if (c.includes('restaurant') || c.includes('takeaway') || c.includes('other')) return 'restaurant'
  return null
}

/** Adds newly observed public channels to the lead without touching permissions. */
export async function syncDiscoveredChannels(db: D1Database, leadId: string, contacts: ContactEvidence[]): Promise<number> {
  let added = 0
  const now = nowIso()
  for (const contact of contacts) {
    if (!['phone', 'whatsapp', 'email'].includes(contact.kind) || !contact.normalized) continue
    if (contact.source === 'administrator record') continue
    try {
      const changes = await db
        .prepare(
          `INSERT OR IGNORE INTO lead_contact_channels (id, lead_id, kind, value, normalized, is_primary, verified, created_at)
           VALUES (?, ?, ?, ?, ?, 0, ?, ?)`,
        )
        .bind(newId(), leadId, contact.kind, contact.value.slice(0, 320), contact.normalized, contact.verification === 'verified' ? 1 : 0, now)
        .run()
      added += changes.meta?.changes ?? 0
    } catch {
      // Ignore per-channel insert errors.
    }
  }
  return added
}
