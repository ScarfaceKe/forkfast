// Autonomous research runner. Called from the existing `research.run` job
// handler for leads marked autonomous. It investigates public sources, saves an
// immutable report with evidence, updates the business profile, and hands
// qualified businesses to the automatic preview pipeline. It never sends a
// message.
import type {
  DraftChannel,
  ReportSections,
  ResearchDraftDto,
  ResearchFindingDto,
  ResearchSourceDto,
  WebsiteSnapshot,
} from '../../shared/research'
import { newId, nowIso, run } from '../db/client'
import type { Env } from '../env'
import { recordAudit } from '../audit/log'
import { assessDigitalReadiness } from '../research/assess'
import { buildDrafts } from '../research/drafts'
import { resolveOrdering } from '../research/knowledge'
import {
  getLeadForResearch,
  getResearchJob,
  markJobFailed,
  markJobRunning,
  saveResearchReport,
  setJobProgress,
} from '../research/repository'
import { inspectWebsiteDetailed } from '../research/website'
import {
  investigateBusiness,
  mapLeadCategoryToDemo,
  syncDiscoveredChannels,
} from './investigate'
import { runAutoPreviewPipeline, nextResearchAt } from './pipeline'
import { recordOutcome, upsertBusinessProfile } from './repository'
import { ensureSchedulerQueued } from './scheduler'
import { readIntelligenceSettings } from './settings'

const evidenceIsUsable = (verification: string | undefined): boolean =>
  verification === 'verified' || verification === 'strongly_supported'

export async function runAutonomousResearch(
  env: Env,
  db: D1Database,
  researchJobId: string,
): Promise<{ reportId: string }> {
  const job = await getResearchJob(db, researchJobId)
  if (!job) throw new Error('Research request not found.')
  const lead = await getLeadForResearch(db, job.lead_id)
  if (!lead) throw new Error('The lead for this research request no longer exists.')

  await markJobRunning(db, job.id)
  await run(
    db,
    "UPDATE leads SET status = 'research_in_progress', updated_at = ? WHERE id = ? AND status = 'research_pending'",
    nowIso(),
    lead.id,
  )

  try {
    const now = nowIso()
    await setJobProgress(db, job.id, 'collecting', 'Reading public sources')

    // The lead's own website is read once through the existing bounded
    // inspector so signals and HTML belong to the same fetch.
    let snapshot: WebsiteSnapshot | null = null
    let websiteHtml: string | null = null
    if (lead.websiteUrl) {
      try {
        const inspected = await inspectWebsiteDetailed(lead.websiteUrl)
        snapshot = inspected.snapshot
        websiteHtml = inspected.combinedHtml || null
      } catch {
        snapshot = null
      }
    }

    const recordSource: ResearchSourceDto = {
      id: newId(),
      name: 'Lead record (administrator)',
      url: null,
      sourceType: 'admin_input',
      official: false,
      accessedAt: now,
      evidence: `Name, category, location, channels, notes and attachments recorded for this lead. Products: ${lead.offeringLabels.join(', ') || 'none recorded'}.`,
      confidence: 'medium',
      verified: true,
    }

    await setJobProgress(db, job.id, 'analysing', 'Matching evidence and qualifying the business')
    const result = await investigateBusiness(db, lead, {
      recordSourceId: recordSource.id,
      websiteSnapshot: snapshot,
      websiteHtml,
    })
    const profile = result.profile
    const sources: ResearchSourceDto[] = [recordSource, ...result.sources]

    const findingsWithIds: ResearchFindingDto[] = result.findings.map((finding) => ({
      id: newId(),
      sourceId: finding.sourceId,
      section: finding.section,
      key: finding.key,
      statement: finding.statement,
      kind: finding.kind,
      confidence: finding.confidence,
      verified: finding.verified,
      value: finding.value,
      verificationStatus: finding.verificationStatus,
      conflictNote: finding.conflictNote,
      researchDate: finding.researchDate,
      reviewStatus: 'pending',
      correctedValue: null,
      reviewedBy: null,
      reviewedAt: null,
    }))

    const ordering = resolveOrdering(lead)
    const { assessment, recommendedWebsiteStatus, recommendationReason } = assessDigitalReadiness({
      lead,
      snapshot,
      ordering,
      sourceCount: sources.length,
      verifiedFactCount: findingsWithIds.filter((finding) => finding.verified).length,
    })

    const verifiedFacts = findingsWithIds.filter((finding) => finding.kind === 'fact').length
    const inferences = findingsWithIds.filter((finding) => finding.kind === 'inference').length
    const missing = findingsWithIds.filter((finding) => finding.kind === 'missing').length

    await setJobProgress(db, job.id, 'drafting', 'Preparing message drafts for human review')
    const draftSeeds = buildDrafts({
      lead,
      snapshot,
      ordering,
      products: profile.allProducts.length ? profile.allProducts : lead.offeringLabels,
    })
    const drafts: ResearchDraftDto[] = draftSeeds.map((draft) => ({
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

    const locationText = [profile.location.shoppingMall?.value, profile.location.town?.value, profile.location.county?.value, profile.location.address?.value]
      .filter(Boolean)
      .join(', ')

    const sections: ReportSections = {
      businessOverview: {
        name: profile.identityName ?? lead.businessName,
        category: profile.category ?? lead.category ?? 'unknown',
        location: locationText || lead.town || lead.location || 'Unknown',
        branch: lead.branch ?? null,
        businessModel: lead.businessModel,
        products: profile.allProducts,
        summary: profile.qualificationReason,
      },
      onlinePresence: {
        websiteStatus: lead.websiteStatus,
        recommendedWebsiteStatus,
        recommendationReason,
        websiteUrl: lead.websiteUrl,
        websiteReachable: snapshot ? snapshot.reachable : null,
        socialProfiles: lead.channels
          .filter((channel) => ['tiktok', 'instagram', 'facebook'].includes(channel.kind))
          .map((channel) => ({ kind: channel.kind, value: channel.value })),
        publicInformation: sources.filter((source) => source.sourceType !== 'admin_input').map((source) => source.evidence),
      },
      websiteAssessment: {
        strengths: [],
        weaknesses: profile.brand.improvements,
        missingOrdering: profile.website.hasOrdering ? [] : ['Online ordering was not observed on the public website.'],
        mobileExperience: profile.brand.websiteQuality,
        productPresentation: profile.website.hasOrdering ? 'Products are presented online.' : 'Products are not confirmed on an ordering page.',
        limitations: profile.website.limitation ? [profile.website.limitation] : [],
      },
      opportunities: {
        problems: profile.conflicts.map((conflict) => `Conflicting ${conflict.field} evidence needs review.`),
        improvements: profile.brand.improvements,
        recommendedFeatures: ordering.features,
        orderingRequirements: ordering.requirements,
      },
      evidenceSummary: {
        verifiedFacts,
        inferences,
        missing,
        sources: sources.length,
        limitations: result.sourceFailures.length
          ? result.sourceFailures
          : ['Only public sources that responded to a normal HTTP GET were read.'],
      },
      salesIntelligence: {
        opportunity: assessment.opportunity,
        explanation: profile.qualificationReason,
        objections: [],
        nextAction:
          profile.qualification === 'qualified'
            ? 'Review the automatic preview and contact the business only with documented permission.'
            : 'Review the research findings and resolve what is missing or uncertain.',
      },
      demoPreparation: {
        categories: profile.allProducts,
        heroImage: null,
        features: ordering.features,
        orderingWorkflow: ordering.workflow,
        specialRequirements: ordering.customFields,
      },
    }

    await setJobProgress(db, job.id, 'saving', 'Saving the report')
    const reportId = await saveResearchReport(db, {
      jobId: job.id,
      leadId: lead.id,
      engine: 'rules',
      provider: 'forkfast-rules',
      model: null,
      sections,
      snapshot,
      assessment,
      sources,
      findings: findingsWithIds,
      drafts,
      usage: null,
    })

    const settings = await readIntelligenceSettings(db)
    const savedProfile = await upsertBusinessProfile(db, {
      leadId: lead.id,
      jobId: job.id,
      reportId,
      profile,
      nextResearchAt: settings.engineEnabled && settings.researchEnabled
        ? nextResearchAt(profile.qualification, settings.researchFrequencyMinutes)
        : null,
    })
    await syncDiscoveredChannels(db, lead.id, profile.contacts)

    // Fill empty identity and location fields from usable evidence only. An
    // administrator's recorded value is never overwritten.
    const usableTown = evidenceIsUsable(profile.location.town?.verification) ? profile.location.town!.value : null
    const usableCounty = evidenceIsUsable(profile.location.county?.verification) ? profile.location.county!.value : null
    const usableArea =
      evidenceIsUsable(profile.location.address?.verification)
        ? profile.location.address!.value
        : evidenceIsUsable(profile.location.neighbourhood?.verification)
          ? profile.location.neighbourhood!.value
          : null
    await run(
      db,
      `UPDATE leads SET
         business_name = CASE WHEN business_name = '' AND ? IS NOT NULL THEN ? ELSE business_name END,
         town = COALESCE(town, ?),
         county = COALESCE(county, ?),
         location = CASE WHEN location = '' AND ? IS NOT NULL THEN ? ELSE location END,
         updated_at = ?
       WHERE id = ?`,
      profile.identityName,
      profile.identityName,
      usableTown,
      usableCounty,
      usableArea,
      usableArea,
      nowIso(),
      lead.id,
    )
    void mapLeadCategoryToDemo

    await run(
      db,
      "UPDATE leads SET status = 'ready_for_review', updated_at = ? WHERE id = ? AND status = 'research_in_progress'",
      nowIso(),
      lead.id,
    )

    let preview: Awaited<ReturnType<typeof runAutoPreviewPipeline>> = null
    try {
      preview = await runAutoPreviewPipeline(env, db, lead, reportId, savedProfile)
    } catch (error) {
      // A preview failure must not lose the completed research report.
      await recordAudit(db, {
        action: 'intelligence.preview_failed',
        entityType: 'lead',
        entityId: lead.id,
        outcome: 'failure',
        metadata: { reportId, error: error instanceof Error ? error.message.slice(0, 300) : 'unknown' },
      })
    }

    await recordOutcome(db, {
      leadId: lead.id,
      researchJobId: job.id,
      outcomeType: `research_${profile.qualification}`,
      details: {
        reportId,
        qualityScore: profile.qualityScore,
        products: profile.allProducts.length,
        conflicts: profile.conflicts.map((conflict) => conflict.field),
        sourceFailures: result.sourceFailures,
        previewId: preview?.previewId ?? null,
      },
      createdBy: 'system',
    })

    await recordAudit(db, {
      action: 'intelligence.research_completed',
      entityType: 'research_job',
      entityId: job.id,
      metadata: {
        leadId: lead.id,
        reportId,
        qualification: profile.qualification,
        qualityScore: profile.qualityScore,
        findings: findingsWithIds.length,
        sources: sources.length,
        previewId: preview?.previewId ?? null,
        previewStatus: preview?.status ?? null,
      },
    })

    // Keep the durable scheduler chain alive after any autonomous work.
    try {
      await ensureSchedulerQueued(db)
    } catch {
      // The next tick or intake will start the scheduler if this fails.
    }

    return { reportId }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    await markJobFailed(db, job.id, message)
    await recordAudit(db, {
      action: 'intelligence.research_failed',
      entityType: 'research_job',
      entityId: job.id,
      outcome: 'failure',
      metadata: { leadId: job.lead_id, error: message.slice(0, 300) },
    })
    throw error
  }
}
