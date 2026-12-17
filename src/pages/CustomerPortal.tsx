import { useEffect, useState } from 'react'

const API = '/api/public/customers'

export function CustomerPortal() {
  const [token, setToken] = useState<string | null>(localStorage.getItem('customerToken'))
  const [customer, setCustomer] = useState<any>(null)
  const [websites, setWebsites] = useState<any[]>([])
  const [selectedWebsite, setSelectedWebsite] = useState<any>(null)
  const [onboarding, setOnboarding] = useState<any>(null)
  const [loginEmail, setLoginEmail] = useState('')
  const [loginPhone, setLoginPhone] = useState('')
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)

  async function login() {
    setLoading(true)
    setError('')
    try {
      const res = await fetch(`${API}/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: loginEmail, phone: loginPhone }),
      })
      const data: any = await res.json()
      if (!res.ok) throw new Error(data.error?.message || 'Login failed')
      localStorage.setItem('customerToken', data.data.token)
      setToken(data.data.token)
      setCustomer(data.data.customer)
    } catch (e: any) {
      setError(e.message)
    } finally {
      setLoading(false)
    }
  }

  async function fetchMe() {
    if (!token) return
    try {
      const res = await fetch(`${API}/me`, { headers: { Authorization: `Bearer ${token}` } })
      const data: any = await res.json()
      if (!res.ok) throw new Error(data.error?.message || 'Failed')
      setCustomer(data.data.customer)
      setWebsites(data.data.websites)
    } catch {
      localStorage.removeItem('customerToken')
      setToken(null)
    }
  }

  async function fetchWebsite(id: string) {
    if (!token) return
    try {
      const res = await fetch(`${API}/websites/${id}`, { headers: { Authorization: `Bearer ${token}` } })
      const data: any = await res.json()
      if (!res.ok) throw new Error(data.error?.message || 'Failed')
      setSelectedWebsite(data.data.website)
      setOnboarding(data.data.onboarding)
    } catch (e: any) {
      setError(e.message)
    }
  }

  async function saveOnboarding(id: string, data: Record<string, unknown>) {
    if (!token) return
    try {
      const res = await fetch(`${API}/websites/${id}/onboarding`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify(data),
      })
      const result: any = await res.json()
      if (!res.ok) throw new Error(result.error?.message || 'Save failed')
      await fetchWebsite(id)
    } catch (e: any) {
      setError(e.message)
    }
  }

  async function submitOnboarding(id: string) {
    if (!token) return
    try {
      const res = await fetch(`${API}/websites/${id}/onboarding/submit`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
      })
      const result: any = await res.json()
      if (!res.ok) throw new Error(result.error?.message || 'Submit failed')
      await fetchWebsite(id)
    } catch (e: any) {
      setError(e.message)
    }
  }

  async function approveWebsite(id: string) {
    if (!token) return
    try {
      const res = await fetch(`${API}/websites/${id}/approve`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
      })
      const result: any = await res.json()
      if (!res.ok) throw new Error(result.error?.message || 'Approval failed')
      await fetchWebsite(id)
    } catch (e: any) {
      setError(e.message)
    }
  }

  useEffect(() => { fetchMe() }, [token])

  if (!token) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-gray-50">
        <div className="bg-white p-8 rounded-lg shadow-md w-full max-w-md">
          <h1 className="text-2xl font-bold mb-6">Customer Portal</h1>
          {error && <p className="text-red-500 mb-4">{error}</p>}
          <input className="w-full border p-2 mb-3 rounded" placeholder="Email" value={loginEmail} onChange={e => setLoginEmail(e.target.value)} />
          <input className="w-full border p-2 mb-3 rounded" placeholder="Phone (2547...)" value={loginPhone} onChange={e => setLoginPhone(e.target.value)} />
          <button className="w-full bg-green-600 text-white p-2 rounded" onClick={login} disabled={loading}>
            {loading ? 'Logging in...' : 'Login'}
          </button>
        </div>
      </div>
    )
  }

  if (selectedWebsite) {
    return (
      <div className="min-h-screen bg-gray-50 p-6">
        <button className="mb-4 text-blue-600" onClick={() => setSelectedWebsite(null)}>&larr; Back to websites</button>
        <h1 className="text-2xl font-bold mb-2">{selectedWebsite.businessName}</h1>
        <p className="text-gray-600 mb-4">Status: <span className="font-semibold">{selectedWebsite.status}</span></p>
        {selectedWebsite.productionUrl && <p className="mb-4">URL: <a href={selectedWebsite.productionUrl} className="text-blue-600" target="_blank">{selectedWebsite.productionUrl}</a></p>}
        {error && <p className="text-red-500 mb-4">{error}</p>}

        {onboarding && (
          <div className="bg-white p-6 rounded-lg shadow mb-6">
            <h2 className="text-xl font-semibold mb-4">Onboarding</h2>
            <p className="mb-2">Completion: {onboarding.completionPercent}%</p>
            <div className="w-full bg-gray-200 rounded h-2 mb-4">
              <div className="bg-green-600 h-2 rounded" style={{ width: `${onboarding.completionPercent}%` }} />
            </div>
            <OnboardingForm onboarding={onboarding} onSave={(data) => saveOnboarding(selectedWebsite.id, data)} />
            {onboarding.status !== 'submitted' && (
              <button className="mt-4 bg-blue-600 text-white px-4 py-2 rounded" onClick={() => submitOnboarding(selectedWebsite.id)}>
                Submit for Configuration
              </button>
            )}
            {selectedWebsite.status === 'awaiting_customer_approval' && (
              <button className="mt-4 ml-2 bg-green-600 text-white px-4 py-2 rounded" onClick={() => approveWebsite(selectedWebsite.id)}>
                Approve Website
              </button>
            )}
          </div>
        )}
      </div>
    )
  }

  return (
    <div className="min-h-screen bg-gray-50 p-6">
      <div className="flex justify-between items-center mb-6">
        <h1 className="text-2xl font-bold">Welcome, {customer?.name}</h1>
        <button className="text-red-600" onClick={() => { localStorage.removeItem('customerToken'); setToken(null) }}>Logout</button>
      </div>
      {error && <p className="text-red-500 mb-4">{error}</p>}
      <div className="grid gap-4">
        {websites.map((w: any) => (
          <div key={w.id} className="bg-white p-4 rounded-lg shadow cursor-pointer hover:shadow-md" onClick={() => fetchWebsite(w.id)}>
            <h2 className="text-lg font-semibold">{w.businessName}</h2>
            <p className="text-gray-600">Status: {w.status}</p>
            <p className="text-gray-500 text-sm">Ref: {w.projectRef}</p>
          </div>
        ))}
        {websites.length === 0 && <p className="text-gray-500">No websites yet.</p>}
      </div>
    </div>
  )
}

function OnboardingForm({ onboarding, onSave }: { onboarding: any; onSave: (data: any) => void }) {
  const [form, setForm] = useState({
    businessName: onboarding.businessName || '',
    businessDescription: onboarding.businessDescription || '',
    phone: onboarding.phone || '',
    whatsapp: onboarding.whatsapp || '',
    email: onboarding.email || '',
    location: onboarding.location || '',
    openingHours: onboarding.openingHours || '',
    deliveryArrangements: onboarding.deliveryArrangements || '',
    collectionArrangements: onboarding.collectionArrangements || '',
    paymentPreferences: onboarding.paymentPreferences || '',
  })

  return (
    <div className="space-y-3">
      <input className="w-full border p-2 rounded" placeholder="Business Name" value={form.businessName} onChange={e => setForm({ ...form, businessName: e.target.value })} />
      <textarea className="w-full border p-2 rounded" placeholder="Business Description" value={form.businessDescription} onChange={e => setForm({ ...form, businessDescription: e.target.value })} />
      <input className="w-full border p-2 rounded" placeholder="Phone" value={form.phone} onChange={e => setForm({ ...form, phone: e.target.value })} />
      <input className="w-full border p-2 rounded" placeholder="WhatsApp" value={form.whatsapp} onChange={e => setForm({ ...form, whatsapp: e.target.value })} />
      <input className="w-full border p-2 rounded" placeholder="Email" value={form.email} onChange={e => setForm({ ...form, email: e.target.value })} />
      <input className="w-full border p-2 rounded" placeholder="Location" value={form.location} onChange={e => setForm({ ...form, location: e.target.value })} />
      <input className="w-full border p-2 rounded" placeholder="Opening Hours" value={form.openingHours} onChange={e => setForm({ ...form, openingHours: e.target.value })} />
      <input className="w-full border p-2 rounded" placeholder="Delivery Arrangements" value={form.deliveryArrangements} onChange={e => setForm({ ...form, deliveryArrangements: e.target.value })} />
      <input className="w-full border p-2 rounded" placeholder="Collection Arrangements" value={form.collectionArrangements} onChange={e => setForm({ ...form, collectionArrangements: e.target.value })} />
      <input className="w-full border p-2 rounded" placeholder="Payment Preferences" value={form.paymentPreferences} onChange={e => setForm({ ...form, paymentPreferences: e.target.value })} />
      <button className="bg-green-600 text-white px-4 py-2 rounded" onClick={() => onSave(form)}>
        Save Progress
      </button>
    </div>
  )
}
