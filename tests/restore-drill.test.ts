// Non-production restore drill. Runs against local D1 (workerd) and an
// in-memory R2 stand-in. Prints one JSON line per step for the runbook record.
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { runMigrations } from '../src/server/db/migrator'
import { newId, nowIso } from '../src/server/db/client'
import { restoreBackupInto, runBackup, verifyBackup } from '../src/server/ops/backup'
import { createMemoryBucket, createTestEnv, type TestEnv } from './helpers'

const sourceBucket = createMemoryBucket()
const freshBucket = createMemoryBucket()
const occupiedBucket = createMemoryBucket()
let source: TestEnv
let fresh: TestEnv
let occupied: TestEnv

const leadBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4])
const assetKey = 'leads/drill/photo.png'

async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', bytes as unknown as BufferSource)
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('')
}

async function copyObject(from: ReturnType<typeof createMemoryBucket>, to: ReturnType<typeof createMemoryBucket>, key: string) {
  const original = await from.get(key)
  if (!original) throw new Error(`Missing object ${key}`)
  const bytes = new Uint8Array(await new Response(original.body).arrayBuffer())
  await to.put(key, bytes, { httpMetadata: { contentType: original.httpMetadata.contentType ?? undefined } })
}

function record(step: string, data: Record<string, unknown>) {
  console.log(`DRILL ${JSON.stringify({ at: new Date().toISOString(), step, ...data })}`)
}

async function seed() {
  const db = source.env.DB!
  const now = nowIso()
  const leadId = newId()
  await sourceBucket.put(assetKey, leadBytes, { httpMetadata: { contentType: 'image/png' } })
  await db.prepare(`INSERT INTO leads (id, business_name, name_key, category, subcategory, description, business_model, offerings, website_status, website_url, website_domain, website_issues, location, town, county, shopping_mall, branch, maps_url, status, qualification, outreach_ready, sources, source_url, verification, physically_visited, contacted, priority, duplicate_of, created_by, created_at, updated_at)
     VALUES (?, 'Drill Bites', 'drillbites', 'shawarma', '', '', 'ready_made', '[]', 'none', '', '', '[]', 'CBD', 'Nairobi', '', '', '', '', 'new', 'qualified', 1, '[]', '', 'manual', 0, 0, 50, NULL, 'drill', ?, ?)`).bind(leadId, now, now).run()
  await db.prepare("INSERT INTO lead_attachments (id, lead_id, category, original_filename, content_type, size_bytes, storage_key, sha256, description, uploaded_by, created_at) VALUES (?, ?, 'photos', 'photo.png', 'image/png', ?, ?, ?, 'Drill photo', 'drill', ?)").bind(newId(), leadId, leadBytes.byteLength, assetKey, await sha256Hex(leadBytes), now).run()
  await db.prepare("INSERT INTO customers (id, name, email, phone, status, created_at, updated_at) VALUES (?, 'Drill Customer', 'drill@example.com', '254700000009', 'active', ?, ?)").bind(newId(), now, now).run()
  await db.prepare("INSERT OR REPLACE INTO system_settings (key, value, updated_at) VALUES ('business_name', ?, ?)").bind(JSON.stringify('Drill Bites'), now).run()
  await db.prepare("INSERT INTO merchant_payment_connections (id, tenant_type, tenant_id, megapay_email, encrypted_api_key, connection_status, verification_status, created_at, updated_at) VALUES (?, 'platform', 'forkfast', 'drill@example.com', 'drill-secret-key', 'connected', 'unverified', ?, ?)").bind(newId(), now, now).run()
  return { leadId }
}

beforeAll(async () => {
  source = await createTestEnv({ FILES: sourceBucket } as any)
  fresh = await createTestEnv({ FILES: freshBucket } as any)
  occupied = await createTestEnv({ FILES: occupiedBucket } as any)
  await runMigrations(source.env.DB!)
  await runMigrations(fresh.env.DB!)
  await runMigrations(occupied.env.DB!)
})

afterAll(async () => {
  await source.dispose()
  await fresh.dispose()
  await occupied.dispose()
})

describe('restore drill', () => {
  it('runs backup, fresh restore and confirmed non-empty restore', async () => {
    const seeded = await seed()

    // 1. Backup on the source copy.
    const backupStarted = Date.now()
    const run = await runBackup(source.env.DB!, source.env, { triggeredBy: 'drill' })
    expect(run.status).toBe('succeeded')
    record('backup', {
      backupId: run.id,
      storageKey: run.storage_key,
      assetStorageKey: run.asset_storage_key,
      checksum: run.checksum,
      tables: run.table_count,
      rows: run.row_count,
      assets: run.asset_count,
      assetBytes: run.asset_bytes,
      durationMs: Date.now() - backupStarted,
    })

    const verified = await verifyBackup(source.env.DB!, source.env, run.id)
    expect(verified.ok).toBe(true)
    record('verify', { ok: verified.ok, message: verified.message })

    // Move both objects to the drill buckets (non-production copy).
    await copyObject(sourceBucket, freshBucket, run.storage_key!)
    await copyObject(sourceBucket, freshBucket, run.asset_storage_key!)
    await copyObject(sourceBucket, occupiedBucket, run.storage_key!)
    await copyObject(sourceBucket, occupiedBucket, run.asset_storage_key!)

    // 2. Fresh restore.
    const freshStarted = Date.now()
    const freshResult = await restoreBackupInto(fresh.env.DB!, fresh.env, { storageKey: run.storage_key!, confirmReplace: true })
    expect(freshResult.assets).toBe(1)
    record('fresh-restore', { ...freshResult, durationMs: Date.now() - freshStarted })

    const freshCounts = {
      leads: (await fresh.env.DB!.prepare('SELECT COUNT(*) AS n FROM leads').first<{ n: number }>())?.n,
      customers: (await fresh.env.DB!.prepare('SELECT COUNT(*) AS n FROM customers').first<{ n: number }>())?.n,
      leadAttachments: (await fresh.env.DB!.prepare('SELECT COUNT(*) AS n FROM lead_attachments').first<{ n: number }>())?.n,
    }
    expect(freshCounts.leads).toBe(1)
    expect(freshCounts.customers).toBe(1)
    expect(freshCounts.leadAttachments).toBe(1)
    const freshSetting = await fresh.env.DB!.prepare("SELECT value FROM system_settings WHERE key = 'business_name'").first<{ value: string }>()
    expect(freshSetting?.value).toBe(JSON.stringify('Drill Bites'))
    const freshCredential = await fresh.env.DB!.prepare("SELECT encrypted_api_key FROM merchant_payment_connections WHERE tenant_id = 'forkfast'").first<{ encrypted_api_key: string }>()
    expect(freshCredential?.encrypted_api_key).toMatch(/^redacted:merchant_payment_connections:/)
    const freshAsset = await freshBucket.get(seeded.leadId ? assetKey : assetKey)
    expect(freshAsset).not.toBeNull()
    const freshAssetBytes = new Uint8Array(await new Response(freshAsset!.body).arrayBuffer())
    expect(freshAssetBytes).toEqual(leadBytes)
    await fresh.env.DB!.prepare("INSERT INTO audit_log (id, action, outcome, metadata, created_at) VALUES ('drill-probe', 'drill.probe', 'success', '{}', ?)").bind(nowIso()).run()
    await expect(
      fresh.env.DB!.prepare("DELETE FROM audit_log WHERE id = 'drill-probe'").run(),
    ).rejects.toThrow(/append-only/i)
    record('fresh-restore-checks', {
      counts: freshCounts,
      settingMatches: true,
      credentialPlaceholder: freshCredential?.encrypted_api_key,
      assetChecksumMatches: true,
      auditDeleteRefused: true,
    })

    // 3. Non-empty target: add different data, refuse without confirmation, then confirm.
    const now = nowIso()
    await occupied.env.DB!.prepare("INSERT OR REPLACE INTO system_settings (key, value, updated_at) VALUES ('business_name', ?, ?)").bind(JSON.stringify('Occupied Business'), now).run()
    await occupied.env.DB!.prepare("INSERT INTO audit_log (id, action, outcome, metadata, created_at) VALUES ('existing-audit', 'drill.existing', 'success', '{}', ?)").bind(now).run()
    await occupied.env.DB!.prepare("INSERT INTO customers (id, name, email, phone, status, created_at, updated_at) VALUES (?, 'Old Customer', 'old@example.com', '254700000008', 'active', ?, ?)").bind(newId(), now, now).run()

    let refusal = ''
    try {
      await restoreBackupInto(occupied.env.DB!, occupied.env, { storageKey: run.storage_key! })
      throw new Error('Expected refusal')
    } catch (error) {
      refusal = error instanceof Error ? error.message : String(error)
    }
    expect(refusal).toMatch(/not empty.*confirmReplace/i)
    const stillOccupied = await occupied.env.DB!.prepare("SELECT value FROM system_settings WHERE key = 'business_name'").first<{ value: string }>()
    expect(stillOccupied?.value).toBe(JSON.stringify('Occupied Business'))
    const oldCustomer = await occupied.env.DB!.prepare("SELECT COUNT(*) AS n FROM customers WHERE email = 'old@example.com'").first<{ n: number }>()
    expect(oldCustomer?.n).toBe(1)
    record('non-empty-refusal', { error: refusal, targetUnchanged: true })

    const confirmedStarted = Date.now()
    const confirmedResult = await restoreBackupInto(occupied.env.DB!, occupied.env, {
      storageKey: run.storage_key!,
      confirmReplace: true,
    })
    expect(confirmedResult.assets).toBe(1)
    record('confirmed-restore', { ...confirmedResult, durationMs: Date.now() - confirmedStarted })

    const oldAudit = await occupied.env.DB!.prepare("SELECT COUNT(*) AS n FROM audit_log WHERE id = 'existing-audit'").first<{ n: number }>()
    expect(oldAudit?.n).toBe(0)
    const confirmedSetting = await occupied.env.DB!.prepare("SELECT value FROM system_settings WHERE key = 'business_name'").first<{ value: string }>()
    expect(confirmedSetting?.value).toBe(JSON.stringify('Drill Bites'))
    const confirmedAsset = await occupiedBucket.get(assetKey)
    expect(confirmedAsset).not.toBeNull()
    await occupied.env.DB!.prepare("INSERT INTO audit_log (id, action, outcome, metadata, created_at) VALUES ('drill-probe', 'drill.probe', 'success', '{}', ?)").bind(nowIso()).run()
    await expect(
      occupied.env.DB!.prepare("DELETE FROM audit_log WHERE id = 'drill-probe'").run(),
    ).rejects.toThrow(/append-only/i)
    record('confirmed-restore-checks', {
      oldAuditRowReplaced: true,
      settingMatches: true,
      assetRestored: true,
      auditDeleteRefused: true,
    })
  }, 90_000)
})
