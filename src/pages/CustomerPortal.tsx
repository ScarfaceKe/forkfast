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
    } catch (e: any) { setMessage(e.message) }
  }
  useEffect(() => { load() }, [websiteId, token])

  const addItem = async () => {
    try {
      const priceMinor = Math.round(Number(newItem.price || 0) * 100)
      const variants = newItem.variant.trim() ? newItem.variant.split(',').map((v) => ({ name: v.trim().split(':')[0].trim(), priceMinor: Math.round(Number(v.split(':')[1] || 0) * 100) })) : []
      const extras = newItem.extra.trim() ? newItem.extra.split(',').map((v) => ({ name: v.trim().split(':')[0].trim(), priceMinor: Math.round(Number(v.split(':')[1] || 0) * 100) })) : []
      await call('/menu', { method: 'POST', body: JSON.stringify({ name: newItem.name, description: newItem.description, category: newItem.category || null, priceMinor, variants, extras }) })
      setNewItem({ name: '', price: '', description: '', category: '', variant: '', extra: '' }); setMessage('Menu item saved.'); await load()
    } catch (e: any) { setMessage(e.message) }
  }
  const updateItem = async (id: string, patch: Record<string, unknown>) => {
    try { await call(`/menu/${id}`, { method: 'PATCH', body: JSON.stringify(patch) }); await load() } catch (e: any) { setMessage(e.message) }
  }
  const removeItem = async (id: string) => {
    try { await call(`/menu/${id}`, { method: 'DELETE' }); await load() } catch (e: any) { setMessage(e.message) }
  }
  const uploadImage = async (itemId: string, file: File) => {
    try {
      const form = new FormData()
      form.append('file', file)
      const res = await fetch(`${base}/menu/${itemId}/image`, { method: 'POST', headers: { ...auth }, body: form })
      const body: any = await res.json().catch(() => null)
      if (!res.ok) throw new Error(body?.error?.message || 'Image upload failed.')
      setMessage('Image uploaded.'); await load()
    } catch (e: any) { setMessage(e.message) }
  }
  const addCategory = async () => {
    try {
      const name = newCategory.trim()
      if (!name) return
      await call('/categories', { method: 'POST', body: JSON.stringify({ name }) })
      setNewCategory(''); setMessage('Category added.'); await load()
    } catch (e: any) { setMessage(e.message) }
  }
  const renameCategory = async (oldName: string) => {
    try {
      const name = window.prompt('New category name', oldName)
      if (!name || name === oldName) return
      await call(`/categories/${encodeURIComponent(oldName)}`, { method: 'PATCH', body: JSON.stringify({ name }) })
      setMessage('Category renamed.'); await load()
    } catch (e: any) { setMessage(e.message) }
  }
  const deleteCategory = async (name: string) => {
    try { await call(`/categories/${encodeURIComponent(name)}`, { method: 'DELETE' }); setMessage('Category removed.'); await load() } catch (e: any) { setMessage(e.message) }
  }
  const addStaff = async () => {
    try {
      await call('/staff', { method: 'POST', body: JSON.stringify(newStaff) })
      setNewStaff({ name: '', email: '', phone: '', role: 'staff' }); setMessage('Staff member added.'); await load()
    } catch (e: any) { setMessage(e.message) }
  }
  const removeStaff = async (id: string) => {
    try { await call(`/staff/${id}`, { method: 'DELETE' }); setMessage('Staff member removed.'); await load() } catch (e: any) { setMessage(e.message) }
  }
  const saveSettings = async () => {
    try {
      await call('/order-settings', { method: 'PUT', body: JSON.stringify({
        deliveryEnabled: Boolean(settings.deliveryEnabled), collectionEnabled: Boolean(settings.collectionEnabled),
        deliveryFeeMinor: Math.round(Number(settings.deliveryFeeMinor || 0)), minOrderMinor: Math.round(Number(settings.minOrderMinor || 0)),
      }) })
      setMessage('Order settings saved.'); await load()
    } catch (e: any) { setMessage(e.message) }
  }
  const setOrderStatus = async (orderId: string, status: string) => {
    try { await call(`/orders/${orderId}/status`, { method: 'POST', body: JSON.stringify({ status }) }); await load() } catch (e: any) { setMessage(e.message) }
  }
  const payInvoice = async (invoiceId: string) => {
    try { const r = await call(`/subscription/invoices/${invoiceId}/pay`, { method: 'POST', body: '{}' }); setMessage('Payment request sent: ' + r.checkoutRequestId); await load() } catch (e: any) { setMessage(e.message) }
  }
  const sendMaint = async () => {
    try { await call('/maintenance', { method: 'POST', body: JSON.stringify(maint) }); setMaint({ subject: '', message: '' }); setMessage('Maintenance request sent.'); await load() } catch (e: any) { setMessage(e.message) }
  }
  const approveMaint = async (id: string) => {
    try { await fetch(`/api/public/customers/maintenance/${id}/approve`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...auth }, body: '{}' }); await load() } catch (e: any) { setMessage(e.message) }
  }
  const payMaint = async (id: string) => {
    try {
      const res = await fetch(`/api/public/customers/maintenance/${id}/pay`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...auth }, body: '{}' })
      const body: any = await res.json().catch(() => null)
      if (!res.ok) throw new Error(body?.error?.message || 'Payment failed.')
      await load()
    } catch (e: any) { setMessage(e.message) }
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
              <button className="text-xs border px-2 py-1 rounded" onClick={() => updateItem(item.id, { available: !item.available })}>{item.available ? 'Available' : 'Unavailable'}</button>
              <button className="text-xs border px-2 py-1 rounded" onClick={() => { const p = window.prompt('New price in KSh', String(item.priceMinor / 100)); if (p) updateItem(item.id, { priceMinor: Math.round(Number(p) * 100) }) }}>Edit price</button>
              <button className="text-xs border px-2 py-1 rounded" onClick={() => { const p = window.prompt('Product discount percent (0-90)', String(item.discountPercent || 0)); if (p !== null) updateItem(item.id, { discountPercent: Number(p) }) }}>Discount{item.discountPercent ? ' (' + item.discountPercent + '%)' : ''}</button>
              <label className="text-xs border px-2 py-1 rounded cursor-pointer">
                Upload image
                <input type="file" accept="image/*" className="hidden" onChange={(e) => { const f = e.target.files?.[0]; if (f) uploadImage(item.id, f); e.currentTarget.value = '' }} />
              </label>
              <button className="text-xs text-red-600" onClick={() => removeItem(item.id)}>Delete</button>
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
          <button className="bg-green-600 text-white px-4 py-2 rounded" onClick={addItem}>Add menu item</button>
        </div>
      </div>

      <ProductBuilderPanel websiteId={websiteId} token={token} menu={menu} />

      <div className="bg-white p-6 rounded-lg shadow">
        <h2 className="text-xl font-semibold mb-3">Categories</h2>
        <div className="flex gap-2 mb-3">
          <input className="border p-2 rounded flex-1" placeholder="New category" value={newCategory} onChange={e => setNewCategory(e.target.value)} />
          <button className="bg-green-600 text-white px-3 py-2 rounded" onClick={addCategory}>Add</button>
        </div>
        <div className="flex flex-wrap gap-2">
          {categories.map((c) => (
            <span key={c} className="inline-flex items-center gap-1 border px-2 py-1 rounded text-sm">
              {c}
              <button className="text-xs text-blue-600" onClick={() => renameCategory(c)}>rename</button>
              <button className="text-xs text-red-600" onClick={() => deleteCategory(c)}>delete</button>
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
          <button className="bg-green-600 text-white px-4 py-2 rounded" onClick={addStaff}>Add staff member</button>
        </div>
        {staff.map((s) => (
          <div key={s.id} className="border-b py-2 flex flex-wrap gap-2 items-center text-sm">
            <span className="font-medium">{s.name}</span>
            <span className="text-xs">{s.role}</span>
            <span className="text-xs text-gray-500">{s.email || s.phone || ''}</span>
            <button className="text-xs text-red-600" onClick={() => removeStaff(s.id)}>Remove</button>
          </div>
        ))}
      </div>

      {analytics && (
        <div className="bg-white p-6 rounded-lg shadow">
          <h2 className="text-xl font-semibold mb-3">Basic analytics</h2>
          <div className="flex flex-wrap gap-2 mb-3">
            <input type="date" className="border p-1 rounded" value={analyticsFrom} onChange={e => setAnalyticsFrom(e.target.value)} />
            <input type="date" className="border p-1 rounded" value={analyticsTo} onChange={e => setAnalyticsTo(e.target.value)} />
            <button className="bg-blue-600 text-white px-3 py-1 rounded text-sm" onClick={load}>Apply</button>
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
            <button className="bg-blue-600 text-white px-3 py-2 rounded" onClick={saveSettings}>Save</button>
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
              <button key={next} className="text-xs border px-2 py-1 rounded" onClick={() => setOrderStatus(o.id, next)}>{next}</button>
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
                  {inv.status !== 'paid' && <button className="bg-green-600 text-white px-3 py-1 rounded text-sm" onClick={() => payInvoice(inv.id)}>Pay Now</button>}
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
          <button className="bg-green-600 text-white px-4 py-2 rounded" onClick={sendMaint}>Send request</button>
        </div>
        {requests.map((r) => (
          <div key={r.id} className="border-b py-2 flex flex-wrap gap-2 items-center text-sm">
            <span className="font-medium">{r.subject}</span>
            <span className="text-xs">{r.status}</span>
            <span className="text-xs">charge KSh {(r.chargeMinor / 100).toLocaleString()} · approval {r.approvalStatus} · payment {r.paymentStatus}</span>
            {r.approvalStatus === 'pending' && <button className="text-xs border px-2 py-1 rounded" onClick={() => approveMaint(r.id)}>Approve charge</button>}
            {r.approvalStatus === 'approved' && r.paymentStatus === 'pending' && <button className="text-xs bg-green-600 text-white px-2 py-1 rounded" onClick={() => payMaint(r.id)}>Pay KSh 500</button>}
          </div>
        ))}
      </div>
    </div>
  )
}

function ProductBuilderPanel({ websiteId, token, menu }: { websiteId: string; token: string; menu: any[] }) {
  const base = `/api/public/customers/websites/${websiteId}`
  const auth = { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }
  const [groups, setGroups] = useState<any[]>([])
  const [newGroup, setNewGroup] = useState({ name: '', multiple: true, maxSelect: 4, required: false, halfAndHalf: false, pricingMode: 'fixed' })
  const [newOption, setNewOption] = useState<Record<string, { name: string; price: string; layerOrder: string; weightGrams: string }>>({})
  const [configs, setConfigs] = useState<Record<string, { builderType: string; groupIds: string[] }>>({})
  const [message, setMessage] = useState('')
  const call = async (path: string, init: RequestInit = {}) => {
    const res = await fetch(base + path, { ...init, headers: { ...auth, ...(init.headers || {}) } })
    const body: any = await res.json().catch(() => null)
    if (!res.ok) throw new Error(body?.error?.message || 'Request failed.')
    return body?.data
  }
  const load = async () => {
    try {
      const [g, cfgList] = await Promise.all([call('/customization-groups'), Promise.all(menu.map(async (item) => {
        const data = await call(`/menu/${item.id}/builder`)
        return [item.id, { builderType: data.builderType || 'auto', groupIds: data.groupIds || [] }] as const
      }))])
      setGroups(g.groups || [])
      setConfigs(Object.fromEntries(cfgList))
    } catch (e: any) { setMessage(e.message) }
  }
  useEffect(() => { load() }, [websiteId, token, menu.length])
  const addGroup = async () => {
    try {
      await call('/customization-groups', { method: 'POST', body: JSON.stringify({
        name: newGroup.name, multiple: newGroup.multiple, maxSelect: newGroup.maxSelect, required: newGroup.required, halfAndHalf: newGroup.halfAndHalf, pricingMode: newGroup.pricingMode,
      }) })
      setNewGroup({ name: '', multiple: true, maxSelect: 4, required: false, halfAndHalf: false, pricingMode: 'fixed' }); setMessage('Customisation group saved.'); await load()
    } catch (e: any) { setMessage(e.message) }
  }
  const removeGroup = async (id: string) => {
    try { await call(`/customization-groups/${id}`, { method: 'DELETE' }); setMessage('Group removed.'); await load() } catch (e: any) { setMessage(e.message) }
  }
  const addOption = async (groupId: string) => {
    try {
      const draft = newOption[groupId] || { name: '', price: '', layerOrder: '', weightGrams: '' }
      await call(`/customization-groups/${groupId}/options`, { method: 'POST', body: JSON.stringify({
        name: draft.name, priceMinor: Math.round(Number(draft.price || 0) * 100),
        layerOrder: Number(draft.layerOrder || 0), weightGrams: Number(draft.weightGrams || 0),
      }) })
      setNewOption({ ...newOption, [groupId]: { name: '', price: '', layerOrder: '', weightGrams: '' } }); setMessage('Option saved.'); await load()
    } catch (e: any) { setMessage(e.message) }
  }
  const uploadOptionImage = async (optionId: string, file: File) => {
    try {
      const form = new FormData()
      form.append('file', file)
      const res = await fetch(`${base}/customization-options/${optionId}/image`, { method: 'POST', headers: { Authorization: `Bearer ${token}` }, body: form })
      const body: any = await res.json().catch(() => null)
      if (!res.ok) throw new Error(body?.error?.message || 'Image upload failed.')
      setMessage('Option image uploaded.'); await load()
    } catch (e: any) { setMessage(e.message) }
  }
  const updateOption = async (optionId: string, patch: Record<string, unknown>) => {
    try { await call(`/customization-options/${optionId}`, { method: 'PATCH', body: JSON.stringify(patch) }); setMessage('Option updated.'); await load() } catch (e: any) { setMessage(e.message) }
  }
  const removeOption = async (optionId: string) => {
    try { await call(`/customization-options/${optionId}`, { method: 'DELETE' }); setMessage('Option removed.'); await load() } catch (e: any) { setMessage(e.message) }
  }
  const saveProductBuilder = async (itemId: string) => {
    try {
      const cfg = configs[itemId] || { builderType: 'auto', groupIds: [] }
      await call(`/menu/${itemId}/builder`, { method: 'PUT', body: JSON.stringify({ builderType: cfg.builderType, groupIds: cfg.groupIds }) })
      setMessage('Product builder saved.'); await load()
    } catch (e: any) { setMessage(e.message) }
  }
  const toggleGroup = (itemId: string, groupId: string) => {
    const cfg = configs[itemId] || { builderType: 'auto', groupIds: [] }
    const has = cfg.groupIds.includes(groupId)
    setConfigs({ ...configs, [itemId]: { ...cfg, groupIds: has ? cfg.groupIds.filter((g) => g !== groupId) : [...cfg.groupIds, groupId] } })
  }
  return (
    <div className="bg-white p-6 rounded-lg shadow">
      <h2 className="text-xl font-semibold mb-1">Product builder & customisations</h2>
      <p className="text-sm text-gray-600 mb-3">Create option groups, set prices, then choose which groups each product uses.</p>
      {message && <p className="text-sm text-blue-700 mb-2">{message}</p>}
      <div className="grid gap-2 mb-4 max-w-xl">
        <input className="border p-2 rounded" placeholder="Group name (e.g. Sides, Drinks, Sauces)" value={newGroup.name} onChange={e => setNewGroup({ ...newGroup, name: e.target.value })} />
        <div className="flex flex-wrap gap-2 items-center text-sm">
          <label className="flex items-center gap-1"><input type="checkbox" checked={newGroup.multiple} onChange={e => setNewGroup({ ...newGroup, multiple: e.target.checked })} /> Multiple choices</label>
          <label className="flex items-center gap-1"><input type="checkbox" checked={newGroup.required} onChange={e => setNewGroup({ ...newGroup, required: e.target.checked })} /> Required</label>
          <label className="flex items-center gap-1"><input type="checkbox" checked={newGroup.halfAndHalf} onChange={e => setNewGroup({ ...newGroup, halfAndHalf: e.target.checked })} /> Half &amp; half (pizza)</label>
          <label className="flex items-center gap-1">Pricing <select className="border p-1 rounded" value={newGroup.pricingMode} onChange={e => setNewGroup({ ...newGroup, pricingMode: e.target.value })}><option value="fixed">Fixed price</option><option value="weight">Price per kg (weight)</option></select></label>
          <label className="flex items-center gap-1">Max <input className="border p-1 rounded w-16" type="number" min={1} value={newGroup.maxSelect} onChange={e => setNewGroup({ ...newGroup, maxSelect: Number(e.target.value) })} /></label>
          <button className="bg-green-600 text-white px-3 py-2 rounded" onClick={addGroup}>Add group</button>
        </div>
      </div>
      <div className="grid gap-3 mb-6">
        {groups.map((g) => (
          <div key={g.id} className="border rounded p-3">
            <div className="flex items-center gap-2 mb-2">
              <strong>{g.name}</strong>
              <span className="text-xs text-gray-500">{g.multiple ? 'multiple' : 'single'}{g.required ? ' · required' : ''}{g.halfAndHalf ? ' · half & half' : ''}{g.pricingMode === 'weight' ? ' · price per kg' : ''} · max {g.maxSelect}</span>
              <button className="text-xs border px-2 py-0.5 rounded" onClick={async () => { try { await call(`/customization-groups/${g.id}`, { method: 'PATCH', body: JSON.stringify({ halfAndHalf: !g.halfAndHalf }) }); setMessage('Group updated.'); await load() } catch (e: any) { setMessage(e.message) } }}>{g.halfAndHalf ? 'Disable half & half' : 'Enable half & half'}</button>
              <button className="text-xs border px-2 py-0.5 rounded" onClick={async () => { try { await call(`/customization-groups/${g.id}`, { method: 'PATCH', body: JSON.stringify({ pricingMode: g.pricingMode === 'weight' ? 'fixed' : 'weight' }) }); setMessage('Group updated.'); await load() } catch (e: any) { setMessage(e.message) } }}>{g.pricingMode === 'weight' ? 'Use fixed price' : 'Price per kg'}</button>
              <button className="ml-auto text-xs text-red-600" onClick={() => removeGroup(g.id)}>Delete group</button>
            </div>
            <div className="grid gap-1">
              {(g.options || []).map((o: any) => (
                <div key={o.id} className="flex flex-wrap items-center gap-2 text-sm border-b pb-1">
                  {o.imageUrl && <img src={o.imageUrl} alt={o.name} className="w-8 h-8 object-cover rounded" />}
                  <span>{o.name}</span>
                  <span className="text-gray-600">KSh {(o.priceMinor / 100).toLocaleString()}{g.pricingMode === 'weight' ? '/kg' : ''}{o.weightGrams ? ` · ${o.weightGrams} g` : ''}{o.layerOrder ? ` · layer ${o.layerOrder}` : ''}</span>
                  <button className="text-xs border px-2 py-0.5 rounded" onClick={() => { const p = window.prompt(g.pricingMode === 'weight' ? 'Price per kg in KSh' : 'New option price in KSh', String(o.priceMinor / 100)); if (p !== null) updateOption(o.id, { priceMinor: Math.round(Number(p) * 100) }) }}>Edit price</button>
                  <button className="text-xs border px-2 py-0.5 rounded" onClick={() => { const p = window.prompt('Visual layer order (0 first)', String(o.layerOrder || 0)); if (p !== null) updateOption(o.id, { layerOrder: Number(p) }) }}>Layer order</button>
                  <button className="text-xs border px-2 py-0.5 rounded" onClick={() => { const p = window.prompt('Portion weight in grams', String(o.weightGrams || 0)); if (p !== null) updateOption(o.id, { weightGrams: Number(p) }) }}>Weight (g)</button>
                  <label className="text-xs border px-2 py-0.5 rounded cursor-pointer">Upload image<input type="file" accept="image/*" className="hidden" onChange={(e) => { const f = e.target.files?.[0]; if (f) uploadOptionImage(o.id, f); e.currentTarget.value = '' }} /></label>
                  <button className="text-xs border px-2 py-0.5 rounded" onClick={() => updateOption(o.id, { available: !o.available })}>{o.available ? 'Available' : 'Unavailable'}</button>
                  <button className="text-xs text-red-600" onClick={() => removeOption(o.id)}>Remove</button>
                </div>
              ))}
            </div>
            <div className="flex flex-wrap gap-2 mt-2">
              <input className="border p-1 rounded text-sm" placeholder="Option name" value={(newOption[g.id]?.name) || ''} onChange={e => setNewOption({ ...newOption, [g.id]: { ...(newOption[g.id] || { price: '', layerOrder: '', weightGrams: '' }), name: e.target.value } })} />
              <input className="border p-1 rounded text-sm w-28" placeholder={g.pricingMode === 'weight' ? 'Price per kg KSh' : 'Price KSh'} value={(newOption[g.id]?.price) || ''} onChange={e => setNewOption({ ...newOption, [g.id]: { ...(newOption[g.id] || { name: '', layerOrder: '', weightGrams: '' }), price: e.target.value } })} />
              <input className="border p-1 rounded text-sm w-20" placeholder="Layer order" value={(newOption[g.id]?.layerOrder) || ''} onChange={e => setNewOption({ ...newOption, [g.id]: { ...(newOption[g.id] || { name: '', price: '', weightGrams: '' }), layerOrder: e.target.value } })} />
              <input className="border p-1 rounded text-sm w-20" placeholder="Weight g" value={(newOption[g.id]?.weightGrams) || ''} onChange={e => setNewOption({ ...newOption, [g.id]: { ...(newOption[g.id] || { name: '', price: '', layerOrder: '' }), weightGrams: e.target.value } })} />
              <button className="text-xs bg-green-600 text-white px-2 py-1 rounded" onClick={() => addOption(g.id)}>Add option</button>
            </div>
          </div>
        ))}
      </div>
      <h3 className="font-semibold mb-2">Products using the builder</h3>
      <div className="grid gap-2">
        {menu.map((item) => {
          const cfg = configs[item.id] || { builderType: 'auto', groupIds: [] }
          return (
            <div key={item.id} className="border rounded p-2 text-sm">
              <div className="flex flex-wrap items-center gap-2 mb-1">
                <strong>{item.name}</strong>
                <select className="border p-1 rounded" value={cfg.builderType} onChange={e => setConfigs({ ...configs, [item.id]: { ...cfg, builderType: e.target.value } })}>
                  {['auto', 'simple', 'plate', 'burger', 'pizza', 'shawarma', 'chicken', 'fish', 'bbq', 'cake', 'drink', 'dessert', 'hotdog', 'fries', 'sandwich', 'meal', 'generic'].map((t) => <option key={t} value={t}>{t}</option>)}
                </select>
                <button className="text-xs bg-green-600 text-white px-2 py-1 rounded" onClick={() => saveProductBuilder(item.id)}>Save</button>
              </div>
              {cfg.builderType !== 'simple' && groups.length > 0 && (
                <div className="flex flex-wrap gap-3">
                  {groups.map((g) => (
                    <label key={g.id} className="flex items-center gap-1"><input type="checkbox" checked={cfg.groupIds.includes(g.id)} onChange={() => toggleGroup(item.id, g.id)} /> {g.name}</label>
                  ))}
                </div>
              )}
            </div>
          )
        })}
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
