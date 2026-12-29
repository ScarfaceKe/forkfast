import { Database, KeyRound, RefreshCw, ShieldCheck, Users } from 'lucide-react'
import { useState } from 'react'

import type { AdminProfile, AdminListResponse, SessionResponse } from '../../shared/sales-api'
import { Badge, Button, Card, Notice, PageHeader, Table, Td, Th } from '../components/ui'
import { adminPost, formatDateTime, type ApiResult } from '../lib/api'
import { useAdminQuery } from '../lib/use-api'

const ENV_VARS: { name: string; scope: string; note: string }[] = [
  { name: 'DB', scope: 'binding', note: 'D1 database injected by the Sites deployment.' },
  { name: 'APP_ORIGIN', scope: 'public', note: 'Canonical origin for same-origin (CSRF) checks.' },
  { name: 'ADMIN_PASSWORD', scope: 'secret', note: 'Administrator password, checked in constant time on the server.' },
  { name: 'ADMIN_EMAILS', scope: 'secret', note: 'Optional email label shown on the administrator profile.' },
  { name: 'JOBS_TICK_SECRET', scope: 'secret', note: 'Shared secret for POST /api/internal/tick. Research only runs when the scheduler calls it.' },
  { name: 'GOOGLE_GEMINI_KEY', scope: 'secret', note: 'Primary free-tier AI provider (Gemini). Never exposed to the browser or logs.' },
  { name: 'GROQ_API_KEY', scope: 'secret', note: 'Automatic free-tier fallback AI provider (Groq). Never exposed to the browser or logs.' },
  { name: 'GEMINI_FREE_TIER_CONFIRMED / GROQ_FREE_TIER_CONFIRMED', scope: 'config', note: 'Must be true before a provider may be called. Keeps My Restaurant zero-paid.' },
  { name: 'AI_PROVIDER / AI_MODEL', scope: 'config', note: 'Legacy research settings; external AI now uses the central Gemini/Groq free-only router.' },
  { name: 'AI_INPUT_USD_PER_MTOK, AI_OUTPUT_USD_PER_MTOK', scope: 'config', note: 'Optional pricing inputs used for cost estimates; zero records tokens only.' },
  { name: 'BUSINESS_TIMEZONE', scope: 'config', note: 'Defaults to Africa/Nairobi.' },
  { name: 'SALES_CURRENCY', scope: 'config', note: 'Defaults to KES.' },
]

export function AdminSettings({ session }: { session: SessionResponse }) {
  const { system, admin, canWrite } = session
  const admins = useAdminQuery<AdminListResponse>('/api/admin/admins')
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<string | null>(null)

  const runMigrations = async () => {
    setBusy(true)
    setMessage(null)
    const result: ApiResult<{ applied: number[] }> = await adminPost('/api/admin/maintenance/migrate')
    setMessage(result.ok ? `Migrations applied: ${result.data.applied.length ? result.data.applied.join(', ') : 'nothing pending'}.` : result.message)
    setBusy(false)
  }

  return (
    <div className="space-y-6">
      <PageHeader title="Settings" description="Configuration is read from server-side bindings. This stage shows it; editing lands with the sales features." />

      {message && <Notice tone="info" title="Migrations">{message}</Notice>}

      <div className="grid gap-5 lg:grid-cols-2">
        <Card title="Environment" description="Resolved on the server for this request.">
          <dl className="space-y-3 text-[13px]">
            {[
              ['Environment', system.appEnv],
              ['Origin', system.origin ?? 'not set'],
              ['Business timezone', system.timezone],
              ['Sales currency', system.currency],
              ['Database binding', system.dbConfigured ? 'DB attached' : 'missing'],
              ['Administrator password', system.authConfigured ? 'configured' : 'missing'],
            ].map(([label, value]) => (
              <div key={label} className="flex items-center justify-between gap-3">
                <dt className="text-zinc-500">{label}</dt>
                <dd className="max-w-[60%] truncate text-right font-medium" title={String(value)}>
                  {value}
                </dd>
              </div>
            ))}
          </dl>
          <p className="mt-4 text-[12px] leading-relaxed text-zinc-500">
            The storefront demo now uses KES pricing and Nairobi contact details. AI cost estimates remain in USD.
            only, in a later stage.
          </p>
        </Card>

        <Card
          title="Database & migrations"
          description="Versioned, checksummed and applied atomically."
          action={
            canWrite ? (
              <Button variant="secondary" loading={busy} onClick={() => void runMigrations()}>
                <RefreshCw className="size-3.5" aria-hidden /> Run migrations
              </Button>
            ) : undefined
          }
        >
          <div className="flex items-start gap-3 rounded-xl bg-zinc-50 p-4">
            <Database className="mt-0.5 size-5 shrink-0 text-zinc-500" aria-hidden />
            <div className="text-[13px]">
              <p className="font-semibold text-zinc-900">Schema version {system.migrations.latest}</p>
              <p className="mt-1 text-zinc-600">
                {system.migrations.applied} applied · {system.migrations.pending} pending · {system.migrations.drifted} drifted
              </p>
              <p className="mt-2 text-[12px] text-zinc-500">
                Pending migrations apply automatically on the first admin request. A drifted migration means a shipped file was edited; add a new
                version instead.
              </p>
            </div>
          </div>
          <p className="mt-3 text-[12px] text-zinc-500">
            Health check: <code className="rounded bg-zinc-100 px-1.5 py-0.5 font-mono text-[11px]">GET /api/health/db</code>
          </p>
        </Card>
      </div>

      <Card title="Administrators" description="Access is enforced on the server for every request from the signed session cookie.">
        {admins.loading ? (
          <p className="text-[13px] text-zinc-500">Loading administrators…</p>
        ) : admins.error ? (
          <p className="text-[13px] text-red-600">{admins.error.message}</p>
        ) : (
          <Table
            head={
              <tr>
                <Th>Administrator</Th>
                <Th>Role</Th>
                <Th>Status</Th>
                <Th>Last seen</Th>
              </tr>
            }
          >
            {(admins.data?.admins ?? []).map((row: AdminProfile) => (
              <tr key={row.id}>
                <Td>
                  <p className="font-medium text-zinc-900">{row.displayName ?? row.email}</p>
                  <p className="text-[12px] text-zinc-500">{row.email}</p>
                </Td>
                <Td className="capitalize">{row.role}</Td>
                <Td>
                  <Badge tone={row.status === 'active' ? 'green' : 'red'}>{row.status}</Badge>
                </Td>
                <Td className="whitespace-nowrap text-zinc-500">{formatDateTime(row.lastSeenAt, system.timezone)}</Td>
              </tr>
            ))}
          </Table>
        )}
        <p className="mt-3 text-[12px] text-zinc-500">
          Signed in as <span className="font-medium text-zinc-700">{admin.email}</span>. There is one administrator account on this deployment; rotate
          <code className="mx-1 rounded bg-zinc-100 px-1.5 py-0.5 font-mono text-[11px]">ADMIN_PASSWORD</code> in Sites → Secrets to change access. Existing
          sessions end when the password changes.
        </p>
      </Card>

      <div className="grid gap-5 lg:grid-cols-2">
        <Card title="Environment variables" description="Names only. Values are never sent to the browser.">
          <ul className="space-y-2.5">
            {ENV_VARS.map((entry) => (
              <li key={entry.name} className="flex items-start justify-between gap-3 text-[13px]">
                <div className="min-w-0">
                  <code className="font-mono text-[12px] font-semibold text-zinc-800">{entry.name}</code>
                  <p className="text-[12px] text-zinc-500">{entry.note}</p>
                </div>
                <Badge tone={entry.scope === 'secret' ? 'amber' : entry.scope === 'public' ? 'blue' : 'neutral'}>{entry.scope}</Badge>
              </li>
            ))}
          </ul>
        </Card>

        <Card title="Security in force" description="What protects the dashboard today.">
          <ul className="space-y-3 text-[13px] text-zinc-600">
            <li className="flex gap-2">
              <ShieldCheck className="mt-0.5 size-4 shrink-0 text-emerald-600" aria-hidden />
              Password sign-in. The password is verified in constant time on the server, never written to the database or audit log, and never stored in the browser.
            </li>
            <li className="flex gap-2">
              <Users className="mt-0.5 size-4 shrink-0 text-emerald-600" aria-hidden />
              Every admin API checks the session, the account status and the role server-side.
            </li>
            <li className="flex gap-2">
              <KeyRound className="mt-0.5 size-4 shrink-0 text-emerald-600" aria-hidden />
              State changes require a same-origin request; cross-site posts are rejected and audited.
            </li>
            <li className="flex gap-2">
              <Database className="mt-0.5 size-4 shrink-0 text-emerald-600" aria-hidden />
              The audit log is append-only at the database level and stores no credentials.
            </li>
          </ul>
        </Card>
      </div>
    </div>
  )
}
