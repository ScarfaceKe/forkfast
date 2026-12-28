import { all, first } from '../db/client'

export interface LeadProgress {
  leadId: string
  businessName: string
  category: string | null
  source: string | null
  contact: string | null
  submittedAt: string
  currentStage: number // 1..20
  currentStageLabel: string
  percentage: number
  status: 'in_progress' | 'completed' | 'failed' | 'waiting_customer' | 'waiting_system' | 'paused' | 'cancelled'
  blocker: string | null
  nextAction: string
  stalledClass: 'system' | 'admin' | 'customer' | 'technical' | 'inactive' | null
  lastActivityAt: string | null
  timeInCurrentStageHours: number | null
  channels: { whatsapp: string; email: string }
  previewId: string | null
  previewStatus: string | null
  purchaseStatus: string | null
  websiteStatus: string | null
  stages: { index: number; label: string; state: 'completed' | 'current' | 'pending' | 'failed' | 'not_applicable' }[]
}

const STAGES = [
  'Lead submitted',
  'Business information prepared',
  'Website preview generation',
  'Preview ready',
  'Preview communication queued',
  'Preview sent',
  'Preview delivered (verified)',
  'Customer opened preview',
  'Customer engaged with preview',
  'Customer responded',
  'Customer interest confirmed',
  'Pricing viewed',
  'Purchase initiated',
  'Payment pending',
  'Payment verified',
  'Customer onboarding',
  'Website provisioning',
  'Website review',
  'Website approved',
  'Website launched',
]

export async function computeLeadProgress(db: any, lead: any): Promise<LeadProgress> {
  const leadId = lead.id
  // Preview
  const preview = await first<any>(db, 'SELECT id, status, created_at, updated_at FROM demo_previews WHERE lead_id = ? ORDER BY created_at DESC LIMIT 1', leadId)
  const previewOpens = preview ? await first<{ c: number }>(db, "SELECT COUNT(*) AS c FROM preview_events WHERE preview_id = ? AND event_type = 'view'", preview.id) : null
  const previewEngagement = preview ? await first<{ c: number }>(db, "SELECT COUNT(*) AS c FROM preview_events WHERE preview_id = ? AND event_type IN ('theme_selected','pricing_view','interaction')", preview.id) : null
  const pricingViews = preview ? await first<{ c: number }>(db, "SELECT COUNT(*) AS c FROM preview_events WHERE preview_id = ? AND event_type = 'pricing_view'", preview.id) : null

  // Conversations / messages
  const waConv = await first<any>(db, 'SELECT id FROM whatsapp_conversations WHERE lead_id = ?', leadId)
  const waOut = waConv ? await first<{ c: number }>(db, "SELECT COUNT(*) AS c FROM whatsapp_messages WHERE conversation_id = ? AND direction = 'outbound'", waConv.id) : null
  const waIn = waConv ? await first<{ c: number }>(db, "SELECT COUNT(*) AS c FROM whatsapp_messages WHERE conversation_id = ? AND direction = 'inbound'", waConv.id) : null
  const waLast = waConv ? await first<{ at: string }>(db, 'SELECT MAX(created_at) AS at FROM whatsapp_messages WHERE conversation_id = ?', waConv.id) : null

  const emailConv = await first<any>(db, 'SELECT id FROM email_conversations WHERE lead_id = ?', leadId)
  const emailOut = emailConv ? await first<{ c: number }>(db, "SELECT COUNT(*) AS c FROM email_messages WHERE conversation_id = ? AND direction = 'outbound'", emailConv.id) : null
  const emailIn = emailConv ? await first<{ c: number }>(db, "SELECT COUNT(*) AS c FROM email_messages WHERE conversation_id = ? AND direction = 'inbound'", emailConv.id) : null
  const emailLast = emailConv ? await first<{ at: string }>(db, 'SELECT MAX(created_at) AS at FROM email_messages WHERE conversation_id = ?', emailConv.id) : null

  // Permission
  const perm = await first<any>(db, 'SELECT status, channels, withdrawn_at FROM lead_permissions WHERE lead_id = ?', leadId)

  // Purchase
  const purchase = await first<any>(db, 'SELECT status, created_at, paid_at FROM website_purchases WHERE lead_id = ? ORDER BY created_at DESC LIMIT 1', leadId)

  // Website
  const website = await first<any>(db, 'SELECT id, status, launched_at, updated_at FROM customer_websites WHERE lead_id = ? ORDER BY created_at DESC LIMIT 1', leadId)
  const onboarding = website ? await first<any>(db, 'SELECT status, completion_percent FROM onboarding_submissions WHERE website_id = ?', website.id) : null

  // Determine completed stage indices (0-based)
  const completed = new Set<number>()
  // 1. Lead submitted
  completed.add(0)
  // 2. Business info prepared: lead not draft/new? treat qualified/ready_for_outreach/contacted etc as prepared
  if (lead.status && !['draft'].includes(lead.status)) completed.add(1)
  // 3. Preview generation: preview exists (generated)
  if (preview) completed.add(2)
  // 4. Preview ready: preview status not draft? treat any preview as ready for comms; if approved/shared/pending_review
  if (preview && ['pending_review', 'approved', 'shared', 'rejected'].includes(preview.status)) completed.add(3)
  // if preview exists but still draft, generation done but not ready? we count generation only
  // 5. Communication queued: outbound message exists
  const hasOutbound = (waOut?.c ?? 0) > 0 || (emailOut?.c ?? 0) > 0
  if (hasOutbound) completed.add(4)
  // 6. Preview sent
  if (hasOutbound) completed.add(5)
  // 7. Delivered verified: email delivered events? We don't track; treat as not verified unless email delivered. We'll leave uncompleted (conservative).
  // 8. Customer opened preview
  if ((previewOpens?.c ?? 0) > 0) completed.add(7)
  // 9. Engaged
  if ((previewEngagement?.c ?? 0) > 0) completed.add(8)
  // 10. Customer responded
  if ((waIn?.c ?? 0) > 0 || (emailIn?.c ?? 0) > 0) completed.add(9)
  // 11. Interest confirmed
  if (lead.status === 'interested' || lead.status === 'converted') completed.add(10)
  // 12. Pricing viewed
  if ((pricingViews?.c ?? 0) > 0) completed.add(11)
  // 13. Purchase initiated
  if (purchase) completed.add(12)
  // 14. Payment pending
  if (purchase && purchase.status === 'pending_payment') completed.add(13)
  // 15. Payment verified
  if (purchase && purchase.status === 'paid') completed.add(14)
  // 16. Onboarding
  if (onboarding) completed.add(15)
  // 17. Provisioning
  if (website) completed.add(16)
  // 18. Review
  if (website && ['quality_assurance', 'awaiting_customer_approval', 'awaiting_admin_approval'].includes(website.status)) completed.add(17)
  // 19. Approved
  if (website && (website.status === 'live' || website.launched_at)) completed.add(18)
  // 20. Launched
  if (website && website.launched_at) completed.add(19)

  // Determine if current stage completed -> move to next uncompleted
  let cur = 0
  for (let i = 0; i < 20; i++) {
    if (completed.has(i)) cur = i + 1
    else break
  }
  if (cur > 19) cur = 19
  const currentStage = cur + 1
  const percentage = Math.round((completed.size / 20) * 100)

  // Status & blocker & next action
  let status: LeadProgress['status'] = 'in_progress'
  let blocker: string | null = null
  let nextAction = 'No action required'
  let stalledClass: LeadProgress['stalledClass'] = null

  // Failed preview detection
  if (!preview && lead.status === 'research_pending') {
    // not failed necessarily
  }

  // Determine waiting states
  if (lead.status === 'archived') status = 'cancelled'
  else if (website && website.status === 'live') status = 'completed'
  else if (purchase && purchase.status === 'failed') { status = 'failed'; blocker = 'Payment failed'; nextAction = 'Investigate payment failure'; stalledClass = 'technical' }
  else if (website && website.status === 'suspended') { status = 'failed'; blocker = 'Website suspended'; nextAction = 'Review suspension'; stalledClass = 'admin' }

  // Next action logic
  if (website && website.status === 'live') {
    nextAction = 'Completed'
    status = 'completed'
  } else if (!preview) {
    nextAction = 'Generate website preview'
    status = 'in_progress'
  } else if (!hasOutbound) {
    const permOk = perm && (perm.status === 'whatsapp' || perm.status === 'email' || perm.status === 'multiple') && !perm.withdrawn_at
    if (!permOk) { nextAction = 'Obtain communication permission'; status = 'waiting_customer'; stalledClass = 'customer' }
    else { nextAction = 'Send preview to customer'; status = 'in_progress' }
  } else if ((previewOpens?.c ?? 0) === 0) {
    nextAction = 'Wait for customer to open preview or schedule follow-up'
    status = 'waiting_customer'; stalledClass = 'customer'
  } else if ((waIn?.c ?? 0) === 0 && (emailIn?.c ?? 0) === 0) {
    nextAction = 'Await customer response'
    status = 'waiting_customer'; stalledClass = 'customer'
  } else if (!purchase) {
    nextAction = 'Await purchase decision'
    status = 'waiting_customer'; stalledClass = 'customer'
  } else if (purchase.status === 'pending_payment') {
    nextAction = 'Wait for payment verification'
    status = 'waiting_customer'; stalledClass = 'customer'
  } else if (purchase.status === 'paid' && !website) {
    nextAction = 'Start onboarding / provisioning'
    status = 'in_progress'
  } else if (website && website.status !== 'live') {
    if (website.status === 'awaiting_customer_approval') { nextAction = 'Await customer approval'; status = 'waiting_customer'; stalledClass = 'customer' }
    else if (website.status === 'awaiting_customer_info' || website.status === 'onboarding_started') { nextAction = 'Complete onboarding'; status = 'waiting_customer'; stalledClass = 'customer' }
    else { nextAction = 'Complete provisioning'; status = 'in_progress' }
  }

  // Stalled detection by time in current stage
  const lastActivityCandidates = [lead.updated_at, preview?.updated_at, waLast?.at, emailLast?.at, purchase?.paid_at, website?.updated_at].filter(Boolean)
  const lastActivityAt = lastActivityCandidates.length ? lastActivityCandidates.sort().reverse()[0] : lead.created_at
  const now = Date.now()
  const hours = lastActivityAt ? (now - new Date(lastActivityAt).getTime()) / 3600000 : null
  let timeInCurrentStageHours = hours
  if (status === 'waiting_customer' && hours !== null && hours > 72) {
    stalledClass = stalledClass ?? 'customer'
  }

  // channels status
  const waStatus = waConv ? ((waIn?.c ?? 0) > 0 ? 'replied' : (waOut?.c ?? 0) > 0 ? 'sent' : 'queued') : (perm && perm.channels?.includes('whatsapp') ? 'permission_pending' : 'not_configured')
  const emailStatus = emailConv ? ((emailIn?.c ?? 0) > 0 ? 'replied' : (emailOut?.c ?? 0) > 0 ? 'sent' : 'queued') : (perm && perm.channels?.includes('email') ? 'permission_pending' : 'not_configured')

  // source
  let source: string | null = null
  try { const s = JSON.parse(lead.sources || '[]'); source = Array.isArray(s) && s.length ? s[0] : null } catch { source = null }

  const stages = STAGES.map((label, i) => ({
    index: i + 1,
    label,
    state: (completed.has(i) ? 'completed' : i === cur ? 'current' : 'pending') as any,
  }))

  return {
    leadId,
    businessName: lead.business_name,
    category: lead.category,
    source,
    contact: lead.channels?.[0]?.value ?? null,
    submittedAt: lead.created_at,
    currentStage,
    currentStageLabel: STAGES[currentStage - 1],
    percentage,
    status,
    blocker,
    nextAction,
    stalledClass,
    lastActivityAt,
    timeInCurrentStageHours,
    channels: { whatsapp: waStatus, email: emailStatus },
    previewId: preview?.id ?? null,
    previewStatus: preview?.status ?? null,
    purchaseStatus: purchase?.status ?? null,
    websiteStatus: website?.status ?? null,
    stages,
  }
}

export async function listLeadProgress(db: any, limit = 200): Promise<LeadProgress[]> {
  const leads = await all<any>(db, 'SELECT * FROM leads WHERE archived_at IS NULL ORDER BY created_at DESC LIMIT ?', limit)
  // attach channels
  const out: LeadProgress[] = []
  for (const lead of leads) {
    const channels = await all<any>(db, 'SELECT kind, value, normalized FROM lead_contact_channels WHERE lead_id = ?', lead.id)
    lead.channels = channels
    out.push(await computeLeadProgress(db, lead))
  }
  return out
}
