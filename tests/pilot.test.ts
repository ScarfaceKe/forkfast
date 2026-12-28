import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { runMigrations } from '../src/server/db/migrator'
import { createAdminRoutes } from '../src/server/routes/admin'
import { createPublicCustomerRoutes } from '../src/server/routes/customers'
import { createCustomer, createCustomerSession, createWebsite } from '../src/server/customers/repository'
import { first } from '../src/server/db/client'
import { createTestEnv, executionContext, type TestEnv } from './helpers'

const origin = 'https://sales.example'

let context: TestEnv
const db = () => context.env.DB!

const admin = {
  id: 'admin-pilot',
  authSubject: 'sub-pilot',
  email: 'pilot@example.com',
  displayName: 'Pilot Admin',
  role: 'owner' as const,
  status: 'active' as const,
  lastSeenAt: null,
}

const viewer = { ...admin, id: 'admin-pilot-viewer', role: 'viewer' as const }

const adminRoutesFor = (access: 'owner' | 'viewer' | 'anonymous') =>
  createAdminRoutes({
    resolve: async () => {
      if (access === 'anonymous') return { status: 'anonymous' }
      return { status: 'authorized', admin: access === 'viewer' ? viewer : admin }
    },
  })

const env = () => ({ ...context.env, APP_ORIGIN: origin })

const adminCall = (access: 'owner' | 'viewer' | 'anonymous', path: string, init: RequestInit = {}) =>
  adminRoutesFor(access).fetch(new Request(`${origin}${path}`, init), env() as any, executionContext)

const publicRoutes = () => createPublicCustomerRoutes()
const publicCall = (path: string, init: RequestInit = {}) =>
  publicRoutes().fetch(new Request(`${origin}${path}`, init), env() as any, executionContext)

const json = (body: unknown, method = 'POST') =>
  ({
    method,
    headers: { 'Content-Type': 'application/json', Origin: origin },
    body: JSON.stringify(body),
  }) satisfies RequestInit

async function seedLead(name: string): Promise<string> {
  const res = await adminCall('owner', '/leads', json({
    businessName: name,
    category: 'burger_restaurant',
    location: 'Nairobi',
    town: 'Nairobi',
    county: 'Nairobi',
    channels: [{ kind: 'whatsapp', value: '07' + Math.floor(Math.random() * 100000000).toString().padStart(8, '0'), verified: true }],
    sources: ['Google Maps'],
    verification: 'public_source',
    status: 'new',
  }))
  const body = (await res.json()) as { data: { lead: { id: string } } }
  return body.data.lead.id
}

beforeAll(async () => {
  context = await createTestEnv()
  await runMigrations(db())
})

afterAll(async () => {
  await context.dispose()
})

describe('pilot authorization', () => {
  it('returns 401 for pilot endpoints without a session', async () => {
    for (const path of ['/pilot/candidates', '/pilot/dashboard', '/pilot/issues', '/pilot/feedback', '/pilot/expansion', '/pilot/costs']) {
      const response = await adminCall('anonymous', path)
      expect(response.status, path).toBe(401)
    }
  })

  it('refuses writes from a read-only viewer', async () => {
    const response = await adminCall('viewer', '/pilot/issues', json({ title: 'viewer issue' }))
    expect(response.status).toBe(403)
  })
})

describe('pilot candidates', () => {
  let leadId = ''

  it('lists an empty candidate set initially', async () => {
    const res = await adminCall('owner', '/pilot/candidates')
    expect(res.status).toBe(200)
    const body = (await res.json()) as { data: { candidates: unknown[] } }
    expect(Array.isArray(body.data.candidates)).toBe(true)
  })

  it('requires leadId', async () => {
    const res = await adminCall('owner', '/pilot/candidates', json({}))
    expect(res.status).toBe(400)
  })

  it('returns 404 for an unknown lead', async () => {
    const res = await adminCall('owner', '/pilot/candidates', json({ leadId: 'no-such-lead' }))
    expect(res.status).toBe(404)
  })

  it('rejects an unknown pilot status', async () => {
    leadId = await seedLead('Candidate Burger')
    const res = await adminCall('owner', '/pilot/candidates', json({ leadId, pilotStatus: 'bogus' }))
    expect(res.status).toBe(400)
  })

  it('designates a candidate and returns its row', async () => {
    const res = await adminCall('owner', '/pilot/candidates', json({ leadId, pilotStatus: 'candidate', notes: 'first' }))
    expect(res.status).toBe(201)
    const body = (await res.json()) as { data: { candidate: { lead_id: string; pilot_status: string; notes: string } } }
    expect(body.data.candidate.lead_id).toBe(leadId)
    expect(body.data.candidate.pilot_status).toBe('candidate')
    expect(body.data.candidate.notes).toBe('first')
  })

  it('upserts an existing candidate', async () => {
    const res = await adminCall('owner', '/pilot/candidates', json({ leadId, pilotStatus: 'active' }))
    expect(res.status).toBe(201)
    const body = (await res.json()) as { data: { candidate: { pilot_status: string } } }
    expect(body.data.candidate.pilot_status).toBe('active')
    const row = await first<{ pilot_status: string }>(db(), 'SELECT pilot_status FROM pilot_candidates WHERE lead_id = ?', leadId)
    expect(row?.pilot_status).toBe('active')
  })

  it('lists the designated candidate with lead fields', async () => {
    const res = await adminCall('owner', '/pilot/candidates')
    expect(res.status).toBe(200)
    const body = (await res.json()) as { data: { candidates: { lead_id: string; business_name: string }[] } }
    const found = body.data.candidates.find((c) => c.lead_id === leadId)
    expect(found).toBeTruthy()
    expect(found?.business_name).toBe('Candidate Burger')
  })

  it('removes a candidate', async () => {
    const res = await adminCall('owner', `/pilot/candidates/${leadId}`, { method: 'DELETE', headers: { Origin: origin } })
    expect(res.status).toBe(200)
    const body = (await res.json()) as { data: { removed: boolean } }
    expect(body.data.removed).toBe(true)
    const row = await first(db(), 'SELECT * FROM pilot_candidates WHERE lead_id = ?', leadId)
    expect(row).toBeNull()
  })
})

describe('pilot dashboard', () => {
  it('returns metrics, byCategory and a note', async () => {
    const res = await adminCall('owner', '/pilot/dashboard')
    expect(res.status).toBe(200)
    const body = (await res.json()) as { data: { metrics: Record<string, unknown>; byCategory: unknown[]; note: string } }
    expect(body.data.metrics).toBeTruthy()
    expect(typeof body.data.metrics.pilotCandidates).toBe('number')
    expect(typeof body.data.metrics.leadsSubmitted).toBe('number')
    expect(typeof body.data.metrics.conversionRates).toBe('object')
    expect(Array.isArray(body.data.byCategory)).toBe(true)
    expect(typeof body.data.note).toBe('string')
  })
})

describe('pilot issues', () => {
  let issueId = ''

  it('lists issues (empty initially)', async () => {
    const res = await adminCall('owner', '/pilot/issues')
    expect(res.status).toBe(200)
    const body = (await res.json()) as { data: { issues: unknown[] } }
    expect(Array.isArray(body.data.issues)).toBe(true)
  })

  it('requires a title', async () => {
    const res = await adminCall('owner', '/pilot/issues', json({}))
    expect(res.status).toBe(400)
  })

  it('creates an issue', async () => {
    const res = await adminCall('owner', '/pilot/issues', json({ title: 'Broken checkout', severity: 'high', category: 'payment' }))
    expect(res.status).toBe(201)
    const body = (await res.json()) as { data: { issue: { id: string; title: string; severity: string; status: string } } }
    expect(body.data.issue.title).toBe('Broken checkout')
    expect(body.data.issue.severity).toBe('high')
    expect(body.data.issue.status).toBe('open')
    issueId = body.data.issue.id
  })

  it('rejects an unknown status on patch', async () => {
    const res = await adminCall('owner', `/pilot/issues/${issueId}`, json({ status: 'nope' }, 'PATCH'))
    expect(res.status).toBe(400)
  })

  it('updates an issue to resolved', async () => {
    const res = await adminCall('owner', `/pilot/issues/${issueId}`, json({ status: 'resolved', resolution: 'Fixed' }, 'PATCH'))
    expect(res.status).toBe(200)
    const body = (await res.json()) as { data: { issue: { status: string; resolution: string } } }
    expect(body.data.issue.status).toBe('resolved')
    expect(body.data.issue.resolution).toBe('Fixed')
  })

  it('filters issues by status', async () => {
    const res = await adminCall('owner', '/pilot/issues?status=resolved')
    expect(res.status).toBe(200)
    const body = (await res.json()) as { data: { issues: { id: string }[] } }
    expect(body.data.issues.some((i) => i.id === issueId)).toBe(true)
  })

  it('returns 404 for a missing issue', async () => {
    const res = await adminCall('owner', '/pilot/issues/does-not-exist', json({ status: 'closed' }, 'PATCH'))
    expect(res.status).toBe(404)
  })
})

describe('pilot feedback (admin)', () => {
  it('lists feedback', async () => {
    const res = await adminCall('owner', '/pilot/feedback')
    expect(res.status).toBe(200)
    const body = (await res.json()) as { data: { feedback: unknown[] } }
    expect(Array.isArray(body.data.feedback)).toBe(true)
  })
})

describe('pilot feedback (merchant submit)', () => {
  it('stores feedback and it appears in admin list', async () => {
    const customer = await createCustomer(db(), { leadId: null, purchaseId: null, previewId: null, name: 'Feedback User', email: 'fb@example.com', phone: null })
    const website = await createWebsite(db(), { customerId: customer.id, leadId: null, purchaseId: null, previewId: null, businessName: 'FB Biz', packageName: 'Monthly', themeKey: 'classic' })
    const token = await createCustomerSession(db(), customer.id)

    const res = await publicCall(`/websites/${website.id}/feedback`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ category: 'usability', rating: 4, comment: 'Great' }),
    })
    // public routes are mounted at /api/public/customers; direct routes are relative
    expect(res.status).toBe(201)
    const body = (await res.json()) as { data: { id: string } }
    expect(typeof body.data.id).toBe('string')

    const row = await first<{ rating: number; comment: string }>(db(), 'SELECT rating, comment FROM pilot_feedback WHERE id = ?', body.data.id)
    expect(row?.rating).toBe(4)
    expect(row?.comment).toBe('Great')
  })
})

describe('pilot expansion', () => {
  it('returns control and current count', async () => {
    const res = await adminCall('owner', '/pilot/expansion')
    expect(res.status).toBe(200)
    const body = (await res.json()) as { data: { control: { max_pilot_businesses: number }; currentPilotCount: number } }
    expect(typeof body.data.control.max_pilot_businesses).toBe('number')
    expect(typeof body.data.currentPilotCount).toBe('number')
  })

  it('validates range', async () => {
    const res = await adminCall('owner', '/pilot/expansion', json({ maxPilotBusinesses: 0 }, 'PUT'))
    expect(res.status).toBe(400)
    const res2 = await adminCall('owner', '/pilot/expansion', json({ maxPilotBusinesses: 101 }, 'PUT'))
    expect(res2.status).toBe(400)
  })

  it('updates max businesses', async () => {
    const res = await adminCall('owner', '/pilot/expansion', json({ maxPilotBusinesses: 7, notes: 'ok' }, 'PUT'))
    expect(res.status).toBe(200)
    const body = (await res.json()) as { data: { control: { max_pilot_businesses: number } } }
    expect(body.data.control.max_pilot_businesses).toBe(7)
  })
})

describe('lead pilot endpoint (/:id/pilot)', () => {
  let leadId = ''

  it('creates a pilot candidate row', async () => {
    leadId = await seedLead('Lead Pilot Burger')
    const res = await adminCall('owner', `/leads/${leadId}/pilot`, json({ pilotStatus: 'candidate', notes: 'via lead' }))
    expect(res.status).toBe(200)
    const body = (await res.json()) as { data: { pilot: { lead_id: string; pilot_status: string; notes: string } } }
    expect(body.data.pilot.lead_id).toBe(leadId)
    expect(body.data.pilot.pilot_status).toBe('candidate')
    expect(body.data.pilot.notes).toBe('via lead')
    const row = await first<{ pilot_status: string; notes: string }>(db(), 'SELECT pilot_status, notes FROM pilot_candidates WHERE lead_id = ?', leadId)
    expect(row?.pilot_status).toBe('candidate')
    expect(row?.notes).toBe('via lead')
  })

  it('upserts an existing candidate', async () => {
    const res = await adminCall('owner', `/leads/${leadId}/pilot`, json({ pilotStatus: 'active' }))
    expect(res.status).toBe(200)
    const body = (await res.json()) as { data: { pilot: { pilot_status: string } } }
    expect(body.data.pilot.pilot_status).toBe('active')
    const row = await first<{ pilot_status: string }>(db(), 'SELECT pilot_status FROM pilot_candidates WHERE lead_id = ?', leadId)
    expect(row?.pilot_status).toBe('active')
  })

  it('rejects an unknown pilot status', async () => {
    const res = await adminCall('owner', `/leads/${leadId}/pilot`, json({ pilotStatus: 'bogus' }))
    expect(res.status).toBe(400)
  })

  it('returns 404 for an unknown lead', async () => {
    const res = await adminCall('owner', '/leads/does-not-exist/pilot', json({ pilotStatus: 'candidate' }))
    expect(res.status).toBe(404)
  })

  it('deletes the candidate when candidate is false', async () => {
    const res = await adminCall('owner', `/leads/${leadId}/pilot`, json({ candidate: false }))
    expect(res.status).toBe(200)
    const body = (await res.json()) as { data: { pilot: unknown } }
    expect(body.data.pilot).toBeNull()
    const row = await first(db(), 'SELECT * FROM pilot_candidates WHERE lead_id = ?', leadId)
    expect(row).toBeNull()
  })

  it('sets withdrawn status without deleting', async () => {
    // recreate
    await adminCall('owner', `/leads/${leadId}/pilot`, json({ pilotStatus: 'candidate' }))
    const res = await adminCall('owner', `/leads/${leadId}/pilot`, json({ pilotStatus: 'withdrawn' }))
    expect(res.status).toBe(200)
    const body = (await res.json()) as { data: { pilot: { pilot_status: string } } }
    expect(body.data.pilot.pilot_status).toBe('withdrawn')
    const row = await first<{ pilot_status: string }>(db(), 'SELECT pilot_status FROM pilot_candidates WHERE lead_id = ?', leadId)
    expect(row?.pilot_status).toBe('withdrawn')
  })
})

describe('pilot costs', () => {
  it('returns cost shape', async () => {
    const res = await adminCall('owner', '/pilot/costs')
    expect(res.status).toBe(200)
    const body = (await res.json()) as { data: { ai: { estimatedCostMicros: number; requests: number }; jobsTotal: number; emailSent: number; note: string } }
    expect(typeof body.data.ai.estimatedCostMicros).toBe('number')
    expect(typeof body.data.jobsTotal).toBe('number')
    expect(typeof body.data.emailSent).toBe('number')
    expect(typeof body.data.note).toBe('string')
  })
})
