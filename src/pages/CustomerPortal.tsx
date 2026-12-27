import { useEffect, useState } from 'react'

const API = '/api/public/customers'

export function CustomerPortal() {
  const [token, setToken] = useState<string | null>(localStorage.getItem('customerToken'))
  const [customer, setCustomer] = useState<any>(null)
  const [websites, setWebsites] = useState<any[]>([])
  const [selectedWebsite, setSelectedWebsite] = useState<any>(null)
  const [onboarding, setOnboarding] = useState<any>(null)
  const [leadCategory, setLeadCategory] = useState<string | null>(null)
  const [domainInput, setDomainInput] = useState('')
  const [domainMessage, setDomainMessage] = useState('')
  const [loginEmail, setLoginEmail] = useState('')
  const [loginPhone, setLoginPhone] = useState('')
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)

  const [otp, setOtp] = useState('')
  const [otpCustomerId, setOtpCustomerId] = useState('')
  const [otpSent, setOtpSent] = useState(false)

  async function requestOtp() {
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
      setOtpCustomerId(data.data.customerId)
      setOtpSent(true)
      if (data.data.otp) setOtp(data.data.otp)
    } catch (e: any) {
      setError(e.message)
    } finally {
      setLoading(false)
    }
  }

  async function verifyOtp() {
    setLoading(true)
    setError('')
    try {
      const res = await fetch(`${API}/verify-otp`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ customerId: otpCustomerId, otp }),
      })
      const data: any = await res.json()
      if (!res.ok) throw new Error(data.error?.message || 'Verification failed')
      localStorage.setItem('customerToken', data.data.token)
      setToken(data.data.token)
      setCustomer(data.data.customer)
      setOtpSent(false)
      setOtp('')
    } catch (e: any) {
      setError(e.message)
    } finally {
      setLoading(false)
    }
  }

  async function login() {
    if (otpSent) {
      await verifyOtp()
    } else {
      await requestOtp()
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
      setLeadCategory(data.data.leadCategory ?? null)
    } catch (e: any) {
      setError(e.message)
    }
  }

  async function saveOnboarding(id: string, data: Record<string, unknown>) {
    if (!token) return
    // Collect category-specific fields into customFields
    const { businessName, businessDescription, phone, whatsapp, email, location, openingHours, deliveryArrangements, collectionArrangements, paymentPreferences, ...rest } = data
    const customFields: Record<string, unknown> = {}
    for (const [key, value] of Object.entries(rest)) {
      if (value) customFields[key] = value
    }
    const payload: Record<string, unknown> = {
      businessName, businessDescription, phone, whatsapp, email, location, openingHours,
      deliveryArrangements, collectionArrangements, paymentPreferences,
    }
    if (Object.keys(customFields).length > 0) payload.customFields = customFields
    try {
      const res = await fetch(`${API}/websites/${id}/onboarding`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify(payload),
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

  async function requestDomain(id: string) {
    if (!token) return
    setDomainMessage('')
    try {
      const res = await fetch(`${API}/websites/${id}/domain`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ customDomain: domainInput }),
      })
      const result: any = await res.json()
      if (!res.ok) throw new Error(result.error?.message || 'Domain request failed')
      setDomainMessage(domainInput ? 'Custom domain requested. It will be used after verification.' : 'Custom domain cleared. Your site stays on the subdomain.')
      setDomainInput('')
      await fetchWebsite(id)
    } catch (e: any) {
      setDomainMessage(e.message)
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
          {otpSent && (
            <input className="w-full border p-2 mb-3 rounded" placeholder="Enter OTP code" value={otp} onChange={e => setOtp(e.target.value)} />
          )}
          <button className="w-full bg-green-600 text-white p-2 rounded" onClick={login} disabled={loading}>
            {loading ? 'Processing...' : (otpSent ? 'Verify OTP' : 'Request OTP')}
          </button>
          {otpSent && (
            <button className="w-full mt-2 text-sm text-blue-600" onClick={() => { setOtpSent(false); setOtp('') }}>Back</button>
          )}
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
        {selectedWebsite.status === 'live' && selectedWebsite.subdomain && <p className="mb-2">Live website: <a href={`/site/${selectedWebsite.subdomain}`} className="text-blue-600" target="_blank" rel="noreferrer">Open your website</a></p>}
        {selectedWebsite.productionUrl && <p className="mb-4">URL: <a href={selectedWebsite.productionUrl} className="text-blue-600" target="_blank" rel="noreferrer">{selectedWebsite.productionUrl}</a></p>}
        <div className="bg-white p-4 rounded-lg shadow mb-6">
          <h2 className="text-lg font-semibold mb-2">Domain</h2>
          <p className="text-sm text-gray-600 mb-2">Your site is always available on <span className="font-mono">https://{selectedWebsite.subdomain}.forkfast.app</span>. A custom domain is optional.</p>
          {selectedWebsite.subdomain && <p className="text-sm mb-2"><a href={`/site/${selectedWebsite.subdomain}`} className="text-blue-600" target="_blank" rel="noreferrer">Open site link</a></p>}
          <p className="text-sm mb-2">Custom domain: {selectedWebsite.customDomain || 'None'} ({selectedWebsite.domainStatus})</p>
          <div className="flex gap-2">
            <input className="flex-1 border p-2 rounded" placeholder="yourbusiness.co.ke (optional)" value={domainInput} onChange={e => setDomainInput(e.target.value)} />
            <button className="bg-blue-600 text-white px-3 py-2 rounded" onClick={() => requestDomain(selectedWebsite.id)}>Save</button>
          </div>
          {domainMessage && <p className="text-sm mt-2 text-gray-600">{domainMessage}</p>}
        </div>
        {error && <p className="text-red-500 mb-4">{error}</p>}

        {onboarding && (
          <div className="bg-white p-6 rounded-lg shadow mb-6">
            <h2 className="text-xl font-semibold mb-4">Onboarding</h2>
            <p className="mb-2">Completion: {onboarding.completionPercent}%</p>
            <div className="w-full bg-gray-200 rounded h-2 mb-4">
              <div className="bg-green-600 h-2 rounded" style={{ width: `${onboarding.completionPercent}%` }} />
            </div>
            <OnboardingForm onboarding={onboarding} leadCategory={leadCategory} onSave={(data) => saveOnboarding(selectedWebsite.id, data)} />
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

function OnboardingForm({ onboarding, leadCategory, onSave }: { onboarding: any; leadCategory: string | null; onSave: (data: any) => void }) {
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

      {leadCategory === 'cake_shop' || leadCategory === 'cake_studio' || leadCategory === 'wedding_cakes' || leadCategory === 'birthday_cakes' ? (
        <div className="border-t pt-3 mt-3">
          <h3 className="font-semibold mb-2">Cake Options</h3>
          <input className="w-full border p-2 rounded mb-2" placeholder="Available sizes (e.g. 1kg, 2kg, 3kg)" value={(form as any).cakeSizes || ''} onChange={e => setForm({ ...form, cakeSizes: e.target.value } as any)} />
          <input className="w-full border p-2 rounded mb-2" placeholder="Available flavours (e.g. Vanilla, Chocolate, Red Velvet)" value={(form as any).cakeFlavours || ''} onChange={e => setForm({ ...form, cakeFlavours: e.target.value } as any)} />
          <input className="w-full border p-2 rounded mb-2" placeholder="Tiers available (e.g. 1-tier, 2-tier, 3-tier)" value={(form as any).cakeTiers || ''} onChange={e => setForm({ ...form, cakeTiers: e.target.value } as any)} />
          <input className="w-full border p-2 rounded mb-2" placeholder="Decoration options" value={(form as any).cakeDecoration || ''} onChange={e => setForm({ ...form, cakeDecoration: e.target.value } as any)} />
          <input className="w-full border p-2 rounded mb-2" placeholder="Lead time (e.g. 3 days advance order)" value={(form as any).cakeLeadTime || ''} onChange={e => setForm({ ...form, cakeLeadTime: e.target.value } as any)} />
        </div>
      ) : null}

      {leadCategory === 'pizza_restaurant' ? (
        <div className="border-t pt-3 mt-3">
          <h3 className="font-semibold mb-2">Pizza Options</h3>
          <input className="w-full border p-2 rounded mb-2" placeholder="Available sizes (e.g. Small, Medium, Large, XL)" value={(form as any).pizzaSizes || ''} onChange={e => setForm({ ...form, pizzaSizes: e.target.value } as any)} />
          <input className="w-full border p-2 rounded mb-2" placeholder="Available toppings" value={(form as any).pizzaToppings || ''} onChange={e => setForm({ ...form, pizzaToppings: e.target.value } as any)} />
          <input className="w-full border p-2 rounded mb-2" placeholder="Crust options (e.g. Thin, Thick, Stuffed)" value={(form as any).pizzaCrusts || ''} onChange={e => setForm({ ...form, pizzaCrusts: e.target.value } as any)} />
        </div>
      ) : null}

      {leadCategory === 'shawarma' ? (
        <div className="border-t pt-3 mt-3">
          <h3 className="font-semibold mb-2">Shawarma Options</h3>
          <input className="w-full border p-2 rounded mb-2" placeholder="Protein options (e.g. Chicken, Beef, Mixed)" value={(form as any).shawarmaProteins || ''} onChange={e => setForm({ ...form, shawarmaProteins: e.target.value } as any)} />
          <input className="w-full border p-2 rounded mb-2" placeholder="Meal combinations (e.g. Shawarma + Chips + Drink)" value={(form as any).shawarmaCombos || ''} onChange={e => setForm({ ...form, shawarmaCombos: e.target.value } as any)} />
          <input className="w-full border p-2 rounded mb-2" placeholder="Sauce options" value={(form as any).shawarmaSauces || ''} onChange={e => setForm({ ...form, shawarmaSauces: e.target.value } as any)} />
        </div>
      ) : null}

      {leadCategory === 'bakery' || leadCategory === 'bread' ? (
        <div className="border-t pt-3 mt-3">
          <h3 className="font-semibold mb-2">Bakery Options</h3>
          <input className="w-full border p-2 rounded mb-2" placeholder="Bread types (e.g. White, Brown, Whole wheat)" value={(form as any).breadTypes || ''} onChange={e => setForm({ ...form, breadTypes: e.target.value } as any)} />
          <input className="w-full border p-2 rounded mb-2" placeholder="Pastry types" value={(form as any).pastryTypes || ''} onChange={e => setForm({ ...form, pastryTypes: e.target.value } as any)} />
          <input className="w-full border p-2 rounded mb-2" placeholder="Bulk order minimums" value={(form as any).bulkMinimums || ''} onChange={e => setForm({ ...form, bulkMinimums: e.target.value } as any)} />
        </div>
      ) : null}

      <button className="bg-green-600 text-white px-4 py-2 rounded" onClick={() => onSave(form)}>
        Save Progress
      </button>
    </div>
  )
}
