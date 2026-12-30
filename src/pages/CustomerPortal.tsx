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
  const [domainBusy, setDomainBusy] = useState(false)
  const [loginEmail, setLoginEmail] = useState('')
  const [loginPhone, setLoginPhone] = useState('')
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)
  const [submitBusy, setSubmitBusy] = useState(false)
  const [approveBusy, setApproveBusy] = useState(false)
  const [saveBusy, setSaveBusy] = useState(false)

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
    setSaveBusy(true)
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
    } finally {
      setSaveBusy(false)
    }
  }

  async function submitOnboarding(id: string) {
    if (!token) return
    setSubmitBusy(true)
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
    } finally {
      setSubmitBusy(false)
    }
  }

  async function requestDomain(id: string) {
    if (!token) return
    setDomainMessage('')
    setDomainBusy(true)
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
    } finally {
      setDomainBusy(false)
    }
  }

  async function approveWebsite(id: string) {
    if (!token) return
    setApproveBusy(true)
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
    } finally {
      setApproveBusy(false)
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
          <button className="w-full bg-green-600 text-white p-2 rounded inline-flex items-center justify-center gap-2" onClick={login} disabled={loading} aria-busy={loading || undefined}>
            {loading && <span className="size-4 animate-spin rounded-full border-2 border-white border-t-transparent" aria-hidden />}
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
            <button className="bg-blue-600 text-white px-3 py-2 rounded inline-flex items-center gap-2" onClick={() => requestDomain(selectedWebsite.id)} disabled={domainBusy} aria-busy={domainBusy || undefined}>
              {domainBusy && <span className="size-4 animate-spin rounded-full border-2 border-white border-t-transparent" aria-hidden />}
              Save
            </button>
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
            <OnboardingForm onboarding={onboarding} leadCategory={leadCategory} saving={saveBusy} onSave={(data) => saveOnboarding(selectedWebsite.id, data)} />
            {onboarding.status !== 'submitted' && (
              <button className="mt-4 bg-blue-600 text-white px-4 py-2 rounded inline-flex items-center gap-2" onClick={() => submitOnboarding(selectedWebsite.id)} disabled={submitBusy} aria-busy={submitBusy || undefined}>
                {submitBusy && <span className="size-4 animate-spin rounded-full border-2 border-white border-t-transparent" aria-hidden />}
                Submit for Configuration
              </button>
            )}
            {selectedWebsite.status === 'awaiting_customer_approval' && (
              <button className="mt-4 ml-2 bg-green-600 text-white px-4 py-2 rounded inline-flex items-center gap-2" onClick={() => approveWebsite(selectedWebsite.id)} disabled={approveBusy} aria-busy={approveBusy || undefined}>
                {approveBusy && <span className="size-4 animate-spin rounded-full border-2 border-white border-t-transparent" aria-hidden />}
                Approve Website
              </button>
            )}
          </div>
        )}
        <MerchantPanel websiteId={selectedWebsite.id} token={token} />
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

function MerchantPanel({ websiteId, token }: { websiteId: string; token: string }) {
  const base = `/api/public/customers/websites/${websiteId}`
  const [menu, setMenu] = useState<any[]>([])
  const [orders, setOrders] = useState<any[]>([])
  const [billing, setBilling] = useState<any>(null)
  const [requests, setRequests] = useState<any[]>([])
  const [settings, setSettings] = useState<any>(null)
  const [categories, setCategories] = useState<string[]>([])
  const [staff, setStaff] = useState<any[]>([])
  const [analytics, setAnalytics] = useState<any>(null)
  const [newCategory, setNewCategory] = useState('')
  const [newStaff, setNewStaff] = useState({ name: '', email: '', phone: '', role: 'staff' })
  const [message, setMessage] = useState('')
  const [newItem, setNewItem] = useState({ name: '', price: '', description: '', category: '', variant: '', extra: '' })
  const [maint, setMaint] = useState({ subject: '', message: '' })
  const [analyticsFrom, setAnalyticsFrom] = useState('')
  const [analyticsTo, setAnalyticsTo] = useState('')
  const [busy, setBusy] = useState<string | null>(null)

  const auth = { Authorization: `Bearer ${token}` }
  const call = async (path: string, init: RequestInit = {}) => {
    const res = await fetch(base + path, { ...init, headers: { 'Content-Type': 'application/json', ...auth, ...(init.headers || {}) } })
    const body: any = await res.json().catch(() => null)
    if (!res.ok) throw new Error(body?.error?.message || 'Request failed.')
    return body?.data
  }
  const load = async () => {
    try {
      const analyticsQs = new URLSearchParams()
      if (analyticsFrom) analyticsQs.set('from', analyticsFrom)
      if (analyticsTo) analyticsQs.set('to', analyticsTo)
      const analyticsPath = analyticsQs.toString() ? `/analytics?${analyticsQs}` : '/analytics'
      const [m, o, b, r, s, c, st, a] = await Promise.all([call('/menu'), call('/orders'), call('/subscription'), call('/maintenance'), call('/order-settings'), call('/categories'), call('/staff'), call(analyticsPath)])
      setMenu(m.items || []); setOrders(o.orders || []); setBilling(b); setRequests(r.requests || []); setSettings(s.settings); setCategories(c.categories || []); setStaff(st.staff || []); setAnalytics(a.analytics)
    } catch (e: any) { setMessage(e.message) } finally { setBusy(null) }
  }
  useEffect(() => { load() }, [websiteId, token])

  const addItem = async () => {
    setBusy('addItem')
    try {
      const priceMinor = Math.round(Number(newItem.price || 0) * 100)
      const variants = newItem.variant.trim() ? newItem.variant.split(',').map((v) => ({ name: v.trim().split(':')[0].trim(), priceMinor: Math.round(Number(v.split(':')[1] || 0) * 100) })) : []
      const extras = newItem.extra.trim() ? newItem.extra.split(',').map((v) => ({ name: v.trim().split(':')[0].trim(), priceMinor: Math.round(Number(v.split(':')[1] || 0) * 100) })) : []
      await call('/menu', { method: 'POST', body: JSON.stringify({ name: newItem.name, description: newItem.description, category: newItem.category || null, priceMinor, variants, extras }) })
      setNewItem({ name: '', price: '', description: '', category: '', variant: '', extra: '' }); setMessage('Menu item saved.'); await load()
    } catch (e: any) { setMessage(e.message) } finally { setBusy(null) }
  }
  const updateItem = async (id: string, patch: Record<string, unknown>) => {
    setBusy(`update:${id}`)
    try { await call(`/menu/${id}`, { method: 'PATCH', body: JSON.stringify(patch) }); await load() } catch (e: any) { setMessage(e.message) } finally { setBusy(null) }
  }
  const removeItem = async (id: string) => {
    setBusy(`remove:${id}`)
    try { await call(`/menu/${id}`, { method: 'DELETE' }); await load() } catch (e: any) { setMessage(e.message) } finally { setBusy(null) }
  }
  const uploadImage = async (itemId: string, file: File) => {
    setBusy(`upload:${itemId}`)
    try {
      const form = new FormData()
      form.append('file', file)
      const res = await fetch(`${base}/menu/${itemId}/image`, { method: 'POST', headers: { ...auth }, body: form })
      const body: any = await res.json().catch(() => null)
      if (!res.ok) throw new Error(body?.error?.message || 'Image upload failed.')
      setMessage('Image uploaded.'); await load()
    } catch (e: any) { setMessage(e.message) } finally { setBusy(null) }
  }
  const addCategory = async () => {
    setBusy('addCategory')
    try {
      const name = newCategory.trim()
      if (!name) return
      await call('/categories', { method: 'POST', body: JSON.stringify({ name }) })
      setNewCategory(''); setMessage('Category added.'); await load()
    } catch (e: any) { setMessage(e.message) } finally { setBusy(null) }
  }
  const renameCategory = async (oldName: string) => {
    setBusy(`rename:${oldName}`)
    try {
      const name = window.prompt('New category name', oldName)
      if (!name || name === oldName) return
      await call(`/categories/${encodeURIComponent(oldName)}`, { method: 'PATCH', body: JSON.stringify({ name }) })
      setMessage('Category renamed.'); await load()
    } catch (e: any) { setMessage(e.message) } finally { setBusy(null) }
  }
  const deleteCategory = async (name: string) => {
    setBusy(`deleteCat:${name}`)
    try { await call(`/categories/${encodeURIComponent(name)}`, { method: 'DELETE' }); setMessage('Category removed.'); await load() } catch (e: any) { setMessage(e.message) } finally { setBusy(null) }
  }
  const addStaff = async () => {
    setBusy('addStaff')
    try {
      await call('/staff', { method: 'POST', body: JSON.stringify(newStaff) })
      setNewStaff({ name: '', email: '', phone: '', role: 'staff' }); setMessage('Staff member added.'); await load()
    } catch (e: any) { setMessage(e.message) }
  }
  const removeStaff = async (id: string) => {
    setBusy(`removeStaff:${id}`)
    try { await call(`/staff/${id}`, { method: 'DELETE' }); setMessage('Staff member removed.'); await load() } catch (e: any) { setMessage(e.message) } finally { setBusy(null) }
  }
  const saveSettings = async () => {
    setBusy('saveSettings')
    try {
      await call('/order-settings', { method: 'PUT', body: JSON.stringify({
        deliveryEnabled: Boolean(settings.deliveryEnabled), collectionEnabled: Boolean(settings.collectionEnabled),
        deliveryFeeMinor: Math.round(Number(settings.deliveryFeeMinor || 0)), minOrderMinor: Math.round(Number(settings.minOrderMinor || 0)),
      }) })
      setMessage('Order settings saved.'); await load()
    } catch (e: any) { setMessage(e.message) } finally { setBusy(null) }
  }
  const setOrderStatus = async (orderId: string, status: string) => {
    setBusy(`status:${orderId}`)
    try { await call(`/orders/${orderId}/status`, { method: 'POST', body: JSON.stringify({ status }) }); await load() } catch (e: any) { setMessage(e.message) } finally { setBusy(null) }
  }
  const payInvoice = async (invoiceId: string) => {
    setBusy(`payInv:${invoiceId}`)
    try { const r = await call(`/subscription/invoices/${invoiceId}/pay`, { method: 'POST', body: '{}' }); setMessage('Payment request sent: ' + r.checkoutRequestId); await load() } catch (e: any) { setMessage(e.message) } finally { setBusy(null) }
  }
  const sendMaint = async () => {
    setBusy('sendMaint')
    try { await call('/maintenance', { method: 'POST', body: JSON.stringify(maint) }); setMaint({ subject: '', message: '' }); setMessage('Maintenance request sent.'); await load() } catch (e: any) { setMessage(e.message) } finally { setBusy(null) }
  }
  const approveMaint = async (id: string) => {
    setBusy(`approveMaint:${id}`)
    try { await fetch(`/api/public/customers/maintenance/${id}/approve`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...auth }, body: '{}' }); await load() } catch (e: any) { setMessage(e.message) } finally { setBusy(null) }
  }
  const payMaint = async (id: string) => {
    setBusy(`payMaint:${id}`)
    try {
      const res = await fetch(`/api/public/customers/maintenance/${id}/pay`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...auth }, body: '{}' })
      const body: any = await res.json().catch(() => null)
      if (!res.ok) throw new Error(body?.error?.message || 'Payment failed.')
      await load()
    } catch (e: any) { setMessage(e.message) } finally { setBusy(null) }
  }

  const nextStatus: Record<string, string[]> = {
    pending_payment: ['cancelled'], paid_awaiting_confirmation: ['accepted', 'rejected', 'cancelled'], accepted: ['preparing', 'rejected', 'cancelled'],
    preparing: ['ready_for_collection', 'ready_for_dispatch', 'cancelled'], ready_for_collection: ['completed', 'cancelled'],
    ready_for_dispatch: ['out_for_delivery', 'cancelled'], out_for_delivery: ['completed'], completed: [], rejected: [], cancelled: [], payment_failed: ['cancelled'],
  }

  return (
    <div className="grid gap-6">
      {message && <p className="text-sm text-blue-700">{message}</p>}
      <div className="bg-white p-6 rounded-lg shadow">
        <h2 className="text-xl font-semibold mb-3">Menu</h2>
        <div className="grid gap-2 mb-4">
          {menu.map((item) => (
            <div key={item.id} className="flex flex-wrap items-center gap-2 border-b pb-2">
              <span className="font-medium">{item.name}</span>
              {item.category && <span className="text-xs bg-gray-100 px-2 py-1 rounded">{item.category}</span>}
              {item.imageUrl && <img src={item.imageUrl} alt={item.name} className="w-10 h-10 object-cover rounded" />}
              <span className="text-sm text-gray-600">KSh {(item.priceMinor / 100).toLocaleString()}</span>
              <span className="text-xs text-gray-500">{item.variants.length} variant(s), {item.extras.length} extra(s)</span>
              <button className="text-xs border px-2 py-1 rounded inline-flex items-center gap-1" disabled={!!busy} onClick={() => updateItem(item.id, { available: !item.available })}>{busy === `update:${item.id}` && <span className="size-3 animate-spin rounded-full border-2 border-gray-400 border-t-transparent" aria-hidden />} {item.available ? 'Available' : 'Unavailable'}</button>
              <button className="text-xs border px-2 py-1 rounded inline-flex items-center gap-1" disabled={!!busy} onClick={() => { const p = window.prompt('New price in KSh', String(item.priceMinor / 100)); if (p) updateItem(item.id, { priceMinor: Math.round(Number(p) * 100) }) }}>{busy === `update:${item.id}` && <span className="size-3 animate-spin rounded-full border-2 border-gray-400 border-t-transparent" aria-hidden />} Edit price</button>
              <label className="text-xs border px-2 py-1 rounded cursor-pointer inline-flex items-center gap-1">
                {busy === `upload:${item.id}` && <span className="size-3 animate-spin rounded-full border-2 border-gray-400 border-t-transparent" aria-hidden />} Upload image
                <input type="file" accept="image/*" className="hidden" onChange={(e) => { const f = e.target.files?.[0]; if (f) uploadImage(item.id, f); e.currentTarget.value = '' }} />
              </label>
              <button className="text-xs text-red-600 inline-flex items-center gap-1" disabled={!!busy} onClick={() => removeItem(item.id)}>{busy === `remove:${item.id}` && <span className="size-3 animate-spin rounded-full border-2 border-red-400 border-t-transparent" aria-hidden />} Delete</button>
            </div>
          ))}
        </div>
        <div className="grid gap-2 max-w-md">
          <input className="border p-2 rounded" placeholder="Item name" value={newItem.name} onChange={e => setNewItem({ ...newItem, name: e.target.value })} />
          <input className="border p-2 rounded" placeholder="Description" value={newItem.description} onChange={e => setNewItem({ ...newItem, description: e.target.value })} />
          <input className="border p-2 rounded" placeholder="Category" value={newItem.category} onChange={e => setNewItem({ ...newItem, category: e.target.value })} />
          <input className="border p-2 rounded" placeholder="Price in KSh" value={newItem.price} onChange={e => setNewItem({ ...newItem, price: e.target.value })} />
          <input className="border p-2 rounded" placeholder="Variants e.g. Large:150, Small:0" value={newItem.variant} onChange={e => setNewItem({ ...newItem, variant: e.target.value })} />
          <input className="border p-2 rounded" placeholder="Extras e.g. Cheese:50, Drink:80" value={newItem.extra} onChange={e => setNewItem({ ...newItem, extra: e.target.value })} />
          <button className="bg-green-600 text-white px-4 py-2 rounded inline-flex items-center gap-2" disabled={!!busy} onClick={addItem}>{busy === 'addItem' && <span className="size-4 animate-spin rounded-full border-2 border-white border-t-transparent" aria-hidden />} Add menu item</button>
        </div>
      </div>

      <div className="bg-white p-6 rounded-lg shadow">
        <h2 className="text-xl font-semibold mb-3">Categories</h2>
        <div className="flex gap-2 mb-3">
          <input className="border p-2 rounded flex-1" placeholder="New category" value={newCategory} onChange={e => setNewCategory(e.target.value)} />
          <button className="bg-green-600 text-white px-3 py-2 rounded inline-flex items-center gap-2" disabled={!!busy} onClick={addCategory}>{busy === 'addCategory' && <span className="size-4 animate-spin rounded-full border-2 border-white border-t-transparent" aria-hidden />} Add</button>
        </div>
        <div className="flex flex-wrap gap-2">
          {categories.map((c) => (
            <span key={c} className="inline-flex items-center gap-1 border px-2 py-1 rounded text-sm">
              {c}
              <button className="text-xs text-blue-600 inline-flex items-center gap-1" disabled={!!busy} onClick={() => renameCategory(c)}>{busy === `rename:${c}` && <span className="size-3 animate-spin rounded-full border-2 border-blue-400 border-t-transparent" aria-hidden />} rename</button>
              <button className="text-xs text-red-600 inline-flex items-center gap-1" disabled={!!busy} onClick={() => deleteCategory(c)}>{busy === `deleteCat:${c}` && <span className="size-3 animate-spin rounded-full border-2 border-red-400 border-t-transparent" aria-hidden />} delete</button>
            </span>
          ))}
          {categories.length === 0 && <p className="text-sm text-gray-500">No categories yet.</p>}
        </div>
      </div>

      <div className="bg-white p-6 rounded-lg shadow">
        <h2 className="text-xl font-semibold mb-3">Staff permissions</h2>
        <div className="grid gap-2 max-w-md mb-4">
          <input className="border p-2 rounded" placeholder="Name" value={newStaff.name} onChange={e => setNewStaff({ ...newStaff, name: e.target.value })} />
          <input className="border p-2 rounded" placeholder="Email" value={newStaff.email} onChange={e => setNewStaff({ ...newStaff, email: e.target.value })} />
          <input className="border p-2 rounded" placeholder="Phone" value={newStaff.phone} onChange={e => setNewStaff({ ...newStaff, phone: e.target.value })} />
          <select className="border p-2 rounded" value={newStaff.role} onChange={e => setNewStaff({ ...newStaff, role: e.target.value })}>
            <option value="manager">Manager</option>
            <option value="staff">Staff</option>
            <option value="kitchen">Kitchen</option>
            <option value="delivery">Delivery</option>
          </select>
          <button className="bg-green-600 text-white px-4 py-2 rounded inline-flex items-center gap-2" disabled={!!busy} onClick={addStaff}>{busy === 'addStaff' && <span className="size-4 animate-spin rounded-full border-2 border-white border-t-transparent" aria-hidden />} Add staff member</button>
        </div>
        {staff.map((s) => (
          <div key={s.id} className="border-b py-2 flex flex-wrap gap-2 items-center text-sm">
            <span className="font-medium">{s.name}</span>
            <span className="text-xs">{s.role}</span>
            <span className="text-xs text-gray-500">{s.email || s.phone || ''}</span>
            <button className="text-xs text-red-600 inline-flex items-center gap-1" disabled={!!busy} onClick={() => removeStaff(s.id)}>{busy === `removeStaff:${s.id}` && <span className="size-3 animate-spin rounded-full border-2 border-red-400 border-t-transparent" aria-hidden />} Remove</button>
          </div>
        ))}
      </div>

      {analytics && (
        <div className="bg-white p-6 rounded-lg shadow">
          <h2 className="text-xl font-semibold mb-3">Basic analytics</h2>
          <div className="flex flex-wrap gap-2 mb-3">
            <input type="date" className="border p-1 rounded" value={analyticsFrom} onChange={e => setAnalyticsFrom(e.target.value)} />
            <input type="date" className="border p-1 rounded" value={analyticsTo} onChange={e => setAnalyticsTo(e.target.value)} />
            <button className="bg-blue-600 text-white px-3 py-1 rounded text-sm inline-flex items-center gap-2" disabled={!!busy} onClick={() => { setBusy('applyAnalytics'); void load() }}>{busy === 'applyAnalytics' && <span className="size-3 animate-spin rounded-full border-2 border-white border-t-transparent" aria-hidden />} Apply</button>
          </div>
          <p className="text-sm">Orders: {analytics.totalOrders} · Paid: {analytics.paidOrders} · Pending: {analytics.pendingOrders}</p>
          <p className="text-sm">Revenue: KSh {(analytics.revenueMinor / 100).toLocaleString()} · Average order: KSh {(analytics.averageOrderMinor / 100).toLocaleString()}</p>
          {analytics.topItems?.length > 0 && (
            <div className="mt-2">
              <p className="text-sm font-medium">Top items</p>
              {analytics.topItems.map((item: any) => (
                <p key={item.name} className="text-xs">{item.name}: {item.quantity} sold · KSh {(item.revenueMinor / 100).toLocaleString()}</p>
              ))}
            </div>
          )}
        </div>
      )}

      {settings && (
        <div className="bg-white p-6 rounded-lg shadow">
          <h2 className="text-xl font-semibold mb-3">Ordering settings</h2>
          <div className="flex flex-wrap gap-4 items-center">
            <label className="text-sm"><input type="checkbox" checked={settings.deliveryEnabled} onChange={e => setSettings({ ...settings, deliveryEnabled: e.target.checked })} /> Delivery</label>
            <label className="text-sm"><input type="checkbox" checked={settings.collectionEnabled} onChange={e => setSettings({ ...settings, collectionEnabled: e.target.checked })} /> Collection</label>
            <label className="text-sm">Delivery fee (minor) <input className="border p-1 rounded w-28" value={settings.deliveryFeeMinor} onChange={e => setSettings({ ...settings, deliveryFeeMinor: Number(e.target.value) })} /></label>
            <label className="text-sm">Minimum order (minor) <input className="border p-1 rounded w-28" value={settings.minOrderMinor} onChange={e => setSettings({ ...settings, minOrderMinor: Number(e.target.value) })} /></label>
            <button className="bg-blue-600 text-white px-3 py-2 rounded inline-flex items-center gap-2" disabled={!!busy} onClick={saveSettings}>{busy === 'saveSettings' && <span className="size-4 animate-spin rounded-full border-2 border-white border-t-transparent" aria-hidden />} Save</button>
          </div>
        </div>
      )}

      <div className="bg-white p-6 rounded-lg shadow">
        <h2 className="text-xl font-semibold mb-3">Orders</h2>
        {orders.length === 0 && <p className="text-gray-500 text-sm">No orders yet.</p>}
        {orders.map((o) => (
          <div key={o.id} className="border-b py-2 flex flex-wrap gap-2 items-center">
            <span className="font-medium">{o.orderNumber}</span>
            <span className="text-sm">{o.customerName} · {o.fulfilment}</span>
            <span className="text-sm">KSh {(o.totalMinor / 100).toLocaleString()}</span>
            <span className="text-xs px-2 py-1 rounded bg-gray-100">{o.status}</span>
            <span className="text-xs px-2 py-1 rounded bg-gray-100">payment: {o.paymentStatus}</span>
            {(nextStatus[o.status] || []).map((next) => (
              <button key={next} className="text-xs border px-2 py-1 rounded inline-flex items-center gap-1" disabled={!!busy} onClick={() => setOrderStatus(o.id, next)}>{busy === `status:${o.id}` && <span className="size-3 animate-spin rounded-full border-2 border-gray-400 border-t-transparent" aria-hidden />} {next}</button>
            ))}
          </div>
        ))}
      </div>

      {billing && (
        <div className="bg-white p-6 rounded-lg shadow">
          <h2 className="text-xl font-semibold mb-3">Billing</h2>
          {billing.lifetimeExempt ? <p className="text-sm">Lifetime package: no monthly subscription. Staff-assisted maintenance is KSh 500 per approved request.</p> : (
            <>
              <p className="text-sm mb-2">Subscription: {billing.subscription?.status || 'none'} · KSh {((billing.subscription?.amountMinor || 0) / 100).toLocaleString()}/month · next {billing.subscription?.nextBillingDate || '—'}</p>
              {(billing.invoices || []).map((inv: any) => (
                <div key={inv.id} className="flex flex-wrap gap-2 items-center border-b py-2">
                  <span className="text-sm">Due {inv.dueDate} · KSh {(inv.amountMinor / 100).toLocaleString()}</span>
                  <span className="text-xs">{inv.status}</span>
                  {inv.status !== 'paid' && <button className="bg-green-600 text-white px-3 py-1 rounded text-sm inline-flex items-center gap-2" disabled={!!busy} onClick={() => payInvoice(inv.id)}>{busy === `payInv:${inv.id}` && <span className="size-3 animate-spin rounded-full border-2 border-white border-t-transparent" aria-hidden />} Pay Now</button>}
                </div>
              ))}
            </>
          )}
        </div>
      )}

      <div className="bg-white p-6 rounded-lg shadow">
        <h2 className="text-xl font-semibold mb-3">Maintenance</h2>
        <div className="grid gap-2 max-w-md mb-4">
          <input className="border p-2 rounded" placeholder="Subject" value={maint.subject} onChange={e => setMaint({ ...maint, subject: e.target.value })} />
          <textarea className="border p-2 rounded" placeholder="What do you need help with?" value={maint.message} onChange={e => setMaint({ ...maint, message: e.target.value })} />
          <button className="bg-green-600 text-white px-4 py-2 rounded inline-flex items-center gap-2" disabled={!!busy} onClick={sendMaint}>{busy === 'sendMaint' && <span className="size-4 animate-spin rounded-full border-2 border-white border-t-transparent" aria-hidden />} Send request</button>
        </div>
        {requests.map((r) => (
          <div key={r.id} className="border-b py-2 flex flex-wrap gap-2 items-center text-sm">
            <span className="font-medium">{r.subject}</span>
            <span className="text-xs">{r.status}</span>
            <span className="text-xs">charge KSh {(r.chargeMinor / 100).toLocaleString()} · approval {r.approvalStatus} · payment {r.paymentStatus}</span>
            {r.approvalStatus === 'pending' && <button className="text-xs border px-2 py-1 rounded inline-flex items-center gap-1" disabled={!!busy} onClick={() => approveMaint(r.id)}>{busy === `approveMaint:${r.id}` && <span className="size-3 animate-spin rounded-full border-2 border-gray-400 border-t-transparent" aria-hidden />} Approve charge</button>}
            {r.approvalStatus === 'approved' && r.paymentStatus === 'pending' && <button className="text-xs bg-green-600 text-white px-2 py-1 rounded inline-flex items-center gap-1" disabled={!!busy} onClick={() => payMaint(r.id)}>{busy === `payMaint:${r.id}` && <span className="size-3 animate-spin rounded-full border-2 border-white border-t-transparent" aria-hidden />} Pay KSh 500</button>}
          </div>
        ))}
      </div>
    </div>
  )
}

function OnboardingForm({ onboarding, leadCategory, saving, onSave }: { onboarding: any; leadCategory: string | null; saving?: boolean; onSave: (data: any) => void }) {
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

      <button className="bg-green-600 text-white px-4 py-2 rounded inline-flex items-center gap-2" onClick={() => onSave(form)} disabled={saving} aria-busy={saving || undefined}>
        {saving && <span className="size-4 animate-spin rounded-full border-2 border-white border-t-transparent" aria-hidden />}
        Save Progress
      </button>
    </div>
  )
}
