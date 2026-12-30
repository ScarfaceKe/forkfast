import { useEffect, useState } from 'react'

import { adminGet, adminPost } from '../lib/api'

interface Preview {
  id: string
  lead_id: string
  template_key: string
  template_version: number
  category: string
  theme: string
  business_name: string
  content: string
  status: string
  preview_url: string
  approved_by: string | null
  approved_at: string | null
  created_at: string
  updated_at: string
}

interface Usage {
  total: number
  draft: number
  pending: number
  approved: number
  rejected: number
  shared: number
}

export function DemoStudioPage({ canWrite }: { canWrite: boolean }) {
  const [previews, setPreviews] = useState<Preview[]>([])
  const [usage, setUsage] = useState<Usage | null>(null)
  const [selected, setSelected] = useState<Preview | null>(null)
  const [leadId, setLeadId] = useState('')
  const [category, setCategory] = useState('')
  const [statusFilter, setStatusFilter] = useState('')
  const [categoryFilter, setCategoryFilter] = useState('')
  const [q, setQ] = useState('')
  const [busy, setBusy] = useState<string | null>(null)

  useEffect(() => { load() }, [statusFilter, categoryFilter])

  const generate = async () => {
    if (!leadId) return
    setBusy('generate')
    try {
      await adminPost('/api/admin/demo/generate', { leadId, regenerate: false, ...(category ? { category } : {}) })
      setLeadId('')
      await load()
    } finally { setBusy(null) }
  }

  const open = async (id: string) => {
    setBusy(`open:${id}`)
    try {
      const res = await adminGet<{ preview: Preview }>(`/api/admin/demo/previews/${id}`)
      if (res.ok) setSelected(res.data.preview)
    } finally { setBusy(null) }
  }

  const approve = async () => {
    if (!selected) return
    setBusy('approve')
    try {
      await adminPost(`/api/admin/demo/previews/${selected.id}/approve`, {})
      await open(selected.id)
      await load()
    } finally { setBusy(null) }
  }

  const reject = async () => {
    if (!selected) return
    setBusy('reject')
    try {
      await adminPost(`/api/admin/demo/previews/${selected.id}/reject`, { note: 'Rejected by admin.' })
      await open(selected.id)
      await load()
    } finally { setBusy(null) }
  }

  const share = async () => {
    if (!selected) return
    setBusy('share')
    try {
      await adminPost(`/api/admin/demo/previews/${selected.id}/share`, {})
      await open(selected.id)
      await load()
    } finally { setBusy(null) }
  }

  const load = async () => {
    setBusy('load')
    try {
      const params = new URLSearchParams()
      if (statusFilter) params.set('status', statusFilter)
      if (categoryFilter) params.set('category', categoryFilter)
      if (q) params.set('q', q)
      const res = await adminGet<{ previews: Preview[]; usage: Usage }>(`/api/admin/demo?${params.toString()}`)
      if (res.ok) { setPreviews(res.data.previews); setUsage(res.data.usage) }
    } finally { setBusy(null) }
  }

  return (
    <div className="space-y-6">
      <h1 className="text-2xl font-semibold">Demo Studio</h1>

      <section className="rounded border p-4 space-y-2">
        <h2 className="font-medium">Usage</h2>
        {usage && (
          <ul className="grid grid-cols-3 gap-2 text-sm">
            <li>Total: {usage.total}</li>
            <li>Draft: {usage.draft}</li>
            <li>Pending: {usage.pending}</li>
            <li>Approved: {usage.approved}</li>
            <li>Rejected: {usage.rejected}</li>
            <li>Shared: {usage.shared}</li>
          </ul>
        )}
      </section>

      <section className="rounded border p-4 space-y-2">
        <h2 className="font-medium">Generate preview</h2>
        {canWrite && (
          <div className="flex gap-2">
            <input className="border px-2 py-1" placeholder="Lead ID" value={leadId} onChange={(e) => setLeadId(e.target.value)} />
            <select className="border px-2 py-1" value={category} onChange={(e) => setCategory(e.target.value)}>
              <option value="">Category from lead</option>
              <option value="burger">Burger</option>
              <option value="pizza">Pizza</option>
              <option value="chicken">Chicken</option>
              <option value="shawarma">Shawarma</option>
              <option value="nyama-choma">Nyama choma</option>
              <option value="fish">Fish / seafood</option>
              <option value="bakery">Bakery</option>
              <option value="cake-studio">Cake studio</option>
              <option value="pastry">Pastry</option>
              <option value="cafe">Cafe</option>
              <option value="restaurant">Restaurant</option>
            </select>
            <button onClick={generate} disabled={!!busy} className="px-3 py-1 border rounded inline-flex items-center gap-2">{busy === 'generate' && <span className="size-3 animate-spin rounded-full border-2 border-gray-400 border-t-transparent" aria-hidden />} Generate</button>
          </div>
        )}
      </section>

      <section className="rounded border p-4 space-y-2">
        <h2 className="font-medium">Filters</h2>
        <div className="flex gap-2 flex-wrap">
          <input className="border px-2 py-1" placeholder="Search business" value={q} onChange={(e) => setQ(e.target.value)} />
          <button onClick={load} disabled={!!busy} className="px-3 py-1 border rounded inline-flex items-center gap-2">{busy === 'load' && <span className="size-3 animate-spin rounded-full border-2 border-gray-400 border-t-transparent" aria-hidden />} Search</button>
          <select className="border px-2 py-1" value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)}>
            <option value="">All statuses</option>
            <option value="draft">Draft</option>
            <option value="pending_review">Pending</option>
            <option value="approved">Approved</option>
            <option value="rejected">Rejected</option>
            <option value="shared">Shared</option>
          </select>
          <select className="border px-2 py-1" value={categoryFilter} onChange={(e) => setCategoryFilter(e.target.value)}>
            <option value="">All categories</option>
            <option value="burger">Burger</option>
            <option value="pizza">Pizza</option>
            <option value="chicken">Chicken</option>
            <option value="shawarma">Shawarma</option>
            <option value="nyama-choma">Nyama choma</option>
            <option value="fish">Fish / seafood</option>
            <option value="bakery">Bakery</option>
            <option value="cake-studio">Cake studio</option>
            <option value="pastry">Pastry</option>
            <option value="cafe">Cafe</option>
            <option value="restaurant">Restaurant</option>
          </select>
        </div>
      </section>

      <section className="grid grid-cols-3 gap-4">
        <div className="border rounded p-2 max-h-96 overflow-auto">
          {previews.map((p) => (
            <button key={p.id} onClick={() => open(p.id)} disabled={!!busy} className={`block w-full text-left px-2 py-1 rounded ${selected?.id === p.id ? 'bg-gray-200' : ''}`}>
              {busy === `open:${p.id}` && <span className="inline-block size-3 mr-1 animate-spin rounded-full border-2 border-gray-400 border-t-transparent" aria-hidden />}
              <div className="font-medium">{p.business_name}</div>
              <div className="text-xs text-gray-500">{p.category} · {p.status} · {p.theme}</div>
            </button>
          ))}
        </div>
        <div className="col-span-2 border rounded p-2">
          {selected ? (
            <div className="space-y-2">
              <div className="font-medium">{selected.business_name}</div>
              <div className="text-xs text-gray-500">Status: {selected.status} · Category: {selected.category} · Theme: {selected.theme}</div>
              <div className="text-xs text-gray-500">URL: {selected.preview_url}</div>
              <div className="flex gap-2 flex-wrap">
                {canWrite && <button onClick={approve} disabled={!!busy} className="px-2 py-1 border rounded text-xs inline-flex items-center gap-1">{busy === 'approve' && <span className="size-3 animate-spin rounded-full border-2 border-gray-400 border-t-transparent" aria-hidden />} Approve</button>}
                {canWrite && <button onClick={reject} disabled={!!busy} className="px-2 py-1 border rounded text-xs inline-flex items-center gap-1">{busy === 'reject' && <span className="size-3 animate-spin rounded-full border-2 border-gray-400 border-t-transparent" aria-hidden />} Reject</button>}
                {canWrite && <button onClick={share} disabled={!!busy} className="px-2 py-1 border rounded text-xs inline-flex items-center gap-1">{busy === 'share' && <span className="size-3 animate-spin rounded-full border-2 border-gray-400 border-t-transparent" aria-hidden />} Mark shared</button>}
                <a href={selected.preview_url} target="_blank" rel="noreferrer" className="px-2 py-1 border rounded text-xs">Open preview</a>
              </div>
              <pre className="text-xs bg-gray-50 p-2 rounded max-h-60 overflow-auto">{selected.content}</pre>
            </div>
          ) : (
            <p className="text-gray-500">Select a preview.</p>
          )}
        </div>
      </section>
    </div>
  )
}
