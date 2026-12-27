import { useEffect, useState } from 'react'

export function Customers() {
  const [customers, setCustomers] = useState<any[]>([])
  const [websites, setWebsites] = useState<any[]>([])
  const [loading, setLoading] = useState(true)
  const [selectedWebsite, setSelectedWebsite] = useState<any>(null)
  const [detail, setDetail] = useState<any>(null)

  useEffect(() => {
    Promise.all([
      fetch('/api/admin/customers', { credentials: 'include' }).then(r => r.json()),
      fetch('/api/admin/customers/websites', { credentials: 'include' }).then(r => r.json()),
    ]).then(([c, w]: any) => {
      setCustomers(c?.data?.customers ?? [])
      setWebsites(w?.data?.websites ?? [])
    }).finally(() => setLoading(false))
  }, [])

  async function loadDetail(id: string) {
    const res = await fetch(`/api/admin/customers/websites/${id}`, { credentials: 'include' })
    const data: any = await res.json()
    setDetail(data.data)
    setSelectedWebsite(id)
  }

  async function runQualityCheck(id: string) {
    await fetch(`/api/admin/customers/websites/${id}/quality-check`, { method: 'POST', credentials: 'include' })
    await loadDetail(id)
  }

  async function approveLaunch(id: string) {
    await fetch(`/api/admin/customers/websites/${id}/approve-launch`, { method: 'POST', credentials: 'include' })
    const res = await fetch('/api/admin/customers/websites', { credentials: 'include' })
    const data: any = await res.json()
    setWebsites(data.data?.websites ?? [])
    setSelectedWebsite(null)
  }

  async function verifyDomain(id: string, verified: boolean) {
    await fetch(`/api/admin/customers/websites/${id}/domain/verify`, {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ verified }),
    })
    await loadDetail(id)
  }

  if (loading) return <div className="p-6">Loading...</div>

  return (
    <div className="p-6">
      <h1 className="text-2xl font-bold mb-6">Customers & Websites</h1>

      <div className="grid grid-cols-1 md:grid-cols-3 gap-4 mb-6">
        <div className="bg-white p-4 rounded shadow">
          <p className="text-gray-500">Customers</p>
          <p className="text-2xl font-bold">{customers.length}</p>
        </div>
        <div className="bg-white p-4 rounded shadow">
          <p className="text-gray-500">Websites</p>
          <p className="text-2xl font-bold">{websites.length}</p>
        </div>
        <div className="bg-white p-4 rounded shadow">
          <p className="text-gray-500">Live</p>
          <p className="text-2xl font-bold">{websites.filter((w: any) => w.status === 'live').length}</p>
        </div>
      </div>

      <h2 className="text-xl font-semibold mb-3">Websites</h2>
      <div className="overflow-x-auto">
        <table className="w-full bg-white rounded shadow text-sm">
          <thead>
            <tr className="border-b">
              <th className="p-2 text-left">Business</th>
              <th className="p-2 text-left">Ref</th>
              <th className="p-2 text-left">Status</th>
              <th className="p-2 text-left">Theme</th>
              <th className="p-2 text-left">Actions</th>
            </tr>
          </thead>
          <tbody>
            {websites.map((w: any) => (
              <tr key={w.id} className="border-b hover:bg-gray-50">
                <td className="p-2">{w.businessName}</td>
                <td className="p-2 font-mono text-xs">{w.projectRef}</td>
                <td className="p-2">{w.status}</td>
                <td className="p-2">{w.themeKey}</td>
                <td className="p-2 space-x-1">
                  <button className="text-blue-600 text-xs" onClick={() => loadDetail(w.id)}>View</button>
                  {w.status === 'awaiting_admin_approval' && (
                    <button className="text-green-600 text-xs" onClick={() => approveLaunch(w.id)}>Launch</button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {selectedWebsite && detail && (
        <div className="mt-6 bg-white p-6 rounded shadow">
          <h2 className="text-xl font-semibold mb-3">Website Detail</h2>
          <p><strong>Business:</strong> {detail.website.businessName}</p>
          <p><strong>Status:</strong> {detail.website.status}</p>
          <p><strong>Production URL:</strong> {detail.website.productionUrl || 'Not set'}</p>
          <p><strong>Custom domain:</strong> {detail.website.customDomain || 'None'}</p>
          <p><strong>Domain status:</strong> {detail.website.domainStatus || 'not_configured'}</p>
          <p><strong>SSL status:</strong> {detail.website.sslStatus || 'not_configured'}</p>
          {detail.onboarding && <p><strong>Onboarding:</strong> {detail.onboarding.completionPercent}% complete</p>}
          {detail.qualityCheck && (
            <div className="mt-2">
              <p><strong>Quality Check:</strong> {detail.qualityCheck.passed ? 'Passed' : 'Failed'} (Score: {detail.qualityCheck.score})</p>
              {detail.qualityCheck.issues && JSON.parse(detail.qualityCheck.issues).length > 0 && (
                <ul className="list-disc ml-4 text-sm text-red-600">
                  {JSON.parse(detail.qualityCheck.issues).map((i: string, idx: number) => <li key={idx}>{i}</li>)}
                </ul>
              )}
            </div>
          )}
          <div className="mt-4 space-x-2">
            <button className="bg-blue-600 text-white px-3 py-1 rounded text-sm" onClick={() => runQualityCheck(selectedWebsite)}>Run Quality Check</button>
            {detail.website.customDomain && detail.website.domainStatus === 'pending' && (
              <>
                <button className="bg-green-600 text-white px-3 py-1 rounded text-sm" onClick={() => verifyDomain(selectedWebsite, true)}>Verify Domain</button>
                <button className="bg-red-600 text-white px-3 py-1 rounded text-sm" onClick={() => verifyDomain(selectedWebsite, false)}>Mark Domain Failed</button>
              </>
            )}
            <button className="bg-gray-600 text-white px-3 py-1 rounded text-sm" onClick={() => setSelectedWebsite(null)}>Close</button>
          </div>
        </div>
      )}
    </div>
  )
}
