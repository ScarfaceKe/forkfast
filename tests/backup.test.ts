import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { runMigrations } from '../src/server/db/migrator'
import { runBackup, restoreBackupInto, readBackupPayload, verifyBackup } from '../src/server/ops/backup'
import { createTestEnv, createMemoryBucket, type TestEnv } from './helpers'
import { newId, nowIso } from '../src/server/db/client'

let source: TestEnv
let target: TestEnv
const sourceBucket = createMemoryBucket()
const targetBucket = createMemoryBucket()

const leadBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4])
const customerBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 9, 8, 7, 6])

async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', bytes as unknown as BufferSource)
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('')
}

async function bucketText(bucket: ReturnType<typeof createMemoryBucket>, key: string): Promise<string> {
  const object = await bucket.get(key)
  if (!object) throw new Error(`Missing object ${key}`)
  return new Response(object.body).text()
}

async function copyObject(from: ReturnType<typeof createMemoryBucket>, to: ReturnType<typeof createMemoryBucket>, key: string): Promise<void> {
  const original = await from.get(key)
  if (!original) throw new Error(`Missing object ${key}`)
  const bytes = new Uint8Array(await new Response(original.body).arrayBuffer())
  await to.put(key, bytes, { httpMetadata: { contentType: original.httpMetadata.contentType ?? undefined } })
}

beforeAll(async () => {
  source = await createTestEnv({ FILES: sourceBucket } as any)
  target = await createTestEnv({ FILES: targetBucket } as any)
  await runMigrations(source.env.DB!)
  await runMigrations(target.env.DB!)
})

afterAll(async () => {
  await source.dispose()
  await target.dispose()
})

async function seed(db: D1Database) {
  const now = nowIso()
  const leadId = newId()
  await db.prepare(`INSERT INTO leads (id, business_name, name_key, category, subcategory, description, business_model, offerings, website_status, website_url, website_domain, website_issues, location, town, county, shopping_mall, branch, maps_url, status, qualification, outreach_ready, sources, source_url, verification, physically_visited, contacted, priority, duplicate_of, created_by, created_at, updated_at)
     VALUES (?, 'Alice Bites', 'alicebites', 'shawarma', '', '', 'ready_made', '[]', 'none', '', '', '[]', 'CBD', 'Nairobi', '', '', '', '', 'new', 'qualified', 1, '[]', '', 'manual', 0, 0, 50, NULL, 'test', ?, ?)`).bind(leadId, now, now).run()
  const previewId = newId()
  await db.prepare(`INSERT INTO demo_previews (id, lead_id, template_key, category, theme, business_name, content, status, preview_url, created_by, created_at, updated_at) VALUES (?, ?, 'forkfast-core', 'shawarma', 'navy', 'Alice Bites', '{}', 'approved', 'https://example.com', 'test', ?, ?)`).bind(previewId, leadId, now, now).run()

  await db.prepare("INSERT INTO customers (id, name, email, phone, status, created_at, updated_at) VALUES (?, 'Alice', 'alice@example.com', '254700000001', 'active', ?, ?)").bind(newId(), now, now).run()
  const customer = await db.prepare("SELECT id FROM customers WHERE email = 'alice@example.com'").first<{ id: string }>()
  const customerId = customer!.id
  const websiteId = newId()
  await db.prepare("INSERT INTO customer_websites (id, customer_id, lead_id, preview_id, project_ref, business_name, package_name, theme_key, status, subdomain, created_at, updated_at) VALUES (?, ?, ?, ?, 'FF-TEST', 'Alice Bites', 'standard', 'navy', 'live', 'alice-bites', ?, ?)").bind(websiteId, customerId, leadId, previewId, now, now).run()
  const purchaseId = newId()
  await db.prepare("INSERT INTO website_purchases (id, preview_id, lead_id, business_name, theme_key, customer_name, customer_phone, customer_email, amount_minor, setup_fee_minor, maintenance_monthly_minor, currency, package_type, price_snapshot, price_version, status, mpesa_receipt, paid_at, created_at, updated_at) VALUES (?, ?, ?, 'Alice Bites', 'navy', 'Alice', '254700000001', 'alice@example.com', 100000, 0, 5000, 'KES', 'monthly', '{}', 1, 'paid', 'RCPT1', ?, ?, ?)").bind(purchaseId, previewId, leadId, now, now, now).run()
  await db.prepare("INSERT INTO website_subscriptions (id, customer_id, website_id, purchase_id, package_type, amount_minor, currency, status, billing_frequency, next_billing_date, last_payment_at, created_at, updated_at) VALUES (?, ?, ?, ?, 'monthly', 95000, 'KES', 'active', 'monthly', ?, ?, ?, ?)").bind(newId(), customerId, websiteId, purchaseId, now, now, now, now).run()
  await db.prepare("INSERT INTO system_settings (key, value, updated_at) VALUES ('business_name', ?, ?)").bind(JSON.stringify('Alice Bites'), now).run()

  // A credential column that must never appear in a backup object.
  await db.prepare("INSERT INTO merchant_payment_connections (id, tenant_type, tenant_id, megapay_email, encrypted_api_key, connection_status, verification_status, created_at, updated_at) VALUES (?, 'platform', 'forkfast', 'merchant@example.com', 'super-secret-api-key', 'connected', 'unverified', ?, ?)").bind(newId(), now, now).run()

  // R2-backed rows: one lead attachment and one customer website asset.
  const leadStorageKey = `leads/${leadId}/photo.png`
  await sourceBucket.put(leadStorageKey, leadBytes, { httpMetadata: { contentType: 'image/png' } })
  await db.prepare("INSERT INTO lead_attachments (id, lead_id, category, original_filename, content_type, size_bytes, storage_key, sha256, description, uploaded_by, created_at) VALUES (?, ?, 'photos', 'photo.png', 'image/png', ?, ?, ?, 'Test photo', 'test', ?)").bind(newId(), leadId, leadBytes.byteLength, leadStorageKey, await sha256Hex(leadBytes), now).run()

  const customerStorageKey = `customers/${customerId}/websites/${websiteId}/logo.png`
  await sourceBucket.put(customerStorageKey, customerBytes, { httpMetadata: { contentType: 'image/png' } })
  await db.prepare("INSERT INTO customer_website_assets (id, website_id, customer_id, category, original_filename, content_type, size_bytes, storage_key, sha256, created_at) VALUES (?, ?, ?, 'logo', 'logo.png', 'image/png', ?, ?, ?, ?)").bind(newId(), websiteId, customerId, customerBytes.byteLength, customerStorageKey, await sha256Hex(customerBytes), now).run()

  return { customerId, websiteId, purchaseId, leadStorageKey, customerStorageKey }
}

describe('backup and restore', () => {
  it('creates a verified backup and restores the database and R2 assets into a fresh environment', async () => {
    const seeded = await seed(source.env.DB!)
    const run = await runBackup(source.env.DB!, source.env, { triggeredBy: 'test' })
    expect(run.status).toBe('succeeded')
    expect(run.verified_at).toBeTruthy()
    expect(run.checksum).toBeTruthy()
    expect(run.asset_storage_key).toBeTruthy()
    expect(run.asset_count).toBe(2)
    expect(run.asset_bytes).toBe(leadBytes.byteLength + customerBytes.byteLength)

    const text = await bucketText(sourceBucket, run.storage_key!)
    expect(text).not.toContain('super-secret-api-key')
    const manifestText = await bucketText(sourceBucket, run.asset_storage_key!)
    expect(manifestText).toContain(seeded.leadStorageKey)
    expect(manifestText).toContain(seeded.customerStorageKey)

    const verified = await verifyBackup(source.env.DB!, source.env, run.id)
    expect(verified.ok).toBe(true)
    expect(verified.message).toMatch(/verified/i)

    // Simulate moving the backup objects to the restore environment's bucket.
    await copyObject(sourceBucket, targetBucket, run.storage_key!)
    await copyObject(sourceBucket, targetBucket, run.asset_storage_key!)

    const restored = await restoreBackupInto(target.env.DB!, target.env, { storageKey: run.storage_key! })
    expect(restored.tables).toBeGreaterThan(0)
    expect(restored.rows).toBeGreaterThan(0)
    expect(restored.assets).toBe(2)

    const customers = await target.env.DB!.prepare('SELECT COUNT(*) AS n FROM customers').first<{ n: number }>()
    const websites = await target.env.DB!.prepare('SELECT COUNT(*) AS n FROM customer_websites').first<{ n: number }>()
    const purchases = await target.env.DB!.prepare('SELECT COUNT(*) AS n FROM website_purchases').first<{ n: number }>()
    const subscriptions = await target.env.DB!.prepare('SELECT COUNT(*) AS n FROM website_subscriptions').first<{ n: number }>()
    expect(customers?.n).toBe(1)
    expect(websites?.n).toBe(1)
    expect(purchases?.n).toBe(1)
    expect(subscriptions?.n).toBe(1)

    const setting = await target.env.DB!.prepare("SELECT value FROM system_settings WHERE key = 'business_name'").first<{ value: string }>()
    expect(setting?.value).toBe(JSON.stringify('Alice Bites'))

    const connection = await target.env.DB!.prepare("SELECT encrypted_api_key FROM merchant_payment_connections WHERE tenant_id = 'forkfast'").first<{ encrypted_api_key: string }>()
    expect(connection?.encrypted_api_key).toMatch(/^redacted:merchant_payment_connections:/)

    const restoredLead = await targetBucket.get(seeded.leadStorageKey)
    expect(restoredLead).not.toBeNull()
    expect(new Uint8Array(await new Response(restoredLead!.body).arrayBuffer())).toEqual(leadBytes)
    expect(restoredLead!.httpMetadata.contentType).toBe('image/png')

    const restoredCustomer = await targetBucket.get(seeded.customerStorageKey)
    expect(restoredCustomer).not.toBeNull()
    expect(new Uint8Array(await new Response(restoredCustomer!.body).arrayBuffer())).toEqual(customerBytes)

    const backup = await readBackupPayload(target.env, run.storage_key!)
    expect(backup.tables.customers.rows.length).toBe(1)
  })

  it('refuses to replace a non-empty database without confirmation and restores the audit trigger after a confirmed restore', async () => {
    const bucket = createMemoryBucket()
    const occupied = await createTestEnv({ FILES: bucket } as any)
    await runMigrations(occupied.env.DB!)
    const now = nowIso()
    await occupied.env.DB!.prepare("INSERT INTO system_settings (key, value, updated_at) VALUES ('business_name', ?, ?)").bind(JSON.stringify('Occupied Business'), now).run()
    await occupied.env.DB!.prepare("INSERT INTO audit_log (id, action, outcome, metadata, created_at) VALUES ('existing-audit', 'test.existing', 'success', '{}', ?)").bind(now).run()

    const run = await runBackup(source.env.DB!, source.env, { triggeredBy: 'test' })
    expect(run.status).toBe('succeeded')
    await copyObject(sourceBucket, bucket, run.storage_key!)
    await copyObject(sourceBucket, bucket, run.asset_storage_key!)

    // Without explicit confirmation the occupied database is left untouched.
    await expect(
      restoreBackupInto(occupied.env.DB!, occupied.env, { storageKey: run.storage_key! }),
    ).rejects.toThrow(/not empty.*confirmReplace/i)
    const marker = await occupied.env.DB!.prepare("SELECT value FROM system_settings WHERE key = 'business_name'").first<{ value: string }>()
    expect(marker?.value).toBe(JSON.stringify('Occupied Business'))
    const existingAudit = await occupied.env.DB!.prepare("SELECT id FROM audit_log WHERE id = 'existing-audit'").first<{ id: string }>()
    expect(existingAudit?.id).toBe('existing-audit')

    // With confirmation the restore succeeds even though audit_log rejects DELETE.
    const restored = await restoreBackupInto(occupied.env.DB!, occupied.env, { storageKey: run.storage_key!, confirmReplace: true })
    expect(restored.rows).toBeGreaterThan(0)
    expect(restored.assets).toBe(2)
    const restoredSetting = await occupied.env.DB!.prepare("SELECT value FROM system_settings WHERE key = 'business_name'").first<{ value: string }>()
    expect(restoredSetting?.value).toBe(JSON.stringify('Alice Bites'))
    const auditRow = await occupied.env.DB!.prepare('SELECT id FROM audit_log LIMIT 1').first<{ id: string }>()
    expect(auditRow?.id).toBeTruthy()
    await expect(
      occupied.env.DB!.prepare('DELETE FROM audit_log WHERE id = ?').bind(auditRow!.id).run(),
    ).rejects.toThrow(/append-only/i)
    await occupied.dispose()
  })

  it('marks a backup as failed when storage is unavailable', async () => {
    const noStorage = await createTestEnv({ FILES: undefined } as any)
    await runMigrations(noStorage.env.DB!)
    const run = await runBackup(noStorage.env.DB!, noStorage.env, { triggeredBy: 'test' })
    expect(run.status).toBe('failed')
    expect(run.error).toMatch(/storage/i)
    const incident = await noStorage.env.DB!.prepare("SELECT COUNT(*) AS n FROM system_incidents WHERE fingerprint = 'backup.failure'").first<{ n: number }>()
    expect(incident?.n).toBeGreaterThan(0)
    await noStorage.dispose()
  })

  it('fails and removes partial objects when a referenced R2 asset is missing', async () => {
    const emptyBucket = createMemoryBucket()
    const env = await createTestEnv({ FILES: emptyBucket } as any)
    await runMigrations(env.env.DB!)
    const now = nowIso()
    const leadId = newId()
    await env.env.DB!.prepare(`INSERT INTO leads (id, business_name, name_key, category, subcategory, description, business_model, offerings, website_status, website_url, website_domain, website_issues, location, town, county, shopping_mall, branch, maps_url, status, qualification, outreach_ready, sources, source_url, verification, physically_visited, contacted, priority, duplicate_of, created_by, created_at, updated_at)
       VALUES (?, 'Missing Asset', 'missingasset', 'shawarma', '', '', 'ready_made', '[]', 'none', '', '', '[]', 'CBD', 'Nairobi', '', '', '', '', 'new', 'qualified', 1, '[]', '', 'manual', 0, 0, 50, NULL, 'test', ?, ?)`).bind(leadId, now, now).run()
    await env.env.DB!.prepare("INSERT INTO lead_attachments (id, lead_id, category, original_filename, content_type, size_bytes, storage_key, sha256, description, uploaded_by, created_at) VALUES (?, ?, 'photos', 'missing.png', 'image/png', 12, ?, '', NULL, 'test', ?)").bind(newId(), leadId, `leads/${leadId}/missing.png`, now).run()

    const run = await runBackup(env.env.DB!, env.env, { triggeredBy: 'test' })
    expect(run.status).toBe('failed')
    expect(run.error).toMatch(/missing/i)
    expect(emptyBucket.keys()).toHaveLength(0)
    await env.dispose()
  })
})
