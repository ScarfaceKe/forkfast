import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { normalisePhone, nameKey, type LeadInput } from '../src/shared/leads'
import { ApiError } from '../src/server/http/errors'
import { attachmentResponse, deleteAttachment, storeAttachment } from '../src/server/leads/attachments'
import { parseLeadInput } from '../src/server/leads/input'
import {
  archiveLead,
  changeLeadStatus,
  createLead,
  findDuplicates,
  getLead,
  leadStats,
  LeadDuplicateError,
  LeadValidationError,
  listLeads,
  restoreLead,
  updateLead,
  updatePermission,
} from '../src/server/leads/repository'
import { first } from '../src/server/db/client'
import { runMigrations } from '../src/server/db/migrator'
import { createMemoryBucket, createTestEnv, type TestEnv } from './helpers'

let context: TestEnv
const db = () => context.env.DB!
const bucket = createMemoryBucket()

beforeAll(async () => {
  context = await createTestEnv({ FILES: bucket as unknown as R2Bucket })
  await runMigrations(db())
})

afterAll(async () => {
  await context.dispose()
})

let sequence = 0
const raw = (overrides: Record<string, unknown> = {}) => {
  sequence += 1
  // Each lead gets its own number, so duplicate detection only fires when a
  // test deliberately reuses one.
  const phone = `0712${String(300000 + sequence).slice(-6)}`
  return {
    businessName: 'Mama Oliech Kitchen',
    category: 'restaurant',
    location: 'Ngong Road',
    town: 'Nairobi',
    county: 'Nairobi',
    channels: [{ kind: 'whatsapp', value: phone, verified: true }],
    status: 'new',
    ...overrides,
  }
}

const create = (overrides: Record<string, unknown> = {}) => createLead(db(), 'admin-1', parseLeadInput(raw(overrides)))

const qualifiedInput = (overrides: Partial<LeadInput> = {}) =>
  parseLeadInput({
    businessName: 'Kiki Bakes',
    category: 'cake_studio',
    subcategory: 'custom_cake_studio',
    location: 'Kitengela town centre',
    town: 'Kitengela',
    county: 'Kajiado',
    channels: [{ kind: 'email', value: 'orders@kikibakes.co.ke' }],
    status: 'qualified',
    ...overrides,
  })

describe('Kenyan phone normalisation', () => {
  it('accepts every supported format and returns E.164', () => {
    for (const value of ['0712345678', '0112345678', '+254712345678', '+254112345678', '254712345678', '0712 345 678']) {
      const normalized = normalisePhone(value)
      expect(normalized, value).toMatch(/^\+254[17]\d{8}$/)
    }
    expect(normalisePhone('0712345678')).toBe('+254712345678')
    expect(normalisePhone('0112345678')).toBe('+254112345678')
  })

  it('rejects numbers that are not valid Kenyan mobiles', () => {
    for (const value of ['', '12345', '071234567', '0812345678', '+447700900123', 'phone']) {
      expect(normalisePhone(value), value).toBeNull()
    }
  })
})

describe('lead creation', () => {
  it('registers a burger restaurant with a normalised WhatsApp number', async () => {
    const lead = await create({ businessName: 'Burger Hub Kitengela', category: 'burger_restaurant', subcategory: 'smash_burgers' })
    expect(lead.status).toBe('new')
    expect(lead.qualification).toBe('qualified')
    expect(lead.channels[0]).toMatchObject({ kind: 'whatsapp', verified: true })
    expect(lead.channels[0].normalized).toMatch(/^\+254[17]\d{8}$/)
    expect(lead.channelKinds).toContain('whatsapp')
  })

  it('saves an incomplete draft with no contact information', async () => {
    const lead = await create({ businessName: '', location: '', channels: [], status: 'draft' })
    expect(lead.status).toBe('draft')
    expect(lead.qualification).toBe('incomplete')
    expect(lead.channels).toHaveLength(0)
  })

  it('registers a pizza business, a shawarma business and a bakery in the same system', async () => {
    const pizza = await create({ businessName: 'Pizza Point Nairobi', category: 'pizza_restaurant', channels: [{ kind: 'email', value: 'hello@pizzapoint.co.ke' }] })
    const shawarma = await create({ businessName: 'Shawarma Spot', category: 'shawarma', location: 'Moi Avenue', channels: [{ kind: 'phone', value: '0755000111' }] })
    const bakery = await create({ businessName: 'Daily Bread Bakery', category: 'bakery', subcategory: 'artisan_bakery', location: 'Kitengela', county: 'Kajiado' })
    expect(pizza.category).toBe('pizza_restaurant')
    expect(shawarma.category).toBe('shawarma')
    expect(bakery.category).toBe('bakery')
    // A phone without a confirmed WhatsApp number and without email is not yet contactable.
    expect(shawarma.qualification).toBe('incomplete')
  })

  it('records a cake studio with several specialities and both product models', async () => {
    const lead = await create({
      businessName: 'Sweet Layers Cake Studio',
      category: 'cake_studio',
      subcategory: 'custom_cake_studio',
      businessModel: 'both',
      offerings: ['cakes', 'custom_cakes', 'wedding_cakes_speciality', 'cupcakes_speciality', 'doughnuts_speciality'],
      location: 'Kitengela',
      county: 'Kajiado',
    })
    expect(lead.businessModel).toBe('both')
    expect(lead.offerings).toEqual(['cakes', 'custom_cakes', 'wedding_cakes_speciality', 'cupcakes_speciality', 'doughnuts_speciality'])
  })

  it('supports a business with multiple food specialities', async () => {
    const lead = await create({ businessName: 'Pizza and Burger Corner', category: 'fast_food', offerings: ['pizza', 'burgers', 'fried_chicken_speciality'] })
    expect(lead.offerings).toHaveLength(3)
  })

  it('accepts an email-only lead and a confirmed-WhatsApp-only lead', async () => {
    const emailOnly = await create({ businessName: 'Email Only Cafe', category: 'cafe', channels: [{ kind: 'email', value: 'Cafe@Example.COM' }] })
    expect(emailOnly.qualification).toBe('qualified')
    expect(emailOnly.channels[0].normalized).toBe('cafe@example.com')

    const whatsappOnly = await create({
      businessName: 'WhatsApp Only Grill',
      category: 'nyama_choma',
      channels: [{ kind: 'whatsapp', value: '+254701112233', verified: true }],
    })
    expect(whatsappOnly.qualification).toBe('qualified')
  })

  it('does not treat an unconfirmed WhatsApp number as a channel for qualification', async () => {
    const lead = await create({
      businessName: 'Unconfirmed WhatsApp',
      category: 'takeaway',
      channels: [{ kind: 'whatsapp', value: '0700111222', verified: false }],
    })
    expect(lead.qualification).toBe('incomplete')
  })

  it('rejects an invalid phone number instead of storing it', async () => {
    const parsed = parseLeadInput(raw({ channels: [{ kind: 'whatsapp', value: '0812' }] }))
    await expect(createLead(db(), 'admin-1', parsed)).rejects.toBeInstanceOf(LeadValidationError)
  })

  it('rejects an active lead that claims qualification without a channel', async () => {
    await expect(create({ businessName: 'No Channel Restaurant', category: 'restaurant', channels: [], status: 'qualified' })).rejects.toBeInstanceOf(
      LeadValidationError,
    )
  })

  it('rejects a speciality that is not configured', async () => {
    await expect(create({ businessName: 'Bad Speciality', offerings: ['sushi'] })).rejects.toBeInstanceOf(LeadValidationError)
  })
})

describe('editing and lifecycle', () => {
  it('edits a lead and keeps its channel set consistent', async () => {
    const lead = await create({ businessName: 'Editable Eatery', category: 'restaurant' })
    const updated = await updateLead(
      db(),
      lead.id,
      'admin-1',
      parseLeadInput(
        raw({
          businessName: 'Editable Eatery',
          category: 'burger_restaurant',
          description: 'Now selling burgers too',
          channels: [
            { kind: 'whatsapp', value: '0712000001', verified: true },
            { kind: 'email', value: 'hello@editable.co.ke' },
          ],
          status: 'research_in_progress',
          duplicateAcknowledged: true,
        }),
      ),
    )
    expect(updated?.category).toBe('burger_restaurant')
    expect(updated?.description).toBe('Now selling burgers too')
    expect(updated?.channels.map((channel) => channel.kind).sort()).toEqual(['email', 'whatsapp'])
    expect(updated?.status).toBe('research_in_progress')
    expect((await getLead(db(), lead.id))?.channels).toHaveLength(2)
  })

  it('archives and restores a lead without losing its previous status', async () => {
    const lead = await create({ businessName: 'Archive Me', category: 'restaurant' })
    const archived = await archiveLead(db(), lead.id)
    expect(archived?.status).toBe('archived')
    expect(archived?.archivedAt).toBeTruthy()

    const restored = await restoreLead(db(), lead.id)
    expect(restored?.status).toBe('new')
    expect(restored?.archivedAt).toBeNull()
  })
})

describe('duplicate detection', () => {
  it('flags a business that shares a WhatsApp number', async () => {
    await create({ businessName: 'Duplicate Target', category: 'restaurant', channels: [{ kind: 'whatsapp', value: '0722999888', verified: true }] })
    const parsed = parseLeadInput(
      raw({
        businessName: 'Totally Different Name',
        channels: [{ kind: 'whatsapp', value: '+254722999888', verified: true }],
      }),
    )
    await expect(createLead(db(), 'admin-1', parsed)).rejects.toBeInstanceOf(LeadDuplicateError)

    const candidates = await findDuplicates(db(), parsed)
    expect(candidates[0].reasons).toContain('Same WhatsApp number')
  })

  it('flags the same normalised name and allows a different branch once acknowledged', async () => {
    const parsed = parseLeadInput(raw({ businessName: 'Chicken Inn Kenya', branch: 'Kitengela', town: 'Kitengela' }))
    await createLead(db(), 'admin-1', parsed)

    const branch = parseLeadInput(
      raw({ businessName: 'Chicken Inn Kenya Ltd', branch: 'Gateway Mall', town: 'Nairobi', shoppingMall: 'Gateway Mall', duplicateAcknowledged: true }),
    )
    const created = await createLead(db(), 'admin-1', branch)
    expect(created.branch).toBe('Gateway Mall')
    expect(nameKey('Chicken Inn Kenya Ltd')).toBe(nameKey('Chicken Inn Kenya'))
  })
})

describe('communication permission and outreach readiness', () => {
  it('blocks outreach until permission is documented, then allows it, then blocks a do-not-contact', async () => {
    const lead = await createLead(db(), 'admin-1', qualifiedInput({ businessName: 'Permission Bakery' }))

    const blocked = await changeLeadStatus(db(), lead.id, 'ready_for_outreach')
    expect(blocked.problem).toMatch(/permission/i)
    expect(blocked.lead).toBeNull()

    const permitted = await updatePermission(db(), lead.id, 'admin-1', {
      status: 'email',
      channels: ['email'],
      obtainedAt: '2026-12-01T09:00:00.000Z',
      method: 'Written permission',
      evidence: 'Signed email from the owner',
      withdrawn: false,
    })
    expect(permitted?.permission.status).toBe('email')
    expect(permitted?.outreachReady).toBe(true)

    const ready = await changeLeadStatus(db(), lead.id, 'ready_for_outreach')
    expect(ready.problem).toBeNull()
    expect(ready.lead?.status).toBe('ready_for_outreach')

    // Withdrawing permission cannot leave a lead in an outreach status.
    await expect(
      updatePermission(db(), lead.id, 'admin-1', {
        status: 'do_not_contact',
        channels: [],
        obtainedAt: null,
        method: null,
        evidence: null,
        withdrawn: true,
      }),
    ).rejects.toBeInstanceOf(LeadValidationError)

    await changeLeadStatus(db(), lead.id, 'qualified')
    const withdrawn = await updatePermission(db(), lead.id, 'admin-1', {
      status: 'do_not_contact',
      channels: [],
      obtainedAt: null,
      method: null,
      evidence: null,
      withdrawn: true,
    })
    expect(withdrawn?.permission.status).toBe('do_not_contact')
    expect(withdrawn?.outreachReady).toBe(false)
  })

  it('keeps qualification separate from permission', async () => {
    const lead = await createLead(
      db(),
      'admin-1',
      qualifiedInput({ businessName: 'Qualified No Permission', channels: [{ kind: 'email', value: 'no-permission@kikibakes.co.ke' }] }),
    )
    expect(lead.qualification).toBe('qualified')
    expect(lead.permission.status).toBe('not_obtained')
    expect(lead.outreachReady).toBe(false)
  })
})

describe('attachments', () => {
  it('stores multiple photographs and a PDF menu and serves them privately', async () => {
    const lead = await create({ businessName: 'Photo Bakery', category: 'bakery' })
    const jpeg = new File([new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46, 0x49, 0x46, 0, 1])], 'cake-one.jpg', { type: 'image/jpeg' })
    const png = new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0])], 'cake-two.png', { type: 'image/png' })
    const pdf = new File([new TextEncoder().encode('%PDF-1.4\n1 0 obj\n')], 'menu.pdf', { type: 'application/pdf' })

    const stored = [
      await storeAttachment(context.env, lead.id, 'admin-1', jpeg, 'cake', 'Best seller'),
      await storeAttachment(context.env, lead.id, 'admin-1', png, 'cake', null),
      await storeAttachment(context.env, lead.id, 'admin-1', pdf, 'menu', 'Dine-in menu'),
    ]
    expect(stored.map((file) => file.contentType)).toEqual(['image/jpeg', 'image/png', 'application/pdf'])
    expect(stored[0].previewable).toBe(true)
    expect(stored[2].previewable).toBe(false)
    expect(bucket.keys().filter((key) => key.startsWith(`leads/${lead.id}/`))).toHaveLength(3)

    const detail = await getLead(db(), lead.id)
    expect(detail?.attachments).toHaveLength(3)

    const preview = await attachmentResponse(context.env, stored[0].id)
    expect(preview.headers.get('content-type')).toBe('image/jpeg')
    expect(preview.headers.get('cache-control')).toBe('private, no-store')
    expect(preview.headers.get('content-disposition')).toContain('inline')

    const download = await attachmentResponse(context.env, stored[2].id)
    expect(download.headers.get('content-disposition')).toContain('attachment')
  })

  it('rejects a renamed non-image by content, not extension', async () => {
    const lead = await create({ businessName: 'Sniff Test Cafe', category: 'cafe' })
    const fake = new File([new TextEncoder().encode('#!/bin/sh\necho pwned')], 'photo.jpg', { type: 'image/jpeg' })
    await expect(storeAttachment(context.env, lead.id, 'admin-1', fake, 'food', null)).rejects.toMatchObject({ code: 'unsupported_file' })
  })

  it('reports missing private storage instead of writing to a public path', async () => {
    const lead = await create({ businessName: 'No Storage Cafe', category: 'cafe' })
    const file = new File([new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46, 0x49, 0x46, 0, 1])], 'a.jpg')
    const withoutStorage = { ...context.env, FILES: undefined }
    await expect(storeAttachment(withoutStorage, lead.id, 'admin-1', file, 'food', null)).rejects.toBeInstanceOf(ApiError)
  })

  it('deletes an attachment from both the bucket and the database', async () => {
    const lead = await create({ businessName: 'Delete Photo Cafe', category: 'cafe' })
    const file = new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0])], 'logo.png')
    const stored = await storeAttachment(context.env, lead.id, 'admin-1', file, 'logo', null)
    await deleteAttachment(context.env, stored.id)
    expect((await getLead(db(), lead.id))?.attachments).toHaveLength(0)
    expect(bucket.keys()).not.toContain(`leads/${lead.id}/${stored.id}.png`)
  })
})

describe('search, filters, pagination and statistics', () => {
  it('searches by name, phone, email and website', async () => {
    await create({
      businessName: 'Searchable Shawarma',
      category: 'shawarma',
      channels: [
        { kind: 'whatsapp', value: '0733444555', verified: true },
        { kind: 'email', value: 'search@shawarma.co.ke' },
      ],
      websiteUrl: 'searchshawarma.co.ke',
      websiteStatus: 'has',
    })

    expect((await listLeads(db(), { q: 'Searchable Sha' })).total).toBeGreaterThan(0)
    expect((await listLeads(db(), { q: '0733444555' })).total).toBeGreaterThan(0)
    expect((await listLeads(db(), { q: 'search@shawarma' })).total).toBeGreaterThan(0)
    expect((await listLeads(db(), { q: 'searchshawarma' })).total).toBeGreaterThan(0)
  })

  it('filters by category, website status and readiness and paginates on the server', async () => {
    const bakeries = await listLeads(db(), { category: 'bakery' })
    expect(bakeries.total).toBeGreaterThan(0)
    expect(bakeries.leads.every((lead) => lead.category === 'bakery')).toBe(true)

    const noWebsite = await listLeads(db(), { websiteStatus: 'none' })
    expect(noWebsite.leads.every((lead) => lead.websiteStatus === 'none')).toBe(true)

    const page = await listLeads(db(), { page: 1, pageSize: 2, sort: 'name' })
    expect(page.leads.length).toBeLessThanOrEqual(2)
    expect(page.pageSize).toBe(2)
    expect(page.total).toBeGreaterThan(2)
    expect(page.pages).toBe(Math.max(1, Math.ceil(page.total / 2)))
  })

  it('hides archived leads unless they are asked for', async () => {
    const lead = await create({ businessName: 'Hidden Archive Cafe', category: 'cafe' })
    await archiveLead(db(), lead.id)
    expect((await listLeads(db(), { q: 'Hidden Archive' })).total).toBe(0)
    expect((await listLeads(db(), { q: 'Hidden Archive', status: 'archived' })).total).toBe(1)
  })

  it('reports statistics from real rows', async () => {
    const readyLead = await createLead(
      db(),
      'admin-1',
      qualifiedInput({ businessName: 'Stats Ready Studio', channels: [{ kind: 'email', value: 'stats@readystudio.co.ke' }] }),
    )
    await updatePermission(db(), readyLead.id, 'admin-1', {
      status: 'email',
      channels: ['email'],
      obtainedAt: '2026-12-02T10:00:00.000Z',
      method: 'Written permission',
      evidence: null,
      withdrawn: false,
    })
    await changeLeadStatus(db(), readyLead.id, 'ready_for_outreach')

    const stats = await leadStats(db())
    const active = await first<{ n: number }>(db(), 'SELECT COUNT(*) AS n FROM leads WHERE archived_at IS NULL')
    expect(stats.total).toBe(active?.n ?? 0)
    expect(stats.total).toBeGreaterThan(0)
    expect(stats.byCategory.some((entry) => entry.slug === 'bakery' && entry.count > 0)).toBe(true)
    expect(stats.readyForOutreach).toBeGreaterThanOrEqual(1)
    expect(stats.permissionDocumented).toBeGreaterThanOrEqual(1)
  })
})
