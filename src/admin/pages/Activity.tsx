import { useState } from 'react'

import type { AuditEntryDto, SessionResponse } from '../../shared/sales-api'
import { Badge, Card, Notice, PageHeader, Skeleton, Table, Td, Th } from '../components/ui'
import { formatDateTime } from '../lib/api'
import { useAdminQuery } from '../lib/use-api'

type Outcome = '' | 'success' | 'failure' | 'denied'

export function ActivityLog({ session }: { session: SessionResponse }) {
  const [outcome, setOutcome] = useState<Outcome>('')
  const path = `/api/admin/activity?limit=100${outcome ? `&outcome=${outcome}` : ''}`
  const { data, error, loading } = useAdminQuery<{ entries: AuditEntryDto[] }>(path)

  return (
    <div className="space-y-6">
      <PageHeader
        title="Activity Log"
        description="Append-only record of administrative actions: who did what, to which record, when, and whether it succeeded."
        actions={
          <div className="flex items-center gap-2">
            {(['', 'success', 'failure', 'denied'] as Outcome[]).map((value) => (
              <button
                key={value || 'all'}
                type="button"
                onClick={() => setOutcome(value)}
                className={`h-8 rounded-lg px-2.5 text-[12px] font-semibold capitalize ${
                  outcome === value ? 'bg-forest text-white' : 'border border-zinc-300 bg-white text-zinc-700 hover:bg-zinc-50'
                }`}
              >
                {value || 'all'}
              </button>
            ))}
          </div>
        }
      />

      <Notice tone="info" title="Entries cannot be edited or deleted">
        The database rejects updates and deletes on this table, and there is no API to remove entries. Passwords, tokens and other secrets are
        redacted before they are written.
      </Notice>

      <Card padded={false}>
        {loading ? (
          <div className="p-5">
            <Skeleton rows={6} />
          </div>
        ) : error ? (
          <p className="px-5 py-8 text-center text-[13px] text-red-600">{error.message}</p>
        ) : !data?.entries.length ? (
          <p className="px-5 py-10 text-center text-[13px] text-zinc-500">No entries match this filter yet.</p>
        ) : (
          <Table
            head={
              <tr>
                <Th>When</Th>
                <Th>Action</Th>
                <Th>Outcome</Th>
                <Th>Actor</Th>
                <Th>Entity</Th>
                <Th>Metadata</Th>
              </tr>
            }
          >
            {data.entries.map((entry) => (
              <tr key={entry.id}>
                <Td className="whitespace-nowrap text-zinc-500">{formatDateTime(entry.createdAt, session.system.timezone)}</Td>
                <Td className="font-medium whitespace-nowrap text-zinc-900">{entry.action}</Td>
                <Td>
                  <Badge tone={entry.outcome === 'success' ? 'green' : entry.outcome === 'denied' ? 'red' : 'amber'}>{entry.outcome}</Badge>
                </Td>
                <Td className="text-zinc-600">{entry.actorEmail ?? 'system'}</Td>
                <Td className="whitespace-nowrap text-zinc-500">
                  {entry.entityType ? `${entry.entityType}${entry.entityId ? `:${entry.entityId.slice(0, 8)}` : ''}` : '—'}
                </Td>
                <Td>
                  <code className="line-clamp-2 max-w-[260px] font-mono text-[11px] text-zinc-500" title={JSON.stringify(entry.metadata)}>
                    {Object.keys(entry.metadata).length ? JSON.stringify(entry.metadata) : '—'}
                  </code>
                </Td>
              </tr>
            ))}
          </Table>
        )}
      </Card>

      <p className="text-[12px] text-zinc-500">
        Showing up to 100 entries. Request path: <code className="font-mono">{path}</code>
      </p>
    </div>
  )
}