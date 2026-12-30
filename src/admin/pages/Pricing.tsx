import { useEffect, useState } from 'react'
import { adminGet, adminPut } from '../lib/api'

interface Pricing {
  currency: string
  standardPriceMinor: number
  lifetimePriceMinor: number
  setupFeeMinor: number
  maintenanceMonthlyMinor: number
  depositMinor: number
  active: boolean
  paymentMethods: string[]
  version: number
  hostingDisclosure: string
  domainDisclosure: string
  thirdPartyDisclosure: string
}

export function PricingPage({ canWrite }: { canWrite: boolean }) {
  const [form, setForm] = useState<Pricing>({ currency: 'KES', standardPriceMinor: 500000, lifetimePriceMinor: 3000000, setupFeeMinor: 500000, maintenanceMonthlyMinor: 0, depositMinor: 0, active: true, paymentMethods: ['mpesa'], version: 1, hostingDisclosure: '', domainDisclosure: '', thirdPartyDisclosure: '' })
  const [msg, setMsg] = useState('')
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    adminGet<{ pricing: any }>('/api/admin/purchase/pricing').then((r) => {
      if (!r.ok) return
      const p = r.data.pricing
      const mapped: Pricing = {
        currency: p.currency,
        standardPriceMinor: p.standardPriceMinor,
        lifetimePriceMinor: p.lifetimePriceMinor ?? 3000000,
        setupFeeMinor: p.setupFeeMinor,
        maintenanceMonthlyMinor: p.maintenanceMonthlyMinor,
        depositMinor: p.depositMinor,
        active: !!p.active,
        paymentMethods: JSON.parse(p.paymentMethods || '["mpesa"]'),
        version: p.version ?? 1,
        hostingDisclosure: p.hostingDisclosure || '',
        domainDisclosure: p.domainDisclosure || '',
        thirdPartyDisclosure: p.thirdPartyDisclosure || '',
      }
      setForm(mapped)
    }).catch(() => {})
  }, [])

  async function save() {
    setSaving(true)
    try {
      await adminPut('/api/admin/purchase/pricing', { ...form, paymentMethods: form.paymentMethods })
      setMsg('Saved.')
    } catch (e) {
      setMsg('Save failed.')
    } finally { setSaving(false) }
  }

  const fmt = (minor: number) => `KSh ${(minor / 100).toLocaleString('en-KE', { minimumFractionDigits: 2 })}`

  return (
    <div className="space-y-6">
      <h1 className="text-2xl font-bold">Website pricing</h1>
      <div className="grid gap-4 max-w-lg">
        <label className="flex flex-col gap-1">Currency<input value={form.currency} onChange={(e) => setForm({ ...form, currency: e.target.value })} disabled={!canWrite} /></label>
        <div className="border rounded p-4 space-y-2">
          <h3 className="font-semibold">Package A — Monthly</h3>
          <p className="text-sm text-gray-600">Monthly subscription: {fmt(form.standardPriceMinor)}</p>
          <p className="text-sm text-gray-600">Setup fee: {fmt(form.setupFeeMinor)}</p>
          <p className="text-sm font-medium">Initial payment: {fmt(form.standardPriceMinor + form.setupFeeMinor)}</p>
        </div>
        <div className="border rounded p-4 space-y-2">
          <h3 className="font-semibold">Package B — Lifetime</h3>
          <p className="text-sm text-gray-600">One-time payment: {fmt(form.lifetimePriceMinor)}</p>
          <p className="text-sm text-gray-600">No monthly subscription. Setup included.</p>
        </div>
        <label className="flex flex-col gap-1">Monthly subscription price (minor units)<input type="number" value={form.standardPriceMinor} onChange={(e) => setForm({ ...form, standardPriceMinor: Number(e.target.value) })} disabled={!canWrite} /></label>
        <label className="flex flex-col gap-1">Setup fee (minor units)<input type="number" value={form.setupFeeMinor} onChange={(e) => setForm({ ...form, setupFeeMinor: Number(e.target.value) })} disabled={!canWrite} /></label>
        <label className="flex flex-col gap-1">Lifetime price (minor units)<input type="number" value={form.lifetimePriceMinor} onChange={(e) => setForm({ ...form, lifetimePriceMinor: Number(e.target.value) })} disabled={!canWrite} /></label>
        <label className="flex flex-col gap-1">Maintenance monthly (minor units)<input type="number" value={form.maintenanceMonthlyMinor} onChange={(e) => setForm({ ...form, maintenanceMonthlyMinor: Number(e.target.value) })} disabled={!canWrite} /></label>
        <label className="flex flex-col gap-1">Deposit (minor units)<input type="number" value={form.depositMinor} onChange={(e) => setForm({ ...form, depositMinor: Number(e.target.value) })} disabled={!canWrite} /></label>
        <label className="flex flex-col gap-1">Hosting disclosure<textarea value={form.hostingDisclosure} onChange={(e) => setForm({ ...form, hostingDisclosure: e.target.value })} disabled={!canWrite} /></label>
        <label className="flex flex-col gap-1">Domain disclosure<textarea value={form.domainDisclosure} onChange={(e) => setForm({ ...form, domainDisclosure: e.target.value })} disabled={!canWrite} /></label>
        <label className="flex flex-col gap-1">Third-party disclosure<textarea value={form.thirdPartyDisclosure} onChange={(e) => setForm({ ...form, thirdPartyDisclosure: e.target.value })} disabled={!canWrite} /></label>
        <label className="flex items-center gap-2"><input type="checkbox" checked={form.active} onChange={(e) => setForm({ ...form, active: e.target.checked })} disabled={!canWrite} /> Pricing active</label>
        <button onClick={save} disabled={!canWrite || saving} className="px-4 py-2 bg-black text-white rounded inline-flex items-center gap-2">{saving && <span className="size-4 animate-spin rounded-full border-2 border-white border-t-transparent" aria-hidden />} Save pricing</button>
        {msg && <p>{msg}</p>}
      </div>
    </div>
  )
}
