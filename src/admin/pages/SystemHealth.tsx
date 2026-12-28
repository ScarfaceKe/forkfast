import { Activity, CheckCircle2, Database, HardDrive, RefreshCw, ShieldAlert } from 'lucide-react'
import { useState } from 'react'

import { Badge, Button, Card, Notice, PageHeader, Skeleton, Stat, Table, Td, Th } from '../components/ui'
import { adminPost, formatDateTime, relativeTime, type ApiResult } from '../lib/api'
import { useAdminQuery } from '../lib/use-api'

interface HealthIncident {
  id: string
  fingerprint: string
  severity: 'info' | 'warning' | 'high' | 'critical'
  status: 'open' | 'resolved'
  title: string
  occurrences: number
  firstSeenAt: string
  lastSeenAt: string
  resolvedAt: string | null
}

interface BackupDto {
  id: string
  status: 'running' | 'succeeded' | 'failed'
  checksum: string | null
  sizeBytes: number | null
  tableCount: number | null
  rowCount: number | null
  assetCount: number | null
  assetBytes: number | null
  error: string | null
  startedAt: string
  finishedAt: string | null
  verifiedAt: string | null
  prunedAt: string | null
}

interface HealthResponse {
  generatedAt: string
  status: 'operational' | 'degraded' | 'unavailable'
  limits: { backupRetentionRuns: number; backupMaxAgeHours: number; note: string }
  app: { appEnv: string; origin: string | null; authConfigured: boolean; timezone: string }
  database: { configured: boolean; reachable: boolean; latencyMs: number; error: string | null; migrations: { applied: number; pending: number; drifted: number; latest: number } | null }
  storage: { configured: boolean; status: string }
  jobs: { counts: Record<string, number>; due: number; failedLast24h: number | null; oldestFailedAt: string | null; recentFailed: Array<{ id: string; type: string; attempts: number; maxAttempts: number; lastError: string | null; updatedAt: string }> }
  api: { windowHours: number; requests: number; errors: number; serverErrors: number; errorRatePercent: number | null; serverErrorRatePercent: number | null; avgDurationMs: number | null }
  auth: { failedLogins24h: number | null; rateLimited24h: number | null }
  payments: { pending: number | null; failed: number | null; completed: number | null; failedPurchases: number | null; verificationFailuresOpen: number }
  notifications: { emailAccepted: number | null; emailFailed: number | null; whatsappSent: number | null; whatsappFailed: number | null }
  backups: { healthy: boolean; lastSuccessful: BackupDto | null; ageHours: number | null; recent: BackupDto[] }
  incidents: { open: HealthIncident[]; recent: HealthIncident[] }
  securityEvents: Array<{ id: string; kind: string; severity: string; summary: string; createdAt: string }>
}

const toneFor = (value: string): 'green' | 'amber' | 'red' | 'neutral' | 'blue' =>
  value === 'operational' || value === 'succeeded' ? 'green' : value === 'degraded' || value === 'warning' ? 'amber' : value === 'unavailable' || value === 'failed' || value === 'critical' || value === 'high' ? 'red' : 'neutral'

export function SystemHealthPage({ canWrite }: { canWrite: boolean }) {
  const { data, error, loading, reload } = useAdminQuery<HealthResponse>('/api/admin/system/health')
  const [busy, setBusy] = useState<string | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)

  const runBackup = async () => {
    setBusy('backup')
    setActionError(null)
    const result: ApiResult<{ backup: BackupDto }> = await adminPost('/api/admin/system/backups/run')
    if (!result.ok) setActionError(result.message)
    setBusy(null)
    reload()
  }

  const verifyBackup = async (id: string) => {
    setBusy(id)
    setActionError(null)
    const result: ApiResult<unknown> = await adminPost(`/api/admin/system/backups/${id}/verify`)
    if (!result.ok) setActionError(result.message)
    setBusy(null)
    reload()
  }

  const resolve = async (id: string) => {
    setBusy(id)
    setActionError(null)
    const result: ApiResult<unknown> = await adminPost(`/api/admin/system/incidents/${id}/resolve`)
    if (!result.ok) setActionError(result.message)
    setBusy(null)
    reload()
  }

  if (loading && !data) {
    return (
      <div className="space-y-6">
        <PageHeader title="System Health" description="Live operational status, backups, incidents and security alerts." />
        <Card><Skeleton rows={6} /></Card>
      </div>
    )
  }

  return (
    <div className="space-y-6">
      <PageHeader
        title="System Health"
        description="Live measurements from the database, API, jobs, payments, storage and backup records. No uptime percentage is shown because none is measured."
        actions={
          <div className="flex items-center gap-2">
            <Button variant="secondary" onClick={reload}><RefreshCw className="size-3.5" aria-hidden /> Refresh</Button>
            {canWrite && <Button loading={busy === 'backup'} onClick={() => void runBackup()}><HardDrive className="size-3.5" aria-hidden /> Run backup</Button>}
          </div>
        }
        badge={data ? <Badge tone={toneFor(data.status)}>{data.status}</Badge> : undefined}
      />

      {error && <Notice tone="error" title="Could not load health data">{error.message}</Notice>}
      {actionError && <Notice tone="error" title="Action failed">{actionError}</Notice>}
      {data && (
        <>
          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
            <Stat label="Application" value={data.status} icon={Activity} hint={`${data.app.appEnv} · ${data.app.timezone}`} />
            <Stat label="Database" value={data.database.reachable ? `${data.database.latencyMs} ms` : 'Down'} icon={Database} tone={data.database.reachable ? 'neutral' : 'warn'} hint={data.database.error ?? `${data.database.migrations?.applied ?? 0} migrations applied`} />
            <Stat label="Last verified backup" value={data.backups.lastSuccessful ? relativeTime(data.backups.lastSuccessful.verifiedAt) : 'None'} icon={HardDrive} tone={data.backups.healthy ? 'neutral' : 'warn'} hint={data.backups.ageHours !== null ? `${data.backups.ageHours} h ago` : 'No backup yet'} />
            <Stat label="Open incidents" value={data.incidents.open.length} icon={ShieldAlert} tone={data.incidents.open.length ? 'warn' : 'neutral'} hint={`${data.jobs.counts.failed ?? 0} failed jobs`} />
          </div>

          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
            <Stat label={`API requests (${data.api.windowHours}h)`} value={data.api.requests} hint={data.api.avgDurationMs !== null ? `${data.api.avgDurationMs} ms average` : 'No requests yet'} />
            <Stat label="API error rate" value={data.api.errorRatePercent !== null ? `${data.api.errorRatePercent}%` : 'No data'} hint={`${data.api.errors} errors, ${data.api.serverErrors} server errors`} />
            <Stat label="Failed sign-ins (24h)" value={data.auth.failedLogins24h ?? 0} hint={`${data.auth.rateLimited24h ?? 0} rate-limited`} />
            <Stat label="Notification failures" value={(data.notifications.emailFailed ?? 0) + (data.notifications.whatsappFailed ?? 0)} hint={`${data.notifications.emailAccepted ?? 0} email accepted`} />
          </div>

          <Card title="Operational details" description={data.limits.note}>
            <dl className="grid gap-3 text-[13px] sm:grid-cols-2">
              <div><dt className="text-zinc-500">Storage (R2)</dt><dd className="font-medium">{data.storage.status}</dd></div>
              <div><dt className="text-zinc-500">Backup retention</dt><dd className="font-medium">Last {data.limits.backupRetentionRuns} runs; max age {data.limits.backupMaxAgeHours} h</dd></div>
              <div><dt className="text-zinc-500">Payments</dt><dd className="font-medium">{data.payments.completed ?? 0} completed · {data.payments.pending ?? 0} pending · {data.payments.failed ?? 0} failed</dd></div>
              <div><dt className="text-zinc-500">Payment verification failures</dt><dd className="font-medium">{data.payments.verificationFailuresOpen} open</dd></div>
              <div><dt className="text-zinc-500">Jobs</dt><dd className="font-medium">{data.jobs.counts.queued ?? 0} queued · {data.jobs.counts.running ?? 0} running · {data.jobs.counts.failed ?? 0} failed</dd></div>
              <div><dt className="text-zinc-500">Auth configured</dt><dd className="font-medium">{data.app.authConfigured ? 'Yes' : 'No'}</dd></div>
              <div><dt className="text-zinc-500">Generated</dt><dd className="font-medium">{formatDateTime(data.generatedAt, data.app.timezone)}</dd></div>
              <div><dt className="text-zinc-500">Migration drift</dt><dd className="font-medium">{data.database.migrations?.drifted ?? 0}</dd></div>
            </dl>
          </Card>

          <Card padded={false} title="Open incidents and security alerts" description="Repeated failures of the same kind update one open incident instead of sending duplicate alerts.">
            {!data.incidents.open.length ? (
              <p className="flex items-center gap-2 px-5 py-6 text-[13px] text-zinc-500"><CheckCircle2 className="size-4 text-emerald-600" aria-hidden /> No open incidents.</p>
            ) : (
              <Table head={<tr><Th>Severity</Th><Th>Incident</Th><Th>Occurrences</Th><Th>Last seen</Th><Th /></tr>}>
                {data.incidents.open.map((incident) => (
                  <tr key={incident.id}>
                    <Td><Badge tone={toneFor(incident.severity)}>{incident.severity}</Badge></Td>
                    <Td><p className="font-medium text-zinc-900">{incident.title}</p><p className="font-mono text-[11px] text-zinc-400">{incident.fingerprint}</p></Td>
                    <Td className="tabular-nums">{incident.occurrences}</Td>
                    <Td className="whitespace-nowrap text-zinc-500">{relativeTime(incident.lastSeenAt)}</Td>
                    <Td className="text-right">{canWrite && <Button variant="secondary" loading={busy === incident.id} onClick={() => void resolve(incident.id)}>Resolve</Button>}</Td>
                  </tr>
                ))}
              </Table>
            )}
          </Card>

          <Card padded={false} title="Backup history" description="A backup counts as succeeded only after the stored file is read back and its checksum and row counts are verified.">
            {!data.backups.recent.length ? (
              <p className="px-5 py-6 text-[13px] text-zinc-500">No backups recorded yet.</p>
            ) : (
              <Table head={<tr><Th>Started</Th><Th>Status</Th><Th>Rows</Th><Th>Verified</Th><Th>Checksum</Th><Th /></tr>}>
                {data.backups.recent.map((run) => (
                  <tr key={run.id}>
                    <Td className="whitespace-nowrap text-zinc-500">{formatDateTime(run.startedAt, data.app.timezone)}</Td>
                    <Td><Badge tone={toneFor(run.status)}>{run.status}</Badge>{run.error && <p className="mt-1 max-w-[220px] text-[11px] text-red-600">{run.error}</p>}</Td>
                    <Td className="tabular-nums">{run.rowCount ?? '—'}</Td>
                    <Td className="whitespace-nowrap text-zinc-500">{run.verifiedAt ? relativeTime(run.verifiedAt) : '—'}</Td>
                    <Td className="font-mono text-[11px] text-zinc-500">{run.checksum ? run.checksum.slice(0, 12) + '…' : '—'}</Td>
                    <Td className="text-right">{canWrite && run.status === 'succeeded' && <Button variant="secondary" loading={busy === run.id} onClick={() => void verifyBackup(run.id)}>Verify</Button>}</Td>
                  </tr>
                ))}
              </Table>
            )}
          </Card>

          <Card padded={false} title="Recent security events" description="Authentication failures, rejected payment callbacks, failed backups and other security-relevant events.">
            {!data.securityEvents.length ? (
              <p className="px-5 py-6 text-[13px] text-zinc-500">No security events recorded.</p>
            ) : (
              <Table head={<tr><Th>When</Th><Th>Kind</Th><Th>Severity</Th><Th>Summary</Th></tr>}>
                {data.securityEvents.map((event) => (
                  <tr key={event.id}>
                    <Td className="whitespace-nowrap text-zinc-500">{relativeTime(event.createdAt)}</Td>
                    <Td className="font-medium">{event.kind}</Td>
                    <Td><Badge tone={toneFor(event.severity)}>{event.severity}</Badge></Td>
                    <Td className="text-zinc-600">{event.summary}</Td>
                  </tr>
                ))}
              </Table>
            )}
          </Card>

          {data.jobs.recentFailed.length > 0 && (
            <Card padded={false} title="Recent failed jobs">
              <Table head={<tr><Th>Job</Th><Th>Attempts</Th><Th>Error</Th><Th>Updated</Th></tr>}>
                {data.jobs.recentFailed.map((job) => (
                  <tr key={job.id}>
                    <Td><p className="font-medium">{job.type}</p><p className="font-mono text-[11px] text-zinc-400">{job.id}</p></Td>
                    <Td className="tabular-nums">{job.attempts}/{job.maxAttempts}</Td>
                    <Td className="max-w-[300px] text-red-600"><span className="line-clamp-2">{job.lastError ?? '—'}</span></Td>
                    <Td className="whitespace-nowrap text-zinc-500">{relativeTime(job.updatedAt)}</Td>
                  </tr>
                ))}
              </Table>
            </Card>
          )}
        </>
      )}
    </div>
  )
}
