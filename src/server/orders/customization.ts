// Per-tenant product customisation groups, options and product assignments.
// Every query is scoped by website_id so one restaurant can never read or
// change another restaurant's builder settings.
import { all, first, newId, nowIso, run } from '../db/client'
import { ApiError } from '../http/errors'
import {
  defaultBuilderGroups,
  isBuilderType,
  resolveBuilderType,
  type BuilderGroup,
  type BuilderOption,
  type BuilderType,
  type GroupPricingMode,
  type GroupType,
} from '../../shared/builder'

export interface ProductBundle {
  builderType: BuilderType
  /** True when the merchant chose the plain purchase flow (no builder). */
  simple: boolean
  groups: BuilderGroup[]
}

function mapOption(row: any): BuilderOption {
  return {
    id: row.id,
    name: row.name,
    priceMinor: Number(row.price_minor ?? 0),
    imageUrl: row.image_url ?? null,
    available: row.available === 1,
    isDefault: row.is_default === 1,
    layerOrder: Number(row.layer_order ?? 0),
    weightGrams: Number(row.weight_grams ?? 0),
  }
}

function mapGroup(row: any, options: BuilderOption[]): BuilderGroup {
  return {
    id: row.id,
    name: row.name,
    description: row.description ?? null,
    groupType: (row.group_type as GroupType) ?? 'select',
    required: row.required === 1,
    multiple: row.multiple === 1,
    minSelect: Number(row.min_select ?? 0),
    maxSelect: Number(row.max_select ?? 1),
    halfAndHalf: row.half_and_half === 1,
    pricingMode: row.pricing_mode === 'weight' ? 'weight' : 'fixed',
    options,
  }
}

export async function listCustomizationGroups(db: D1Database, websiteId: string): Promise<BuilderGroup[]> {
  const groups = await all<any>(db, 'SELECT * FROM restaurant_customization_groups WHERE website_id = ? ORDER BY sort_order ASC, created_at ASC', websiteId)
  if (!groups.length) return []
  const options = await all<any>(db, 'SELECT * FROM restaurant_customization_options WHERE website_id = ? ORDER BY sort_order ASC, created_at ASC', websiteId)
  const byGroup = new Map<string, BuilderOption[]>()
  for (const row of options) {
    const list = byGroup.get(row.group_id) ?? []
    list.push(mapOption(row))
    byGroup.set(row.group_id, list)
  }
  return groups.map((g) => mapGroup(g, byGroup.get(g.id) ?? []))
}

function parseCount(value: unknown, fallback: number): number {
  const n = Number(value)
  if (!Number.isFinite(n)) return fallback
  return Math.max(0, Math.min(50, Math.round(n)))
}

export async function createCustomizationGroup(db: D1Database, websiteId: string, body: Record<string, unknown>): Promise<BuilderGroup> {
  const name = typeof body.name === 'string' ? body.name.trim().slice(0, 80) : ''
  if (!name) throw new ApiError(422, 'validation_failed', 'Group name is required.')
  const groupType: GroupType = body.groupType === 'text' || body.groupType === 'date' ? body.groupType : 'select'
  const id = newId()
  const now = nowIso()
  const multiple = groupType === 'select' && body.multiple === true
  const minSelect = multiple || body.required === true ? parseCount(body.minSelect, body.required === true ? 1 : 0) : 0
  const maxSelect = multiple ? Math.max(1, parseCount(body.maxSelect, 4)) : 1
  if (minSelect > maxSelect) throw new ApiError(422, 'validation_failed', 'Minimum selections cannot exceed maximum selections.')
  await run(
    db,
    `INSERT INTO restaurant_customization_groups (id, website_id, name, description, group_type, required, multiple, min_select, max_select, half_and_half, pricing_mode, sort_order, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    id, websiteId, name,
    typeof body.description === 'string' ? body.description.trim().slice(0, 300) || null : null,
    groupType, body.required === true ? 1 : 0, multiple ? 1 : 0, minSelect, maxSelect,
    groupType === 'select' && body.halfAndHalf === true ? 1 : 0,
    groupType === 'select' && body.pricingMode === 'weight' ? 'weight' : 'fixed',
    parseCount(body.sortOrder, 0), now, now,
  )
  const groups = await listCustomizationGroups(db, websiteId)
  return groups.find((g) => g.id === id)!
}

export async function updateCustomizationGroup(db: D1Database, websiteId: string, groupId: string, body: Record<string, unknown>): Promise<BuilderGroup> {
  const existing = await first<any>(db, 'SELECT * FROM restaurant_customization_groups WHERE id = ? AND website_id = ?', groupId, websiteId)
  if (!existing) throw new ApiError(404, 'not_found', 'Customisation group not found.')
  const sets: string[] = []
  const params: unknown[] = []
  if (typeof body.name === 'string') {
    const name = body.name.trim().slice(0, 80)
    if (!name) throw new ApiError(422, 'validation_failed', 'Group name is required.')
    sets.push('name = ?'); params.push(name)
  }
  if (body.description !== undefined) { sets.push('description = ?'); params.push(typeof body.description === 'string' ? body.description.trim().slice(0, 300) || null : null) }
  const groupType: GroupType = body.groupType === 'text' || body.groupType === 'date' ? body.groupType : (existing.group_type as GroupType)
  if (body.groupType !== undefined) { sets.push('group_type = ?'); params.push(groupType) }
  if (body.required !== undefined) { sets.push('required = ?'); params.push(body.required === true ? 1 : 0) }
  const multiple = groupType === 'select' ? (body.multiple !== undefined ? body.multiple === true : existing.multiple === 1) : false
  if (body.multiple !== undefined) { sets.push('multiple = ?'); params.push(multiple ? 1 : 0) }
  const minSelect = body.minSelect !== undefined ? parseCount(body.minSelect, existing.min_select) : Number(existing.min_select ?? 0)
  const maxSelect = body.maxSelect !== undefined ? Math.max(1, parseCount(body.maxSelect, existing.max_select)) : Number(existing.max_select ?? 1)
  if (minSelect > maxSelect) throw new ApiError(422, 'validation_failed', 'Minimum selections cannot exceed maximum selections.')
  if (body.minSelect !== undefined) { sets.push('min_select = ?'); params.push(minSelect) }
  if (body.maxSelect !== undefined) { sets.push('max_select = ?'); params.push(maxSelect) }
  if (body.halfAndHalf !== undefined) {
    sets.push('half_and_half = ?'); params.push(groupType === 'select' && body.halfAndHalf === true ? 1 : 0)
  }
  if (body.pricingMode !== undefined) {
    const mode: GroupPricingMode = groupType === 'select' && body.pricingMode === 'weight' ? 'weight' : 'fixed'
    sets.push('pricing_mode = ?'); params.push(mode)
  }
  if (body.sortOrder !== undefined) { sets.push('sort_order = ?'); params.push(parseCount(body.sortOrder, existing.sort_order)) }
  if (!sets.length) return (await listCustomizationGroups(db, websiteId)).find((g) => g.id === groupId)!
  sets.push('updated_at = ?'); params.push(nowIso(), groupId, websiteId)
  await run(db, `UPDATE restaurant_customization_groups SET ${sets.join(', ')} WHERE id = ? AND website_id = ?`, ...params)
  return (await listCustomizationGroups(db, websiteId)).find((g) => g.id === groupId)!
}

export async function deleteCustomizationGroup(db: D1Database, websiteId: string, groupId: string): Promise<void> {
  const changes = await run(db, 'DELETE FROM restaurant_customization_groups WHERE id = ? AND website_id = ?', groupId, websiteId)
  if (!changes) throw new ApiError(404, 'not_found', 'Customisation group not found.')
}

export async function createCustomizationOption(db: D1Database, websiteId: string, groupId: string, body: Record<string, unknown>): Promise<BuilderOption> {
  const group = await first<any>(db, 'SELECT id FROM restaurant_customization_groups WHERE id = ? AND website_id = ?', groupId, websiteId)
  if (!group) throw new ApiError(404, 'not_found', 'Customisation group not found.')
  const name = typeof body.name === 'string' ? body.name.trim().slice(0, 80) : ''
  if (!name) throw new ApiError(422, 'validation_failed', 'Option name is required.')
  const priceMinor = Number(body.priceMinor ?? 0)
  if (!Number.isFinite(priceMinor) || priceMinor < 0 || priceMinor > 10_000_000) throw new ApiError(422, 'validation_failed', 'Option price must be zero or more.')
  const layerOrder = Math.round(Number(body.layerOrder ?? 0))
  if (!Number.isFinite(layerOrder) || layerOrder < 0 || layerOrder > 100000) throw new ApiError(422, 'validation_failed', 'Layer order must be zero or more.')
  const weightGrams = Math.round(Number(body.weightGrams ?? 0))
  if (!Number.isFinite(weightGrams) || weightGrams < 0 || weightGrams > 100000) throw new ApiError(422, 'validation_failed', 'Weight must be zero or more grams.')
  const id = newId()
  const now = nowIso()
  await run(
    db,
    `INSERT INTO restaurant_customization_options (id, group_id, website_id, name, price_minor, image_url, available, is_default, sort_order, layer_order, weight_grams, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    id, groupId, websiteId, name, Math.round(priceMinor),
    typeof body.imageUrl === 'string' ? body.imageUrl.trim().slice(0, 1000) || null : null,
    body.available === false ? 0 : 1, body.isDefault === true ? 1 : 0, parseCount(body.sortOrder, 0), layerOrder, weightGrams, now, now,
  )
  const option = await first<any>(db, 'SELECT * FROM restaurant_customization_options WHERE id = ? AND website_id = ?', id, websiteId)
  return mapOption(option)
}

export async function updateCustomizationOption(db: D1Database, websiteId: string, optionId: string, body: Record<string, unknown>): Promise<BuilderOption> {
  const existing = await first<any>(db, 'SELECT * FROM restaurant_customization_options WHERE id = ? AND website_id = ?', optionId, websiteId)
  if (!existing) throw new ApiError(404, 'not_found', 'Customisation option not found.')
  const sets: string[] = []
  const params: unknown[] = []
  if (typeof body.name === 'string') {
    const name = body.name.trim().slice(0, 80)
    if (!name) throw new ApiError(422, 'validation_failed', 'Option name is required.')
    sets.push('name = ?'); params.push(name)
  }
  if (body.priceMinor !== undefined) {
    const priceMinor = Number(body.priceMinor)
    if (!Number.isFinite(priceMinor) || priceMinor < 0 || priceMinor > 10_000_000) throw new ApiError(422, 'validation_failed', 'Option price must be zero or more.')
    sets.push('price_minor = ?'); params.push(Math.round(priceMinor))
  }
  if (body.imageUrl !== undefined) { sets.push('image_url = ?'); params.push(typeof body.imageUrl === 'string' ? body.imageUrl.trim().slice(0, 1000) || null : null) }
  if (body.available !== undefined) { sets.push('available = ?'); params.push(body.available ? 1 : 0) }
  if (body.isDefault !== undefined) { sets.push('is_default = ?'); params.push(body.isDefault ? 1 : 0) }
  if (body.layerOrder !== undefined) {
    const layerOrder = Math.round(Number(body.layerOrder))
    if (!Number.isFinite(layerOrder) || layerOrder < 0 || layerOrder > 100000) throw new ApiError(422, 'validation_failed', 'Layer order must be zero or more.')
    sets.push('layer_order = ?'); params.push(layerOrder)
  }
  if (body.weightGrams !== undefined) {
    const weightGrams = Math.round(Number(body.weightGrams))
    if (!Number.isFinite(weightGrams) || weightGrams < 0 || weightGrams > 100000) throw new ApiError(422, 'validation_failed', 'Weight must be zero or more grams.')
    sets.push('weight_grams = ?'); params.push(weightGrams)
  }
  if (body.sortOrder !== undefined) { sets.push('sort_order = ?'); params.push(parseCount(body.sortOrder, existing.sort_order)) }
  if (!sets.length) return mapOption(existing)
  sets.push('updated_at = ?'); params.push(nowIso(), optionId, websiteId)
  await run(db, `UPDATE restaurant_customization_options SET ${sets.join(', ')} WHERE id = ? AND website_id = ?`, ...params)
  return mapOption(await first<any>(db, 'SELECT * FROM restaurant_customization_options WHERE id = ? AND website_id = ?', optionId, websiteId))
}

export async function deleteCustomizationOption(db: D1Database, websiteId: string, optionId: string): Promise<void> {
  const changes = await run(db, 'DELETE FROM restaurant_customization_options WHERE id = ? AND website_id = ?', optionId, websiteId)
  if (!changes) throw new ApiError(404, 'not_found', 'Customisation option not found.')
}

export async function getProductGroupIds(db: D1Database, websiteId: string, menuItemId: string): Promise<string[]> {
  const rows = await all<{ group_id: string }>(db, 'SELECT group_id FROM restaurant_product_groups WHERE website_id = ? AND menu_item_id = ? ORDER BY sort_order ASC', websiteId, menuItemId)
  return rows.map((r) => r.group_id)
}

export async function setProductGroups(
  db: D1Database,
  websiteId: string,
  menuItemId: string,
  body: Record<string, unknown>,
): Promise<ProductBundle> {
  const item = await first<any>(db, 'SELECT * FROM restaurant_menu_items WHERE id = ? AND website_id = ?', menuItemId, websiteId)
  if (!item) throw new ApiError(404, 'not_found', 'Menu item not found.')
  let builderType = item.builder_type ?? 'auto'
  if (body.builderType !== undefined) {
    const value = String(body.builderType)
    if (value !== 'auto' && value !== 'simple' && !isBuilderType(value)) throw new ApiError(422, 'validation_failed', 'Unknown builder type.')
    builderType = value
  }
  if (body.groupIds !== undefined) {
    if (!Array.isArray(body.groupIds)) throw new ApiError(422, 'validation_failed', 'groupIds must be a list.')
    const ids = [...new Set(body.groupIds.map(String))]
    if (ids.length) {
      const placeholders = ids.map(() => '?').join(',')
      const owned = await all<{ id: string }>(db, `SELECT id FROM restaurant_customization_groups WHERE website_id = ? AND id IN (${placeholders})`, websiteId, ...ids)
      if (owned.length !== ids.length) throw new ApiError(422, 'validation_failed', 'One of the groups does not belong to this restaurant.')
    }
    await run(db, 'DELETE FROM restaurant_product_groups WHERE website_id = ? AND menu_item_id = ?', websiteId, menuItemId)
    for (let i = 0; i < ids.length; i += 1) {
      await run(db, 'INSERT INTO restaurant_product_groups (menu_item_id, group_id, website_id, sort_order) VALUES (?, ?, ?, ?)', menuItemId, ids[i], websiteId, i)
    }
  }
  await run(db, 'UPDATE restaurant_menu_items SET builder_type = ?, updated_at = ? WHERE id = ? AND website_id = ?', builderType, nowIso(), menuItemId, websiteId)
  return resolveProductBundle(db, websiteId, { id: menuItemId, name: item.name, builder_type: builderType }, await websiteCategory(db, websiteId))
}

export async function websiteCategory(db: D1Database, websiteId: string): Promise<string> {
  const row = await first<{ category: string | null }>(
    db,
    `SELECT p.category FROM customer_websites w LEFT JOIN demo_previews p ON p.id = w.preview_id WHERE w.id = ?`,
    websiteId,
  )
  return row?.category ?? 'restaurant'
}

/**
 * Returns the groups for one product. Attached merchant groups win; otherwise
 * the category default groups are used so the builder works out of the box.
 */
export async function resolveProductBundle(
  db: D1Database,
  websiteId: string,
  item: { id: string; name: string; builder_type?: string | null; builderType?: string | null },
  category: string,
): Promise<ProductBundle> {
  const configured = item.builder_type ?? item.builderType ?? 'auto'
  const builderType = resolveBuilderType(isBuilderType(configured) ? configured : 'auto', category, item.name)
  if (configured === 'simple') return { builderType, simple: true, groups: [] }
  const attached = await all<any>(db, 'SELECT group_id FROM restaurant_product_groups WHERE website_id = ? AND menu_item_id = ? ORDER BY sort_order ASC', websiteId, item.id)
  if (attached.length) {
    const allGroups = await listCustomizationGroups(db, websiteId)
    const byId = new Map(allGroups.map((g) => [g.id, g]))
    const groups = attached.map((r) => byId.get(r.group_id)).filter((g): g is BuilderGroup => Boolean(g))
    return { builderType, simple: false, groups }
  }
  return { builderType, simple: false, groups: defaultBuilderGroups(builderType) }
}
