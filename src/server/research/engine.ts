// The research pipeline. It runs inside the durable job handler, never in a
// page request:
//   1. assemble recorded lead evidence (record, notes, attachments, socials)
//   2. read the supplied website, if any, with a bounded public HTML fetch
//   3. score digital readiness with the documented checklist
//   4. write findings with their source and confidence
//   5. prepare permission-aware drafts (never sent)
// Reports are stored as a new immutable version on every run.
import type {
  Confidence,
  DraftChannel,
  FindingKind,
  ReportSections,
  ResearchFindingDto,
  ResearchSourceDto,
  WebsiteSnapshot,
} from '../../shared/research'
import type { EvidenceVerificationStatus } from '../../shared/intelligence'
import { recordAudit } from '../audit/log'
import { readConfig } from '../config'
import { first, newId, nowIso, parseJson, run } from '../db/client'
import type { Env } from '../env'
import { assessDigitalReadiness } from './assess'
import { buildDrafts } from './drafts'
import { heroImageFor, resolveOrdering, resolveProducts } from './knowledge'
import { enhanceWithOpenAi } from './openai'
import { isAiProvidersUnavailable, routerConfigured } from '../ai'
import { inspectWebsite } from './website'
import {
  getLeadForResearch,
  getResearchJob,
  markJobFailed,
  markJobRunning,
  saveResearchReport,
  setJobProgress,
} from './repository'
import { runAutonomousResearch } from '../intelligence/run'

const businessModelLabel = (value: string): string =>
  ({
    ready_made: 'ready-made products',
    made_to_order: 'made-to-order products',
    both: 'both ready-made and made-to-order products',
    unknown: 'an unrecorded product model',
  })[value] ?? value

const push = (target: string[], value: string) => {
  if (value && !target.includes(value)) target.push(value)
}

interface FindingSeed {
  section: string
  key: string
  statement: string
  kind: FindingKind
  confidence: Confidence
  sourceId: string | null
  verified: boolean
  value?: string | null
  verificationStatus?: EvidenceVerificationStatus
  conflictNote?: string | null
  researchDate?: string | null
  reviewStatus?: ResearchFindingDto['reviewStatus']
  correctedValue?: string | null
  reviewedBy?: string | null
  reviewedAt?: string | null
}

export async function runResearchJob(env: Env, db: D1Database, researchJobId: string): Promise<{ reportId: string }> {
  const job = await getResearchJob(db, researchJobId)
  if (!job) throw new Error('Research request not found.')

  const lead = await getLeadForResearch(db, job.lead_id)
  if (!lead) throw new Error('The lead for this research request no longer exists.')

  // Leads created through the flexible intake run the multi-step autonomous
  // investigator and automatic preview pipeline on the same durable job.
  const autonomousRow = await first<{ autonomous: number }>(db, 'SELECT autonomous FROM leads WHERE id = ?', lead.id)
  if (autonomousRow?.autonomous) return runAutonomousResearch(env, db, researchJobId)

  const config = readConfig(env)
  if (config.ai.provider === 'openai' && !config.ai.configured && !routerConfigured(env)) {
    const message = 'AI_PROVIDER=openai is set but OPENAI_API_KEY is missing. Research cannot run until the key is added.'
    await markJobFailed(db, job.id, message)
    await recordAudit(db, {
      action: 'research.failed',
      entityType: 'research_job',
      entityId: job.id,
      outcome: 'failure',
      metadata: { leadId: job.lead_id, reason: 'ai_not_configured' },
    })
    throw new Error(message)
  }

  await markJobRunning(db, job.id)
  await run(
    db,
    "UPDATE leads SET status = 'research_in_progress', updated_at = ? WHERE id = ? AND status = 'research_pending'",
    nowIso(),
    job.lead_id,
  )

  try {
    const now = nowIso()
    const sources: ResearchSourceDto[] = []
    const findings: FindingSeed[] = []

    // --- Recorded evidence --------------------------------------------------
    const recordSource: ResearchSourceDto = {
      id: newId(),
      name: 'Lead record (administrator)',
      url: null,
      sourceType: 'admin_input',
      official: false,
      accessedAt: now,
      evidence: `Name, category, location, channels, notes and attachment metadata recorded for this lead. Products: ${
        lead.offeringLabels.join(', ') || 'none recorded'
      }. Website status: ${lead.websiteStatus}.`,
      confidence: 'high',
      verified: true,
    }
    sources.push(recordSource)

    findings.push({
      section: 'businessOverview',
      key: 'identity',
      statement: `${lead.businessName || 'This business'} is recorded as a ${lead.categoryLabel ?? 'food business'}${
        lead.town || lead.location ? ` in ${[lead.shoppingMall, lead.town, lead.location].filter(Boolean)[0]}` : ''
      }${lead.branch ? ` (${lead.branch})` : ''}.`,
      kind: 'fact',
      confidence: 'high',
      sourceId: recordSource.id,
      verified: true,
    })

    findings.push({
      section: 'businessOverview',
      key: 'business_model',
      statement: `Recorded product model: ${businessModelLabel(lead.businessModel)}.`,
      kind: lead.businessModel === 'unknown' ? 'missing' : 'fact',
      confidence: lead.businessModel === 'unknown' ? 'low' : 'high',
      sourceId: recordSource.id,
      verified: lead.businessModel !== 'unknown',
    })

    if (lead.notes.length) {
      const noteSource: ResearchSourceDto = {
        id: newId(),
        name: 'Administrator research notes',
        url: lead.notes.find((note) => note.sourceUrl)?.sourceUrl ?? null,
        sourceType: 'admin_input',
        official: false,
        accessedAt: now,
        evidence: lead.notes
          .slice(0, 5)
          .map((note) => note.body.slice(0, 160))
          .join(' | '),
        confidence: 'medium',
        verified: false,
      }
      sources.push(noteSource)
      findings.push({
        section: 'businessOverview',
        key: 'research_notes',
        statement: `${lead.notes.length} administrator research note${lead.notes.length === 1 ? '' : 's'} exist and were read as context, not as independently verified facts.`,
        kind: 'inference',
        confidence: 'medium',
        sourceId: noteSource.id,
        verified: false,
      })
    }

    if (lead.attachments.length) {
      const attachmentSource: ResearchSourceDto = {
        id: newId(),
        name: 'Uploaded business materials',
        url: null,
        sourceType: 'admin_document',
        official: false,
        accessedAt: now,
        evidence: lead.attachments
          .slice(0, 8)
          .map((attachment) => `${attachment.originalFilename} (${attachment.category}, ${attachment.contentType})`)
          .join(', '),
        confidence: 'medium',
        verified: false,
      }
      sources.push(attachmentSource)
      findings.push({
        section: 'demoPreparation',
        key: 'available_materials',
        statement: `${lead.attachments.length} file${lead.attachments.length === 1 ? '' : 's'} uploaded by the administrator are available for the demo and human review. File contents were not sent to an external service.`,
        kind: 'fact',
        confidence: 'high',
        sourceId: attachmentSource.id,
        verified: true,
      })
    }

    const orderingChannel = lead.channels.find((channel) => channel.kind === 'whatsapp' || channel.kind === 'phone')
    if (orderingChannel) {
      findings.push({
        section: 'salesIntelligence',
        key: 'ordering_channel_inference',
        statement: `${orderingChannel.kind === 'whatsapp' ? 'WhatsApp' : 'A phone number'} is recorded as a contact channel, so orders most likely arrive through it today. This is an inference from the recorded channel, not a statement by the owner.`,
        kind: 'inference',
        confidence: 'medium',
        sourceId: recordSource.id,
        verified: false,
      })
    }

    for (const channel of lead.channels.filter((entry) => ['instagram', 'facebook', 'tiktok'].includes(entry.kind))) {
      const socialSource: ResearchSourceDto = {
        id: newId(),
        name: `Recorded ${channel.kind} profile`,
        url: channel.kind === 'instagram' ? `https://instagram.com/${channel.value.replace(/^@/, '')}` : null,
        sourceType: 'social_media',
        official: false,
        accessedAt: now,
        evidence: `The administrator recorded ${channel.kind}: ${channel.value}. The profile was not fetched: login-gated or private social content is out of scope in this stage.`,
        confidence: 'low',
        verified: false,
      }
      sources.push(socialSource)
      findings.push({
        section: 'onlinePresence',
        key: `social_${channel.kind}`,
        statement: `A ${channel.kind} profile is recorded (${channel.value}) but its public content was not fetched or verified.`,
        kind: 'missing',
        confidence: 'low',
        sourceId: socialSource.id,
        verified: false,
      })
    }

    // --- Website audit ------------------------------------------------------
    await setJobProgress(db, job.id, 'auditing', lead.websiteUrl ? 'Reading the supplied website' : 'No website URL supplied')
    let snapshot: WebsiteSnapshot | null = null
    if (lead.websiteUrl) {
      snapshot = await inspectWebsite(lead.websiteUrl)
      const signals = snapshot.signals
      const observed = snapshot.reachable
        ? [
            signals.mobileViewport ? 'mobile viewport present' : 'no mobile viewport meta tag',
            signals.menuDetected ? 'menu wording present' : 'no menu wording',
            signals.pricesVisible ? 'prices visible' : 'no prices visible',
            signals.cartDetected ? 'cart wording present' : 'no cart wording',
            signals.checkoutDetected ? 'checkout wording present' : 'no checkout wording',
            signals.orderOnlineDetected ? 'online-order wording present' : 'no online-order wording',
            `${signals.imageCount} images`,
          ].join(', ')
        : `not readable: ${snapshot.limitations[0] ?? 'no response'}`
      const websiteSource: ResearchSourceDto = {
        id: newId(),
        name: `Website: ${lead.websiteDomain ?? lead.websiteUrl}`,
        url: snapshot.finalUrl ?? lead.websiteUrl,
        sourceType: 'official_website',
        official: true,
        accessedAt: snapshot.fetchedAt,
        evidence: observed,
        confidence: snapshot.reachable ? 'high' : 'low',
        verified: false,
      }
      sources.push(websiteSource)

      if (snapshot.reachable) {
        findings.push({
          section: 'onlinePresence',
          key: 'website_reachable',
          statement: `The recorded website responded (HTTP ${snapshot.httpStatus}) and ${snapshot.pages.length} page${snapshot.pages.length === 1 ? ' was' : 's were'} read.`,
          kind: 'fact',
          confidence: 'high',
          sourceId: websiteSource.id,
          verified: false,
        })
        const signalFacts: [string, boolean, string][] = [
          ['mobile_viewport', signals.mobileViewport, 'A mobile viewport meta tag was observed.'],
          ['menu_present', signals.menuDetected, 'Menu or product wording was observed on the public page.'],
          ['cart_present', signals.cartDetected, 'Cart wording was observed in the public HTML.'],
          ['checkout_present', signals.checkoutDetected, 'Checkout wording was observed in the public HTML.'],
          ['order_online', signals.orderOnlineDetected, 'Online-ordering wording was observed in the public HTML.'],
          ['contact_details', signals.phoneDetected || signals.addressDetected, 'Contact or location details were observed on the public page.'],
          ['opening_hours', signals.hoursDetected, 'Opening-hours wording was observed.'],
          ['delivery_or_collection', signals.deliveryDetected || signals.collectionDetected, 'Delivery or collection wording was observed.'],
        ]
        for (const [key, value, statement] of signalFacts) {
          findings.push({
            section: 'websiteAssessment',
            key,
            statement: value ? statement : statement.replace('was observed', 'was not observed'),
            kind: 'fact',
            confidence: value ? 'high' : 'medium',
            sourceId: websiteSource.id,
            verified: false,
          })
        }
        if (!signals.pricesVisible) {
          findings.push({
            section: 'businessOpportunities',
            key: 'prices_unavailable',
            statement: 'No prices were visible in the public HTML. Prices are unavailable in this report and were not invented.',
            kind: 'missing',
            confidence: 'high',
            sourceId: websiteSource.id,
            verified: false,
          })
        }
        if (!signals.mobileViewport) {
          findings.push({
            section: 'websiteAssessment',
            key: 'mobile_inference',
            statement: 'Without a viewport meta tag, phone visitors most likely receive the desktop layout. This is an inference from the markup, not a device test.',
            kind: 'inference',
            confidence: 'medium',
            sourceId: websiteSource.id,
            verified: false,
          })
        }
      } else {
        findings.push({
          section: 'websiteAssessment',
          key: 'website_unreadable',
          statement: `The recorded website could not be read: ${snapshot.limitations[0] ?? 'no response'}. No claim is made about its quality.`,
          kind: 'missing',
          confidence: 'high',
          sourceId: websiteSource.id,
          verified: false,
        })
      }
    } else {
      findings.push({
        section: 'onlinePresence',
        key: 'website_url_missing',
        statement:
          lead.websiteStatus === 'none'
            ? 'The administrator recorded that this business has no website, so no site was inspected.'
            : 'No website URL is recorded. A search provider is not configured, so the absence of a website was not established.',
        kind: lead.websiteStatus === 'none' ? 'fact' : 'missing',
        confidence: lead.websiteStatus === 'none' ? 'high' : 'low',
        sourceId: recordSource.id,
        verified: lead.websiteStatus === 'none',
      })
    }

    // Administrators may attach up to three extra public URLs to this run.
    const additional = parseJson<{ additionalUrls?: unknown }>(job.context, {}).additionalUrls
    const additionalUrls = Array.isArray(additional) ? additional.filter((entry): entry is string => typeof entry === 'string').slice(0, 3) : []
    for (const url of additionalUrls) {
      await setJobProgress(db, job.id, 'auditing', 'Reading an additional supplied URL')
      const extra = await inspectWebsite(url)
      sources.push({
        id: newId(),
        name: `Additional URL: ${new URL(url).hostname}`,
        url: extra.finalUrl ?? url,
        sourceType: 'admin_url',
        official: false,
        accessedAt: extra.fetchedAt,
        evidence: extra.reachable
          ? `Read ${extra.pages.length} page(s); HTTP ${extra.httpStatus}; ${extra.signals.menuDetected ? 'menu wording present' : 'no menu wording'}.`
          : `Could not be read: ${extra.limitations[0] ?? 'no response'}.`,
        confidence: extra.reachable ? 'medium' : 'low',
        verified: false,
      })
    }

    // Similar names are flagged, never merged.
    const nameKey = await first<{ name_key: string }>(db, 'SELECT name_key FROM leads WHERE id = ?', lead.id)
    const similar = nameKey?.name_key
      ? await first<{ n: number }>(db, 'SELECT COUNT(*) AS n FROM leads WHERE name_key = ? AND id <> ?', nameKey.name_key, lead.id)
      : null
    if ((similar?.n ?? 0) > 0) {
      findings.push({
        section: 'businessOverview',
        key: 'identity_ambiguity',
        statement: `${similar?.n} other lead${similar?.n === 1 ? '' : 's'} share this business name. Information has not been combined across them; confirm this is the intended branch.`,
        kind: 'inference',
        confidence: 'medium',
        sourceId: recordSource.id,
        verified: false,
      })
    }

    // --- Assessment ---------------------------------------------------------
    await setJobProgress(db, job.id, 'analysing', 'Scoring digital readiness')
    const products = resolveProducts(lead)
    const ordering = resolveOrdering(lead)
    const assessmentResult = assessDigitalReadiness({
      lead,
      snapshot,
      ordering,
      sourceCount: sources.length,
      verifiedFactCount: findings.filter((finding) => finding.kind === 'fact' && finding.verified).length,
    })
    const assessment = assessmentResult.assessment

    findings.push({
      section: 'evidenceSummary',
      key: 'no_search_provider',
      statement:
        'No search provider is configured, so search results and public directories were not consulted. A failed search would not have proven that no website exists.',
      kind: 'missing',
      confidence: 'high',
      sourceId: null,
      verified: false,
    })

    if (lead.websiteStatus === 'unknown') {
      findings.push({
        section: 'onlinePresence',
        key: 'website_status_preserved',
        statement: assessmentResult.recommendationReason,
        kind: 'inference',
        confidence: assessment.confidence,
        sourceId: snapshot?.reachable ? sources.find((source) => source.sourceType === 'official_website')?.id ?? null : recordSource.id,
        verified: false,
      })
    }

    // --- Optional central-router AI enhancement ----------------------------
    let usage: { requests: number; inputTokens: number; outputTokens: number; estimatedCostMicros: number } | null = null
    let aiSummary = ''
    let aiStrengths: string[] = []
    let aiWeaknesses: string[] = []
    let aiFeatures: string[] = []
    let aiRequirements: string[] = []
    let aiExplanation = ''
    let aiNextAction = ''
    let aiObjections: string[] = []
    let aiProvider: 'gemini' | 'groq' | null = null
    let aiModel: string | null = null
    const useAiRouter = routerConfigured(env)
    if (useAiRouter) {
      await setJobProgress(db, job.id, 'analysing', 'Asking the central free-only AI router')
      const enhanced = await enhanceWithOpenAi(env, db, lead, snapshot, { jobId: job.id })
      usage = enhanced.usage
      aiSummary = enhanced.summary
      aiStrengths = enhanced.strengths
      aiWeaknesses = enhanced.weaknesses
      aiFeatures = enhanced.recommendedFeatures
      aiRequirements = enhanced.orderingRequirements
      aiExplanation = enhanced.opportunityExplanation
      aiNextAction = enhanced.nextAction
      aiObjections = enhanced.objections
      aiProvider = enhanced.provider
      aiModel = enhanced.model
      findings.push({
        section: 'evidenceSummary',
        key: 'ai_provider',
        statement: `The summary and recommendations were written by ${enhanced.provider} (${enhanced.model}) from the evidence above through the free-only central AI router. The readiness score remains the documented checklist, and AI text is treated as inference until a person approves it.`,
        kind: 'inference',
        confidence: 'medium',
        sourceId: null,
        verified: false,
      })
    }

    // --- Report sections ----------------------------------------------------
    const strengths: string[] = []
    const weaknesses: string[] = []
    const missingOrdering: string[] = []
    const problems: string[] = []
    const improvements: string[] = []
    const limitations: string[] = []

    if (snapshot?.reachable) {
      const signals = snapshot.signals
      if (signals.mobileViewport) push(strengths, 'The site declares a mobile viewport, so it is intended for phone screens.')
      if (signals.menuDetected) push(strengths, 'Menu or product wording is present, giving customers a starting point.')
      if (signals.pricesVisible) push(strengths, 'Prices are visible on the public page.')
      if (signals.phoneDetected) push(strengths, 'A phone contact route is present.')
      if (signals.addressDetected) push(strengths, 'Location information is present.')
      if (signals.imageCount >= 3) push(strengths, `The page uses ${signals.imageCount} images, which can show the food.`)

      if (!signals.mobileViewport) {
        push(weaknesses, 'No mobile viewport meta tag was found; phone visitors likely see the desktop layout.')
        push(problems, 'The site is not set up for small screens.')
        push(improvements, 'Use a mobile-first layout with large tap targets.')
      }
      if (!signals.menuDetected) {
        push(weaknesses, 'No menu or product wording was found in the public HTML.')
        push(problems, 'Customers cannot tell what the business sells from the page.')
        push(improvements, 'Add a categorised product catalogue with photographs.')
      }
      if (!signals.pricesVisible) {
        push(weaknesses, 'No prices were visible.')
        push(problems, 'Customers must ask for prices.')
        push(improvements, 'Publish prices for fixed-price items and label custom items as quotation-based.')
      }
      if (!signals.cartDetected && !signals.checkoutDetected && !signals.orderOnlineDetected) {
        push(missingOrdering, 'No cart, checkout or online-order route was observed.')
        push(problems, 'Orders cannot be placed on the site.')
        push(improvements, 'Add cart, checkout and delivery or collection choices.')
      }
      if (!signals.hoursDetected) push(weaknesses, 'Opening hours were not found.')
      if (!signals.deliveryDetected && !signals.collectionDetected) push(weaknesses, 'Delivery or collection arrangements were not explained.')
      limitations.push(...snapshot.limitations)
    } else if (lead.websiteStatus === 'none') {
      push(strengths, 'No website URL is recorded, so there is no legacy ordering flow to migrate.')
      push(weaknesses, 'There is no website to present products, prices or ordering.')
      push(missingOrdering, 'No online ordering route exists.')
      push(problems, 'Every order arrives through a person or a social channel.')
      push(improvements, 'Build a mobile-first catalogue with cart, checkout and delivery or collection.')
    } else {
      limitations.push(assessmentResult.recommendationReason)
    }

    for (const entry of aiStrengths) push(strengths, entry)
    for (const entry of aiWeaknesses) push(weaknesses, entry)
    for (const entry of aiFeatures) push(ordering.features, entry)
    for (const entry of aiRequirements) push(ordering.requirements, entry)
    for (const entry of aiObjections) push(problems, entry)

    const hero = heroImageFor(lead)
    if (!hero) {
      findings.push({
        section: 'demoPreparation',
        key: 'hero_image_missing',
        statement: 'No suitable photograph has been uploaded, so no hero image can be recommended. A photograph must be obtained before a demo is built.',
        kind: 'missing',
        confidence: 'high',
        sourceId: null,
        verified: false,
      })
    } else {
      findings.push({
        section: 'demoPreparation',
        key: 'hero_image',
        statement: `A suitable uploaded image exists: ${hero.description}. A person must approve it before it is used.`,
        kind: 'fact',
        confidence: 'high',
        sourceId: sources.find((source) => source.sourceType === 'admin_document')?.id ?? recordSource.id,
        verified: true,
      })
    }

    const socials = lead.channels
      .filter((channel) => ['instagram', 'facebook', 'tiktok'].includes(channel.kind))
      .map((channel) => ({ kind: channel.kind, value: channel.value }))

    const verifiedFacts = findings.filter((finding) => finding.kind === 'fact').length
    const inferences = findings.filter((finding) => finding.kind === 'inference').length
    const missing = findings.filter((finding) => finding.kind === 'missing').length

    const nextAction =
      aiNextAction ||
      (assessment.opportunity === 'insufficient'
        ? 'Review the recorded website status manually, or add a public URL, then run research again.'
        : lead.permission.status === 'not_obtained'
          ? 'Record communication permission before any outreach, then review the drafts and send one manually.'
          : 'Review and approve the report, then send an approved draft manually.')

    const sections: ReportSections = {
      businessOverview: {
        name: lead.businessName,
        category: lead.categoryLabel ?? lead.category ?? 'Food business',
        location: [lead.location, lead.town, lead.county].filter(Boolean).join(', '),
        branch: lead.branch,
        businessModel: businessModelLabel(lead.businessModel),
        products: products.products,
        summary:
          aiSummary ||
          `${lead.businessName || 'This business'} is a ${(lead.categoryLabel ?? 'food business').toLowerCase()}${
            lead.town ? ` in ${lead.town}` : ''
          }, recorded with ${businessModelLabel(lead.businessModel)}. ${products.note}`,
      },
      onlinePresence: {
        websiteStatus: lead.websiteStatus,
        recommendedWebsiteStatus: assessmentResult.recommendedWebsiteStatus,
        recommendationReason: assessmentResult.recommendationReason,
        websiteUrl: lead.websiteUrl,
        websiteReachable: snapshot ? snapshot.reachable : null,
        socialProfiles: socials,
        publicInformation: [
          lead.location ? `Location: ${lead.location}` : '',
          lead.shoppingMall ? `Mall: ${lead.shoppingMall}` : '',
          lead.description ? `Administrator description: ${lead.description}` : '',
        ].filter(Boolean),
      },
      websiteAssessment: {
        strengths,
        weaknesses,
        missingOrdering,
        mobileExperience: snapshot?.reachable
          ? snapshot.signals.mobileViewport
            ? 'A mobile viewport is declared. Rendering on a real device was not tested.'
            : 'No mobile viewport was declared. This is a markup observation, not a device test.'
          : 'Not assessed: no readable website.',
        productPresentation: snapshot?.reachable
          ? `${snapshot.signals.menuDetected ? 'Menu wording present' : 'No menu wording'}, ${
              snapshot.signals.pricesVisible ? 'prices visible' : 'no prices visible'
            }, ${snapshot.signals.imageCount} images.`
          : 'Not assessed: no readable website.',
        limitations,
      },
      opportunities: {
        problems,
        improvements,
        recommendedFeatures: ordering.features,
        orderingRequirements: ordering.requirements,
      },
      evidenceSummary: {
        verifiedFacts,
        inferences,
        missing,
        sources: sources.length,
        limitations: [
          'Only recorded lead data, the supplied website HTML and uploaded-file metadata were used.',
          'No search engine, directory, social profile or map was fetched.',
          'Cart, checkout and payment flows were observed in HTML only and were not exercised.',
        ],
      },
      salesIntelligence: {
        opportunity: assessment.opportunity,
        explanation: aiExplanation || assessment.opportunityReason,
        objections: [
          'No evidence yet that the owner wants a new website or is willing to pay for one.',
          lead.permission.status === 'not_obtained' ? 'Communication permission is not recorded.' : '',
          assessment.confidence === 'low' ? 'Evidence confidence is low; verify the key facts first.' : '',
        ].filter(Boolean),
        nextAction,
      },
      demoPreparation: {
        categories: products.products,
        heroImage: hero,
        features: ordering.features,
        orderingWorkflow: ordering.workflow,
        specialRequirements: ordering.customFields,
      },
    }

    // --- Drafts -------------------------------------------------------------
    await setJobProgress(db, job.id, 'drafting', 'Preparing drafts for human review')
    const draftSeeds = buildDrafts({ lead, snapshot, ordering, products: products.products })
    const drafts = draftSeeds.map((draft) => ({
      id: newId(),
      channel: draft.channel as DraftChannel,
      language: draft.language,
      body: draft.body,
      status: draft.status,
      permissionChannel: draft.permissionChannel,
      permissionRequired: draft.permissionRequired,
      permissionNote: draft.permissionNote,
      reviewedBy: null,
      reviewedAt: null,
      createdAt: now,
    }))

    const findingsWithIds: ResearchFindingDto[] = findings.map((finding) => ({
      id: newId(),
      sourceId: finding.sourceId,
      section: finding.section,
      key: finding.key,
      statement: finding.statement,
      kind: finding.kind,
      confidence: finding.confidence,
      verified: finding.verified,
      value: finding.value ?? null,
      verificationStatus: finding.verificationStatus ?? 'unknown',
      conflictNote: finding.conflictNote ?? null,
      researchDate: finding.researchDate ?? null,
      reviewStatus: finding.reviewStatus ?? 'pending',
      correctedValue: finding.correctedValue ?? null,
      reviewedBy: finding.reviewedBy ?? null,
      reviewedAt: finding.reviewedAt ?? null,
    }))

    await setJobProgress(db, job.id, 'saving', 'Saving the report')
    const reportId = await saveResearchReport(db, {
      jobId: job.id,
      leadId: lead.id,
      // Existing reports constrain engine to ('rules','openai'); provider and
      // model carry the real central-router provider (gemini/groq).
      engine: aiProvider ? 'openai' : 'rules',
      provider: aiProvider ? aiProvider : 'forkfast-rules',
      model: aiModel,
      sections,
      snapshot,
      assessment,
      sources,
      findings: findingsWithIds,
      drafts,
      usage,
    })

    await run(
      db,
      "UPDATE leads SET status = 'ready_for_review', updated_at = ? WHERE id = ? AND status = 'research_in_progress'",
      nowIso(),
      lead.id,
    )

    await recordAudit(db, {
      action: 'research.completed',
      entityType: 'research_job',
      entityId: job.id,
      metadata: {
        leadId: lead.id,
        reportId,
        engine: aiProvider ?? 'rules',
        provider: aiProvider,
        model: aiModel,
        websiteRead: Boolean(snapshot?.reachable),
        findings: findingsWithIds.length,
        opportunity: assessment.opportunity,
      },
    })

    return { reportId }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    if (isAiProvidersUnavailable(error)) {
      // Keep the research request alive and waiting for verified free AI
      // capacity. The durable research.run job is deferred by the queue.
      await run(
        db,
        "UPDATE research_jobs SET status = 'queued', error = ?, progress_stage = 'analysing', progress_note = 'Waiting for free AI capacity', updated_at = ? WHERE id = ?",
        message.slice(0, 1000),
        nowIso(),
        job.id,
      )
      await run(db, "UPDATE leads SET status = 'research_pending', updated_at = ? WHERE id = ? AND status = 'research_in_progress'", nowIso(), job.lead_id)
      await recordAudit(db, {
        action: 'research.ai_queued',
        entityType: 'research_job',
        entityId: job.id,
        outcome: 'failure',
        metadata: { leadId: job.lead_id, reason: 'both_ai_providers_unavailable', retryAfterSeconds: error.retryAfterSeconds },
      })
      throw error
    }
    await markJobFailed(db, job.id, message)
    await recordAudit(db, {
      action: 'research.failed',
      entityType: 'research_job',
      entityId: job.id,
      outcome: 'failure',
      metadata: { leadId: job.lead_id, error: message.slice(0, 300) },
    })
    throw error
  }
}
