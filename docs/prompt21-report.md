# Prompt 21 — Commercial growth report

## Implemented and tested
- Commercial analytics dashboard: `/api/admin/commercial/dashboard` now returns real aggregates for leads (total, by category, by status), previews (total, by status, opens), WhatsApp/email performance (messages by direction, conversations), checkout/purchases by status and package, verified revenue (monthly, lifetime, maintenance, pending, failed), restaurant orders (separate from platform revenue), active subscribers and upcoming renewals. Date filters `from`/`to` accepted.
- Admin UI: new "Commercial" page (`/admin/commercial`) renders these metrics with date filters; added to nav and routing.
- One communication channel per lead: auto-draft pipeline now chooses WhatsApp or email, never both (commit ea866a8).
- Baileys connect controls, pairing code, persistent reconnect, and proxy route tests (commits b4e9b98, 04ea126).

## Implemented but not fully tested
- Commercial dashboard page renders real data; no dedicated UI tests added.

## Partially implemented
- Sales conversion follow-up optimisation: existing follow-up engine and permissions remain; no new channel-selection beyond one-channel rule.
- Subscription retention: existing renewal cycle (admin-triggered) and invoices remain; no new automated reminders beyond existing.
- Merchant business growth tools: existing customer analytics remain; no new recommendations added.
- Referral system, growth experiments, multi-tenant load tests: not implemented.

## Not implemented
- Dedicated referral programme, A/B experiment framework, automated cost tracking, customer success onboarding tracking, referral commissions.

## Blocked
- Live Baileys pairing and real Resend sends require secrets (`WHATSAPP_SERVICE_URL`, `WHATSAPP_SERVICE_SECRET`, `AUTH_ENCRYPTION_KEY`, `EMAIL_API_KEY`) and a real WhatsApp account; not testable here.

## Evidence
- Typecheck and build pass. Tests: pilot (30), migrations (9), whatsapp (4), whatsapp-service (6) pass.
- No revenue figures fabricated; all numbers come from database aggregates.
