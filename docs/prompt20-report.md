# Prompt 20 — Controlled Pilot Launch and Commercial Performance Report

Date: 2026-12-28  
Environment: local Cloudflare Workers dev runtime (`workerd`) with local D1, R2 stubs, MegaPay test mode, simulated email and WhatsApp providers.  
Automated suite result: 30 test files, 283 tests, all passed. Typecheck and production build passed.

## A. Pilot participation

- Number of real businesses submitted: 0 (Not available — no live pilot executed in this environment).
- Categories represented: Not available.
- Number of previews generated: 0 real; controlled test previews only (see Prompt 17 acceptance test).
- Number of businesses contacted through permitted channels: 0 real; simulated providers only.

Classification: Controlled test activity only. No real customer activity.

## B. Sales results

- Customer responses: 0 real.
- Interested businesses: 0 real.
- Purchases: 0 real verified purchases.
- Verified payments: 0 real.
- Actual revenue received: Not available.

Classification: Not available for real customers. Controlled test purchases succeeded in sandbox (see `tests/purchase.test.ts`, `tests/prompt17-acceptance.test.ts`).

## C. Delivery results

- Websites provisioned: 0 real; controlled test provisioning succeeded.
- Websites approved: 0 real.
- Websites launched: 0 real.
- Average delivery time: Not available (no real deliveries).

Classification: Controlled test activity only.

## D. Restaurant operations

- Payment connections: 0 real; controlled test connections succeeded with cross-tenant isolation.
- Food orders: 0 real customer orders.
- Payment verification: Verified in sandbox via simulated MegaPay callbacks.
- Order fulfilment: Verified in sandbox through the full status flow.

Classification: Controlled test activity only.

## E. Technical performance

- Failed jobs: 0 in the final automated run.
- Failed messages: 0 in the final automated run (simulated providers).
- Website errors: None reported in automated tests.
- Payment errors: None in successful sandbox paths; failure paths behaved as designed.
- Security incidents: None reported in automated tests.
- Recovery events: Local restore drill passed.

Classification: Controlled test activity.

## F. Customer feedback

- Positive feedback: Not available.
- Complaints: Not available.
- Requested improvements: Not available from real customers.
- Unresolved issues: None from real customers. See `docs/prompt19-report.md` section F for outstanding launch blockers.

Classification: Not available.

## G. Commercial performance

- Actual platform operating costs: Not available (estimated only from stored usage rows; provider invoices are the source of truth).
- Actual revenue: Not available.
- Conversion rates: Not calculated from real records; denominators defined but no real observations.
- Remaining commercial risks: Live provider configuration, administrator credentials, production restore drill, load testing, partial merchant portal areas (category management UI, image upload UI, staff permission UI, analytics).

Classification: Estimated / Not available.

## Pilot operations support added

- Pilot candidate designation for leads: `POST /api/admin/leads/:id/pilot` and `GET/POST/DELETE /api/admin/pilot/candidates`.
- Pilot performance dashboard: `GET /api/admin/pilot/dashboard` (real records only, with conversion-rate denominators).
- Pilot issue management: `GET/POST /api/admin/pilot/issues`, `PATCH /api/admin/pilot/issues/:id`.
- Merchant feedback collection: `POST /api/public/customers/websites/:id/feedback`, reviewed via `GET /api/admin/pilot/feedback`.
- Pilot expansion control: `GET/PUT /api/admin/pilot/expansion` (default limit 5 businesses, administrator approval required).
- Cost monitoring: `GET /api/admin/pilot/costs` (estimated from stored usage rows).

## Pilot completion decision

**PILOT CONTINUES — more validation is required.**

Reason: No real businesses were submitted, contacted or converted in this environment because live administrator credentials, MegaPay, email, WhatsApp and OpenAI providers are not configured. The platform passes all automated tests in sandbox/test mode and is ready for a controlled pilot with real businesses once the blocked configuration items are completed. It is not ready to claim commercial validation or broader launch.

## Next steps

1. Configure `ADMIN_PASSWORD`, `MEGAPAY_ENCRYPTION_KEY`, live MegaPay, email, WhatsApp and optional OpenAI credentials.
2. Run `npm run build && npx wrangler deploy` with `CLOUDFLARE_API_TOKEN` set.
3. Run a production restore drill against real D1/R2.
4. Submit 3-5 real food-business leads and run the permitted automated sales workflow.
5. Collect real feedback and resolve pilot issues before expanding.
