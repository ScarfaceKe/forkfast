import { all, first, newId, nowIso, run } from '../db/client'
import { ApiError } from '../http/errors'

export interface StaffMember {
  id: string
  websiteId: string
  name: string
  email: string | null
  phone: string | null
  role: string
  status: string
  permissions: string[]
  createdAt: string
  updatedAt: string
}

function map(row: any): StaffMember {
  let permissions: string[] = []
  try { permissions = JSON.parse(row.permissions || '[]') } catch { permissions = [] }
  return {
    id: row.id,
    websiteId: row.website_id,
    name: row.name,
    email: row.email ?? null,
    phone: row.phone ?? null,
    role: row.role,
    status: row.status,
    permissions,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

export async function listStaff(db: D1Database, websiteId: string): Promise<StaffMember[]> {
  const rows = await all<any>(db, 'SELECT * FROM customer_website_staff WHERE website_id = ? ORDER BY created_at ASC', websiteId)
  return rows.map(map)
}

export async function createStaff(db: D1Database, websiteId: string, body: Record<string, unknown>): Promise<StaffMember> {
  const name = typeof body.name === 'string' ? body.name.trim().slice(0, 120) : ''
  if (!name) throw new ApiError(422, 'validation_failed', 'Staff name is required.')
  const role = typeof body.role === 'string' && ['owner', 'manager', 'staff', 'kitchen', 'delivery'].includes(body.role) ? body.role : 'staff'
  const permissions = Array.isArray(body.permissions) ? body.permissions.map(String).slice(0, 50) : []
  const now = nowIso()
  const id = newId()
  await run(db, `INSERT INTO customer_website_staff (id, website_id, name, email, phone, role, status, permissions, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, 'active', ?, ?, ?)`,
    id, websiteId, name,
    typeof body.email === 'string' ? body.email.trim().slice(0, 200) || null : null,
    typeof body.phone === 'string' ? body.phone.trim().slice(0, 40) || null : null,
    role, JSON.stringify(permissions), now, now)
  return map(await first<any>(db, 'SELECT * FROM customer_website_staff WHERE id = ? AND website_id = ?', id, websiteId))
}

export async function updateStaff(db: D1Database, websiteId: string, staffId: string, body: Record<string, unknown>): Promise<StaffMember> {
  const existing = await first<any>(db, 'SELECT * FROM customer_website_staff WHERE id = ? AND website_id = ?', staffId, websiteId)
  if (!existing) throw new ApiError(404, 'not_found', 'Staff member not found.')
  const sets: string[] = []
  const params: unknown[] = []
  if (typeof body.name === 'string') { const name = body.name.trim().slice(0, 120); if (!name) throw new ApiError(422, 'validation_failed', 'Staff name is required.'); sets.push('name = ?'); params.push(name) }
  if (body.email !== undefined) { sets.push('email = ?'); params.push(typeof body.email === 'string' ? body.email.trim().slice(0, 200) || null : null) }
  if (body.phone !== undefined) { sets.push('phone = ?'); params.push(typeof body.phone === 'string' ? body.phone.trim().slice(0, 40) || null : null) }
  if (typeof body.role === 'string' && ['owner', 'manager', 'staff', 'kitchen', 'delivery'].includes(body.role)) { sets.push('role = ?'); params.push(body.role) }
  if (typeof body.status === 'string' && ['active', 'suspended'].includes(body.status)) { sets.push('status = ?'); params.push(body.status) }
  if (Array.isArray(body.permissions)) { sets.push('permissions = ?'); params.push(JSON.stringify(body.permissions.map(String).slice(0, 50))) }
  if (!sets.length) return map(existing)
  sets.push('updated_at = ?'); params.push(nowIso(), staffId, websiteId)
  await run(db, `UPDATE customer_website_staff SET ${sets.join(', ')} WHERE id = ? AND website_id = ?`, ...params)
  return map(await first<any>(db, 'SELECT * FROM customer_website_staff WHERE id = ? AND website_id = ?', staffId, websiteId))
}

export async function deleteStaff(db: D1Database, websiteId: string, staffId: string): Promise<void> {
  const changes = await run(db, 'DELETE FROM customer_website_staff WHERE id = ? AND website_id = ?', staffId, websiteId)
  if (!changes) throw new ApiError(404, 'not_found', 'Staff member not found.')
}