// Automatic preview and sales pipeline. Runs inside the research worker after a
// qualified business profile is saved. It never sends a message: drafts are
// prepared with permission checks and stay awaiting human approval.
import { DEMO_CATEGORIES, CATEGORY_PRODUCTS, recommendedTheme, type DemoCategoryKey, type DemoContent, type DemoProduct } from '../../shared/demo'
import type { LeadDetail } from '../../shared/leads'
import type { BusinessProfileDto } from '../../shared/intelligence'
import { recordAudit } from '../audit/log'
import { first, nowIso, run } from '../db/client'
import type { Env } from '../env'
import { getLead } from '../leads/repository'
import * as demoRepo from '../demo/repository'
import { generatePreview, regeneratePreview } from '../demo/service'
import { approveFollowup, approveMessage as approveEmailMessage, createDraft as createEmailDraft, emailPermission, queueMessageSend as queueEmailSend, scheduleFollowup as scheduleEmailFollowup } from '../email/service'
import { approveMessage as approveWhatsAppMessage, createDraft as createWhatsAppDraft, ensureConversation as ensureWhatsAppConversation, queueMessageSend as queueWhatsAppSend, scheduleFollowupSequence as scheduleWhatsAppFollowups, whatsappPermission } from '../whatsapp/service'
import { readIntelligenceSettings } from './settings'
import { productForLabel } from './foods'
import { phoneToJid } from '../../shared/whatsapp'
import { runPreviewQualityChecks } from './quality'
import { recordOutcome, savePreviewQualityCheck } from './repository'

export function nextResearchAt(qualification: string, frequencyMinutes: number, now = new Date()): string | null {
  if (qualification !== 'qualified' && qualification !== 'needs_more_research') return null
  return new Date(now.getTime() + frequencyMinutes * 60_000).toISOString()
}

export function buildPreviewContent(lead: LeadDetail, profile: BusinessProfileDto): { category: DemoCategoryKey; content: DemoContent } {
  const category = (profile.demoCategory && DEMO_CATEGORIES.some((entry) => entry.key === profile.demoCategory)
    ? profile.demoCategory
    : 'restaurant') as DemoCategoryKey
  const businessName = profile.identityName || lead.businessName || 'Food business'
  const productEntries: DemoProduct[] = []
  const seen = new Set<string>()
  const addProduct = (name: string) => {
    const key = name.toLowerCase().trim()
    if (!key || seen.has(key)) return
    seen.add(key)
    const mapped = productForLabel(name)
    productEntries.push({ name: name.trim(), description: mapped.description, price: null, image: null })
  }
  for (const product of profile.confirmedProducts) addProduct(product.name)
  if (!productEntries.length) {
    for (const product of profile.inferredProducts) addProduct(product.name)
  }
  if (!productEntries.length) {
    for (const product of CATEGORY_PRODUCTS[category]) addProduct(product.name)
  }

  const hasLocationConflict = profile.conflicts.some((entry) => ['town', 'county', 'location', 'address'].includes(entry.field))
  const locationParts = hasLocationConflict
    ? []
    : [profile.location.address?.value, profile.location.shoppingMall?.value, profile.location.town?.value, profile.location.county?.value, profile.location.neighbourhood?.value]
    .filter((value): value is string => Boolean(value && value.trim()))
  const location = [...new Set(locationParts)].join(', ') || null

  const phoneContact = profile.contacts.find((entry) => entry.kind === 'whatsapp' && entry.normalized)?.normalized ??
    profile.contacts.find((entry) => entry.kind === 'phone' && entry.normalized)?.normalized ??
    lead.channels.find((entry) => entry.kind === 'whatsapp')?.normalized ??
    lead.channels.find((entry) => entry.kind === 'phone')?.normalized ??
    null

  const heroImage = profile.brand.imageUrl || profile.brand.logoUrl || null
  const deliveryMentioned = Boolean(profile.location.deliveryCoverage || profile.location.collection)
  const customCakeForm = category === 'cake-studio' || profile.allProducts.some((name) => /\bcake(s)?\b/i.test(name))
  const about = `A preview of an online ordering website for ${businessName}.${location ? ` Based in ${location}.` : ''}`

  const content: DemoContent = {
    businessName,
    category,
    tagline: `Order online from ${businessName}`,
    heroImage,
    about,
    products: productEntries.slice(0, 30),
    contactPhone: phoneContact,
    location,
    deliveryNote: deliveryMentioned ? 'Delivery and collection mentioned in public sources — confirm details before launch.' : 'Delivery and collection options to be confirmed.',
    customCakeForm,
  }
  return { category, content }
}

export interface AutoPreviewResult {
  previewId: string
  status: string
  qualityPassed: boolean
  qualityScore: number
  issues: string[]
  created: boolean
  skipped?: string
}

export async function runAutoPreviewPipeline(
  env: Env,
  db: D1Database,
  lead: LeadDetail,
  reportId: string | null,
  profile: BusinessProfileDto,
): Promise<AutoPreviewResult | null> {
  if (profile.qualification !== 'qualified') return null
  const settings = await readIntelligenceSettings(db)
  if (!settings.autoPreviewEnabled) return null

  const { category, content } = buildPreviewContent(lead, profile)
  // Each category preview starts on the colour theme that matches its food.
  const theme = recommendedTheme(category)

  const existing = await demoRepo.previewsForLead(db, lead.id)
  const approved = existing.find((preview) => ['approved', 'shared'].includes(preview.status) || preview.purchased_at)
  if (approved) {
    return { previewId: approved.id, status: approved.status, qualityPassed: approved.quality_status === 'passed', qualityScore: 100, issues: [], created: false, skipped: 'approved_preview_exists' }
  }
  const open = existing.find((preview) => ['draft', 'pending_review'].includes(preview.status))
  let preview: demoRepo.DemoPreviewRow
  let created = false
  if (open) {
    preview = await regeneratePreview(db, 'system', open.id, { theme, content })
    await demoRepo.updatePreview(db, preview.id, { source: 'intelligence', businessName: content.businessName })
    preview = (await demoRepo.getPreview(db, preview.id)) ?? preview
  } else {
    preview = await generatePreview(db, 'system', lead.id, {
      category,
      content,
      source: 'intelligence',
      theme,
    })
    created = true
  }

  const quality = await runPreviewQualityChecks(db, preview, profile, lead)
  await savePreviewQualityCheck(db, {
    previewId: preview.id,
    leadId: lead.id,
    passed: quality.passed,
    score: quality.score,
    checks: quality.checks,
    issues: quality.issues,
  })
  const nextStatus = quality.passed ? 'pending_review' : 'draft'
  await demoRepo.updatePreview(db, preview.id, {
    status: nextStatus,
    qualityStatus: quality.passed ? 'passed' : 'issues',
    source: 'intelligence',
  })
  preview = (await demoRepo.getPreview(db, preview.id)) ?? preview

  await recordAudit(db, {
    action: 'demo.auto_generated',
    entityType: 'demo_preview',
    entityId: preview.id,
    metadata: {
      leadId: lead.id,
      reportId,
      category,
      products: content.products.length,
      qualityPassed: quality.passed,
      qualityScore: quality.score,
      issues: quality.issues.length,
      status: nextStatus,
    },
  })
  await recordOutcome(db, {
    leadId: lead.id,
    researchJobId: profile.researchJobId,
    outcomeType: quality.passed ? 'preview_quality_passed' : 'preview_quality_failed',
    details: { previewId: preview.id, score: quality.score, issues: quality.issues },
    createdBy: 'system',
  })

  // Attach the preview link to the report drafts and the existing
  // communication systems, respecting permissions; nothing is sent here.
  await attachPreviewToDrafts(env, db, lead.id, reportId, preview.id, content.businessName, settings.autoCommunicationEnabled)

  return {
    previewId: preview.id,
    status: nextStatus,
    qualityPassed: quality.passed,
    qualityScore: quality.score,
    issues: quality.issues,
    created,
  }
}

function previewOrigin(env: Env): string {
  return (env.APP_ORIGIN ?? '').trim().replace(/\/+$/, '') || 'https://myrestaurant.cc.cd'
}

export async function attachPreviewToDrafts(
  env: Env,
  db: D1Database,
  leadId: string,
  reportId: string | null,
  previewId: string,
  businessName: string,
  autoCommunicationEnabled: boolean,
): Promise<{ reportDraftsUpdated: number; communicationDraftsCreated: string[] }> {
  const url = `${previewOrigin(env)}/demo/${previewId}`
  let reportDraftsUpdated = 0
  if (reportId) {
    const rows = await db
      .prepare("SELECT id, body FROM research_drafts WHERE report_id = ? AND channel IN ('whatsapp', 'email', 'follow_up')")
      .bind(reportId)
      .all<{ id: string; body: string }>()
    for (const row of rows.results ?? []) {
      if (row.body.includes(url)) continue
      const suffix = row.body.includes('Preview:') ? `\n${url}` : `\n\nPreview: ${url}`
      const changes = await run(db, 'UPDATE research_drafts SET body = ? WHERE id = ?', `${row.body.slice(0, 3800)}${suffix}`, row.id)
      reportDraftsUpdated += changes
    }
  }

  const communicationDraftsCreated: string[] = []
  if (!autoCommunicationEnabled) return { reportDraftsUpdated, communicationDraftsCreated }
  const lead = await getLead(db, leadId)
  if (!lead || lead.archivedAt) return { reportDraftsUpdated, communicationDraftsCreated }

  const shortWhatsApp = `Hello ${businessName} team, I put together a website preview for ${businessName} showing how customers could browse your menu and order online: ${url}. Have a look and let me know what you think.`
  const shortEmail = `Hello ${businessName} team,\n\nI put together a website preview for ${businessName} showing how customers could browse your menu and order online:\n${url}\n\nHave a look and let me know if it is useful. No obligation.\n\nMy Restaurant`

  // Email draft in the existing email system, only with documented permission.
  const emailAddress = lead.channels.find((channel) => channel.kind === 'email')?.value
  const whatsAppPhone = lead.channels.find((channel) => channel.kind === 'whatsapp')?.value

  // A lead is contacted through WhatsApp OR email, never both. Prefer WhatsApp
  // when both channels are permitted; otherwise use whichever is available.
  const emailPermissionResult = emailAddress ? await emailPermission(db, leadId) : { ok: false, detail: '' }
  const whatsAppPermissionResult = whatsAppPhone ? await whatsappPermission(db, leadId) : { ok: false, detail: '' }
  const useWhatsApp = Boolean(whatsAppPhone && whatsAppPermissionResult.ok)
  const useEmail = !useWhatsApp && Boolean(emailAddress && emailPermissionResult.ok)

  if (useEmail && emailAddress) {
    const permission = emailPermissionResult
    if (permission.ok) {
      const existing = await first<{ id: string }>(
        db,
        `SELECT m.id FROM email_messages m JOIN email_conversations c ON c.id = m.conversation_id
          WHERE c.lead_id = ? AND m.direction = 'outbound' AND instr(m.body_text, ?) > 0 LIMIT 1`,
        leadId,
        url,
      )
      if (!existing) {
        try {
          const draft = await createEmailDraft(db, 'system', {
            leadId,
            contactEmail: emailAddress,
            subject: `A website preview for ${businessName}`,
            body: shortEmail,
            aiGenerated: true,
          })
          communicationDraftsCreated.push(`email:${draft.id}`)
          if (autoCommunicationEnabled) {
            try {
              const approved = await approveEmailMessage(db, 'system', draft.id)
              await queueEmailSend(env, db, 'system', approved.id)
              const followupBody = `Hi ${businessName} team,\n\nJust checking whether you had a chance to view the website preview: ${url}\n\nHappy to answer any questions. No obligation.\n\nMy Restaurant`
              for (let i = 0; i < 2; i += 1) {
                try {
                  const followup = await scheduleEmailFollowup(db, 'system', draft.conversationId, { body: followupBody })
                  await approveFollowup(db, 'system', followup.followupId)
                } catch {
                  // Permission, suppression or limit checks may block a follow-up.
                }
              }
            } catch {
              // Draft remains for manual review if auto-send is blocked.
            }
          }
        } catch {
          // The research draft still carries the prepared message.
        }
      }
    }
  }

  // WhatsApp draft in the existing WhatsApp system, only with documented permission.
  if (useWhatsApp && whatsAppPhone) {
    const permission = whatsAppPermissionResult
    if (permission.ok) {
      const existing = await first<{ id: string }>(
        db,
        `SELECT m.id FROM whatsapp_messages m JOIN whatsapp_conversations c ON c.id = m.conversation_id
          WHERE c.lead_id = ? AND m.direction = 'outbound' AND instr(m.body_text, ?) > 0 LIMIT 1`,
        leadId,
        url,
      )
      if (!existing) {
        try {
          const draft = await createWhatsAppDraft(db, 'system', {
            leadId,
            phone: whatsAppPhone,
            body: shortWhatsApp,
            aiGenerated: true,
          })
          communicationDraftsCreated.push(`whatsapp:${draft.id}`)
          if (autoCommunicationEnabled) {
            try {
              const approved = await approveWhatsAppMessage(db, 'system', draft.id)
              await queueWhatsAppSend(db, 'system', approved.id)
              const conversation = await ensureWhatsAppConversation(db, leadId, whatsAppPhone, phoneToJid(whatsAppPhone))
              await scheduleWhatsAppFollowups(db, 'system', conversation.id, leadId)
            } catch {
              // Draft remains for manual review if auto-send is blocked.
            }
          }
        } catch {
          // The research draft still carries the prepared message.
        }
      }
    }
  }

  if (communicationDraftsCreated.length) {
    await recordAudit(db, {
      action: 'intelligence.communication_drafts_prepared',
      entityType: 'lead',
      entityId: leadId,
      metadata: { previewId, drafts: communicationDraftsCreated, sent: false, at: nowIso() },
    })
  }
  return { reportDraftsUpdated, communicationDraftsCreated }
}
