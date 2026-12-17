import type { Migration } from './migrations'
import { MIGRATIONS } from './migrations'

/** Stable, synchronous checksum so a migration can never be silently edited. */
export function checksumOf(migration: Migration): string {
  const input = `${migration.version}:${migration.name}:${migration.statements.join('\n--\n')}`
  let hash = 0x811c9dc5
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193) >>> 0
  }
  return hash.toString(16).padStart(8, '0')
}

export interface AppliedMigration {
  version: number
  name: string
  checksum: string
  appliedAt: string
}

export interface MigrationStatus {
  applied: AppliedMigration[]
  pending: number[]
  /** Applied versions whose SQL no longer matches what is recorded. */
  drifted: number[]
  latest: number
}

export class MigrationError extends Error {
  readonly version: number
  constructor(version: number, message: string) {
    super(message)
    this.name = 'MigrationError'
    this.version = version
  }
}

const CREATE_TABLE = `CREATE TABLE IF NOT EXISTS schema_migrations (
  version INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  checksum TEXT NOT NULL,
  applied_at TEXT NOT NULL
)`

const READY = new WeakMap<D1Database, Promise<void>>()

async function readApplied(db: D1Database): Promise<AppliedMigration[]> {
  const result = await db
    .prepare('SELECT version, name, checksum, applied_at FROM schema_migrations ORDER BY version')
    .all<{ version: number; name: string; checksum: string; applied_at: string }>()
  return (result.results ?? []).map((row) => ({
    version: row.version,
    name: row.name,
    checksum: row.checksum,
    appliedAt: row.applied_at,
  }))
}

export async function getMigrationStatus(db: D1Database): Promise<MigrationStatus> {
  await db.prepare(CREATE_TABLE).run()
  const applied = await readApplied(db)
  const byVersion = new Map(applied.map((a) => [a.version, a]))
  const pending: number[] = []
  const drifted: number[] = []
  for (const migration of MIGRATIONS) {
    const record = byVersion.get(migration.version)
    if (!record) pending.push(migration.version)
    else if (record.checksum !== checksumOf(migration)) drifted.push(migration.version)
  }
  return {
    applied,
    pending,
    drifted,
    latest: MIGRATIONS[MIGRATIONS.length - 1]?.version ?? 0,
  }
}

/**
 * Applies every pending migration in order. Each migration is one atomic D1
 * batch: its statements plus its schema_migrations row. Two isolates racing
 * cannot half-apply one, because the losing batch rolls back on the primary key
 * conflict and then sees the winner's row.
 */
export async function runMigrations(db: D1Database): Promise<{ applied: number[]; alreadyApplied: number[] }> {
  await db.prepare(CREATE_TABLE).run()
  const status = await getMigrationStatus(db)
  if (status.drifted.length) {
    throw new MigrationError(
      status.drifted[0],
      `Migration ${status.drifted.join(', ')} changed after it was applied. Add a new migration instead of editing a shipped one.`,
    )
  }
  const applied: number[] = []
  const alreadyApplied: number[] = []

  for (const migration of MIGRATIONS) {
    if (!status.pending.includes(migration.version)) continue
    const now = new Date().toISOString()
    const batch = [
      ...migration.statements.map((sql) => db.prepare(sql)),
      db
        .prepare('INSERT INTO schema_migrations (version, name, checksum, applied_at) VALUES (?, ?, ?, ?)')
        .bind(migration.version, migration.name, checksumOf(migration), now),
    ]
    try {
      await db.batch(batch)
      applied.push(migration.version)
    } catch (error) {
      // A concurrent isolate may have applied it between our read and write.
      const check = await readApplied(db)
      const existing = check.find((row) => row.version === migration.version)
      if (existing && existing.checksum === checksumOf(migration)) {
        alreadyApplied.push(migration.version)
        continue
      }
      throw new MigrationError(
        migration.version,
        `Migration ${migration.version} (${migration.name}) failed: ${error instanceof Error ? error.message : String(error)}`,
      )
    }
  }

  return { applied, alreadyApplied }
}

/** Run-once-per-isolate wrapper. Safe to call before any database query. */
export function ensureSchema(db: D1Database): Promise<void> {
  const existing = READY.get(db)
  if (existing) return existing
  const started = runMigrations(db)
    .then(() => undefined)
    .catch((error: unknown) => {
      READY.delete(db)
      throw error
    })
  READY.set(db, started)
  return started
}
