# Controlled Pilot Readiness Checklist

Date: 2026-12-28  
Environment: local Cloudflare Workers dev runtime (`workerd`) with local D1, R2 stubs, MegaPay test mode, simulated email and WhatsApp providers.  
Evidence sources: `tests/*.test.ts`, `docs/prompt17-report.md`, `docs/prompt19-report.md`.

Legend: Passed = verified by automated tests or documented drill. Failed = a test or audit failed. Blocked = cannot run because an external dependency or credential is missing. Not tested = no test or drill exists.

| # | Requirement | Status | Evidence / notes |
|---|-------------|--------|------------------|
| 1 | Security (auth, roles, rate limits, callback protection, file access) | Passed | `tests/security.test.ts`, `tests/auth.test.ts`, `tests/api-contract.test.ts` |
| 2 | Tenant isolation (cross-tenant data and payment credential isolation) | Passed | `tests/tenants.test.ts`, `tests/security.test.ts`, `tests/prompt17-acceptance.test.ts` |
| 3 | Backup and recovery | Passed (local drill) | `tests/backup.test.ts`, `tests/restore-drill.test.ts`. Production restore against real D1/R2 is not tested. |
| 4 | Payment routing (platform vs restaurant, no cross-use) | Passed (sandbox) | `tests/prompt17-acceptance.test.ts`, `tests/security.test.ts`. Live providers not configured. |
| 5 | Customer authentication (OTP, sessions, tenant scoping) | Passed | `tests/customer-domain.test.ts`, `tests/security.test.ts` |
| 6 | Lead management (create, edit, status, permission, duplicates, attachments) | Passed | `tests/leads.test.ts`, `tests/leads-api.test.ts` |
| 7 | Website generation (demo previews, themes, quality checks) | Passed | `tests/demo.test.ts`, `tests/demo-preview.test.ts` |
| 8 | Preview delivery (responsive, phone layout, no invented data) | Passed | `tests/phone-layout.test.ts`, `tests/demo-preview.test.ts`, `tests/design-regression.test.ts` |
| 9 | Customer purchase (checkout, amount validation, failed/cancelled paths) | Passed (test mode) | `tests/purchase.test.ts`, `tests/prompt17-acceptance.test.ts`. Live payments not activated. |
| 10 | Onboarding (data capture, quality checks, approval flow) | Passed | `tests/customer-domain.test.ts`, `tests/prompt17-acceptance.test.ts` |
| 11 | Merchant dashboard (orders, menu, settings, billing, maintenance) | Passed (core) | `tests/merchant-portal.test.ts`, `tests/prompt17-acceptance.test.ts`. Category management UI, image upload UI, staff permission UI and analytics remain partial. |
| 12 | Restaurant ordering (variants, extras, cart, fees, minimums, hours) | Passed (sandbox) | `tests/prompt17-acceptance.test.ts`, `tests/live-site.test.ts` |
| 13 | Customer order tracking (token access, status history, isolation) | Passed | `tests/prompt17-acceptance.test.ts`, `tests/live-site.test.ts` |
| 14 | Subscription billing (invoices, grace period, suspension, lifetime exemption) | Passed (test mode) | `tests/prompt17-acceptance.test.ts`. No live STK Push started by scheduled jobs. |
| 15 | Background job reliability (leases, retries, idempotency, cron) | Passed | `tests/jobs.test.ts`, `tests/intelligence.test.ts`, `tests/prompt17-acceptance.test.ts` |

## Additional readiness items

| Item | Status | Notes |
|------|--------|-------|
| Communication permissions and opt-outs | Passed (simulated) | `tests/email.test.ts`, `tests/whatsapp.test.ts`, `tests/e2e-whatsapp-demo.test.ts`. Live email/WhatsApp providers not configured. |
| AI research engine (rules provider) | Passed | `tests/research.test.ts`, `tests/research-foods.test.ts`, `tests/research-batch.test.ts`. OpenAI live web research not configured. |
| Automated preview quality checks | Passed | `tests/demo-preview.test.ts` |
| Database migrations (v1-v21) | Passed | `tests/migrations.test.ts` |
| Administrator password / session | Blocked | `ADMIN_PASSWORD` not set in this environment. |
| Live MegaPay credentials (platform) | Blocked | Not configured; test mode only. |
| Live MegaPay credentials (restaurants) | Blocked | Not configured. |
| Live email provider (Resend) | Blocked | No account, API key, domain or DNS records. |
| Live WhatsApp service (Baileys) | Blocked | No service URL or secret. |
| Live OpenAI key (optional) | Blocked | Not required; rules engine is the default. |
| Production restore drill | Not tested | No real D1/R2 drill performed. |
| Load / performance test | Not tested | No dedicated load test run. |
| Real customer outreach | Blocked | Requires live providers and administrator permission checks. |

## Conclusion

Core platform flows are implemented and pass automated tests in sandbox/test mode. Live external services, administrator credentials, and production restore and load tests are not configured or not run. The platform is suitable for a controlled pilot preparation phase, not for unrestricted commercial launch. No critical security, payment or data-integrity failure was found in the automated suite. Live workflows must not be activated until the blocked items above are configured and verified.
