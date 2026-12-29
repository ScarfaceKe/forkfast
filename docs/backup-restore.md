# Backup, restore and rollback runbook

This runbook is for operators of the My Restaurant sales platform. It covers the
daily database backup, how long backups are kept, how to restore one safely,
and how to roll back.

All facts below match the code in `src/server/ops/backup.ts` and
`src/server/routes/system.ts`. The restore procedure is covered by
`tests/backup.test.ts`. A restore drill on a non-production copy was run on
2026-12-28 and is recorded in section 6 (`tests/restore-drill.test.ts`). A
production restore and traffic switch-over have not been run yet.

## 1. What a backup contains

Each backup has two objects in the private R2 bucket (`FILES`):

- **Database snapshot** (`backups/<timestamp>-<runId>.json`) — a JSON file
  with every table, its columns and rows.
- **Asset manifest** (`backups/<timestamp>-<runId>.assets.json`) — a JSON
  file with every file referenced by `lead_attachments`,
  `customer_website_assets` and `whatsapp_media`. Each file is stored as
  base64 with its SHA-256 checksum and byte size.

A backup is marked `succeeded` only after both objects are read back from
storage and their SHA-256 checksums, table count, row count and asset
checksums are verified. A failed backup deletes its partial objects and opens
a `backup.failure` incident.

### Sensitive columns are removed

The snapshot never stores these columns: `encrypted_api_key`, `token_hash`,
`code_hash`, `password`, `password_hash`, `api_key` and `secret`. On restore,
each removed value becomes a placeholder such as
`redacted:merchant_payment_connections:0`.

After a restore:

- Merchant MegaPay credentials must be entered again by an administrator.
  Keep `MEGAPAY_ENCRYPTION_KEY` in the deployment secrets as it was.
- Stored session tokens and OTP hashes are invalid. Users must sign in again
  and request new OTP codes.

## 2. Backup schedule and retention policy

- **Schedule:** the Worker cron trigger runs every minute. It queues one
  backup job per UTC day with an idempotency key, so only one daily backup is
  created. The job handler runs `runBackup`.
- **Retention:** after each successful backup, `pruneOldBackups` keeps only
  successful runs that are both:
  - in the 30 most recent successful runs, and
  - not older than 30 days (measured from `started_at`).

  Any other successful run is pruned: its database snapshot and asset manifest
  are deleted from R2, and its `backup_runs` row gets a `pruned_at` timestamp.
  The row itself is kept for history.
- **Health alert threshold:** the System Health page shows `degraded` when the
  newest successful, verified and unpruned backup is older than 36 hours
  (`BACKUP_MAX_AGE_HOURS`). This is an alert limit, not a retention limit.
- **Failed runs:** they leave no objects in R2. A failed run does not count as
  a backup for pruning or health status.
- **What retention does not do:** a pruned backup cannot be restored. Copy any
  backup you need to keep longer out of the bucket before it is pruned.

## 3. Daily checks

1. Sign in to `/admin` and open **System Health** (`/admin/system`).
2. Check that `backups.healthy` is `true` and that `ageHours` is below 36.
3. Check that the newest run has `status: succeeded` and a `verifiedAt` value.
4. Check open incidents. Resolve an incident only after you understand the
   cause.
5. To run a manual backup now, use **Run backup** on the page (or
   `POST /api/admin/system/backups/run`). It needs an administrator with write
   access.
6. To verify a stored backup again, use
   `POST /api/admin/system/backups/:id/verify`. It re-reads the snapshot, the
   asset manifest, their checksums and their row and asset counts.

## 4. Restore procedure

There is no HTTP endpoint for restore, by design. A restore runs the server
function `restoreBackupInto(db, env, options)` from
`src/server/ops/backup.ts` inside a controlled run against the target
database and bucket. Do not expose it to the browser.

### 4.1 Before you start

1. **Verify the backup** with `verifyBackup` or the system verify endpoint.
   Continue only when `ok` is `true`.
2. **Protect the current target.** If the target database has data, take a
   backup of it first with **Run backup** and verify it. That backup is your
   rollback point.
3. **Check the target schema.** Run the migrations on the target database so
   it is at the latest version before restore.
4. **Have both objects ready in the target `FILES` bucket:** the database
   snapshot and its `.assets.json` manifest. If the target uses another
   bucket, copy both objects first.

### 4.2 Preferred path: fresh database

Restore into a new, empty database (migrations applied, no application data).
Then switch traffic to it.

```ts
const result = await restoreBackupInto(targetDb, targetEnv, {
  storageKey: 'backups/<timestamp>-<runId>.json',
})
```

The asset manifest key is derived from the snapshot key by replacing `.json`
with `.assets.json`. The function then:

1. Checks that the target has no rows in non-baseline tables.
2. Deletes all rows in child-first order.
3. Inserts the snapshot rows in parent-first order.
4. Checks each table's row count against the snapshot.
5. Writes each asset file to `FILES`, reads it back, and checks its size and
   SHA-256 checksum.

The call fails if any count or checksum does not match.

### 4.3 Non-empty target and explicit confirmation

A freshly migrated database already has rows in some seed tables. These
baseline tables do not count as non-empty:

`schema_migrations`, `lead_categories`, `email_settings`,
`whatsapp_settings`, `whatsapp_connections`, `whatsapp_automation_settings`,
`website_pricing`, `intelligence_settings`, `pricing_config`.

If **any other table** has at least one row, `restoreBackupInto` refuses to
start. It throws an error that lists up to five such tables and asks for
explicit confirmation. The target is not changed.

When you truly need to replace data in a non-empty database:

1. Confirm the rollback backup from step 4.1 exists and verifies.
2. Confirm the target is the right database and not production by mistake.
3. Call the function again with `confirmReplace: true`:

```ts
const result = await restoreBackupInto(targetDb, targetEnv, {
  storageKey: 'backups/<timestamp>-<runId>.json',
  confirmReplace: true,
})
```

What `confirmReplace: true` does:

- **Replaces all rows in all tables**, including `audit_log`. New rows written
  after the snapshot are lost.
- **Temporarily drops the append-only delete trigger**
  `audit_log_is_append_only_delete` only for the delete step. The trigger is
  always recreated in a `finally` block, even if the restore fails, so
  `audit_log` stays append-only after the call.
- **Overwrites R2 asset files** named in the manifest.

Do not add `confirmReplace: true` to a scheduled or automated job. Use it
only in a planned restore where the rollback backup is ready.

### 4.4 After the restore

1. Read the returned values: `tables`, `rows`, `redactedColumns` and `assets`.
   Check `redactedColumns` and re-enter the affected credentials.
2. Sign in to `/admin` and open System Health. Check database reachability and
   migrations.
3. Check a few records, the audit log and that uploaded attachments open.
4. Check that a new audit entry is added and that `DELETE` on `audit_log` is
   still refused (the trigger is active).
5. Switch traffic to the restored target only after these checks pass.

## 5. Rollback steps

### 5.1 If a restore fails part-way

The restore is not one transaction. If it fails after the delete step, the
target can hold partial data. The audit trigger is still recreated.

1. Do not switch traffic to the failed target.
2. If you restored into a separate target, discard it and start again from
   step 4.2 on a fresh database. This is the safest option.
3. If you restored in place, restore the pre-restore backup from step 4.1 into
   the target with `confirmReplace: true`. The target is non-empty, so it
   needs the confirmation. Then verify counts and assets as in section 4.4.

### 5.2 If a restore succeeds but causes a problem

1. Restore the pre-restore backup (from step 4.1) with the same procedure:
   fresh target if possible, or `confirmReplace: true` in place after
   checking the target.
2. Verify as in section 4.4 before switching traffic back.

### 5.3 If a code release causes a problem

1. Deploy the previous Worker version with the hosting provider's rollback
   or a redeploy of the previous commit.
2. Do not edit or delete applied rows in `schema_migrations`. Migrations are
   append-only and shipped migrations are never edited.
3. Older code may run against a newer schema that has added tables and
   columns. If the old code fails on the newer schema, use the database
   restore path above with the last good backup. Expect data written after
   that backup to be lost.
4. Check `/api/health/db` and System Health after the rollback.

### 5.4 After the drill

After a restore into a fresh database, `audit_log` can be empty. The backup
snapshot is taken before the backup run writes its own audit entries, so a
fresh database has no earlier audit rows. Audit entries written after the
snapshot are not in the snapshot. This is expected.

## 6. Restore drill record

### 6.1 Drill of 2026-12-28

- **Environment:** local non-production copy. Local D1 through `workerd`
  (the same SQL engine, constraints and triggers as the Worker) and an
  in-memory R2 stand-in. No production database, bucket or traffic was used.
- **Drill script:** `tests/restore-drill.test.ts` (run with
  `npx vitest run tests/restore-drill.test.ts`).
- **Source data:** 1 lead, 1 lead attachment with a 12-byte PNG file in R2,
  1 customer, 1 `system_settings` row and 1 MegaPay credential row with a
  secret value. The source database was fully migrated (87 tables).

| Step | Result | Time |
| --- | --- | --- |
| Backup (`runBackup`) | `succeeded`; 87 tables, 87 rows, 1 asset (12 bytes); checksum `7908e8e8…d5d884`; both snapshot and asset manifest written | 1.6 s |
| Verify (`verifyBackup`) | `ok: true` — "Storage read-back, checksum and row counts verified." | < 0.1 s |
| Restore into fresh database | 87 tables, 87 rows, 1 asset; no confirmation needed; baseline seed tables did not block the restore | 4.8 s |
| Fresh restore checks | Row counts match (`leads` 1, `customers` 1, `lead_attachments` 1); setting matches; credential is `redacted:merchant_payment_connections:0`; asset bytes and checksum match; `DELETE` on `audit_log` is refused | < 0.1 s |
| Restore into non-empty database without confirmation | Refused: "Target database is not empty (audit_log, customers, system_settings). Restoring replaces all existing data. Pass confirmReplace: true to confirm the replacement." Existing rows stayed unchanged | < 0.1 s |
| Confirmed restore (`confirmReplace: true`) | 87 tables, 87 rows, 1 asset; the pre-existing `existing-audit` row was replaced by the snapshot contents | 4.1 s |
| Confirmed restore checks | Setting matches; asset restored; `DELETE` on `audit_log` is refused (trigger recreated) | < 0.1 s |

Redacted columns reported by both restores:
`merchant_payment_connections.encrypted_api_key`, `customers.password_hash`,
`customer_otp_codes.code_hash`, `customer_sessions.token_hash`.

### 6.2 What the drill did not cover

- A real production D1 database and real R2 bucket.
- A live traffic switch-over to the restored target.
- An in-place restore of a live database with concurrent traffic.
- Code rollback on the hosting provider.
- The 30-run and 30-day retention prune (covered by the automatic tests, not
  by this drill).

### 6.3 Limits of this procedure

- Tested in automated tests: backup creation, checksum and count verification,
  asset backup and restore, refusal on a non-empty target without
  confirmation, confirmed replace with audit trigger handling, and audit
  append-only behaviour after restore.
- Tested in the 2026-12-28 drill: the full sequence on a non-production
  local copy (backup, verify, fresh restore, refused non-empty restore,
  confirmed restore, audit trigger check).
- Not yet tested in a drill: a real production restore, a real in-place
  restore from a live bucket, and traffic switch-over. Run a drill against a
  non-production copy of the production data and bucket before relying on
  this runbook for disaster recovery.
