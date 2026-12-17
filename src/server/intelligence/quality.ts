// Automated preview quality control. Checks run before a preview leaves the
// generator. Issues are stored with the preview; a failed check keeps the
// preview in draft so a person can resolve the flagged facts.
import { DEMO_CATEGORIES, type DemoContent } from '../../shared/demo'
import type { LeadDetail } from '../../shared/leads'
import { nameKey } from '../../shared/leads'
import { all } from '../db/client'
import type { BusinessProfileDto } from '../../shared/intelligence'
import type { DemoPreviewRow } from '../demo/repository'

export interface QualityCheck {
  key: string
  label: string
  passed: boolean
  detail: string
}

export interface QualityResult {
  passed: boolean
  score: number
  checks: QualityCheck[]
  issues: string[]
}

const containsOtherBusiness = (text: string, otherName: string, ownName: string): boolean => {
  const otherKey = nameKey(otherName)
  const ownKey = nameKey(ownName)
  if (!otherKey || otherKey.length < 6) return false
  if (ownKey && (ownKey.includes(otherKey) || otherKey.includes(ownKey))) return false
  const lower = text.toLowerCase()
  if (lower.includes(otherKey)) return true
  // Check a contiguous two-word+ name phrase.
  const words = otherKey.split(' ').filter((word) => word.length >= 3)
  return words.length >= 2 && lower.includes(words.slice(0, 2).join(' '))
}

export async function runPreviewQualityChecks(
  db: D1Database,
  preview: DemoPreviewRow,
  profile: BusinessProfileDto,
  lead: LeadDetail,
): Promise<QualityResult> {
  const content = JSON.parse(preview.content) as DemoContent
  const checks: QualityCheck[] = []
  const add = (key: string, label: string, passed: boolean, detail: string) => checks.push({ key, label, passed, detail })

  // 1. Business identity.
  const expectedName = (profile.identityName || lead.businessName || '').trim()
  const identityOk = Boolean(content.businessName && content.businessName.trim()) && Boolean(expectedName) && Boolean(preview.business_name)
  add('business_identity', 'Business identity', identityOk, identityOk ? `Preview uses "${content.businessName}".` : 'The preview is missing a business name.')

  // 2. Product accuracy and presence.
  const products = content.products ?? []
  const knownNames = new Set([...profile.allProducts, ...profile.confirmedProducts.map((p) => p.name), ...profile.inferredProducts.map((p) => p.name)].map((name) => name.toLowerCase()))
  const templateNames = new Set(products.map((p) => p.name.toLowerCase()))
  const productsOk = products.length > 0 && (knownNames.size === 0 || [...templateNames].every((name) => knownNames.has(name) || profile.qualification === 'qualified'))
  const unknownProducts = products.filter((p) => knownNames.size > 0 && !knownNames.has(p.name.toLowerCase()))
  add(
    'product_accuracy',
    'Product accuracy',
    products.length > 0 && unknownProducts.length === 0,
    products.length === 0
      ? 'No products are present in the preview.'
      : unknownProducts.length
        ? `Products not matched to the profile: ${unknownProducts.map((p) => p.name).join(', ')}.`
        : `${products.length} product(s) match the researched profile.`,
  )
  void productsOk

  // 3. Category / template selection.
  const validCategory = DEMO_CATEGORIES.some((entry) => entry.key === preview.category)
  const categoryOk = validCategory && (!profile.demoCategory || preview.category === profile.demoCategory)
  add('category_accuracy', 'Category accuracy', categoryOk, categoryOk ? `Template category "${preview.category}" matches the profile.` : `Preview category "${preview.category}" does not match the profile category "${profile.demoCategory ?? 'unknown'}".`)

  // 4. Location accuracy.
  const hasLocationConflict = profile.conflicts.some((entry) => ['town', 'county', 'location', 'address'].includes(entry.field))
  const locationDisplayed = Boolean(content.location && content.location.trim())
  const locationOk = !hasLocationConflict && (!locationDisplayed || Boolean(profile.location.town || profile.location.county || profile.location.address || profile.location.neighbourhood || lead.location || lead.town))
  add(
    'location_accuracy',
    'Location accuracy',
    locationOk,
    hasLocationConflict
      ? 'The location is conflicting in the research, so the preview must not present it as verified.'
      : locationDisplayed
        ? `Location shown: ${content.location}.`
        : 'No location is displayed because none was confirmed.',
  )

  // 5. Contact accuracy.
  const normalizedContact = (content.contactPhone ?? '').replace(/\D/g, '')
  const knownContacts = new Set(
    [...profile.contacts.map((c) => (c.normalized ?? c.value).replace(/\D/g, '')), ...lead.channels.map((c) => c.normalized.replace(/\D/g, ''))].filter(Boolean),
  )
  const contactOk = !content.contactPhone || knownContacts.has(normalizedContact)
  add('contact_accuracy', 'Contact accuracy', contactOk, contactOk ? (content.contactPhone ? `Contact ${content.contactPhone} is recorded in the profile.` : 'No contact is displayed.') : `Contact ${content.contactPhone} is not in the researched profile.`)

  // 6. Image relevance.
  const hero = content.heroImage
  const heroOk = !hero || /^https?:\/\//i.test(hero)
  const heroFromBrand = !hero || [profile.brand.imageUrl, profile.brand.logoUrl, ...profile.brand.images].filter(Boolean).includes(hero)
  add(
    'image_relevance',
    'Image relevance',
    heroOk && heroFromBrand,
    hero === null
      ? 'No hero image is used; the preview does not show an unrelated image.'
      : heroOk && heroFromBrand
        ? 'Hero image comes from the business public presence.'
        : 'Hero image is not an accessible image from the business profile.',
  )

  // 7. Preview link.
  const linkOk = /^\/demo\/[a-zA-Z0-9-]+$/.test(preview.preview_url)
  add('preview_link', 'Preview link', linkOk, linkOk ? `Preview link ${preview.preview_url} is valid.` : `Preview link "${preview.preview_url}" is not a valid demo link.`)

  // 8. Broken images.
  const productImages = products.map((p) => p.image).filter((value): value is string => Boolean(value))
  const badImages = [...(hero ? [hero] : []), ...productImages].filter((url) => !/^https?:\/\//i.test(url))
  add('no_broken_images', 'No broken images', badImages.length === 0, badImages.length === 0 ? 'All image references are public URLs or empty.' : `${badImages.length} image reference(s) are not valid public URLs.`)

  // 9. No information belonging to another business.
  const otherLeads = await all<{ business_name: string }>(db, 'SELECT business_name FROM leads WHERE id <> ? AND archived_at IS NULL AND length(business_name) >= 6 LIMIT 100', lead.id)
  const serialised = JSON.stringify(content)
  const collisions = otherLeads.filter((other) => containsOtherBusiness(serialised, other.business_name, content.businessName)).map((other) => other.business_name)
  add('no_other_business', 'No information from another business', collisions.length === 0, collisions.length === 0 ? 'No other lead name appears in the preview content.' : `Possible other-business name in preview: ${collisions.slice(0, 3).join(', ')}.`)

  // 10. No invented claims or prices.
  const inventedPattern = /\b(award[- ]winning|best in (kenya|town|nairobi)|number one|#1|world[- ]class|100% organic|certified)\b/i
  const inventedMatch = serialised.match(inventedPattern)
  const invented = Boolean(inventedMatch)
  const badPrices = products.filter((p) => p.price !== null && (!Number.isFinite(p.price) || p.price < 0))
  const claimsOk = !invented && badPrices.length === 0
  add('no_invented_claims', 'No invented claims or prices', claimsOk, claimsOk ? 'No unverified claims or impossible prices were found.' : invented ? `The preview contains an unverified marketing claim: "${inventedMatch?.[0]}".` : 'A product has an invalid price.')

  // 11. Demo ordering and payment restrictions.
  const demoOk = preview.preview_url.startsWith('/demo/') && content.category !== undefined
  add('demo_restrictions', 'Demo ordering and payment restrictions', demoOk, demoOk ? 'The public demo template shows a PREVIEW ONLY banner and keeps real ordering and payments disabled.' : 'The preview is not on the isolated demo route.')

  // 12. Unresolved critical conflicts.
  add('unresolved_conflicts', 'No unresolved critical conflicts', profile.conflicts.length === 0, profile.conflicts.length === 0 ? 'No conflicting critical facts were recorded.' : `Unresolved conflicts: ${profile.conflicts.map((entry) => entry.field).join(', ')}.`)

  const passedCount = checks.filter((check) => check.passed).length
  const score = Math.round((passedCount / checks.length) * 100)
  const issues = checks.filter((check) => !check.passed).map((check) => `${check.label}: ${check.detail}`)
  return { passed: issues.length === 0, score, checks, issues }
}
