import { all, first, newId, nowIso, run } from '../db/client'
import type { DemoCategoryKey, DemoThemeKey, DemoContent } from '../../shared/demo'

export interface DemoPreviewRow {
  id: string
  lead_id: string
  template_key: string
  template_version: number
  category: string
  theme: string
  business_name: string
  content: string
  status: string
  preview_url: string
  approved_by: string | null
  approved_at: string | null
  purchased_at: string | null
  source: string
  quality_status: string
  created_by: string | null
  created_at: string
  updated_at: string
}

export async function createPreview(db: D1Database, input: {
  leadId: string
  category: DemoCategoryKey
  theme: DemoThemeKey
  businessName: string
  content: DemoContent
  createdBy: string | null
  source?: string
  qualityStatus?: string
  status?: string
}): Promise<DemoPreviewRow> {
  const id = newId()
  const now = nowIso()
  const previewUrl = `/demo/${id}`
  await run(db, `INSERT INTO demo_previews (id, lead_id, template_key, template_version, category, theme, business_name, content, status, preview_url, source, quality_status, created_by, created_at, updated_at) VALUES (?, ?, 'forkfast-core', 1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    id, input.leadId, input.category, input.theme, input.businessName, JSON.stringify(input.content), input.status ?? 'draft', previewUrl, input.source ?? 'manual', input.qualityStatus ?? 'unchecked', input.createdBy, now, now)
  const created = await first<DemoPreviewRow>(db, 'SELECT * FROM demo_previews WHERE id = ?', id)
  if (!created) throw new Error('Preview insert did not produce a row.')
  return created
}

export async function getPreview(db: D1Database, id: string): Promise<DemoPreviewRow | null> {
  return first<DemoPreviewRow>(db, 'SELECT * FROM demo_previews WHERE id = ?', id)
}

export async function listPreviews(db: D1Database, options: { status?: string; category?: string; q?: string; limit?: number } = {}): Promise<DemoPreviewRow[]> {
  const limit = Math.max(1, Math.min(options.limit ?? 100, 200))
  const where: string[] = []
  const params: unknown[] = []
  if (options.status) { where.push('status = ?'); params.push(options.status) }
  if (options.category) { where.push('category = ?'); params.push(options.category) }
  if (options.q) { where.push('lower(business_name) LIKE ?'); params.push(`%${options.q.toLowerCase()}%`) }
  const sql = `SELECT * FROM demo_previews${where.length ? ` WHERE ${where.join(' AND ')}` : ''} ORDER BY updated_at DESC LIMIT ?`
  return all<DemoPreviewRow>(db, sql, ...params, limit)
}

export async function previewsForLead(db: D1Database, leadId: string): Promise<DemoPreviewRow[]> {
  return all<DemoPreviewRow>(db, 'SELECT * FROM demo_previews WHERE lead_id = ? ORDER BY updated_at DESC', leadId)
}

export async function updatePreview(db: D1Database, id: string, patch: Partial<{ status: string; theme: string; content: DemoContent; businessName: string; approvedBy: string | null; approvedAt: string | null; qualityStatus: string; source: string }>): Promise<void> {
  const sets: string[] = []
  const params: unknown[] = []
  if (patch.status !== undefined) { sets.push('status = ?'); params.push(patch.status) }
  if (patch.theme !== undefined) { sets.push('theme = ?'); params.push(patch.theme) }
  if (patch.content !== undefined) { sets.push('content = ?'); params.push(JSON.stringify(patch.content)) }
  if (patch.businessName !== undefined) { sets.push('business_name = ?'); params.push(patch.businessName) }
  if (patch.approvedBy !== undefined) { sets.push('approved_by = ?'); params.push(patch.approvedBy) }
  if (patch.approvedAt !== undefined) { sets.push('approved_at = ?'); params.push(patch.approvedAt) }
  if (patch.qualityStatus !== undefined) { sets.push('quality_status = ?'); params.push(patch.qualityStatus) }
  if (patch.source !== undefined) { sets.push('source = ?'); params.push(patch.source) }
  if (!sets.length) return
  sets.push('updated_at = ?')
  params.push(nowIso(), id)
  await run(db, `UPDATE demo_previews SET ${sets.join(', ')} WHERE id = ?`, ...params)
}

export async function saveVersion(db: D1Database, previewId: string, version: number, content: DemoContent, theme: string, createdBy: string | null): Promise<void> {
  await run(db, 'INSERT INTO demo_preview_versions (id, preview_id, version, content, theme, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
    newId(), previewId, version, JSON.stringify(content), theme, createdBy, nowIso())
}

export async function latestVersion(db: D1Database, previewId: string): Promise<number> {
  const row = await first<{ v: number }>(db, 'SELECT COALESCE(MAX(version), 0) AS v FROM demo_preview_versions WHERE preview_id = ?', previewId)
  return row?.v ?? 0
}

export async function demoUsage(db: D1Database): Promise<{ total: number; draft: number; pending: number; approved: number; rejected: number; shared: number }> {
  const row = await first<{ total: number; draft: number; pending: number; approved: number; rejected: number; shared: number }>(db,
    `SELECT
      (SELECT COUNT(*) FROM demo_previews) AS total,
      (SELECT COUNT(*) FROM demo_previews WHERE status = 'draft') AS draft,
      (SELECT COUNT(*) FROM demo_previews WHERE status = 'pending_review') AS pending,
      (SELECT COUNT(*) FROM demo_previews WHERE status = 'approved') AS approved,
      (SELECT COUNT(*) FROM demo_previews WHERE status = 'rejected') AS rejected,
      (SELECT COUNT(*) FROM demo_previews WHERE status = 'shared') AS shared`)
  return { total: row?.total ?? 0, draft: row?.draft ?? 0, pending: row?.pending ?? 0, approved: row?.approved ?? 0, rejected: row?.rejected ?? 0, shared: row?.shared ?? 0 }
}
