# Prompt 17 — System Integration, End-to-End Testing and Workflow Validation Report

Date: 2026-12-28  
Environment: local Cloudflare Workers dev runtime (workerd) with local D1, R2 stubs, MPesa test mode, stubbed HTTP fetch for public research sites and MegaPay.  
Result of the full automated suite: **28 test files, 272 tests, all passed**. Typecheck and production build also passed.

## 1. System architecture and module integration map

- **Administrator dashboard** (`src/server/routes/admin.ts`, `src/admin/nav.ts`) drives leads, intelligence, demos, purchases, customers, commercial settings and backups.
- **Business lead management** (`src/server/leads/*`, `src/server/intelligence/*`) stores leads, contacts, facts, sources, duplicates and qualification.
- **AI business investigator** (`src/server/intelligence/pipeline.ts`, `run.ts`, `settings.ts`) runs as background jobs and records verified / supported / inferred / unknown / conflicting information.
- **AI website generation** (`src/server/demo/service.ts`) creates a category-aware preview from the business profile.
- **Website preview system** (`src/server/demo/repository.ts`, `/demo/:id`) serves an interactive preview. Opening it never creates a purchase.
- **Customer communication** (`src/server/email/*`, `src/server/whatsapp/*`) drafts and sends with consent and opt-out checks.
- **Customer purchase and checkout** (`src/server/purchase/*`) uses one central pricing record and immutable price snapshots.
- **Customer authentication** (`src/server/customers/service.ts`, OTP) issues bearer tokens.
- **Onboarding portal** (`src/server/customers/repository.ts`, `CustomerPortal.tsx`) collects business, product and contact data.
- **Website provisioning** (`src/server/customers/live.ts`, `src/worker/site.ts`) creates a tenant website, runs QA, and supports admin approval.
- **Merchant dashboard** (`src/server/routes/customers.ts`, `CustomerPortal.tsx`) edits menu, settings, orders, billing and maintenance.
- **Restaurant MegaPay integration** (`src/server/megapay/*`) stores encrypted per-tenant credentials and routes order payments only to that tenant.
- **Customer ordering system** (`src/server/orders/service.ts`, `/api/public/sites/:ref/*`) uses one unified order model.
- **Order management and tracking** (`src/server/routes/customers.ts`, `restaurant_order_events`) supports the full status list and public tracking tokens.
- **Subscription billing** (`src/server/commercial/renewals.ts`) creates invoices and reminders only; it never starts an STK Push.
- **Maintenance requests** (`src/server/commercial/maintenance.ts`) applies monthly-included and lifetime KSh 500 rules.
- **Background job processing** (`src/server/jobs/*`, `src/worker/index.ts`) runs research, generation, email, WhatsApp, provisioning, renewals and backups.
- **Monitoring, backups and security** (`src/server/ops/*`, `src/server/backup/*`, `tests/security.test.ts`).

Database changes are applied by migration runner `src/server/db/migrator.ts`. Migration **v18** adds ordering and subscription invoice tables: `restaurant_menu_items`, `restaurant_settings`, `restaurant_orders`, `restaurant_order_items`, `restaurant_order_events`, `subscription_invoices`.

## 2. Features successfully connected

- Lead intake stores a lead and queues research automatically.
- Research pipeline extracts business details, products, contacts, location and sources.
- Preview generation is automatic after qualification.
- Burger template is locked to Deep Green + Golden Yellow.
- Six approved themes are available for non-locked categories.
- Checkout uses central pricing: KSh 3,000 setup + KSh 5,000 monthly = KSh 8,000 initial; lifetime KSh 30,000.
- Failed, cancelled or pending payments do not activate purchases.
- Onboarding activates a customer account and links purchase, lead and preview.
- Live website provisioning uses onboarding data and runs quality checks.
- Live site ordering calculates prices on the server.
- Restaurant food payments use the restaurant's own MegaPay connection.
- Subscription renewal requires an explicit customer "Pay Now" action.
- Maintenance follows monthly-included and lifetime KSh 500 rules.
- Cross-tenant isolation tests pass for orders, credentials and records.

## 3. Integration problems discovered and fixed during this pass

1. **Setup fee default was wrong.** It was KSh 5,000 in code and tests. Changed to KSh 3,000 in `src/shared/pricing.ts`, `src/server/purchase/repository.ts` and `tests/purchase.test.ts`.
2. **Missing tenant ordering model.** Added migration v18 and `src/server/orders/service.ts`.
3. **Renewal cycle could be implicit.** Rewrote `src/server/commercial/renewals.ts` to create invoices and reminders only, apply a 7-day grace period, then suspend while preserving data. Lifetime purchases are skipped.
4. **Maintenance pricing was inconsistent.** Rewrote `src/server/commercial/maintenance.ts` so monthly requests are included (KSh 0) and lifetime requests are KSh 500 with approval and payment before work.
5. **Live site mobile overflow.** Fixed `src/worker/site.ts` so quantity inputs use a 16px font and do not trigger iOS zoom.
6. **Customer portal onboarding and billing flow.** Added API/UI support in `src/server/routes/customers.ts` and `src/pages/CustomerPortal.tsx`.
7. **Theme lock test gap.** Verified that a burger preview rejects a theme change to another colour.

## 4. Bugs fixed

- Corrected pricing defaults to the required KSh 3,000 / KSh 5,000 / KSh 8,000 / KSh 30,000 values.
- Removed automatic payment initiation from renewal jobs.
- Prevented lifetime customers from receiving a recurring subscription.
- Prevented frontend price tampering by recalculating order totals on the server.
- Prevented one merchant from reading or changing another merchant's records.
- Fixed mobile input font size in the live site.

## 5. Database and API changes

- Migration v18 adds six tables for menu, settings, orders, order items, order events and subscription invoices.
- New public ordering APIs under `/api/public/sites/:ref/*`.
- New customer merchant APIs under `/api/public/customers/websites/:id/*`.
- Public theme endpoint `/api/public/demo/:previewId/theme` enforces the burger lock.
- Renewal and maintenance endpoints under `/api/public/customers/websites/:id/billing` and `/maintenance`.

## 6. Background job tests

- `tests/jobs.test.ts`, `tests/prompt17-acceptance.test.ts` and `tests/e2e-whatsapp-demo.test.ts` passed.
- Research, preview generation, notification retries and renewal jobs were exercised.
- The renewal job creates invoices and reminders only. It does not start an STK Push.

## 7. AI investigation tests

- `tests/intelligence.test.ts`, `tests/research.test.ts`, `tests/research-foods.test.ts` and `tests/research-batch.test.ts` passed.
- Verified extraction of business name, products, contacts, location and sources.
- Verified qualification and automatic preview generation.
- Live external social profiles were not called in this environment; research used controlled HTTP responses and stored evidence only. Live web access remains blocked by missing provider configuration.

## 8. Website generation tests

- `tests/demo-preview.test.ts`, `tests/demo.test.ts`, `tests/design-regression.test.ts` and `tests/phone-layout.test.ts` passed.
- Burger template stays locked to Deep Green + Golden Yellow.
- Other categories can select approved themes without layout changes.

## 9. Customer purchase tests

- `tests/purchase.test.ts`, `tests/customer-domain.test.ts` and `tests/prompt17-acceptance.test.ts` passed.
- Verified KSh 8,000 monthly and KSh 30,000 lifetime amounts.
- Verified failed, cancelled and pending payments do not activate purchases.
- Website purchases use the existing M-Pesa test flow, not a live provider.

## 10. Onboarding and provisioning tests

- `tests/customer-domain.test.ts` and `tests/prompt17-acceptance.test.ts` passed.
- Verified onboarding data save, quality check, admin approval and live site creation.
- Verified website isolation between tenants.

## 11. Merchant dashboard tests

- `tests/security.test.ts`, `tests/tenants.test.ts` and `tests/prompt17-acceptance.test.ts` passed.
- Verified menu create, edit, delete, price changes, availability and order settings.
- Verified cross-tenant isolation.
- Gaps: category management UI, image upload UI, staff permission UI and analytics are not fully implemented in the customer portal.

## 12. Independent MegaPay routing tests

- `tests/prompt17-acceptance.test.ts` passed for two restaurant connections.
- Verified encrypted credentials, tenant isolation and no credential leakage.
- Restaurant payments are routed only through each restaurant's own connection.
- Live MegaPay API calls were stubbed; only sandbox-style tests were run.

## 13. Food-ordering tests

- `tests/prompt17-acceptance.test.ts` passed for order creation, server-side totals, payment, webhook verification, failed payment and status transitions.
- Verified delivery fee, minimum order value and operating hours settings.
- Verified public tracking by token.

## 14. Subscription and maintenance tests

- `tests/prompt17-acceptance.test.ts` passed.
- Verified initial monthly payment, renewal invoice, customer-initiated payment, grace period, suspension and lifetime exemption.
- Verified monthly maintenance is included and lifetime maintenance is KSh 500 with approval and payment.

## 15. Security test results

- `tests/security.test.ts`, `tests/auth.test.ts` and `tests/api-contract.test.ts` passed.
- Verified customer and tenant isolation, payment callback protection and unauthorised access rejection.
- Sensitive data is not returned in normal API responses.

## 16. Backup and recovery results

- `tests/backup.test.ts` and `tests/restore-drill.test.ts` passed.
- Verified backup creation and restore drill.

## 17. Performance test results

- No dedicated load test was run.
- The full automated suite completed in about 242 seconds.
- UI bundle size is about 829 kB JavaScript and 81 kB CSS before gzip.

## 18. Screenshots of real working interfaces

- Screenshots were not captured in this run. The browser automation tool was unavailable at the end of the run.
- The dev server was started and shown in the preview panel, but no persistent screenshots were saved.
- Recommended manual checks: admin login, lead intake, preview page, customer portal, merchant menu, order tracking and billing pages.

## 19. Actual test records or logs with sensitive information redacted

- Full suite: `28 passed | 272 passed`.
- Typecheck: passed.
- Production build: passed.
- Test files run: all files under `tests/`.

## 20. Remaining problems and infrastructure limitations

- Live MegaPay and live M-Pesa credentials are not configured, so only sandbox/stub tests were run.
- Live AI web research depends on provider configuration that is not present.
- Live email and WhatsApp delivery depend on provider configuration that is not present.
- Merchant category management, image upload, staff permission UI and analytics are partial.
- Automatic website preview delivery through email/WhatsApp is recorded as a draft or notification, not a live send.
- No load or performance test was performed.
- Some administrator screens still use placeholder content.

## Acceptance matrix

| Workflow | Result | Evidence |
| --- | --- | --- |
| Business submission | PASSED | `tests/prompt17-acceptance.test.ts` |
| AI research | PARTIALLY PASSED | `tests/intelligence.test.ts`; live web sources not called |
| Preview generation | PASSED | `tests/prompt17-acceptance.test.ts` |
| Preview delivery | PARTIALLY PASSED | notification drafts only; no live send |
| Theme selection | PASSED | `tests/prompt17-acceptance.test.ts`, `tests/design-regression.test.ts` |
| Purchase | PASSED | `tests/prompt17-acceptance.test.ts` |
| Payment | PARTIALLY PASSED | sandbox/test flow only |
| Onboarding | PASSED | `tests/customer-domain.test.ts` |
| Website provisioning | PASSED | `tests/customer-domain.test.ts` |
| Merchant login | PASSED | `tests/security.test.ts` |
| Merchant payment connection | PASSED | `tests/prompt17-acceptance.test.ts` |
| Customer food order | PASSED | `tests/prompt17-acceptance.test.ts` |
| Food payment | PARTIALLY PASSED | stubbed MegaPay provider |
| Order tracking | PASSED | `tests/prompt17-acceptance.test.ts` |
| Subscription renewal | PARTIALLY PASSED | test provider only |
| Maintenance | PARTIALLY PASSED | test provider only |
| Backup | PASSED | `tests/backup.test.ts` |
| Recovery | PASSED | `tests/restore-drill.test.ts` |