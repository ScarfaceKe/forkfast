// Turns a real website audit and verified business information into a short,
// personalised sales plan and introduction. The wording is chosen by the
// observed classification; it never claims a missing feature that the audit
// observed, and it does not insult an existing website.
import type {
  SalesPriority,
  SalesScenario,
  WebsiteAuditDto,
} from '../../shared/screenshot-intelligence'

export interface SalesContext {
  businessName: string
  branch: string | null
  town: string | null
  county: string | null
  location: string | null
  shoppingMall: string | null
  previewUrl: string | null
}

export interface SalesPlan {
  scenario: SalesScenario
  priority: SalesPriority
  strategy: string
  introText: string
  outreachRecommended: boolean
}

const signOff = '— My Restaurant, online ordering websites for food businesses'

function placeOf(ctx: SalesContext): string {
  const pieces = [ctx.branch, ctx.shoppingMall, ctx.town, ctx.county].filter(
    (value): value is string => Boolean(value && value.trim()),
  )
  return [...new Set(pieces.map((value) => value.trim()))].slice(0, 2).join(', ')
}

function displayName(ctx: SalesContext): string {
  const name = ctx.businessName.trim() || 'your restaurant'
  const place = ctx.branch && !name.toLowerCase().includes(ctx.branch.toLowerCase()) ? ctx.branch : ''
  return place ? `${name} - ${place}` : name
}

function domainOf(audit: WebsiteAuditDto): string {
  for (const candidate of [audit.finalUrl, audit.requestedUrl]) {
    if (!candidate) continue
    try {
      return new URL(candidate).hostname.replace(/^www\./i, '')
    } catch {
      // Try the next URL.
    }
  }
  return 'your website'
}

function listPhrase(items: string[]): string {
  const clean = items.map((item) => item.trim()).filter(Boolean)
  if (!clean.length) return ''
  if (clean.length === 1) return clean[0]
  return `${clean.slice(0, -1).join(', ')} and ${clean[clean.length - 1]}`
}

function previewLine(previewUrl: string | null): string {
  return previewUrl ? `I built a website for your business with an example menu and online ordering that takes M-Pesa: ${previewUrl}` : ''
}

function markerPhrase(audit: WebsiteAuditDto): string {
  const design = audit.designAssessment as { legacyMarkers?: unknown }
  const markers = Array.isArray(design.legacyMarkers)
    ? design.legacyMarkers.filter((entry): entry is string => typeof entry === 'string')
    : []
  const phrases: string[] = []
  for (const marker of markers) {
    if (/copyright year/i.test(marker)) phrases.push(`an older copyright year (${marker.replace(/^copyright year\s*/i, '')})`)
    else if (/table-based/i.test(marker)) phrases.push('an older table-based page layout')
    else if (/<font>/i.test(marker)) phrases.push('obsolete font tags')
    else if (/<center>|marquee|frameset/i.test(marker)) phrases.push('older page markup')
  }
  if (!phrases.length) return 'older design signs in the public page code'
  return listPhrase(phrases)
}

/**
 * Scenario A-F plus the honest "could not inspect" case. The message is built
 * from the observed audit only.
 */
export function buildSalesPlan(audit: WebsiteAuditDto, ctx: SalesContext): SalesPlan {
  const name = displayName(ctx)
  const place = placeOf(ctx)
  const domain = domainOf(audit)
  const preview = previewLine(ctx.previewUrl)
  const where = place ? ` in ${place}` : ''
  const ordering = audit.orderingAssessment as {
    menuAvailable?: boolean
    addToCart?: boolean
    checkout?: boolean
    onlineOrdering?: boolean
  }
  const missing = audit.missingFeatures.filter(Boolean)
  const weaknesses = audit.weaknesses.filter(Boolean)
  const firstMissing = missing[0]
  const missingSentence = missing.length ? `The main gap I noticed is ${listPhrase(missing.slice(0, 2).map((item) => item.toLowerCase()))}.` : ''

  if (audit.classification === 'strong_online_ordering') {
    return {
      scenario: 'excellent_online_ordering',
      priority: 'unsuitable',
      strategy: 'The website already has menu, cart, checkout and online-ordering signals. Do not suggest a rebuild or invent weaknesses. Leave outreach off unless a real gap is found.',
      outreachRecommended: false,
      introText: `Hello ${name} team,\n\nI had a look at ${domain}${where}. Your website already has an online ordering flow with menu browsing, add-to-cart and checkout, so I would not suggest replacing it. If you ever need help with a specific improvement, I am happy to help — no sales pitch.\n\n${signOff}`,
    }
  }

  if (audit.classification === 'could_not_be_inspected') {
    return {
      scenario: 'could_not_inspect',
      priority: 'medium',
      strategy: 'The website could not be inspected. Do not claim it is poor or missing anything. A person should review the site before outreach; the introduction makes no quality claims.',
      outreachRecommended: true,
      introText: `Hello ${name} team,\n\nI tried to look at ${domain}${where} before reaching out, but the site could not be inspected reliably. I have not made any judgment about its design or ordering. ${preview ? `${preview} ` : ''}If you are open to it, I would be glad to learn what you need and share ideas that fit ${ctx.businessName || 'your business'}.\n\n${signOff}`,
    }
  }

  if (audit.classification === 'no_website_discovered') {
    return {
      scenario: 'no_website',
      priority: 'high',
      strategy: 'No website URL was found in the submitted information. Introduce My Restaurant as a way to establish a professional online-ordering presence using the verified name, menu and location. Do not claim the business definitely has no website elsewhere.',
      outreachRecommended: true,
      introText: `Hello ${name} team,\n\nI came across ${ctx.businessName || name}${where} and saw you do not have a website yet. I built one for you with an example menu and online ordering that takes M-Pesa${ctx.previewUrl ? `: ${ctx.previewUrl}` : ''}.\n\nSetup is KSh 5,000 and it is KSh 5,000 a month after that. The first payment is KSh 10,000 (setup plus the first month). Have a look and tell me what you think.\n\n${signOff}`,
    }
  }

  if (audit.classification === 'outdated_website') {
    return {
      scenario: 'outdated_website',
      priority: 'high',
      strategy: 'The public HTML shows genuine older-design markers. Mention the specific observed signs, not an insult, and focus on a modern mobile-friendly layout and easier ordering.',
      outreachRecommended: true,
      introText: `Hello ${name} team,\n\nI had a look at ${domain}${where}. The site gives customers your details, but I noticed ${markerPhrase(audit)}. A modern, mobile-friendly layout could make it easier for customers to browse your menu and order. ${preview}\n\nWould you be open to a quick look?\n\n${signOff}`,
    }
  }

  if (audit.classification === 'mobile_usability_problems') {
    return {
      scenario: 'poor_mobile_experience',
      priority: 'high',
      strategy: 'The audit observed no mobile viewport tag. Discuss making smartphone browsing and ordering easier, without claiming a visual review that was not done.',
      outreachRecommended: true,
      introText: `Hello ${name} team,\n\nI had a look at ${domain}${where}. The site loads, but the public pages do not include a mobile viewport setting, so phones may show the desktop layout. A mobile-friendly ordering page could make it easier for customers to browse and order on their phones. ${preview}\n\nWould that be useful to look at?\n\n${signOff}`,
    }
  }

  if (audit.classification === 'lacks_online_ordering') {
    const menuSeen = ordering.menuAvailable || audit.strengths.some((entry) => /menu/i.test(entry))
    const saw = menuSeen ? 'I could see menu or business information' : 'I could see information about the business'
    return {
      scenario: 'website_without_ordering',
      priority: 'high',
      strategy: 'The site is reachable but no cart, checkout or online-ordering wording was observed. Explain the opportunity to add direct menu browsing, cart, checkout and online ordering. Do not claim it lacks anything that was not observed as missing.',
      outreachRecommended: true,
      introText: `Hello ${name} team,\n\nI had a look at ${domain}${where}. ${saw}, but I could not find a way for customers to add items to a cart and check out online. ${preview}. It shows how direct online ordering could work with an example menu and delivery or collection.\n\nWould you be open to taking a look?\n\n${signOff}`,
    }
  }

  if (audit.classification === 'difficult_ordering_experience') {
    const missingOrder: string[] = []
    if (!ordering.addToCart) missingOrder.push('add-to-cart')
    if (!ordering.checkout) missingOrder.push('checkout')
    if (!ordering.onlineOrdering) missingOrder.push('online-order step')
    return {
      scenario: 'difficult_ordering_experience',
      priority: 'high',
      strategy: 'Some ordering wording was observed, but the full cart and checkout path was not. Describe the observed gap accurately and suggest a simpler ordering path.',
      outreachRecommended: true,
      introText: `Hello ${name} team,\n\nI had a look at ${domain}${where}. Some ordering options appear on the site, but I could not find ${missingOrder.length ? listPhrase(missingOrder) : 'the full cart and checkout path'} in the public pages. A simpler ordering flow could reduce steps for customers. ${preview}\n\nWould that be worth a look?\n\n${signOff}`,
    }
  }

  if (audit.classification === 'incomplete_business_information') {
    return {
      scenario: 'incomplete_business_information',
      priority: 'medium',
      strategy: 'The site has some ordering or info signals but is missing business details observed in the audit. Mention only the actual missing details.',
      outreachRecommended: true,
      introText: `Hello ${name} team,\n\nI had a look at ${domain}${where}. ${missingSentence} A cleaner ordering page could also collect your menu and customer orders in one place. ${preview}\n\nIf useful, I can show you what could be improved without changing your brand.\n\n${signOff}`,
    }
  }

  // reasonably_good: respect the site and only mention a genuine observed gap.
  const hasGap = missing.length > 0 || weaknesses.length > 0
  return {
    scenario: 'good_website',
    priority: hasGap ? 'medium' : 'low',
    strategy: hasGap
      ? 'The website is reasonably good and covers the basics. Respect what exists and mention only the genuine observed gap, if any.'
      : 'The website is reasonably good and no genuine gap was observed. Keep the lead low priority and do not invent weaknesses.',
    outreachRecommended: hasGap,
    introText: hasGap
      ? `Hello ${name} team,\n\nI had a look at ${domain}${where}. Your site already covers the basics well. ${firstMissing ? `One thing I noticed is ${firstMissing.toLowerCase()}. ` : ''}${preview ? `I built a website with an example menu, online ordering and M-Pesa that could sit alongside it: ${ctx.previewUrl}` : ''}\n\nNo pressure at all — happy to share more if it is useful.\n\n${signOff}`
      : `Hello ${name} team,\n\nI had a look at ${domain}${where}. Your site already covers the essentials well, so I would not suggest a rebuild or invent problems. If you ever want help with a specific improvement, I am happy to help — no pressure.\n\n${signOff}`,
  }
}
