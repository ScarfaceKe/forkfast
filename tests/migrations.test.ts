import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { all, first } from '../src/server/db/client'
import { checksumOf, getMigrationStatus, MigrationError, runMigrations } from '../src/server/db/migrator'
import { MIGRATIONS } from '../src/server/db/migrations'
import { createTestEnv, type TestEnv } from './helpers'

let context: TestEnv
const db = () => context.env.DB!

beforeAll(async () => {
  context = await createTestEnv()
})

afterAll(async () => {
  await context.dispose()
})

describe('database migrations', () => {
  it('applies every migration on a fresh database and records their checksums', async () => {
    const result = await runMigrations(db())
    expect(result.applied).toEqual(MIGRATIONS.map((migration) => migration.version))

    const rows = await all<{ version: number; checksum: string; applied_at: string }>(
      db(),
      'SELECT version, checksum, applied_at FROM schema_migrations ORDER BY version',
    )
    expect(rows).toHaveLength(MIGRATIONS.length)
    expect(rows[0].checksum).toBe(checksumOf(MIGRATIONS[0]))
    expect(Number.isNaN(Date.parse(rows[0].applied_at))).toBe(false)
  })

  it('is repeatable: a second run applies nothing', async () => {
    const second = await runMigrations(db())
    expect(second.applied).toEqual([])
    expect(second.alreadyApplied).toEqual([])

    const status = await getMigrationStatus(db())
    expect(status.pending).toEqual([])
    expect(status.drifted).toEqual([])
    expect(status.applied).toHaveLength(MIGRATIONS.length)
  })

  it('creates the foundation tables', async () => {
    const rows = await all<{ name: string }>(
      db(),
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf%' ORDER BY name",
    )
    const names = rows.map((row) => row.name)
    for (const table of [
      'admins',
      'admin_signins',
      'audit_log',
      'job_attempts',
      'jobs',
      'lead_attachments',
      'lead_categories',
      'lead_contact_channels',
      'lead_contacts',
      'lead_facts',
      'lead_notes',
      'lead_permissions',
      'leads',
      'research_batch_items',
      'research_batches',
      'email_contacts',
      'email_conversations',
      'email_events',
      'email_followups',
      'email_messages',
      'email_settings',
      'email_suppressions',
      'email_unmatched',
      'research_drafts',
      'research_jobs',
      'research_reports',
      'restaurant_domains',
      'restaurants',
      'schema_migrations',
      'system_settings',
    ]) {
      expect(names).toContain(table)
    }
  })

  it('seeds food-business categories, subcategories and specialities', async () => {
    const categories = await all<{ slug: string }>(db(), "SELECT slug FROM lead_categories WHERE kind = 'category'")
    const slugs = categories.map((row) => row.slug)
    for (const slug of ['burger_restaurant', 'pizza_restaurant', 'shawarma', 'bakery', 'cake_studio', 'pastry', 'cafe']) {
      expect(slugs).toContain(slug)
    }
    const specialities = await all<{ slug: string }>(db(), "SELECT slug FROM lead_categories WHERE kind = 'speciality'")
    expect(specialities.length).toBeGreaterThan(10)
    const subcategories = await all<{ slug: string; parent_slug: string }>(db(), "SELECT slug, parent_slug FROM lead_categories WHERE kind = 'subcategory'")
    expect(subcategories.some((row) => row.parent_slug === 'cake_studio')).toBe(true)
  })

  it('detects an edited migration instead of silently accepting it', async () => {
    await db().prepare("UPDATE schema_migrations SET checksum = 'deadbeef' WHERE version = 1").run()
    await expect(runMigrations(db())).rejects.toBeInstanceOf(MigrationError)
    // Restore so later tests in this file see a clean database.
    await db().prepare('UPDATE schema_migrations SET checksum = ? WHERE version = 1').bind(checksumOf(MIGRATIONS[0])).run()
    expect((await getMigrationStatus(db())).drifted).toEqual([])
  })

  it('enforces foreign keys', async () => {
    await expect(
      db()
        .prepare("INSERT INTO restaurant_domains (host, restaurant_id, kind, created_at) VALUES ('orphan.example', 'nope', 'custom', '2026-01-01T00:00:00.000Z')")
        .run(),
    ).rejects.toThrow()
  })

  it('enforces unique slugs for restaurants', async () => {
    await db()
      .prepare("INSERT INTO restaurants (id, slug, name, created_at, updated_at) VALUES ('r1', 'demo-one', 'Demo One', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')")
      .run()
    await expect(
      db()
        .prepare("INSERT INTO restaurants (id, slug, name, created_at, updated_at) VALUES ('r2', 'demo-one', 'Demo Two', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')")
        .run(),
    ).rejects.toThrow()
  })

  it('keeps the audit log append-only at the database level', async () => {
    await db()
      .prepare(
        `INSERT INTO audit_log (id, action, outcome, metadata, created_at) VALUES ('a1', 'test.event', 'success', '{}', '2026-01-01T00:00:00.000Z')`,
      )
      .run()

    await expect(db().prepare("UPDATE audit_log SET action = 'tampered' WHERE id = 'a1'").run()).rejects.toThrow(/append-only/i)
    await expect(db().prepare("DELETE FROM audit_log WHERE id = 'a1'").run()).rejects.toThrow(/append-only/i)

    const row = await first<{ action: string }>(db(), "SELECT action FROM audit_log WHERE id = 'a1'")
    expect(row?.action).toBe('test.event')
  })

  it('rejects non-JSON metadata in audit rows', async () => {
    await expect(
      db()
        .prepare(
          `INSERT INTO audit_log (id, action, outcome, metadata, created_at) VALUES ('a2', 'test.event', 'success', 'not json', '2026-01-01T00:00:00.000Z')`,
        )
        .run(),
    ).rejects.toThrow()
  })
})
