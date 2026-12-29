// Message drafting. Drafts are prepared for human review only; this module has
// no send path and never records a draft as ready to send unless the lead's
// recorded communication permission covers that channel. English only for now;
// the language column exists so Kiswahili can be added without a migration.
import type { LeadDetail } from '../../shared/leads'
import type { DraftChannel, DraftStatus, WebsiteSnapshot } from '../../shared/research'
import type { OrderingResolution } from './knowledge'

export interface DraftSeed {
  channel: DraftChannel
  language: string
  body: string
  status: DraftStatus
  permissionChannel: string | null
  permissionRequired: boolean
  permissionNote: string
}

export interface DraftInput {
  lead: LeadDetail
  snapshot: WebsiteSnapshot | null
  ordering: OrderingResolution
  products: string[]
}

/** Channels the lead has actually authorised. Withdrawal wins. */
export function permittedChannels(lead: LeadDetail): Set<string> {
  const permission = lead.permission
  if (permission.withdrawnAt) return new Set()
  if (permission.status === 'do_not_contact' || permission.status === 'not_obtained') return new Set()
  if (permission.status === 'multiple') return new Set(permission.channels)
  if (permission.status === 'email' || permission.status === 'whatsapp' || permission.status === 'phone') {
    return new Set([permission.status])
  }
  return new Set()
}

function websiteSentence(input: DraftInput): string {
  const { lead, snapshot } = input
  if (snapshot?.reachable) {
    const domain = lead.websiteDomain ?? snapshot.finalUrl ?? 'your website'
    if (!snapshot.signals.orderOnlineDetected && !snapshot.signals.cartDetected) {
      return `I had a look at ${domain}. The food is presented there, but I could not see a way for a customer to order online.`
    }
    if (snapshot.signals.orderOnlineDetected || snapshot.signals.cartDetected) {
      return `I had a look at ${domain}, which already lets customers order online.`
    }
    return `I had a look at ${domain}.`
  }
  return `I do not see a website listed for ${lead.businessName}.`
}

function valueSentence(input: DraftInput): string {
  const { lead, ordering, products } = input
  const category = (lead.categoryLabel ?? lead.category ?? 'food business').toLowerCase()
  const firstProducts = products.slice(0, 3).join(', ')
  if (ordering.customFields.length > 0) {
    return `A simple website could show your cake designs and let customers send the details you already ask for — flavour, size, theme, reference photo and the date needed — while ready-made items stay available to order directly.`
  }
  if (category.includes('pizza')) {
    return `A simple website could let customers choose a pizza size, pick toppings, add sides and send the order for delivery or collection.`
  }
  if (category.includes('shawarma')) {
    return `A simple website could let customers choose a shawarma variety, wrap or platter, add extras and send the order for delivery or collection.`
  }
  if (category.includes('burger')) {
    return `A simple website could let customers browse ${firstProducts || 'your burgers'}, build a meal, add extras and send the order for delivery or collection.`
  }
  if (category.includes('bakery') || category.includes('cake') || category.includes('pastry') || category.includes('cupcake') || category.includes('doughnut')) {
    return `A simple website could show your ready-made items with photographs and prices, and take collection or delivery orders without a back-and-forth on WhatsApp.`
  }
  return `A simple website could let customers browse ${firstProducts || 'your menu'}, see prices and send an order for delivery or collection.`
}

const signOff = (lead: LeadDetail): string => `— My Restaurant, websites for food businesses${lead.town ? ` in ${lead.town}` : ''}`

function permissionFor(lead: LeadDetail, channel: string): { allowed: boolean; note: string } {
  const allowed = permittedChannels(lead).has(channel)
  if (allowed) {
    return {
      allowed,
      note: `Permission for ${channel} is recorded${lead.permission.method ? ` (${lead.permission.method})` : ''}. A person must still review and send this manually; the system never sends it.`,
    }
  }
  if (lead.permission.status === 'do_not_contact' || lead.permission.withdrawnAt) {
    return { allowed, note: 'Do-not-contact is recorded for this lead. This draft is for internal reference only and must not be sent.' }
  }
  return {
    allowed,
    note: `Permission for ${channel} is not recorded. This draft is for internal review only and must not be sent until permission is documented.`,
  }
}

export function buildDrafts(input: DraftInput): DraftSeed[] {
  const { lead, ordering } = input
  const name = lead.businessName || 'there'
  const category = (lead.categoryLabel ?? lead.category ?? 'food business').toLowerCase()
  const site = websiteSentence(input)
  const value = valueSentence(input)
  const needsPermission = lead.permission.status === 'not_obtained' || !permittedChannels(lead).size

  const drafts: { channel: DraftChannel; channelKey: string; body: string }[] = []

  drafts.push({
    channel: 'whatsapp',
    channelKey: 'whatsapp',
    body: `Hello ${name} team,\n\nI am reaching out from My Restaurant. ${site}\n\n${value}\n\nWe build online-ordering websites for ${category} businesses${lead.town ? ` around ${lead.town}` : ''}. If it is useful, I can prepare a short demo using your own food photographs — no obligation.\n\nWould that be worth a look?\n\n${signOff(lead)}`,
  })

  drafts.push({
    channel: 'email',
    channelKey: 'email',
    body: `Subject: A website idea for ${name}\n\nHello ${name} team,\n\nI am writing from My Restaurant. ${site}\n\n${value}\n\nWe build online-ordering websites for ${category} businesses${lead.town ? ` in ${lead.town}` : ''}. A typical site includes your menu or product catalogue, photographs, prices where you publish them, delivery or collection options and a simple checkout. For made-to-order items, it can collect the details you need before you quote.\n\nIf you are open to it, I can put together a short, no-obligation demo using your own photographs and menu. Would you like me to send it?\n\nKind regards,\n${signOff(lead)}`,
  })

  drafts.push({
    channel: 'follow_up',
    channelKey: 'whatsapp',
    body: `Hello ${name} team, just following up on my message about a website for ${name}. If a short demo using your ${input.products[0] ?? 'menu'} would be useful, I can prepare one — no obligation either way.\n\n${signOff(lead)}`,
  })

  drafts.push({
    channel: 'enquiry_response',
    channelKey: 'email',
    body: `Subject: Re: your website enquiry — ${name}\n\nHello ${name} team,\n\nThank you for getting in touch. For a ${category}${lead.town ? ` in ${lead.town}` : ''}, the site would focus on ${ordering.features.slice(0, 3).join(', ').toLowerCase()}.\n\n${value}\n\nBefore I put a demo together, could you confirm which items you would want customers to order online, and whether you offer delivery, collection or both?\n\nKind regards,\n${signOff(lead)}`,
  })

  drafts.push({
    channel: 'talking_points',
    channelKey: 'phone',
    body: [
      `Talking points for a call or visit — ${name}${lead.town ? `, ${lead.town}` : ''}`,
      `• Confirm what they sell today${input.products.length ? ` (recorded: ${input.products.slice(0, 4).join(', ')})` : ''}.`,
      `• ${site}`,
      `• Ask how orders arrive now (phone, WhatsApp, walk-in) and what goes wrong most often.`,
      ordering.customFields.length
        ? `• For custom orders, confirm the details they collect: ${ordering.customFields.slice(0, 5).join(', ')}.`
        : `• Confirm whether delivery, collection or both should be offered.`,
      `• Offer a short demo using their own photographs; do not promise sales figures.`,
      `• Record permission for the channel they prefer before any follow-up.`,
    ].join('\n'),
  })

  return drafts.map((draft) => {
    const permission = permissionFor(input.lead, draft.channelKey)
    return {
      channel: draft.channel,
      language: 'en',
      body: draft.body,
      status: permission.allowed && !needsPermission ? 'draft' : 'not_authorized',
      permissionChannel: draft.channelKey,
      permissionRequired: !permission.allowed,
      permissionNote: permission.note,
    }
  })
}
