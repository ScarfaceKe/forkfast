// Transparent digital-readiness methodology (forkfast-readiness-v1).
//
// The score is a weighted checklist, not a model opinion. Each criterion has a
// fixed maximum and its points are recorded with the evidence that awarded
// them, so anyone can recompute the total by hand. When there is no evidence to
// judge a criterion, it earns zero and the report says so instead of guessing.
//
// Weights (total 100):
//   20  website availability and reachability
//   20  online ordering capability
//   15  product presentation
//   10  mobile experience
//   10  contact and location information
//   10  ordering convenience (hours, delivery, collection)
//   15  business-specific ordering fit
//
// The readiness score is deliberately separate from opportunity, sales
// qualification and communication permission.
import type { LeadDetail } from '../../shared/leads'
import type {
  AssessmentCriterion,
  Confidence,
  OpportunityLevel,
  ReadinessAssessmentDto,
  WebsiteSnapshot,
} from '../../shared/research'
import type { OrderingResolution } from './knowledge'

export const METHODOLOGY_VERSION = 'forkfast-readiness-v1'

const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value))

export interface AssessmentInput {
  lead: LeadDetail
  snapshot: WebsiteSnapshot | null
  ordering: OrderingResolution
  sourceCount: number
  verifiedFactCount: number
}

export interface AssessmentResult {
  assessment: ReadinessAssessmentDto
  /** Recommendation only; a manually recorded status is never overwritten. */
  recommendedWebsiteStatus: 'none' | 'has' | 'needs_improvement' | 'unknown'
  recommendationReason: string
}

function websiteCriterion(input: AssessmentInput): AssessmentCriterion {
  const { lead, snapshot } = input
  const max = 20
  if (snapshot?.reachable) {
    return { key: 'website_availability', label: 'Website availability', weight: max, points: max, evidence: `The supplied website responded (HTTP ${snapshot.httpStatus}).` }
  }
  if (snapshot && !snapshot.reachable) {
    return { key: 'website_availability', label: 'Website availability', weight: max, points: 4, evidence: `A website URL is recorded but could not be read: ${snapshot.limitations[0] ?? 'no response'}.` }
  }
  if (lead.websiteStatus === 'has' || lead.websiteStatus === 'needs_improvement') {
    return { key: 'website_availability', label: 'Website availability', weight: max, points: 4, evidence: `A website is recorded as "${lead.websiteStatus.replace(/_/g, ' ')}" but no URL was available to inspect.` }
  }
  if (lead.websiteStatus === 'none') {
    return { key: 'website_availability', label: 'Website availability', weight: max, points: 0, evidence: 'The administrator recorded that this business has no website.' }
  }
  return { key: 'website_availability', label: 'Website availability', weight: max, points: 0, evidence: 'Website presence is unknown and no public evidence was read.' }
}

function orderingCriterion(input: AssessmentInput): AssessmentCriterion {
  const { snapshot } = input
  const max = 20
  if (!snapshot?.reachable) {
    return { key: 'online_ordering', label: 'Online ordering capability', weight: max, points: 0, evidence: 'No public ordering flow could be observed.' }
  }
  const { signals } = snapshot
  if (signals.checkoutDetected && signals.cartDetected && signals.orderOnlineDetected) {
    return { key: 'online_ordering', label: 'Online ordering capability', weight: max, points: max, evidence: 'A cart, checkout and online-order wording were all present in the public HTML. The flow was not completed in this stage.' }
  }
  if (signals.cartDetected || signals.checkoutDetected || signals.orderOnlineDetected) {
    return { key: 'online_ordering', label: 'Online ordering capability', weight: max, points: 9, evidence: 'Some ordering wording was present, but all three of cart, checkout and order-online signals were not found.' }
  }
  return { key: 'online_ordering', label: 'Online ordering capability', weight: max, points: 0, evidence: 'No cart, checkout or online-order wording was found in the public HTML.' }
}

function productCriterion(input: AssessmentInput): AssessmentCriterion {
  const { snapshot } = input
  const max = 15
  if (!snapshot?.reachable) {
    return { key: 'product_presentation', label: 'Product presentation', weight: max, points: 0, evidence: 'No website content was read.' }
  }
  const { signals } = snapshot
  let points = 0
  const reasons: string[] = []
  if (signals.menuDetected) {
    points += 5
    reasons.push('menu or product wording')
  }
  if (signals.pricesVisible) {
    points += 5
    reasons.push('visible prices')
  }
  if (signals.imageCount >= 3) {
    points += 5
    reasons.push(`${signals.imageCount} images`)
  } else if (signals.imageCount > 0) {
    points += 2
    reasons.push(`${signals.imageCount} image${signals.imageCount === 1 ? '' : 's'}`)
  }
  return {
    key: 'product_presentation',
    label: 'Product presentation',
    weight: max,
    points: clamp(points, 0, max),
    evidence: reasons.length ? `Observed: ${reasons.join(', ')}.` : 'No menu wording, prices or product images were found.',
  }
}

function mobileCriterion(input: AssessmentInput): AssessmentCriterion {
  const max = 10
  if (!input.snapshot?.reachable) {
    return { key: 'mobile_experience', label: 'Mobile experience', weight: max, points: 0, evidence: 'No website was read, so mobile behaviour was not assessed.' }
  }
  return input.snapshot.signals.mobileViewport
    ? { key: 'mobile_experience', label: 'Mobile experience', weight: max, points: max, evidence: 'A mobile viewport meta tag is present. Rendering was not tested on a device.' }
    : { key: 'mobile_experience', label: 'Mobile experience', weight: max, points: 3, evidence: 'No mobile viewport meta tag was found, which usually means the desktop layout is served to phones.' }
}

function contactCriterion(input: AssessmentInput): AssessmentCriterion {
  const max = 10
  if (!input.snapshot?.reachable) {
    return { key: 'contact_information', label: 'Contact and location', weight: max, points: 0, evidence: 'Contact details were not observable without reading the website.' }
  }
  const { signals } = input.snapshot
  let points = 0
  const found: string[] = []
  if (signals.phoneDetected) {
    points += 5
    found.push('a phone link or Kenyan number')
  }
  if (signals.addressDetected) {
    points += 5
    found.push('location wording')
  }
  return {
    key: 'contact_information',
    label: 'Contact and location',
    weight: max,
    points,
    evidence: found.length ? `Observed: ${found.join(' and ')}.` : 'No phone link or location wording was found.',
  }
}

function convenienceCriterion(input: AssessmentInput): AssessmentCriterion {
  const max = 10
  const { snapshot } = input
  if (!snapshot?.reachable) {
    return { key: 'ordering_convenience', label: 'Ordering convenience', weight: max, points: 0, evidence: 'Hours and fulfilment information could not be read.' }
  }
  const { signals } = snapshot
  let points = 0
  const found: string[] = []
  if (signals.hoursDetected) {
    points += 5
    found.push('opening hours')
  }
  if (signals.deliveryDetected || signals.collectionDetected) {
    points += 5
    found.push(signals.deliveryDetected && signals.collectionDetected ? 'delivery and collection' : signals.deliveryDetected ? 'delivery' : 'collection')
  }
  return {
    key: 'ordering_convenience',
    label: 'Ordering convenience',
    weight: max,
    points,
    evidence: found.length ? `Observed: ${found.join(', ')}.` : 'No opening-hours or fulfilment information was found.',
  }
}

function fitCriterion(input: AssessmentInput): AssessmentCriterion {
  const { snapshot, ordering, lead } = input
  const max = 15
  const madeToOrder = ordering.customFields.length > 0
  if (!snapshot?.reachable) {
    return {
      key: 'ordering_fit',
      label: 'Business-specific ordering fit',
      weight: max,
      points: 0,
      evidence: madeToOrder
        ? `This business needs made-to-order requests (${ordering.customFields.slice(0, 3).join(', ')}), and no ordering flow exists to collect them.`
        : 'No ordering flow exists to compare with what this business sells.',
    }
  }
  const { signals } = snapshot
  if (madeToOrder) {
    const requestPath = signals.formCount > 0 || signals.contactDetected
    const points = requestPath ? 7 : 0
    return {
      key: 'ordering_fit',
      label: 'Business-specific ordering fit',
      weight: max,
      points,
      evidence: requestPath
        ? 'A form or contact route exists, but the specific custom-order fields this business needs were not observed.'
        : 'This business takes custom orders, yet no request form or contact route was found on the site.',
    }
  }
  const points = signals.cartDetected && signals.checkoutDetected ? max : signals.orderOnlineDetected ? 8 : signals.menuDetected ? 4 : 0
  return {
    key: 'ordering_fit',
    label: 'Business-specific ordering fit',
    weight: max,
    points,
    evidence:
      points === max
        ? `The site offers a cart and checkout, which fits ready-made ${lead.category ? lead.category.replace(/_/g, ' ') : 'food'} ordering.`
        : points > 0
          ? 'The site presents food but does not provide a complete ready-made ordering flow.'
          : 'The site does not offer an ordering route that fits this business.',
  }
}

function confidenceFor(input: AssessmentInput): Confidence {
  if (input.snapshot?.reachable && input.verifiedFactCount >= 2) return 'high'
  if (input.snapshot?.reachable || input.verifiedFactCount >= 2) return 'medium'
  return 'low'
}

export function assessDigitalReadiness(input: AssessmentInput): AssessmentResult {
  const criteria = [
    websiteCriterion(input),
    orderingCriterion(input),
    productCriterion(input),
    mobileCriterion(input),
    contactCriterion(input),
    convenienceCriterion(input),
    fitCriterion(input),
  ]
  const total = criteria.reduce((sum, criterion) => sum + criterion.points, 0)
  const confidence = confidenceFor(input)
  const unknownWithoutEvidence = !input.snapshot && input.lead.websiteStatus === 'unknown'
  const insufficientEvidence = unknownWithoutEvidence
  const readinessScore = insufficientEvidence ? null : clamp(total, 0, 100)

  let opportunity: OpportunityLevel
  let reason: string

  if (insufficientEvidence) {
    opportunity = 'insufficient'
    reason =
      'Website status is unknown and no website was supplied, so there is not enough evidence to judge the digital opportunity. A search provider is not configured, and a failed search would not prove that no website exists.'
  } else if (!input.snapshot?.reachable && input.lead.websiteStatus === 'none') {
    opportunity = 'high'
    reason = 'The business has no website, so every part of the ordering journey would be new. This is a website opportunity, not evidence that the owner wants to buy.'
  } else if (!input.snapshot?.reachable) {
    opportunity = 'insufficient'
    reason = 'A website is recorded but could not be read, so its quality and ordering capability cannot be judged without human review.'
  } else if (readinessScore !== null && readinessScore < 45) {
    opportunity = 'high'
    reason = `The public site scores ${readinessScore}/100 on the documented readiness checklist, with the largest gaps in ordering and product presentation.`
  } else if (readinessScore !== null && readinessScore <= 70) {
    opportunity = 'medium'
    reason = `The site scores ${readinessScore}/100: it presents the business but leaves clear room to improve ordering and product presentation.`
  } else {
    opportunity = 'low'
    reason = `The site scores ${readinessScore}/100 and already covers ordering, product presentation and contact information, so a new website is a weaker fit.`
  }

  const recommendedWebsiteStatus: AssessmentResult['recommendedWebsiteStatus'] = input.lead.websiteStatus !== 'unknown'
    ? input.lead.websiteStatus
    : input.snapshot?.reachable
      ? total >= 75
        ? 'has'
        : 'needs_improvement'
      : 'unknown'

  const recommendationReason =
    input.lead.websiteStatus !== 'unknown'
      ? 'The administrator recorded this status; it is preserved and was not replaced by an unverified observation.'
      : input.snapshot?.reachable
        ? `Recommended from the public site only (readiness ${total}/100). The administrator should confirm it.`
        : 'No website URL was recorded and no search provider is configured, so the status stays unknown. A lack of evidence is not proof that no website exists.'

  return {
    assessment: {
      readinessScore,
      criteria,
      opportunity,
      opportunityReason: reason,
      confidence,
      methodology: METHODOLOGY_VERSION,
      insufficientEvidence,
      humanOverride: null,
    },
    recommendedWebsiteStatus,
    recommendationReason,
  }
}
