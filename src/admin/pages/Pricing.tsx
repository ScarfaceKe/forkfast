import { useEffect, useState } from 'react'
import { adminGet, adminPut } from '../lib/api'

interface Pricing {
  currency: string
  standardPriceMinor: number
  setupFeeMinor: number
  maintenanceMonthlyMinor: number
  depositMinor: number
  active: boolean
  paymentMethods: string[]
}

export function PricingPage({ canWrite }: { canWrite: boolean }) {
  const [form, setForm] = useState<Pricing>({ currency: 'KES', standardPriceMinor: 0, setupFeeMinor: 0, maintenanceMonthlyMinor: 0, depositMinor: 0, active: false, paymentMethods: ['mpesa'] })
  const [msg, setMsg] = useState('')

  useEffect(() => {
    adminGet<{ pricing: any }>('/api/admin/purchase/pricing').then((r) => {
      if (!r.ok) return
      const p = r.data.pricing
      const mapped: Pricing = {
        currency: p.currency,
        standardPriceMinor: p.standardPriceMinor,
        setupFeeMinor: p.setupFeeMinor,
        maintenanceMonthlyMinor: p.maintenanceMonthlyMinor,
        depositMinor: p.depositMinor,
        active: !!p.active,
        paymentMethods: JSON.parse(p.paymentMethods || '["mpesa"]'),
      }
      setForm(mapped)
    }).catch(() => {})
  }, [])

  async function save() {
    try {
      await adminPut('/api/admin/purchase/pricing', { ...form, paymentMethods: form.paymentMethods })
      setMsg('Saved.')
    } catch (e) {
      setMsg('Save failed.')
    }
  }

  return (
    <div className="space-y-6">
      <h1 className="text-2xl font-bold">Website pricing</h1>
      <div className="grid gap-4 max-w-lg">
        <label className="flex flex-col gap-1">Currency<input value={form.currency} onChange={(e) => setForm({ ...form, currency: e.target.value })} disabled={!canWrite} /></label>
        <label className="flex flex-col gap-1">Standard price (minor units)<input type="number" value={form.standardPriceMinor} onChange={(e) => setForm({ ...form, standardPriceMinor: Number(e.target.value) })} disabled={!canWrite} /></label>
        <label className="flex flex-col gap-1">Setup fee (minor units)<input type="number" value={form.setupFeeMinor} onChange={(e) => setForm({ ...form, setupFeeMinor: Number(e.target.value) })} disabled={!canWrite} /></label>
        <label className="flex flex-col gap-1">Maintenance monthly (minor units)<input type="number" value={form.maintenanceMonthlyMinor} onChange={(e) => setForm({ ...form, maintenanceMonthlyMinor: Number(e.target.value) })} disabled={!canWrite} /></label>
        <label className="flex flex-col gap-1">Deposit (minor units)<input type="number" value={form.depositMinor} onChange={(e) => setForm({ ...form, depositMinor: Number(e.target.value) })} disabled={!canWrite} /></label>
        <label className="flex items-center gap-2"><input type="checkbox" checked={form.active} onChange={(e) => setForm({ ...form, active: e.target.checked })} disabled={!canWrite} /> Pricing active</label>
        <button onClick={save} disabled={!canWrite} className="px-4 py-2 bg-black text-white rounded">Save pricing</button>
        {msg && <p>{msg}</p>}
      </div>

    </div>
  )
}

