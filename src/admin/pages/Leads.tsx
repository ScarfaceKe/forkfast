import { Camera, Filter, Inbox, Plus, Search, X } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import { Link, useSearchParams } from 'react-router'

import {
  LEAD_STATUSES,
  PERMISSION_STATUSES,
  WEBSITE_STATUSES,
  statusLabel,
  statusTone,
  type LeadListResponse,
  type LeadMetaResponse,
  type LeadStats,
} from '../../shared/leads'
import { Badge, Card, EmptyState, PageHeader, Skeleton, Table, Td, Th } from '../components/ui'
import { relativeTime } from '../lib/api'
import { useAdminQuery } from '../lib/use-api'

const inputClass =
  'h-9 w-full rounded-lg border border-zinc-300 bg-white px-2.5 text-[13px] text-zinc-900 outline-none focus:border-forest focus:ring-2 focus:ring-forest/15'

const websiteLabels: Record<string, string> = {
  none: 'No website',
  has: 'Has website',
  needs_improvement: 'Needs improvement',
  unknown: 'Unknown',
}

const websiteTone = (value: string) => (value === 'none' ? 'green' : value === 'needs_improvement' ? 'amber' : value === 'has' ? 'neutral' : 'neutral')

export function LeadsPage() {
  const [params, setParams] = useSearchParams()
  const [search, setSearch] = useState(params.get('q') ?? '')
  const [applied, setApplied] = useState(params.get('q') ?? '')

  useEffect(() => {
    const timer = window.setTimeout(() => setApplied(search.trim()), 350)
    return () => window.clearTimeout(timer)
  }, [search])

  const query = useMemo(() => {
    const next = new URLSearchParams(params)
    if (applied) next.set('q', applied)
    else next.delete('q')
    if (!next.get('page')) next.set('page', '1')
    return next
  }, [applied, params])

  useEffect(() => {
    const next = new URLSearchParams(params)
    if (applied) next.set('q', applied)
    else next.delete('q')
    next.set('page', '1')
    setParams(next, { replace: true })
    // Only the applied search should rewrite the URL.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [applied])

  const list = useAdminQuery<LeadListResponse>(`/api/admin/leads?${query.toString()}`)
  const meta = useAdminQuery<LeadMetaResponse>('/api/admin/leads/meta')
  const stats = useAdminQuery<LeadStats>('/api/admin/leads/stats')

  const setParam = (key: string, value: string) => {
    const next = new URLSearchParams(params)
    if (value) next.set(key, value)
    else next.delete(key)
    if (key !== 'page') next.set('page', '1')
    setParams(next, { replace: true })
  }

  const page = Number(params.get('page') ?? 1)
  const total = list.data?.total ?? 0
  const pages = list.data?.pages ?? 1
  const filtersActive = ['category', 'subcategory', 'websiteStatus', 'status', 'permission', 'readiness', 'includeArchived'].some((key) => params.get(key))
  const subcategories = (meta.data?.subcategories ?? []).filter((entry) => entry.parentSlug === params.get('category'))

  return (
    <div className="space-y-6">
      <PageHeader
        title="Leads"
        description="Every suitable food business — restaurants, takeaways, bakeries and cake studios — in one list, with its research and contact state."
        badge={<Badge tone="green">Stage 3</Badge>}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <Link
              to="/admin/screenshot-intake"
              className="inline-flex h-9 items-center gap-2 rounded-lg border border-zinc-300 bg-white px-3.5 text-[13px] font-semibold text-zinc-700 hover:bg-zinc-50"
            >
              <Camera className="size-4" aria-hidden /> Screenshot intake
            </Link>
            <Link
              to="/admin/leads/new"
              className="inline-flex h-9 items-center gap-2 rounded-lg bg-forest px-3.5 text-[13px] font-semibold text-white hover:bg-forest-2"
            >
              <Plus className="size-4" aria-hidden /> New lead
            </Link>
          </div>
        }
      />

      {stats.data && stats.data.total > 0 && (
        <div className="grid gap-3 sm:grid-cols-3 xl:grid-cols-6">
          {[
            ['Total', stats.data.total],
            ['Drafts', stats.data.draft],
            ['No website', stats.data.noWebsite],
            ['Needs improvement', stats.data.needsImprovement],
            ['Qualified', stats.data.qualified],
            ['Ready for outreach', stats.data.readyForOutreach],
          ].map(([label, value]) => (
            <div key={String(label)} className="rounded-xl border border-zinc-200 bg-white px-4 py-3 shadow-sm">
              <p className="text-[11px] font-medium tracking-wide text-zinc-500 uppercase">{label}</p>
              <p className="mt-1 text-xl font-semibold tabular-nums text-zinc-900">{value}</p>
            </div>
          ))}
        </div>
      )}

      <Card padded={false}>
        <div className="space-y-3 border-b border-zinc-100 p-4">
          <div className="flex flex-col gap-2 sm:flex-row">
            <label className="relative flex-1">
              <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-zinc-400" aria-hidden />
              <input
                value={search}
                onChange={(event) => setSearch(event.target.value)}
                placeholder="Search name, town, phone, email or website"
                aria-label="Search leads"
                className={`${inputClass} pl-9`}
              />
              {search && (
                <button
                  type="button"
                  onClick={() => setSearch('')}
                  aria-label="Clear search"
                  className="absolute top-1/2 right-2 -translate-y-1/2 rounded p-1 text-zinc-400 hover:text-zinc-700"
                >
                  <X className="size-3.5" aria-hidden />
                </button>
              )}
            </label>
            <select value={params.get('sort') ?? 'newest'} onChange={(event) => setParam('sort', event.target.value)} aria-label="Sort leads" className={`${inputClass} sm:w-44`}>
              <option value="newest">Newest first</option>
              <option value="oldest">Oldest first</option>
              <option value="name">Business name</option>
              <option value="updated">Last updated</option>
              <option value="priority">Priority</option>
            </select>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <span className="flex items-center gap-1.5 text-[12px] font-medium text-zinc-500">
              <Filter className="size-3.5" aria-hidden /> Filters
            </span>
            <select value={params.get('category') ?? ''} onChange={(event) => setParam('category', event.target.value)} aria-label="Category" className={`${inputClass} w-auto`}>
              <option value="">All categories</option>
              {(meta.data?.categories ?? []).map((entry) => (
                <option key={entry.slug} value={entry.slug}>
                  {entry.label}
                </option>
              ))}
            </select>
            {subcategories.length > 0 && (
              <select value={params.get('subcategory') ?? ''} onChange={(event) => setParam('subcategory', event.target.value)} aria-label="Subcategory" className={`${inputClass} w-auto`}>
                <option value="">All subcategories</option>
                {subcategories.map((entry) => (
                  <option key={entry.slug} value={entry.slug}>
                    {entry.label}
                  </option>
                ))}
              </select>
            )}
            <select value={params.get('websiteStatus') ?? ''} onChange={(event) => setParam('websiteStatus', event.target.value)} aria-label="Website status" className={`${inputClass} w-auto`}>
              <option value="">Any website status</option>
              {WEBSITE_STATUSES.map((entry) => (
                <option key={entry.value} value={entry.value}>
                  {entry.label}
                </option>
              ))}
            </select>
            <select value={params.get('status') ?? ''} onChange={(event) => setParam('status', event.target.value)} aria-label="Lead status" className={`${inputClass} w-auto`}>
              <option value="">Any status</option>
              {LEAD_STATUSES.map((entry) => (
                <option key={entry.value} value={entry.value}>
                  {entry.label}
                </option>
              ))}
            </select>
            <select value={params.get('permission') ?? ''} onChange={(event) => setParam('permission', event.target.value)} aria-label="Permission" className={`${inputClass} w-auto`}>
              <option value="">Any permission</option>
              {PERMISSION_STATUSES.map((entry) => (
                <option key={entry.value} value={entry.value}>
                  {entry.label}
                </option>
              ))}
            </select>
            <select value={params.get('readiness') ?? ''} onChange={(event) => setParam('readiness', event.target.value)} aria-label="Outreach readiness" className={`${inputClass} w-auto`}>
              <option value="">Any readiness</option>
              <option value="ready">Ready for outreach</option>
              <option value="not_ready">Not ready</option>
              <option value="qualified">Qualified</option>
              <option value="unqualified">Incomplete</option>
            </select>
            <label className="flex items-center gap-1.5 text-[12.5px] text-zinc-600">
              <input
                type="checkbox"
                checked={params.get('includeArchived') === '1'}
                onChange={(event) => setParam('includeArchived', event.target.checked ? '1' : '')}
                className="size-3.5 rounded border-zinc-300"
              />
              Archived
            </label>
            {filtersActive && (
              <button
                type="button"
                onClick={() => {
                  setSearch('')
                  setParams(new URLSearchParams(), { replace: true })
                }}
                className="text-[12px] font-semibold text-forest hover:underline"
              >
                Clear filters
              </button>
            )}
          </div>
        </div>

        {list.loading ? (
          <div className="p-5">
            <Skeleton rows={6} />
          </div>
        ) : list.error ? (
          <p className="px-5 py-10 text-center text-[13px] text-red-600">{list.error.message}</p>
        ) : !list.data?.leads.length ? (
          <EmptyState
            icon={Inbox}
            title={applied || filtersActive ? 'No businesses match these filters' : 'No leads yet'}
            body={
              applied || filtersActive
                ? 'Try a broader search or clear the filters. Drafts are included unless you filter by a status.'
                : 'Register the first food business you find in Kitengela, Nairobi or a shopping mall — a bakery, cake studio, burger joint or any other suitable business.'
            }
            action={
              <Link to="/admin/leads/new" className="mt-2 inline-flex h-9 items-center gap-2 rounded-lg bg-forest px-3.5 text-[13px] font-semibold text-white hover:bg-forest-2">
                <Plus className="size-4" aria-hidden /> Add the first lead
              </Link>
            }
          />
        ) : (
          <Table
            head={
              <tr>
                <Th>Business</Th>
                <Th>Category</Th>
                <Th>Location</Th>
                <Th>Website</Th>
                <Th>Channels</Th>
                <Th>Status</Th>
                <Th>Permission</Th>
                <Th className="text-right">Updated</Th>
              </tr>
            }
          >
            {list.data.leads.map((lead) => (
              <tr key={lead.id} className="hover:bg-zinc-50/80">
                <Td>
                  <Link to={`/admin/leads/${lead.id}`} className="font-medium text-zinc-900 hover:text-forest hover:underline">
                    {lead.businessName || 'Untitled draft'}
                  </Link>
                  {lead.branch && <p className="text-[12px] text-zinc-500">{lead.branch}</p>}
                </Td>
                <Td className="text-zinc-600">{lead.categoryLabel ?? '—'}</Td>
                <Td className="text-zinc-600">{[lead.shoppingMall, lead.town].filter(Boolean).join(' · ') || '—'}</Td>
                <Td>
                  <Badge tone={websiteTone(lead.websiteStatus) as 'green' | 'amber' | 'neutral'}>{websiteLabels[lead.websiteStatus]}</Badge>
                </Td>
                <Td className="text-[12px] text-zinc-500 uppercase">{lead.channelKinds.join(' · ') || '—'}</Td>
                <Td>
                  <Badge tone={statusTone(lead.status)}>{statusLabel(lead.status)}</Badge>
                  {lead.outreachReady && <p className="mt-1 text-[11px] font-semibold text-emerald-700">Outreach ready</p>}
                </Td>
                <Td>
                  <Badge tone={lead.permissionStatus === 'do_not_contact' ? 'red' : lead.permissionStatus === 'not_obtained' ? 'neutral' : 'green'}>
                    {PERMISSION_STATUSES.find((entry) => entry.value === lead.permissionStatus)?.label ?? lead.permissionStatus}
                  </Badge>
                </Td>
                <Td className="text-right whitespace-nowrap text-zinc-500">{relativeTime(lead.updatedAt)}</Td>
              </tr>
            ))}
          </Table>
        )}

        <div className="flex flex-col items-center justify-between gap-2 border-t border-zinc-100 px-4 py-3 text-[12.5px] text-zinc-500 sm:flex-row">
          <p>
            {total === 0 ? 'No results' : `${total} lead${total === 1 ? '' : 's'} · page ${page} of ${pages}`}
          </p>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={page <= 1}
              onClick={() => setParam('page', String(page - 1))}
              className="h-8 rounded-lg border border-zinc-300 px-3 font-medium text-zinc-700 disabled:opacity-40"
            >
              Previous
            </button>
            <button
              type="button"
              disabled={page >= pages}
              onClick={() => setParam('page', String(page + 1))}
              className="h-8 rounded-lg border border-zinc-300 px-3 font-medium text-zinc-700 disabled:opacity-40"
            >
              Next
            </button>
          </div>
        </div>
      </Card>
    </div>
  )
}
