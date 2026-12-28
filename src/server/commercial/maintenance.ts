// Maintenance requests. Monthly customers get ordinary basic maintenance and
// technical support included. Lifetime customers pay KSh 500 per staff-assisted
// request, and the work may not start until the customer approves the charge
// and pays it. Self-service menu and content edits stay free.
import { all, first, newId, nowIso, run } from '../db/client'
import { ApiError } from '../http/errors'

export const LIFETIME_ASSISTED_MAINTENANCE_MINOR = 50000 // KSh 500

const mapRequest = (row: any) => ({
  id: row.id,
  customerId: row.customer_id,
  websiteId: row.website_id,
  subject: row.subject,
  message: row.message,
  status: row.status,
  chargeMinor: Number(row.charge_minor ?? 0),
  approvalStatus: row.approval_status ?? 'not_required',
  paymentStatus: row.payment_status ?? 'not_required',
  paidAt: row.paid_at ?? null,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
})

export async function listMaintenanceRequests(db: D1Database, websiteId: string): Promise<any[]> {
  const rows = await all<any>(db, 'SELECT * FROM assistance_requests WHERE website_id = ? ORDER BY created_at DESC', websiteId)
  return rows.map(mapRequest)
}

export async function createMaintenanceRequest(
  db: D1Database,
  customerId: string,
  websiteId: string,
  subject: string,
  message: string,
): Promise<any> {
  const website = await first<any>(db, 'SELECT id, package_type, customer_id FROM customer_websites WHERE id = ? AND customer_id = ?', websiteId, customerId)
  if (!website) throw new ApiError(403, 'forbidden', 'Access denied.')
  if (!message.trim()) throw new ApiError(422, 'validation_failed', 'Describe the help you need.')
  const lifetime = website.package_type === 'lifetime'
  const chargeMinor = lifetime ? LIFETIME_ASSISTED_MAINTENANCE_MINOR : 0
  const approvalStatus = lifetime ? 'pending' : 'not_required'
  const paymentStatus = lifetime ? 'pending' : 'not_required'
  const id = newId()
  const now = nowIso()
  await run(
    db,
    `INSERT INTO assistance_requests (id, customer_id, website_id, subject, message, status, charge_minor, approval_status, payment_status, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, 'open', ?, ?, ?, ?, ?)`,
    id, customerId, websiteId, (subject || 'Maintenance request').slice(0, 200), message.slice(0, 4000), chargeMinor, approvalStatus, paymentStatus, now, now,
  )
  const row = await first<any>(db, 'SELECT * FROM assistance_requests WHERE id = ?', id)
  return mapRequest(row)
}

export async function approveMaintenanceCharge(db: D1Database, customerId: string, requestId: string): Promise<any> {
  const row = await first<any>(db, 'SELECT * FROM assistance_requests WHERE id = ? AND customer_id = ?', requestId, customerId)
  if (!row) throw new ApiError(404, 'not_found', 'Maintenance request not found.')
  if ((row.approval_status ?? 'not_required') === 'not_required') return mapRequest(row)
  await run(db, "UPDATE assistance_requests SET approval_status = 'approved', updated_at = ? WHERE id = ? AND approval_status = 'pending'", nowIso(), requestId)
  return mapRequest(await first<any>(db, 'SELECT * FROM assistance_requests WHERE id = ?', requestId))
}

/**
 * Pays a lifetime maintenance charge. The test environment confirms the
 * simulated charge; without the test mode there is no live maintenance
 * payment route yet, so it refuses instead of pretending to charge.
 */
export async function payMaintenanceCharge(db: D1Database, customerId: string, requestId: string, testMode: boolean): Promise<any> {
  const row = await first<any>(db, 'SELECT * FROM assistance_requests WHERE id = ? AND customer_id = ?', requestId, customerId)
  if (!row) throw new ApiError(404, 'not_found', 'Maintenance request not found.')
  if ((row.approval_status ?? 'not_required') === 'not_required' || Number(row.charge_minor ?? 0) === 0) return mapRequest(row)
  if (row.approval_status !== 'approved') throw new ApiError(409, 'approval_required', 'Approve the charge before paying.')
  if (row.payment_status === 'paid') return mapRequest(row)
  if (!testMode) throw new ApiError(503, 'maintenance_payment_not_configured', 'Live maintenance payment is not connected yet.')
  const now = nowIso()
  await run(db, "UPDATE assistance_requests SET payment_status = 'paid', paid_at = ?, updated_at = ? WHERE id = ?", now, now, requestId)
  return mapRequest(await first<any>(db, 'SELECT * FROM assistance_requests WHERE id = ?', requestId))
}

/** Staff may start chargeable work only after approval and payment. */
export async function startMaintenanceWork(db: D1Database, requestId: string): Promise<any> {
  const row = await first<any>(db, 'SELECT * FROM assistance_requests WHERE id = ?', requestId)
  if (!row) throw new ApiError(404, 'not_found', 'Maintenance request not found.')
  if (row.status !== 'open') throw new ApiError(409, 'invalid_status', 'Only open requests can be started.')
  if ((row.approval_status ?? 'not_required') === 'pending' || row.approval_status === 'rejected') {
    throw new ApiError(409, 'approval_required', 'The customer has not approved this chargeable work.')
  }
  if ((row.payment_status ?? 'not_required') === 'pending') {
    throw new ApiError(409, 'payment_required', 'The customer has not paid this chargeable work.')
  }
  await run(db, "UPDATE assistance_requests SET status = 'in_progress', updated_at = ? WHERE id = ?", nowIso(), requestId)
  return mapRequest(await first<any>(db, 'SELECT * FROM assistance_requests WHERE id = ?', requestId))
}
