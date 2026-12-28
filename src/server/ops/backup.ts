// Database backup, verification, retention and restore routines.
//
// A backup is a JSON snapshot of every table, written to the private R2 bucket
// (binding FILES). The run is only marked succeeded after the stored object is
// read back and its SHA-256 checksum and row counts are verified. Sensitive
// credential columns (encrypted payment keys, session/OTP hashes) are removed
// from the snapshot so a backup never contains reusable secrets. Encrypted
// merchant payment keys must be re-entered after a restore.

import { recordAudit } from '../audit/log'
import { all, first, newId, nowIso } from '../db/client'
import type { Env } from '../env'
import { reportIncident } from './monitor'

export const BACKUP_RETENTION_RUNS = 30
export const BACKUP_MAX_AGE_HOURS = 36

// Columns that must never enter a backup file.
const REDACTED_COLUMNS = /^(encrypted_api_key|token_hash|code_hash|password|password_hash|api_key|secret)$/i

export interface BackupTable {
  columns: string[]
  rows: unknown[][]
  redactedColumns: string[]
}

export interface BackupPayload {
  format: 'forkfast-backup'
  version: 1
  createdAt: string
  tables: Record<string, BackupTable>
}

export interface BackupRunRow {
  id: string
  status: 'running' | 'succeeded' | 'failed'
  storage_key: string | null
  checksum: string | null
  size_bytes: number | null
  table_count: number | null
  row_count: number | null
  verification: string | null
  error: string | null
  triggered_by: string | null
  started_at: string
  finished_at: string | null
  verified_at: string | null
  pruned_at: string | null
  asset_storage_key: string | null
  asset_checksum: string | null
  asset_count: number | null
  asset_bytes: number | null
}

export interface BackupAsset {
  storageKey: string
  contentType: string | null
  sizeBytes: number
  sha256: string
  data: string
}

export interface BackupAssetManifest {
  format: 'forkfast-assets'
  version: 1
  createdAt: string
  assets: BackupAsset[]
}

interface StoredAssetRef {
  storageKey: string
  contentType: string | null
}

// Every R2-backed table uses these storage keys. Each key is copied into the
// asset backup manifest so a restore can rebuild uploaded files as well as rows.
const ASSET_SOURCES: { table: string; storageColumn: string; contentTypeColumn: string }[] = [
  { table: 'lead_attachments', storageColumn: 'storage_key', contentTypeColumn: 'content_type' },
  { table: 'customer_website_assets', storageColumn: 'storage_key', contentTypeColumn: 'content_type' },
  { table: 'whatsapp_media', storageColumn: 'storage_key', contentTypeColumn: 'content_type' },
]

const encoder = new TextEncoder()

async function sha256Hex(input: string | ArrayBuffer | Uint8Array): Promise<string> {
  const data = typeof input === 'string' ? encoder.encode(input) : input instanceof Uint8Array ? input : new Uint8Array(input)
  const digest = await crypto.subtle.digest('SHA-256', data as BufferSource)
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('')
}

function toBase64(bytes: Uint8Array): string {
  let binary = ''
  for (let index = 0; index < bytes.length; index += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000))
  }
  return btoa(binary)
}

function fromBase64(value: string): Uint8Array {
  const binary = atob(value)
  const bytes = new Uint8Array(binary.length)
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index)
  return bytes
}

async function readObjectBytes(object: unknown): Promise<Uint8Array> {
  const value = object as { arrayBuffer?: () => Promise<ArrayBuffer>; body?: ReadableStream | null; text?: () => Promise<string> }
  if (typeof value.arrayBuffer === 'function') return new Uint8Array(await value.arrayBuffer())
  if (value.body) return new Uint8Array(await new Response(value.body).arrayBuffer())
  if (typeof value.text === 'function') return encoder.encode(await value.text())
  throw new Error('Stored object could not be read.')
}

function assetManifestKeyFor(storageKey: string): string {
  return storageKey.replace(/\.json$/i, '.assets.json')
}

async function listStoredAssetRefs(db: D1Database): Promise<StoredAssetRef[]> {
  const seen = new Map<string, StoredAssetRef>()
  for (const source of ASSET_SOURCES) {
    const exists = await first<{ name: string }>(db, "SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?", source.table)
    if (!exists) continue
    const rows = await all<Record<string, unknown>>(
      db,
      `SELECT ${JSON.stringify(source.storageColumn)} AS storage_key, ${JSON.stringify(source.contentTypeColumn)} AS content_type FROM ${JSON.stringify(source.table)} ORDER BY ${JSON.stringify(source.storageColumn)}`,
    )
    for (const row of rows) {
      const storageKey = typeof row.storage_key === 'string' ? row.storage_key : ''
      if (!storageKey || seen.has(storageKey)) continue
      seen.set(storageKey, { storageKey, contentType: typeof row.content_type === 'string' ? row.content_type : null })
    }
  }
  return [...seen.values()].sort((left, right) => left.storageKey.localeCompare(right.storageKey))
}

async function buildAssetManifest(db: D1Database, env: Env): Promise<{ manifest: BackupAssetManifest; body: string; count: number; bytes: number }> {
  if (!env.FILES) throw new Error('Backup storage (FILES) is not configured.')
  const refs = await listStoredAssetRefs(db)
  const assets: BackupAsset[] = []
  let totalBytes = 0
  for (const ref of refs) {
    const object = await env.FILES.get(ref.storageKey)
    if (!object) throw new Error(`Referenced asset is missing from storage: ${ref.storageKey}`)
    const bytes = await readObjectBytes(object)
    const sha256 = await sha256Hex(bytes)
    assets.push({
      storageKey: ref.storageKey,
      contentType: ref.contentType,
      sizeBytes: bytes.byteLength,
      sha256,
      data: toBase64(bytes),
    })
    totalBytes += bytes.byteLength
  }
  const manifest: BackupAssetManifest = {
    format: 'forkfast-assets',
    version: 1,
    createdAt: nowIso(),
    assets,
  }
  return { manifest, body: JSON.stringify(manifest), count: assets.length, bytes: totalBytes }
}

async function verifyAssetManifestText(text: string): Promise<{ count: number; bytes: number }> {
  const manifest = JSON.parse(text) as BackupAssetManifest
  if (manifest.format !== 'forkfast-assets' || manifest.version !== 1 || !Array.isArray(manifest.assets)) {
    throw new Error('Asset backup format is not readable.')
  }
  let bytes = 0
  for (const asset of manifest.assets) {
    if (!asset.storageKey || asset.storageKey.startsWith('backups/')) throw new Error('Asset backup contains an invalid storage key.')
    const data = fromBase64(asset.data)
    if (data.byteLength !== asset.sizeBytes) throw new Error(`Asset size mismatch in backup: ${asset.storageKey}`)
    if ((await sha256Hex(data)) !== asset.sha256) throw new Error(`Asset checksum mismatch in backup: ${asset.storageKey}`)
    bytes += data.byteLength
  }
  return { count: manifest.assets.length, bytes }
}

async function readObjectText(object: unknown): Promise<string> {
  const value = object as { text?: () => Promise<string>; body?: ReadableStream | null; arrayBuffer?: () => Promise<ArrayBuffer> }
  if (typeof value.text === 'function') return value.text()
  if (value.body) return new Response(value.body).text()
  if (typeof value.arrayBuffer === 'function') return new TextDecoder().decode(await value.arrayBuffer())
  return String(object)
}

async function tableNames(db: D1Database): Promise<string[]> {
  const rows = await all<{ name: string }>(
    db,
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
  )
  return rows.map((row) => row.name)
}

// Tables that migrations seed with baseline rows. A freshly migrated database
// has rows only in these tables, so they do not count as a non-empty target.
const BASELINE_TABLES = new Set([
  'schema_migrations',
  'lead_categories',
  'email_settings',
  'whatsapp_settings',
  'whatsapp_connections',
  'whatsapp_automation_settings',
  'website_pricing',
  'intelligence_settings',
  'pricing_config',
  'pilot_expansion_controls',
  'billing_settings',
])

async function nonEmptyTables(db: D1Database): Promise<string[]> {
  const names = await tableNames(db)
  const populated: string[] = []
  for (const name of names) {
    if (BASELINE_TABLES.has(name)) continue
    const row = await first<{ n: number }>(db, `SELECT COUNT(*) AS n FROM ${JSON.stringify(name)}`)
    if ((row?.n ?? 0) > 0) populated.push(name)
  }
  return populated
}

const AUDIT_DELETE_TRIGGER = 'audit_log_is_append_only_delete'
const AUDIT_DELETE_TRIGGER_SQL =
  "CREATE TRIGGER IF NOT EXISTS audit_log_is_append_only_delete BEFORE DELETE ON audit_log BEGIN SELECT RAISE(ABORT, 'audit_log is append-only'); END"

/** Topological order: parent tables before child tables. */
async function dependencyOrder(db: D1Database, names: string[]): Promise<string[]> {
  const set = new Set(names)
  const deps = new Map<string, Set<string>>()
  for (const name of names) {
    const refs = await all<{ table: string }>(db, `PRAGMA foreign_key_list(${JSON.stringify(name)})`)
    const parentTables = new Set(refs.map((ref) => ref.table).filter((table) => table !== name && set.has(table)))
    deps.set(name, parentTables)
  }
  const ordered: string[] = []
  const remaining = new Set(names)
  while (remaining.size) {
    const ready = [...remaining].filter((name) => [...(deps.get(name) ?? [])].every((parent) => !remaining.has(parent) || ordered.includes(parent)))
    if (!ready.length) {
      // Cycle: keep deterministic order rather than fail the backup.
      ordered.push(...[...remaining].sort())
      break
    }
    for (const name of ready.sort()) {
      ordered.push(name)
      remaining.delete(name)
    }
  }
  return ordered
}

export async function buildBackupPayload(db: D1Database): Promise<{ payload: BackupPayload; rowCount: number }> {
  const names = await tableNames(db)
  const tables: Record<string, BackupTable> = {}
  let rowCount = 0
  for (const name of names) {
    const info = await all<{ name: string }>(db, `PRAGMA table_info(${JSON.stringify(name)})`)
    const columns = info.map((column) => column.name)
    const redactedColumns = columns.filter((column) => REDACTED_COLUMNS.test(column))
    const result = await db.prepare(`SELECT * FROM ${JSON.stringify(name)}`).all<Record<string, unknown>>()
    const rows = (result.results ?? []).map((row) =>
      columns.map((column) => (REDACTED_COLUMNS.test(column) ? '' : row[column] ?? null)),
    )
    tables[name] = { columns, rows, redactedColumns }
    rowCount += rows.length
  }
  return {
    payload: { format: 'forkfast-backup', version: 1, createdAt: nowIso(), tables },
    rowCount,
  }
}

/** Runs, stores and verifies one backup. Marks failed + raises an incident on error. */
export async function runBackup(
  db: D1Database,
  env: Env,
  options: { triggeredBy?: string; request?: Request } = {},
): Promise<BackupRunRow> {
  const id = newId()
  const startedAt = nowIso()
  const triggeredBy = options.triggeredBy ?? 'system'
  let storedDbKey: string | null = null
  let storedAssetsKey: string | null = null
  await db
    .prepare(
      `INSERT INTO backup_runs (id, status, triggered_by, started_at)
       VALUES (?, 'running', ?, ?)`,
    )
    .bind(id, triggeredBy, startedAt)
    .run()

  const fail = async (error: unknown) => {
    const message = (error instanceof Error ? error.message : String(error)).slice(0, 1000)
    const finishedAt = nowIso()
    // A failed backup must not leave half-written objects behind.
    if (env.FILES) {
      if (storedDbKey) await env.FILES.delete(storedDbKey).catch(() => undefined)
      if (storedAssetsKey) await env.FILES.delete(storedAssetsKey).catch(() => undefined)
    }
    await db
      .prepare("UPDATE backup_runs SET status = 'failed', error = ?, finished_at = ? WHERE id = ?")
      .bind(message, finishedAt, id)
      .run()
    await db
      .prepare(
        `INSERT INTO security_events (id, kind, severity, summary, detail, created_at)
         VALUES (?, 'backup', 'critical', 'Database backup failed', ?, ?)`,
      )
      .bind(newId(), JSON.stringify({ backupId: id, error: message }), finishedAt)
      .run()
      .catch(() => undefined)
    await reportIncident(db, {
      fingerprint: 'backup.failure',
      severity: 'critical',
      title: 'Database backup failed',
      detail: { backupId: id, error: message },
      actor: { id: triggeredBy },
      request: options.request,
    }).catch(() => undefined)
    await recordAudit(db, {
      action: 'system.backup_failed',
      actor: { id: triggeredBy },
      entityType: 'backup',
      entityId: id,
      outcome: 'failure',
      metadata: { error: message },
      request: options.request,
    }).catch(() => undefined)
    return (await first<BackupRunRow>(db, 'SELECT * FROM backup_runs WHERE id = ?', id))!
  }

  try {
    if (!env.FILES) throw new Error('Backup storage (FILES) is not configured.')
    const { payload, rowCount } = await buildBackupPayload(db)
    const body = JSON.stringify(payload)
    const checksum = await sha256Hex(body)
    const sizeBytes = encoder.encode(body).byteLength
    const storageKey = `backups/${payload.createdAt.replace(/[:.]/g, '-')}-${id}.json`
    await env.FILES.put(storageKey, body, { httpMetadata: { contentType: 'application/json' } })
    storedDbKey = storageKey

    // Verify the database object by reading it back, not by trusting put().
    const stored = await env.FILES.get(storageKey)
    if (!stored) throw new Error('Backup object could not be read back from storage.')
    const readBack = await readObjectText(stored)
    const readChecksum = await sha256Hex(readBack)
    if (readChecksum !== checksum) throw new Error('Backup checksum does not match the stored object.')
    const parsed = JSON.parse(readBack) as BackupPayload
    if (parsed.format !== 'forkfast-backup' || parsed.version !== 1) throw new Error('Backup format is not readable.')
    const tableCount = Object.keys(parsed.tables).length
    const verifiedRows = Object.values(parsed.tables).reduce((sum, table) => sum + table.rows.length, 0)
    if (tableCount === 0 || verifiedRows !== rowCount) throw new Error('Backup row count verification failed.')

    // Copy every R2-backed asset into a verified manifest object next to the
    // database snapshot. The backup only succeeds when both are readable.
    const assetStorageKey = assetManifestKeyFor(storageKey)
    const assetBackup = await buildAssetManifest(db, env)
    const assetChecksum = await sha256Hex(assetBackup.body)
    await env.FILES.put(assetStorageKey, assetBackup.body, { httpMetadata: { contentType: 'application/json' } })
    storedAssetsKey = assetStorageKey
    const storedAssets = await env.FILES.get(assetStorageKey)
    if (!storedAssets) throw new Error('Asset backup object could not be read back from storage.')
    const assetReadBack = await readObjectText(storedAssets)
    if ((await sha256Hex(assetReadBack)) !== assetChecksum) throw new Error('Asset backup checksum does not match the stored object.')
    const verifiedAssets = await verifyAssetManifestText(assetReadBack)
    if (verifiedAssets.count !== assetBackup.count || verifiedAssets.bytes !== assetBackup.bytes) {
      throw new Error('Asset backup verification failed.')
    }

    const finishedAt = nowIso()
    const verification = JSON.stringify({
      checksum: 'match',
      tables: tableCount,
      rows: verifiedRows,
      assets: { checksum: 'match', count: verifiedAssets.count, bytes: verifiedAssets.bytes },
    })
    await db
      .prepare(
        `UPDATE backup_runs
            SET status = 'succeeded', storage_key = ?, checksum = ?, size_bytes = ?, table_count = ?, row_count = ?,
                asset_storage_key = ?, asset_checksum = ?, asset_count = ?, asset_bytes = ?,
                verification = ?, finished_at = ?, verified_at = ?
          WHERE id = ?`,
      )
      .bind(
        storageKey, checksum, sizeBytes, tableCount, rowCount,
        assetStorageKey, assetChecksum, verifiedAssets.count, verifiedAssets.bytes,
        verification, finishedAt, finishedAt, id,
      )
      .run()

    // Retention: keep recent runs, remove older objects from storage.
    await pruneOldBackups(db, env)

    await recordAudit(db, {
      action: 'system.backup_succeeded',
      actor: { id: triggeredBy },
      entityType: 'backup',
      entityId: id,
      metadata: { checksum, tableCount, rowCount, sizeBytes },
      request: options.request,
    }).catch(() => undefined)

    return (await first<BackupRunRow>(db, 'SELECT * FROM backup_runs WHERE id = ?', id))!
  } catch (error) {
    return fail(error)
  }
}

export async function verifyBackup(db: D1Database, env: Env, backupId: string): Promise<{ ok: boolean; message: string; run: BackupRunRow | null }> {
  const run = await first<BackupRunRow>(db, 'SELECT * FROM backup_runs WHERE id = ?', backupId)
  if (!run) return { ok: false, message: 'Backup run not found.', run: null }
  if (run.status !== 'succeeded' || !run.storage_key || !run.checksum) {
    return { ok: false, message: 'Backup did not succeed, so it cannot be verified.', run }
  }
  if (!env.FILES) return { ok: false, message: 'Backup storage is not configured.', run }
  try {
    const object = await env.FILES.get(run.storage_key)
    if (!object) return { ok: false, message: 'Backup object is missing from storage.', run }
    const text = await readObjectText(object)
    const checksum = await sha256Hex(text)
    if (checksum !== run.checksum) return { ok: false, message: 'Backup checksum mismatch.', run }
    const payload = JSON.parse(text) as BackupPayload
    const tables = Object.keys(payload.tables).length
    const rows = Object.values(payload.tables).reduce((sum, table) => sum + table.rows.length, 0)
    if (tables !== run.table_count || rows !== run.row_count) return { ok: false, message: 'Backup row count mismatch.', run }
    if (!run.asset_storage_key) return { ok: false, message: 'Backup asset manifest is missing.', run }
    const assetObject = await env.FILES.get(run.asset_storage_key)
    if (!assetObject) return { ok: false, message: 'Backup asset manifest is missing from storage.', run }
    const assetText = await readObjectText(assetObject)
    if (run.asset_checksum && (await sha256Hex(assetText)) !== run.asset_checksum) {
      return { ok: false, message: 'Asset backup checksum mismatch.', run }
    }
    const assets = await verifyAssetManifestText(assetText)
    if (assets.count !== (run.asset_count ?? 0) || assets.bytes !== (run.asset_bytes ?? 0)) {
      return { ok: false, message: 'Asset backup count or size mismatch.', run }
    }
    const verifiedAt = nowIso()
    await db
      .prepare('UPDATE backup_runs SET verified_at = ?, verification = ? WHERE id = ?')
      .bind(verifiedAt, JSON.stringify({ checksum: 'match', tables, rows, assets: { checksum: 'match', count: assets.count, bytes: assets.bytes } }), run.id)
      .run()
    return { ok: true, message: 'Storage read-back, checksum and row counts verified.', run: await first<BackupRunRow>(db, 'SELECT * FROM backup_runs WHERE id = ?', run.id) }
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : String(error), run }
  }
}

export async function pruneOldBackups(db: D1Database, env: Env): Promise<number> {
  if (!env.FILES) return 0
  const rows = await all<BackupRunRow>(
    db,
    "SELECT * FROM backup_runs WHERE status = 'succeeded' AND storage_key IS NOT NULL AND pruned_at IS NULL ORDER BY started_at DESC",
  )
  let pruned = 0
  const now = Date.now()
  for (let index = 0; index < rows.length; index += 1) {
    const row = rows[index]
    const tooOldRun = index >= BACKUP_RETENTION_RUNS
    const tooOldAge = now - Date.parse(row.started_at) > BACKUP_RETENTION_RUNS * 24 * 60 * 60 * 1000
    if (!tooOldRun && !tooOldAge) continue
    if (row.storage_key) await env.FILES.delete(row.storage_key).catch(() => undefined)
    if (row.asset_storage_key) await env.FILES.delete(row.asset_storage_key).catch(() => undefined)
    await db.prepare('UPDATE backup_runs SET pruned_at = ? WHERE id = ?').bind(nowIso(), row.id).run()
    pruned += 1
  }
  return pruned
}

export async function readBackupPayload(env: Env, storageKey: string): Promise<BackupPayload> {
  if (!env.FILES) throw new Error('Backup storage is not configured.')
  const object = await env.FILES.get(storageKey)
  if (!object) throw new Error('Backup object is missing.')
  const text = await readObjectText(object)
  const parsed = JSON.parse(text) as BackupPayload
  if (parsed.format !== 'forkfast-backup' || parsed.version !== 1) throw new Error('Backup format is not readable.')
  return parsed
}

export async function readAssetManifest(env: Env, assetStorageKey: string): Promise<BackupAssetManifest> {
  if (!env.FILES) throw new Error('Backup storage is not configured.')
  const object = await env.FILES.get(assetStorageKey)
  if (!object) throw new Error('Backup asset manifest is missing.')
  const text = await readObjectText(object)
  const parsed = JSON.parse(text) as BackupAssetManifest
  if (parsed.format !== 'forkfast-assets' || parsed.version !== 1 || !Array.isArray(parsed.assets)) {
    throw new Error('Asset backup format is not readable.')
  }
  return parsed
}

/**
 * Restores a backup into the given database. Used for the automated restore
 * test against a fresh test database; in production the same procedure is run
 * on a new database before switching traffic.
 *
 * Restoration replaces every row in the target. A non-empty target is refused
 * unless the caller explicitly passes confirmReplace: true. The append-only
 * audit_log delete trigger is dropped only around the delete step and always
 * recreated afterwards.
 */
export async function restoreBackupInto(
  db: D1Database,
  env: Env,
  backup: { storageKey?: string; payload?: BackupPayload; assetStorageKey?: string; confirmReplace?: boolean },
): Promise<{ tables: number; rows: number; redactedColumns: string[]; assets: number }> {
  const payload = backup.payload ?? (backup.storageKey ? await readBackupPayload(env, backup.storageKey) : null)
  if (!payload) throw new Error('No backup payload to restore.')

  const existing = await tableNames(db)
  if (!backup.confirmReplace) {
    const populated = await nonEmptyTables(db)
    if (populated.length) {
      const sample = populated.slice(0, 5).join(', ')
      throw new Error(
        `Target database is not empty (${sample}${populated.length > 5 ? ', ...' : ''}). Restoring replaces all existing data. Pass confirmReplace: true to confirm the replacement.`,
      )
    }
  }

  const order = await dependencyOrder(db, existing)
  // Delete child tables first, then insert parent tables first. audit_log has an
  // append-only delete trigger, so drop that trigger for the delete step and
  // recreate it even if the restore fails.
  let auditTriggerDropped = false
  try {
    if (existing.includes('audit_log')) {
      await db.prepare(`DROP TRIGGER IF EXISTS ${AUDIT_DELETE_TRIGGER}`).run()
      auditTriggerDropped = true
    }
    for (const name of [...order].reverse()) {
      await db.prepare(`DELETE FROM ${JSON.stringify(name)}`).run()
    }
  } finally {
    if (auditTriggerDropped) {
      await db.prepare(AUDIT_DELETE_TRIGGER_SQL).run()
    }
  }
  const backupTables = Object.keys(payload.tables)
  const restoreOrder = await dependencyOrder(db, backupTables)
  let rows = 0
  const redacted: string[] = []
  for (const name of restoreOrder) {
    const table = payload.tables[name]
    if (!table || !table.columns.length) continue
    if (table.redactedColumns?.length) redacted.push(...table.redactedColumns.map((column) => `${name}.${column}`))
    // Only restore tables that exist in the target schema.
    const targetInfo = await all<{ name: string }>(db, `PRAGMA table_info(${JSON.stringify(name)})`)
    const targetColumns = new Set(targetInfo.map((column) => column.name))
    const columns = table.columns.filter((column) => targetColumns.has(column))
    const columnIndexes = columns.map((column) => table.columns.indexOf(column))
    const redactedSet = new Set(table.redactedColumns ?? [])
    const placeholders = columns.map(() => '?').join(', ')
    const needed = table.rows.map((row, rowIndex) =>
      columnIndexes.map((index, columnIndex) => {
        const column = columns[columnIndex]
        if (redactedSet.has(column)) return `redacted:${name}:${rowIndex}`
        return row[index] ?? null
      }),
    )
    const statements = needed.map((values) =>
      db.prepare(`INSERT INTO ${JSON.stringify(name)} (${columns.map((c) => JSON.stringify(c)).join(', ')}) VALUES (${placeholders})`).bind(...values),
    )
    // D1 limits batch size; execute in chunks.
    for (let index = 0; index < statements.length; index += 100) {
      await db.batch(statements.slice(index, index + 100))
    }
    rows += statements.length
  }

  // Verify the restored row counts against the snapshot.
  for (const name of backupTables) {
    const table = payload.tables[name]
    if (!table) continue
    const expected = table.rows.length
    const actual = await first<{ n: number }>(db, `SELECT COUNT(*) AS n FROM ${JSON.stringify(name)}`)
    if ((actual?.n ?? 0) !== expected) {
      throw new Error(`Restore verification failed for ${name}: expected ${expected}, got ${actual?.n ?? 0}.`)
    }
  }

  // Restore the R2-backed asset files and verify each one after writing.
  let restoredAssets = 0
  const assetKey = backup.assetStorageKey ?? (backup.storageKey && !backup.payload ? assetManifestKeyFor(backup.storageKey) : null)
  if (assetKey) {
    if (!env.FILES) throw new Error('Backup storage is not configured.')
    const manifest = await readAssetManifest(env, assetKey)
    for (const asset of manifest.assets) {
      const bytes = fromBase64(asset.data)
      if (bytes.byteLength !== asset.sizeBytes || (await sha256Hex(bytes)) !== asset.sha256) {
        throw new Error(`Asset backup checksum mismatch before restore: ${asset.storageKey}`)
      }
      await env.FILES.put(asset.storageKey, bytes, asset.contentType ? { httpMetadata: { contentType: asset.contentType } } : undefined)
      const stored = await env.FILES.get(asset.storageKey)
      if (!stored) throw new Error(`Restored asset could not be read back: ${asset.storageKey}`)
      const readBack = await readObjectBytes(stored)
      if (readBack.byteLength !== asset.sizeBytes || (await sha256Hex(readBack)) !== asset.sha256) {
        throw new Error(`Restored asset checksum mismatch: ${asset.storageKey}`)
      }
      restoredAssets += 1
    }
  }
  return { tables: backupTables.length, rows, redactedColumns: redacted, assets: restoredAssets }
}

/**
 * Queues one daily backup job. The idempotency key is the UTC date, so
 * repeated cron ticks create only one backup per day.
 */
export async function ensureDailyBackupQueued(db: D1Database, now = new Date()): Promise<void> {
  const day = now.toISOString().slice(0, 10)
  const { enqueueJob } = await import('../jobs/queue')
  await enqueueJob(db, {
    type: 'system.backup',
    payload: { day },
    idempotencyKey: `system.backup:daily:${day}`,
    priority: 5,
    maxAttempts: 3,
    createdBy: 'scheduler',
  })
}
