import { getLead } from '../leads/repository'
import { ApiError } from '../http/errors'
import { CATEGORY_PRODUCTS, DEMO_HERO_PHOTOS, DEMO_STYLE_THEME, DEMO_THEMES, isLockedTheme, recommendedTheme, type DemoCategoryKey, type DemoContent, type DemoThemeKey } from '../../shared/demo'
import * as repo from './repository'
import { nowIso } from '../db/client'

function isDemoTheme(value: unknown): value is DemoThemeKey {
  return typeof value === 'string' && DEMO_THEMES.some((theme) => theme.key === value)
}

function mapLeadCategory(category: string | null): DemoCategoryKey {
  const c = (category ?? '').toLowerCase()
  if (c.includes('pizza')) return 'pizza'
  if (c.includes('chicken') || c.includes('fast')) return 'chicken'
  if (c.includes('shawarma')) return 'shawarma'
  if (c.includes('nyama') || c.includes('bbq') || c.includes('choma')) return 'nyama-choma'
  if (c.includes('fish') || c.includes('seafood')) return 'fish'
  if (c.includes('bakery') || c.includes('bread')) return 'bakery'
  if (c.includes('cake')) return 'cake-studio'
  if (c.includes('pastry') || c.includes('cupcake') || c.includes('doughnut') || c.includes('donut')) return 'pastry'
  if (c.includes('cafe') || c.includes('coffee') || c.includes('dessert')) return 'cafe'
  if (c.includes('burger')) return 'burger'
  return 'restaurant'
}

export async function generatePreview(
  db: D1Database,
  adminId: string,
  leadId: string,
  options: {
    theme?: DemoThemeKey
    regenerate?: boolean
    category?: DemoCategoryKey
    content?: Partial<DemoContent>
    source?: string
    status?: string
    qualityStatus?: string
  } = {},
): Promise<repo.DemoPreviewRow> {
  const lead = await getLead(db, leadId)
  if (!lead) throw new ApiError(404, 'not_found', 'That lead does not exist.')
  const category = options.category ?? mapLeadCategory(lead.category)
  // Each category starts on its own colour theme (burger keeps the original
  // green and gold). An admin or customer can pick another theme on the preview.
  const theme: DemoThemeKey = isLockedTheme(category)
    ? DEMO_STYLE_THEME
    : isDemoTheme(options.theme)
      ? options.theme
      : recommendedTheme(category)

  // Reuse existing draft preview for this lead if not regenerate
  if (!options.regenerate) {
    const existing = await repo.previewsForLead(db, leadId)
    const draft = existing.find((p) => p.status === 'draft' || p.status === 'pending_review')
    if (draft) return draft
  }

  const phone = lead.channels?.find((c: any) => c.kind === 'whatsapp')?.value ?? lead.channels?.find((c: any) => c.kind === 'phone')?.value ?? null
  const businessName = options.content?.businessName || lead.businessName || 'Food business'
  const baseContent: DemoContent = {
    businessName,
    category,
    tagline: `Order online from ${businessName}`,
    heroImage: DEMO_HERO_PHOTOS[category] ?? DEMO_HERO_PHOTOS.restaurant,
    about: `A preview of an online ordering website for ${businessName}.`,
    products: CATEGORY_PRODUCTS[category].map((p) => ({ ...p })),
    contactPhone: phone,
    location: lead.location || lead.town || null,
    deliveryNote: 'Delivery and collection options to be confirmed.',
    customCakeForm: category === 'cake-studio',
  }
  const content: DemoContent = { ...baseContent, ...options.content, businessName, category }

  // Save version if regenerating
  const created = await repo.createPreview(db, {
    leadId,
    category,
    theme,
    businessName,
    content,
    createdBy: adminId,
    source: options.source,
    qualityStatus: options.qualityStatus,
    status: options.status,
  })
  await repo.saveVersion(db, created.id, 1, content, theme, adminId)
  return (await repo.getPreview(db, created.id))!
}

export async function regeneratePreview(db: D1Database, adminId: string, previewId: string, patch: { theme?: DemoThemeKey; content?: DemoContent }): Promise<repo.DemoPreviewRow> {
  const preview = await repo.getPreview(db, previewId)
  if (!preview) throw new ApiError(404, 'not_found', 'That preview does not exist.')
  const content = patch.content ?? (JSON.parse(preview.content) as DemoContent)
  const theme: DemoThemeKey = isLockedTheme(preview.category)
    ? DEMO_STYLE_THEME
    : isDemoTheme(patch.theme)
      ? patch.theme
      : isDemoTheme(preview.theme)
        ? preview.theme
        : recommendedTheme(preview.category)
  const version = (await repo.latestVersion(db, previewId)) + 1
  await repo.saveVersion(db, previewId, version, content, theme, adminId)
  await repo.updatePreview(db, previewId, { content, theme, status: 'draft' })
  const updated = await repo.getPreview(db, previewId)
  if (!updated) throw new ApiError(404, 'not_found', 'That preview does not exist.')
  return updated
}

export async function approvePreview(db: D1Database, adminId: string, previewId: string): Promise<repo.DemoPreviewRow> {
  const preview = await repo.getPreview(db, previewId)
  if (!preview) throw new ApiError(404, 'not_found', 'That preview does not exist.')
  await repo.updatePreview(db, previewId, { status: 'approved', approvedBy: adminId, approvedAt: nowIso() })
  // store preview url on lead? We keep preview_url in demo_previews; communication systems can look up by lead.
  const updated = await repo.getPreview(db, previewId)
  if (!updated) throw new ApiError(404, 'not_found', 'That preview does not exist.')
  return updated
}

export async function rejectPreview(db: D1Database, _adminId: string, previewId: string, _note?: string): Promise<repo.DemoPreviewRow> {
  const preview = await repo.getPreview(db, previewId)
  if (!preview) throw new ApiError(404, 'not_found', 'That preview does not exist.')
  await repo.updatePreview(db, previewId, { status: 'rejected' })
  const updated = await repo.getPreview(db, previewId)
  if (!updated) throw new ApiError(404, 'not_found', 'That preview does not exist.')
  return updated
}

export async function markShared(db: D1Database, previewId: string): Promise<void> {
  await repo.updatePreview(db, previewId, { status: 'shared' })
}

export async function getApprovedPreviewForLead(db: D1Database, leadId: string): Promise<repo.DemoPreviewRow | null> {
  const rows = await repo.previewsForLead(db, leadId)
  return rows.find((r) => r.status === 'approved' || r.status === 'shared') ?? null
}
