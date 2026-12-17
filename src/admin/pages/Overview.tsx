import { Activity, CheckCircle2, Database, FlaskConical, Globe, Inbox, ShieldCheck, TriangleAlert, Users, Workflow } from 'lucide-react'
import { Link } from 'react-router'

import type { ResearchQueueResponse } from '../../shared/research'
import type { OverviewResponse } from '../../shared/sales-api'
import { Badge, Card, Notice, PageHeader, Skeleton, Stat, Table, Td, Th } from '../components/ui'
import { formatDateTime, relativeTime } from '../lib/api'
import { useAdminQuery } from '../lib/use-api'
import { ROADMAP } from '../nav'

export function AdminOverview() {
  const { data, error, loading } = useAdminQuery<OverviewResponse>('/api/admin/overview')
  const research = useAdminQuery<ResearchQueueResponse>('/api/admin/research')

  if (loading) {
    return (
      <div className="space-y-6">
        <PageHeader title="Dashboard" description="Loading the platform overview…" />
        <Skeleton rows={5} />
      </div>
    )
  }

  if (error || !data) {
    return (
      <div className="space-y-6">
        <PageHeader title="Dashboard" />
        <Notice tone="error" title="Could not load the overview">
          {error?.message ?? 'Unknown error.'}
        </Notice>
      </div>
    )
  }

  const { system, activity, jobs, leads } = data
  const migrationsHealthy = system.migrations.pending === 0 && system.migrations.drifted === 0

  return (
    <div className="space-y-6">
      <PageHeader
        title="Platform overview"
        description="Manual lead management and evidence-based AI research are live: research one business at a time, review the report, and keep every approval on record."
        badge={<Badge tone="green">Foundation ready</Badge>}
      />

      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <Stat
          label="Database"
          value={migrationsHealthy ? 'Healthy' : 'Attention'}
          hint={`Schema v${system.migrations.latest} · ${system.migrations.applied} migration${system.migrations.applied === 1 ? '' : 's'} applied`}
          tone={migrationsHealthy ? 'ok' : 'warn'}
          icon={Database}
        />
        <Stat label="Administrators" value={system.admins} hint="Accounts allowed into this dashboard" icon={Users} />
        <Stat
          label="Jobs due"
          value={jobs.due}
          hint={jobs.failed ? `${jobs.failed} failed` : 'Queue is clear'}
          tone={jobs.failed ? 'warn' : 'neutral'}
          icon={Workflow}
        />
        <Stat
          label="Activity (24h)"
          value={activity.last24h}
          hint={activity.deniedLast24h ? `${activity.deniedLast24h} denied access attempt${activity.deniedLast24h === 1 ? '' : 's'}` : 'No denied access'}
          icon={Activity}
        />
      </div>

      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <Stat label="Leads" value={leads.total} hint={`${leads.draft} draft · ${leads.newLeads} new`} icon={Inbox} />
        <Stat label="No website" value={leads.noWebsite} hint="The strongest acquisition signal" icon={Globe} />
        <Stat
          label="Website needs work"
          value={leads.needsImprovement}
          hint={`${leads.awaitingResearch} awaiting research`}
          icon={TriangleAlert}
          tone={leads.needsImprovement ? 'warn' : 'neutral'}
        />
        <Stat
          label="Ready for outreach"
          value={leads.readyForOutreach}
          hint={`${leads.permissionDocumented} with documented permission`}
          icon={CheckCircle2}
          tone={leads.readyForOutreach ? 'ok' : 'neutral'}
        />
      </div>

      {research.data && (
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
          <Stat
            label="Research awaiting review"
            value={research.data.stats.awaitingReview}
            hint={`${research.data.stats.inProgress} in progress · ${research.data.stats.failed} failed`}
            tone={research.data.stats.awaitingReview ? 'warn' : 'neutral'}
            icon={FlaskConical}
          />
          <Stat
            label="High opportunity"
            value={research.data.stats.highOpportunity}
            hint="Current reports, human overrides included"
            icon={Globe}
          />
          <Stat
            label="Insufficient evidence"
            value={research.data.stats.insufficientEvidence}
            hint="Website status kept as unknown"
            icon={TriangleAlert}
          />
          <Stat
            label="Drafts to review"
            value={research.data.stats.draftsToReview}
            hint="Nothing is sent by the platform"
            icon={ShieldCheck}
          />
        </div>
      )}

      {jobs.failed > 0 && (
        <Notice tone="warn" title={`${jobs.failed} background job${jobs.failed === 1 ? '' : 's'} failed`}>
          Inspect the error and retry from <Link to="/admin/jobs" className="font-semibold underline">Jobs &amp; Failures</Link>.
          {jobs.oldestFailedAt ? ` Oldest failure: ${relativeTime(jobs.oldestFailedAt)}.` : ''}
        </Notice>
      )}

      {!migrationsHealthy && (
        <Notice tone="error" title="The database schema needs attention">
          {system.migrations.drifted > 0
            ? 'An applied migration was edited. Add a new migration instead of changing a shipped one.'
            : `${system.migrations.pending} migration(s) are pending. Open Settings and run migrations.`}
        </Notice>
      )}

      <Card
        title="Leads by business category"
        description="One pipeline for every food business: burger outlets, pizza, shawarma, bakeries and cake studios."
        action={
          <Link to="/admin/leads" className="text-[13px] font-semibold text-forest hover:underline">
            Open leads
          </Link>
        }
      >
        {leads.total === 0 ? (
          <div className="rounded-xl bg-zinc-50 px-4 py-8 text-center">
            <p className="text-[13px] font-medium text-zinc-700">No leads recorded yet</p>
            <p className="mx-auto mt-1 max-w-md text-[12.5px] leading-relaxed text-zinc-500">
              Statistics come from real records. Add the first food business you research and these numbers will start filling in.
            </p>
            <Link to="/admin/leads/new" className="mt-3 inline-flex h-9 items-center rounded-lg bg-forest px-3.5 text-[13px] font-semibold text-white hover:bg-forest-2">
              Add the first lead
            </Link>
          </div>
        ) : (
          <ul className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
            {leads.byCategory.map((category) => (
              <li key={category.slug} className="flex items-center justify-between gap-2 rounded-lg border border-zinc-200 px-3 py-2 text-[13px]">
                <span className="truncate text-zinc-700">{category.label}</span>
                <span className="font-semibold tabular-nums text-zinc-900">{category.count}</span>
              </li>
            ))}
          </ul>
        )}
      </Card>

      <div className="grid gap-5 lg:grid-cols-[1.6fr_1fr]">
        <Card
          title="Recent activity"
          description="Every administrative action is appended to an audit log that ordinary admins cannot edit or delete."
          action={
            <Link to="/admin/activity" className="text-[13px] font-semibold text-forest hover:underline">
              View all
            </Link>
          }
          padded={false}
        >
          {activity.recent.length === 0 ? (
            <p className="px-5 py-8 text-center text-[13px] text-zinc-500">No activity recorded yet.</p>
          ) : (
            <Table
              head={
                <tr>
                  <Th>Action</Th>
                  <Th>Outcome</Th>
                  <Th>Actor</Th>
                  <Th className="text-right">When</Th>
                </tr>
              }
            >
              {activity.recent.map((entry) => (
                <tr key={entry.id}>
                  <Td className="font-medium text-zinc-900">{entry.action}</Td>
                  <Td>
                    <Badge tone={entry.outcome === 'success' ? 'green' : entry.outcome === 'denied' ? 'red' : 'amber'}>
                      {entry.outcome}
                    </Badge>
                  </Td>
                  <Td className="text-zinc-500">{entry.actorEmail ?? 'system'}</Td>
                  <Td className="text-right whitespace-nowrap text-zinc-500">{formatDateTime(entry.createdAt, system.timezone)}</Td>
                </tr>
              ))}
            </Table>
          )}
        </Card>

        <div className="space-y-5">
          <Card title="Deployment" description="Resolved on the server from bindings, not hardcoded.">
            <dl className="space-y-3 text-[13px]">
              <div className="flex items-center justify-between gap-3">
                <dt className="text-zinc-500">Environment</dt>
                <dd className="font-medium">{system.appEnv}</dd>
              </div>
              <div className="flex items-center justify-between gap-3">
                <dt className="text-zinc-500">Origin</dt>
                <dd className="truncate font-mono text-[11px]" title={system.origin ?? ''}>
                  {system.origin ?? 'not set'}
                </dd>
              </div>
              <div className="flex items-center justify-between gap-3">
                <dt className="text-zinc-500">Business timezone</dt>
                <dd className="font-medium">{system.timezone}</dd>
              </div>
              <div className="flex items-center justify-between gap-3">
                <dt className="text-zinc-500">Sales currency</dt>
                <dd className="font-medium">{system.currency} (minor units)</dd>
              </div>
              <div className="flex items-center justify-between gap-3">
                <dt className="text-zinc-500">Sign-in</dt>
                <dd>
                  <Badge tone={system.authConfigured ? 'green' : 'amber'}>{system.authConfigured ? 'configured' : 'missing'}</Badge>
                </dd>
              </div>
            </dl>
            <p className="mt-4 flex items-start gap-2 rounded-lg bg-zinc-50 p-3 text-[12px] leading-relaxed text-zinc-600">
              <ShieldCheck className="mt-0.5 size-4 shrink-0 text-emerald-600" aria-hidden />
              Admin APIs re-check the session and role on every request. Hiding a page is never used as access control.
            </p>
          </Card>

          <Card title="Next stages" description="Nothing below is built yet; each section says so.">
            <ol className="space-y-3">
              {ROADMAP.map((stage) => (
                <li key={stage.stage} className="flex gap-3">
                  <span className="mt-0.5 grid size-6 shrink-0 place-items-center rounded-full bg-zinc-100 text-[11px] font-bold text-zinc-600">
                    {stage.stage}
                  </span>
                  <div>
                    <p className="text-[13px] font-semibold text-zinc-900">
                      {stage.title} <span className="ml-1 text-[11px] font-medium text-zinc-400">planned</span>
                    </p>
                    <p className="text-[12px] leading-relaxed text-zinc-500">{stage.detail}</p>
                  </div>
                </li>
              ))}
            </ol>
          </Card>
        </div>
      </div>

      {jobs.failed === 0 && (
        <p className="flex items-center gap-2 text-[12px] text-zinc-500">
          <TriangleAlert className="size-3.5" aria-hidden />
          No failed jobs. The queue is driven by an authenticated tick endpoint because this hosting surface has no cron triggers.
        </p>
      )}
    </div>
  )
}
