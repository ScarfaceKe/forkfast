import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { runMigrations } from '../src/server/db/migrator'
import { handleCallback } from '../src/server/purchase/service'
import { JOB_HANDLERS } from '../src/server/jobs/handlers'
import { sniffFile } from '../src/server/leads/attachments'
import { createCustomer, createCustomerSession, createWebsite } from '../src/server/customers/repository'
import { createTestEnv, type TestEnv } from './helpers'
import { newId, nowIso } from '../src/server/db/client'
import worker from '../src/worker'
import { stubAssets, executionContext } from './helpers'

let context: TestEnv
const db = () => context.env.DB!

beforeAll(async () => {
  context = await createTestEnv()
  await runMigrations(db())
})

afterAll(async () => {
  await context.dispose()
})

describe('security controls', () => {
  it('blocks cross-tenant customer website access', async () => {
    const alice = await createCustomer(db(), { leadId: null, purchaseId: null, previewId: null, name: 'Alice', email: 'alice@example.com', phone: null })
    const bob = await createCustomer(db(), { leadId: null, purchaseId: null, previewId: null, name: 'Bob', email: 'bob@example.com', phone: null })
    const aliceWebsite = await createWebsite(db(), { customerId: alice.id, leadId: null, purchaseId: null, previewId: null, businessName: 'Alice Bites', packageName: 'standard', themeKey: 'navy' })
    const aliceToken = await createCustomerSession(db(), alice.id)
    const bobToken = await createCustomerSession(db(), bob.id)

    const denied = await worker.fetch(
      new Request(`https://forkfast.example/api/public/customers/websites/${aliceWebsite.id}`, { headers: { Authorization: `Bearer ${bobToken}` } }),
      { ...context.env, ASSETS: stubAssets } as any,
      executionContext,
    )
    expect(denied.status).toBe(403)

    const allowed = await worker.fetch(
      new Request(`https://forkfast.example/api/public/customers/websites/${aliceWebsite.id}`, { headers: { Authorization: `Bearer ${aliceToken}` } }),
      { ...context.env, ASSETS: stubAssets } as any,
      executionContext,
    )
    expect(allowed.status).toBe(200)
  })

  it('rejects payment callbacks with the wrong amount and accepts the right one', async () => {
    const now = nowIso()
    const leadId = newId()
    await db().prepare(`INSERT INTO leads (id, business_name, name_key, category, subcategory, description, business_model, offerings, website_status, website_url, website_domain, website_issues, location, town, county, shopping_mall, branch, maps_url, status, qualification, outreach_ready, sources, source_url, verification, physically_visited, contacted, priority, duplicate_of, created_by, created_at, updated_at) VALUES (?, 'Test', 'test', 'shawarma', '', '', 'ready_made', '[]', 'none', '', '', '[]', 'CBD', 'Nairobi', '', '', '', '', 'new', 'qualified', 1, '[]', '', 'manual', 0, 0, 50, NULL, 'test', ?, ?)`).bind(leadId, now, now).run()
    const previewId = newId()
    await db().prepare(`INSERT INTO demo_previews (id, lead_id, template_key, category, theme, business_name, content, status, preview_url, created_by, created_at, updated_at) VALUES (?, ?, 'forkfast-core', 'shawarma', 'navy', 'Test', '{}', 'approved', 'https://example.com', 'test', ?, ?)`).bind(previewId, leadId, now, now).run()
    const purchaseId = newId()
    await db().prepare(`INSERT INTO website_purchases (id, preview_id, lead_id, business_name, theme_key, customer_name, customer_phone, amount_minor, setup_fee_minor, maintenance_monthly_minor, currency, package_type, price_snapshot, price_version, status, checkout_request_id, created_at, updated_at) VALUES (?, ?, ?, 'Test', 'navy', 'Test', '254700000001', 100000, 0, 0, 'KES', 'monthly', '{}', 1, 'pending_payment', 'CHK-SECURITY', ?, ?)`).bind(purchaseId, previewId, leadId, now, now).run()

    await handleCallback(db(), {
      Body: {
        stkCallback: {
          CheckoutRequestID: 'CHK-SECURITY',
          ResultCode: 0,
          CallbackMetadata: { Item: [{ Name: 'Amount', Value: 999.5 }, { Name: 'MpesaReceiptNumber', Value: 'RCPT-WRONG' }] },
        },
      },
    })
    const afterWrong = await db().prepare('SELECT status FROM website_purchases WHERE id = ?').bind(purchaseId).first<{ status: string }>()
    expect(afterWrong?.status).toBe('pending_payment')

    await handleCallback(db(), {
      Body: {
        stkCallback: {
          CheckoutRequestID: 'CHK-SECURITY',
          ResultCode: 0,
          CallbackMetadata: { Item: [{ Name: 'Amount', Value: 1000 }, { Name: 'MpesaReceiptNumber', Value: 'RCPT-RIGHT' }] },
        },
      },
    })
    const afterRight = await db().prepare('SELECT status, mpesa_receipt FROM website_purchases WHERE id = ?').bind(purchaseId).first<{ status: string; mpesa_receipt: string }>()
    expect(afterRight?.status).toBe('paid')
    expect(afterRight?.mpesa_receipt).toBe('RCPT-RIGHT')

    await handleCallback(db(), {
      Body: {
        stkCallback: {
          CheckoutRequestID: 'CHK-SECURITY',
          ResultCode: 0,
          CallbackMetadata: { Item: [{ Name: 'Amount', Value: 1000 }, { Name: 'MpesaReceiptNumber', Value: 'RCPT-DUP' }] },
        },
      },
    })
    const afterDuplicate = await db().prepare('SELECT mpesa_receipt FROM website_purchases WHERE id = ?').bind(purchaseId).first<{ mpesa_receipt: string }>()
    expect(afterDuplicate?.mpesa_receipt).toBe('RCPT-RIGHT')
  })

  it('isolates three customer accounts from one another', async () => {
    const tokens: string[] = []
    const websiteIds: string[] = []
    for (let index = 0; index < 3; index += 1) {
      const customer = await createCustomer(db(), { leadId: null, purchaseId: null, previewId: null, name: `Customer ${index}`, email: `customer${index}@example.com`, phone: null })
      const website = await createWebsite(db(), { customerId: customer.id, leadId: null, purchaseId: null, previewId: null, businessName: `Business ${index}`, packageName: 'standard', themeKey: 'navy' })
      tokens.push(await createCustomerSession(db(), customer.id))
      websiteIds.push(website.id)
    }

    for (let actor = 0; actor < 3; actor += 1) {
      for (let target = 0; target < 3; target += 1) {
        const response = await worker.fetch(
          new Request(`https://forkfast.example/api/public/customers/websites/${websiteIds[target]}`, { headers: { Authorization: `Bearer ${tokens[actor]}` } }),
          { ...context.env, ASSETS: stubAssets } as any,
          executionContext,
        )
        if (actor === target) expect(response.status).toBe(200)
        else expect(response.status).toBe(403)
      }
    }
  })

  it('rejects non-image uploads by content', () => {
    const bytes = new Uint8Array([0x4d, 0x5a, 0x90, 0x00])
    expect(sniffFile(bytes)).toBeNull()
  })

  it('does not register any payment-initiating background job', () => {
    expect(Object.keys(JOB_HANDLERS).some((name) => /payment|stk/i.test(name))).toBe(false)
    const source = JOB_HANDLERS['system.backup'].toString()
    expect(source).not.toMatch(/initiateStkPush|stkpush/i)
  })

  it('enforces restaurant staff roles and tenant isolation on restaurant routes', async () => {
    const at = nowIso()
    await db().prepare(
      `INSERT INTO restaurants (id, slug, name, status, currency, timezone, created_at, updated_at) VALUES
        ('r-alpha', 'alpha-grill', 'Alpha Grill', 'active', 'KES', 'Africa/Nairobi', ?, ?),
        ('r-beta', 'beta-bites', 'Beta Bites', 'active', 'KES', 'Africa/Nairobi', ?, ?)`,
    ).bind(at, at, at, at).run()

    const customer = async (email: string) =>
      createCustomer(db(), { leadId: null, purchaseId: null, previewId: null, name: email, email, phone: null })
    const owner = await customer('owner@alpha.example')
    const manager = await customer('manager@alpha.example')
    const kitchen = await customer('kitchen@alpha.example')
    const outsider = await customer('outsider@beta.example')
    const staff = await customer('staff@alpha.example')
    const tokens = Object.fromEntries(
      await Promise.all(
        [owner, manager, kitchen, outsider, staff].map(async (row) => [row.id, await createCustomerSession(db(), row.id)]),
      ),
    )
    const tokenFor = (id: string) => tokens[id]

    const member = async (restaurantId: string, userRef: string, role: string, status = 'active') =>
      db().prepare('INSERT INTO restaurant_members (id, restaurant_id, user_ref, role, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
        .bind(newId(), restaurantId, userRef, role, status, at, at).run()
    await member('r-alpha', owner.id, 'owner')
    await member('r-alpha', manager.id, 'manager')
    await member('r-alpha', kitchen.id, 'kitchen')

    const call = (method: string, path: string, token: string, body?: unknown) =>
      worker.fetch(
        new Request(`https://forkfast.example${path}`, {
          method,
          headers: { Authorization: `Bearer ${token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
          ...(body ? { body: JSON.stringify(body) } : {}),
        }),
        { ...context.env, ASSETS: stubAssets } as any,
        executionContext,
      )

    // Outsider and cross-tenant membership are denied.
    expect((await call('GET', '/api/public/restaurants/r-alpha', tokenFor(outsider.id))).status).toBe(403)
    expect((await call('GET', '/api/public/restaurants/r-beta', tokenFor(owner.id))).status).toBe(403)

    // Kitchen has no business.read permission, so it cannot view or update the business.
    expect((await call('GET', '/api/public/restaurants/r-alpha', tokenFor(kitchen.id))).status).toBe(403)
    expect((await call('PATCH', '/api/public/restaurants/r-alpha', tokenFor(kitchen.id), { name: 'Hacked' })).status).toBe(403)
    expect((await call('GET', '/api/public/restaurants/r-alpha/members', tokenFor(kitchen.id))).status).toBe(403)

    // Manager can read, update and add non-owner staff, but cannot create an owner.
    expect((await call('GET', '/api/public/restaurants/r-alpha', tokenFor(manager.id))).status).toBe(200)
    const update = await call('PATCH', '/api/public/restaurants/r-alpha', tokenFor(manager.id), { name: 'Alpha Grill Ltd' })
    expect(update.status).toBe(200)
    const added = await call('POST', '/api/public/restaurants/r-alpha/members', tokenFor(manager.id), { customerId: staff.id, role: 'staff' })
    expect(added.status).toBe(201)
    expect((await call('GET', '/api/public/restaurants/r-alpha', tokenFor(staff.id))).status).toBe(200)
    expect((await call('PATCH', '/api/public/restaurants/r-alpha', tokenFor(staff.id), { name: 'Staff Edit' })).status).toBe(403)
    expect((await call('POST', '/api/public/restaurants/r-alpha/members', tokenFor(manager.id), { customerId: outsider.id, role: 'owner' })).status).toBe(403)

    // A suspended member loses access immediately.
    await db().prepare("UPDATE restaurant_members SET status = 'suspended' WHERE restaurant_id = 'r-alpha' AND user_ref = ?").bind(staff.id).run()
    expect((await call('GET', '/api/public/restaurants/r-alpha', tokenFor(staff.id))).status).toBe(403)

    // Owner can manage roles, but the last active owner cannot be removed.
    expect((await call('POST', '/api/public/restaurants/r-alpha/members', tokenFor(owner.id), { customerId: outsider.id, role: 'owner' })).status).toBe(201)
    expect((await call('GET', '/api/public/restaurants', tokenFor(owner.id))).status).toBe(200)
    const ownerMember = await db().prepare("SELECT id FROM restaurant_members WHERE restaurant_id = 'r-alpha' AND user_ref = ?").bind(owner.id).first<{ id: string }>()
    expect((await call('PATCH', `/api/public/restaurants/r-alpha/members/${ownerMember!.id}`, tokenFor(owner.id), { role: 'staff' })).status).toBe(200)
    const lastOwner = await db().prepare("SELECT id FROM restaurant_members WHERE restaurant_id = 'r-alpha' AND role = 'owner' AND status = 'active'").first<{ id: string }>()
    expect((await call('DELETE', `/api/public/restaurants/r-alpha/members/${lastOwner!.id}`, tokenFor(outsider.id))).status).toBe(409)
  })
})
