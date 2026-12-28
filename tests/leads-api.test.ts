import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { runMigrations } from '../src/server/db/migrator'
import { createAdminRoutes } from '../src/server/routes/admin'
import { createMemoryBucket, createTestEnv, executionContext, type TestEnv } from './helpers'

let context: TestEnv
const bucket = createMemoryBucket()
const origin = 'https://sales.example'

const admin = {
  id: 'admin-leads',
  authSubject: 'sub-leads',
  email: 'leads@example.com',
  displayName: 'Lead Admin',
  role: 'owner' as const,
  status: 'active' as const,
  lastSeenAt: null,
}

const viewer = { ...admin, id: 'admin-viewer', role: 'viewer' as const }

const env = () => ({ ...context.env, APP_ORIGIN: origin, FILES: bucket as unknown as R2Bucket })

const routesFor = (access: 'owner' | 'viewer' | 'anonymous') =>
  createAdminRoutes({
    resolve: async () => {
      if (access === 'anonymous') return { status: 'anonymous' }
      return { status: 'authorized', admin: access === 'viewer' ? viewer : admin }
    },
  })

const leadBody = (overrides: Record<string, unknown> = {}) => ({
  businessName: 'API Burger Joint',
  category: 'burger_restaurant',
  location: 'Kitengela',
  town: 'Kitengela',
  county: 'Kajiado',
  channels: [{ kind: 'whatsapp', value: '0722123456', verified: true }],
  sources: ['Google Maps'],
  verification: 'public_source',
  status: 'new',
  ...overrides,
})

const call = (access: 'owner' | 'viewer' | 'anonymous', path: string, init: RequestInit = {}) =>
  routesFor(access).fetch(new Request(`${origin}${path}`, init), env(), executionContext)

const json = (body: unknown, options: { method?: string; origin?: string | null } = {}) =>
  ({
    method: options.method ?? 'POST',
    headers: { 'Content-Type': 'application/json', ...(options.origin === null ? {} : { Origin: options.origin ?? origin }) },
    body: JSON.stringify(body),
  }) satisfies RequestInit

beforeAll(async () => {
  context = await createTestEnv({ FILES: bucket as unknown as R2Bucket })
  await runMigrations(context.env.DB!)
})

afterAll(async () => {
  await context.dispose()
})

describe('lead API authorization', () => {
  it('returns 401 for every lead endpoint without a session', async () => {
    for (const path of ['/leads', '/leads/meta', '/leads/stats', '/leads/duplicates']) {
      const response = await call('anonymous', path)
      expect(response.status, path).toBe(401)
    }
  })

  it('serves the sales journey progress endpoint ahead of the lead id route', async () => {
    const response = await call('owner', '/leads/progress?limit=5')
    expect(response.status).toBe(200)
    const body = (await response.json()) as { data: { items: unknown[] } }
    expect(Array.isArray(body.data.items)).toBe(true)
  })

  it('refuses writes from a read-only viewer', async () => {
    const response = await call('viewer', '/leads', json(leadBody()))
    expect(response.status).toBe(403)
    expect(((await response.json()) as { error: { message: string } }).error.message).toMatch(/read-only/i)
  })

  it('rejects a cross-origin create and audits nothing into the lead table', async () => {
    const response = await call('owner', '/leads', json(leadBody({ businessName: 'CSRF Attempt' }), { origin: 'https://evil.example' }))
    expect(response.status).toBe(403)
    const list = await call('owner', '/leads?q=CSRF')
    expect(((await list.json()) as { data: { total: number } }).data.total).toBe(0)
  })
})

describe('lead API lifecycle', () => {
  let leadId = ''

  it('creates a lead, lists it and reads it back', async () => {
    const created = await call('owner', '/leads', json(leadBody()))
    expect(created.status).toBe(201)
    const body = (await created.json()) as { data: { lead: { id: string; qualification: string } } }
    leadId = body.data.lead.id
    expect(body.data.lead.qualification).toBe('qualified')

    const list = await call('owner', '/leads?q=API+Burger')
    expect(list.status).toBe(200)
    const listBody = (await list.json()) as { data: { total: number; leads: { id: string }[] } }
    expect(listBody.data.total).toBe(1)
    expect(listBody.data.leads[0].id).toBe(leadId)

    const detail = await call('owner', `/leads/${leadId}`)
    expect(detail.status).toBe(200)
    expect(((await detail.json()) as { data: { lead: { businessName: string } } }).data.lead.businessName).toBe('API Burger Joint')
  })

  it('rejects an invalid status transition with a clear field error', async () => {
    const response = await call('owner', `/leads/${leadId}/status`, json({ status: 'ready_for_outreach' }))
    expect(response.status).toBe(422)
    const body = (await response.json()) as { error: { code: string; details: { fieldErrors: Record<string, string> } } }
    expect(body.error.code).toBe('status_not_allowed')
    expect(body.error.details.fieldErrors.status).toMatch(/permission/i)
  })

  it('records permission and then allows outreach readiness', async () => {
    const permission = await call('owner', `/leads/${leadId}/permission`, json({
      status: 'whatsapp',
      channels: ['whatsapp'],
      method: 'Physical visit',
      obtainedAt: '2026-12-02',
      evidence: 'Owner agreed at the counter',
    }))
    expect(permission.status).toBe(200)

    const ready = await call('owner', `/leads/${leadId}/status`, json({ status: 'ready_for_outreach', note: 'Approved by owner' }))
    expect(ready.status).toBe(200)
    expect(((await ready.json()) as { data: { lead: { status: string; outreachReady: boolean } } }).data.lead).toMatchObject({
      status: 'ready_for_outreach',
      outreachReady: true,
    })
  })

  it('updates a lead and archives/restores it', async () => {
    const updated = await call('owner', `/leads/${leadId}`, json(leadBody({ description: 'Updated over the API', status: 'qualified' }), { method: 'PUT' }))
    expect(updated.status).toBe(200)
    expect(((await updated.json()) as { data: { lead: { description: string } } }).data.lead.description).toBe('Updated over the API')

    const archived = await call('owner', `/leads/${leadId}/archive`, json({}))
    expect(((await archived.json()) as { data: { lead: { status: string } } }).data.lead.status).toBe('archived')

    const hidden = await call('owner', '/leads?q=API+Burger')
    expect(((await hidden.json()) as { data: { total: number } }).data.total).toBe(0)

    const restored = await call('owner', `/leads/${leadId}/restore`, json({}))
    expect(((await restored.json()) as { data: { lead: { status: string; archivedAt: string | null } } }).data.lead).toMatchObject({
      status: 'qualified',
      archivedAt: null,
    })
  })

  it('archives through the status endpoint and restores the prior status', async () => {
    const moved = await call('owner', `/leads/${leadId}`, json(leadBody({ status: 'research_in_progress' }), { method: 'PUT' }))
    expect(moved.status).toBe(200)

    const archived = await call('owner', `/leads/${leadId}/status`, json({ status: 'archived' }))
    expect(archived.status).toBe(200)
    expect(((await archived.json()) as { data: { lead: { status: string; archivedAt: string | null } } }).data.lead).toMatchObject({
      status: 'archived',
    })

    const restored = await call('owner', `/leads/${leadId}/restore`, json({}))
    expect(((await restored.json()) as { data: { lead: { status: string; archivedAt: string | null } } }).data.lead).toMatchObject({
      status: 'research_in_progress',
      archivedAt: null,
    })
  })

  it('exposes configured categories and live duplicates', async () => {
    const meta = await call('owner', '/leads/meta')
    const metaBody = (await meta.json()) as { data: { categories: { slug: string }[]; specialities: { slug: string }[] } }
    expect(metaBody.data.categories.some((category) => category.slug === 'cake_studio')).toBe(true)
    expect(metaBody.data.specialities.some((speciality) => speciality.slug === 'wedding_cakes_speciality')).toBe(true)

    const duplicates = await call('owner', '/leads/duplicates?phone=0722123456')
    const duplicateBody = (await duplicates.json()) as { data: { candidates: { id: string; reasons: string[] }[] } }
    expect(duplicateBody.data.candidates[0].id).toBe(leadId)
    expect(duplicateBody.data.candidates[0].reasons).toContain('Same WhatsApp number')
  })
})

describe('attachment API', () => {
  it('uploads a photograph, previews it privately and deletes it', async () => {
    const created = await call(
      'owner',
      '/leads',
      json(leadBody({ businessName: 'Attachment API Bakery', category: 'bakery', channels: [{ kind: 'email', value: 'photos@bakery.co.ke' }] })),
    )
    const leadId = ((await created.json()) as { data: { lead: { id: string } } }).data.lead.id

    const form = new FormData()
    form.set('category', 'cake')
    form.set('description', 'Signature wedding cake')
    form.append('files', new File([new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46, 0x49, 0x46, 0, 1])], 'cake.jpg', { type: 'image/jpeg' }))
    form.append('files', new File([new TextEncoder().encode('%PDF-1.4\n')], 'menu.pdf', { type: 'application/pdf' }))

    const upload = await call('owner', `/leads/${leadId}/attachments`, {
      method: 'POST',
      headers: { Origin: origin },
      body: form,
    })
    expect(upload.status).toBe(201)
    const uploaded = (await upload.json()) as { data: { attachments: { id: string; contentType: string; previewable: boolean }[] } }
    expect(uploaded.data.attachments).toHaveLength(2)

    const image = uploaded.data.attachments.find((file) => file.previewable)!
    const preview = await call('owner', `/leads/${leadId}/attachments/${image.id}/content`)
    expect(preview.status).toBe(200)
    expect(preview.headers.get('content-type')).toBe('image/jpeg')
    expect(preview.headers.get('cache-control')).toBe('private, no-store')
    expect(preview.headers.get('x-content-type-options')).toBe('nosniff')

    const crossLead = await call('owner', `/leads/does-not-exist/attachments/${image.id}/content`)
    expect(crossLead.status).toBe(404)

    const removed = await call('owner', `/leads/${leadId}/attachments/${image.id}`, json({}, { method: 'DELETE' }))
    expect(removed.status).toBe(200)
    expect((await call('owner', `/leads/${leadId}/attachments/${image.id}/content`)).status).toBe(404)
  })
})
