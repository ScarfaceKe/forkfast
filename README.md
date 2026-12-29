# Food ordering

My Restaurant: a fast-food ordering site. The home page opens on a deep green hero
with a floating burger, then promo cards, top picks, a category board, flash
deals with live countdowns, how it works and reviews. Behind it is a working
ordering flow:

- **Menu** (`/menu`): search, category and dietary filters, saved dishes and
  sorting. Filters live in the URL, so a reload or a shared link keeps them.
- **Dish pages** (`/menu/:slug`): sizes, extras, kitchen notes and quantity,
  with the price updating as you build the dish.
- **Cart drawer**: quantities, removal and a free-delivery meter. The cart is
  kept in the browser (`localStorage`).
- **Checkout** (`/checkout`): delivery or pickup, details, address, time,
  payment, rider tip and promo codes. The Worker validates and prices the
  order; the demo takes no payment and never sends card details.
- **Order tracking** (`/orders/:reference`): the order moves through placed,
  preparing, packed, on the way and delivered over about three minutes, with
  an illustrated route map. **My orders** (`/orders`) lists past orders with
  one-tap reorder.
- **Offers** (`/offers`), **Reviews** (`/reviews`, with a review form),
  **About** (`/about`, with a contact form), a 404 page and a live style guide
  at [`/styleguide`](http://localhost:5308/styleguide), also linked in the footer.

## Run it

```sh
bun install
bun run dev        # http://localhost:5308 (Vite + the Worker in workerd)
bun run build      # dist/client (assets) + dist/food_ordering/index.js (Worker)
bun run typecheck
```

## Edit it

- **`src/data.ts` holds every string, price and dish.** Start there.
  - `SITE`: name, contact details, hours, delivery fee, free-delivery
    threshold, service fee and tax rates.
  - `CATEGORIES` and `MENU`: the dishes, with sizes and extras.
  - `FLASH_DEALS`: percent off per dish. Deal prices apply everywhere the dish
    appears, and each timer restarts on its cycle so the demo always has one running.
  - `PROMO_CODES`: `FIRSTBITE` (20% off over KSh 15), `FREESHIP` (free delivery
    over KSh 20) and `FEAST10` (KSh 10 off over KSh 50).
  - `HERO`, `PROMOS`, `TOP_PICKS`, `STEPS`, `STATS`, `REVIEWS`, `ABOUT`, `NAV`, `FOOTER`.
- **Photos all go through one constant, `PHOTOS`, in `src/data.ts`.** The
  placeholders are generated studio cut-outs (transparent WebP) in
  `public/images/photos/`; the customer avatars are SVG in
  `public/images/people/` (`AVATARS`). To use your own photography, point each
  entry's `src` at a file in `public/images/` or a URL and update its `alt`.
  Cut-outs on a transparent background fit the layout best.
- **Pricing** is in `src/shared/pricing.ts` and **validation** in
  `src/shared/validation.ts`. Both are shared by the page and the Worker, so
  what the page shows is what the server charges.
- **Pages** are in `src/pages/`, routes in `src/App.tsx` (react-router).
  Components live in `src/components/`; the cart, saved dishes and orders
  store is `src/lib/store.tsx`.

### Worker routes (`src/worker/index.ts`)

| Route | Does | Returns |
| --- | --- | --- |
| `GET /api/health` | Health check | `200 { ok: true }` |
| `GET /api/menu` | Dishes with live prices | `200` |
| `POST /api/promo` | Checks a code against a cart | `200` with the discount, `422` with the reason |
| `POST /api/orders` | Validates and prices an order | `201` with a reference and the server's quote, `422` with `fieldErrors` |
| `POST /api/reviews`, `/api/contact`, `/api/subscribe` | Form submissions | `201`, or `422` with `fieldErrors` |

A body that is not a JSON object returns `400`; any other `/api/*` path
returns a JSON `404`. Nothing is stored. To take real orders, create a Stripe
Checkout session in `POST /api/orders` (secret key from Sites secrets) and
write orders to a D1 table; connect the forms to email or D1 the same way.

### Tokens (`src/styles.css`)

| Group | Tokens |
| --- | --- |
| Colour | `forest`, `forest-2`, `leaf`, `leaf-2`, `sun`, `sun-2`, `sun-soft`, `lime`, `lime-soft`, `tomato` (fills and display type), `tomato-ink` (small red text), `paper`, `card`, `card-2`, `line`, `line-strong`, `ink`, `muted`, `faint` (decoration only), `on-forest-muted`, `scrim` |
| Type | Outfit from Google Fonts (`index.html`), 400 to 800 |
| Radius | `xs` 10, `sm` 14, `md` 20, `lg` 28, `xl` 40 (squircles); buttons and chips are full pills |
| Shadow | `card`, `float`, `drawer`, `food` |
| Motion | `--duration-fast/base/slow`, `--ease-out`, `--ease-spring`; `float`, `spin-slow`, `pop`, `wiggle`, `ping-soft`, `shimmer`. All non-essential motion stops under reduced motion. |

## Sales platform (internal)

The storefront above is the product we sell. Behind it, the same Worker and
database run the internal sales platform at **`/admin`**: a private dashboard
for selling restaurant websites. Stage 2 ships its foundation only.

- **`/admin`** — dashboard shell (Overview, Leads, Research, Conversations,
  Follow-ups, Demo Studio, Restaurants, Quotations, Orders, Payments, Activity
  Log, Jobs & Failures, Settings). Sections marked with a stage are not built
  yet and say so on the page.
- **Sign in** — one administrator password, checked on the server. There is
  no OIDC provider and no account list: the password lives only in the
  `ADMIN_PASSWORD` secret and is never stored in the repository, the database
  or the client bundle. Wrong attempts are rate-limited (8 per 10 minutes per
  address) and audited without logging what was typed.

### Administrator password

1. In Sites, open **Project settings → Secrets** and add `ADMIN_PASSWORD` with
   a long, unique value. For local development put the same variable in
   `.dev.vars` (never commit it).
2. Open `/admin` and enter that password. The first sign-in provisions a
   single `owner` administrator; later sign-ins reuse that row. A session is a
   signed `forkfast_admin` cookie that expires after 12 hours.
3. Changing `ADMIN_PASSWORD` invalidates every existing session, so rotate it
   to sign all administrators out. An unset variable makes every sign-in
   attempt fail with `503 auth_not_configured` until it is bound.
- **Server code** — `src/server/` (config, database, auth, audit, jobs, routes).
  **UI** — `src/admin/`. The storefront's pages, components, tokens and API
  contracts are untouched.

### Lead management (Stage 3)

Everything a food business needs before a website exists: research, contact,
website status, photographs, provenance and marketing permission. There is one
lead pipeline for burgers, pizza, shawarma, bakeries, cake studios and every
other suitable food business — category is data, not a separate system.

- **`/admin/leads`** — server-side search, filters, sorting and pagination over
  name, town, phone, email and website; status, permission and readiness
  filters; archived leads hidden unless requested.
- **`/admin/leads/new`** and **`/admin/leads/:id/edit`** — one form with sections
  A–F. Drafts save with almost nothing; only qualification and outreach statuses
  require the facts behind them.
- **`/admin/leads/:id`** — everything recorded, plus status changes, research
  notes, permission, attachments and the audit-backed activity history.

| Endpoint | Does |
| --- | --- |
| `GET/POST /api/admin/leads` | List (query, filters, page) / create |
| `GET/PUT /api/admin/leads/:id` | Detail / replace the form fields |
| `POST /api/admin/leads/:id/status` | Change status (readiness rules enforced) |
| `POST /api/admin/leads/:id/archive`, `/restore` | Archive and restore the previous status |
| `POST /api/admin/leads/:id/notes` | Add a research note |
| `POST /api/admin/leads/:id/permission` | Record or withdraw communication permission |
| `POST /api/admin/leads/:id/attachments` | Multipart upload (10 files × 8 MB) |
| `GET /api/admin/leads/:id/attachments/:attachmentId/content` | Private preview/download |
| `GET /api/admin/leads/meta`, `/stats`, `/duplicates` | Categories, statistics, live duplicate check |

**Readiness is enforced on the server.** `qualified` needs a business name, a
location and at least one confirmed WhatsApp number or email. Statuses from
`ready_for_outreach` onward also need documented permission for at least one
channel and no withdrawal. A public phone number or email is never treated as
consent.

**Duplicates** are suggestions, never merges: a shared normalised name, phone,
WhatsApp, email, website domain or a similar name in the same town is reported
with the reason, and the administrator can save anyway when it is genuinely a
different business or branch.

**Attachments** live in the private R2 binding `FILES`, checked by magic bytes
(JPG, PNG, WebP, PDF only), keyed by a random object name and served only
through the authenticated endpoint with `no-store`. No public bucket URL exists.

### Demo Studio categories

**`/admin/demo`** builds a preview website for a lead. The category sets the
starting menu and the colours. You can pick the category in Demo Studio or let
it come from the lead. Menus are starting content and can be edited per preview.
The Burger theme is locked to deep green + gold. All other categories can use
any theme, but start with the one shown here.

| Category | Default theme (primary / accent) | Menu items |
| --- | --- | --- |
| Burger (`burger`) | Deep Green + Golden Yellow (`#1f6f43` / `#f4c430`), locked | Classic Beef Burger, Chicken Burger, Fries, Soda |
| Pizza (`pizza`) | Deep Red + Warm Gold (`#8b1a1a` / `#d4a017`) | Margherita (Medium), Pepperoni (Large), Garlic Bread |
| Chicken / fast food (`chicken`) | Charcoal + Flame Orange (`#2b2b2b` / `#ff6a00`) | Chicken Combo, Chicken Pieces (4), Fries |
| Shawarma (`shawarma`) | Navy + Amber (`#1e3a5f` / `#f59e0b`) | Chicken Shawarma, Beef Shawarma, Fries |
| Nyama choma / BBQ (`nyama-choma`) | Charcoal + Flame Orange (`#2b2b2b` / `#ff6a00`) | Nyama Choma (500g), Chips, Soda |
| Fish / seafood (`fish`) | Deep Teal + Citrus (`#0f5e5e` / `#f5b700`) | Fried Tilapia, Grilled Fish, Fish Fingers |
| Restaurant / takeaway (`restaurant`) | Deep Teal + Citrus (`#0f5e5e` / `#f5b700`) | House Special, Rice and Stew, Soda |
| Bakery (`bakery`) | Chocolate + Sand (`#5a3825` / `#d9c2a3`) | Fresh Bread, Pastry, Cake Slice |
| Cake studio (`cake-studio`) | Chocolate + Sand (`#5a3825` / `#d9c2a3`) | Birthday Cake (1kg), Wedding Cake (tiered) |
| Pastry / cupcake / doughnut (`pastry`) | Chocolate + Sand (`#5a3825` / `#d9c2a3`) | Cupcake, Doughnut, Pastry Box |
| Café / dessert (`cafe`) | Deep Teal + Citrus (`#0f5e5e` / `#f5b700`) | Coffee, Tea, Snack, Dessert |

### AI research and sales intelligence (Stage 4)

Research is deliberate: a lead is never researched automatically. Open a lead
and choose **Start research**, or start one from **`/admin/research`**. The
request becomes a durable `research_jobs` row plus a `research.run` job; a
partial unique index allows only one active request per lead, so repeated
clicks cannot produce duplicate reports.

- **Sources** — the lead record (name, category, location, specialities,
  business model), its research notes, uploaded-file metadata, recorded social
  profiles, and the supplied public website. Up to three extra public URLs can
  be attached to a run. No search engine, directory, map or social page is
  fetched, and nothing is fetched behind a login, CAPTCHA or bot wall.
- **Website audit** — the homepage and up to two same-origin menu/order pages are
  read (≤400 KB, 8 s, identified user agent). Markup signals only: viewport,
  menu wording, prices, cart, checkout, order-online, contact, hours, delivery,
  collection, images. It is not a functional or speed test.
- **Readiness** — `forkfast-readiness-v1`, a weighted checklist (availability
  20, ordering 20, product presentation 15, mobile 10, contact 10, convenience
  10, business-specific fit 15). Every criterion stores its points and the
  evidence. No arbitrary numbers: a score is produced only when evidence
exists, otherwise the report says "not scored".
- **Opportunity** — high / medium / low / insufficient, explained, and kept
  separate from qualification and from communication permission. Administrators
  can override it with a reason; the original assessment is preserved.
- **Unknown website status is preserved.** With no URL and no search provider,
  the report stays "unknown" and states that absence of evidence is not proof
  that no website exists. A manually recorded status is never overwritten.
- **Human review** — findings are labelled fact, inference or missing, with
  confidence and a source. Accept, reject or correct each one; approve, reject or
  request changes on the whole report. Every decision is audited. A refresh
  creates a new version; earlier reports are retained and an older approval is
  marked superseded.
- **Drafts** — WhatsApp, email, follow-up, enquiry response and phone/visit
  talking points, personalised from verified facts. Drafting is not permission:
  when the lead has no recorded permission for a channel, the draft is stored as
  "not authorised for sending" and cannot be approved. The platform has no send
  path in this stage.

**Batch research (optional, off by default).** The AI research page has a
bounded batch mode for an administrator who wants to work through a list. It is
disabled until someone with write access enables it, and it has no scheduler of
its own: a durable `research.batch` job queues **one** research request per
tick, only for leads that have never been researched. The card shows the
expected number of leads before anything starts, the per-batch and daily run
limits, and the estimated AI cost. A batch can be paused, resumed or cancelled;
the pending part of a cancelled batch is never queued, and disabling the
feature pauses every running batch. It cannot create duplicate requests (the
same active-job index guards it), it pauses itself at the daily run limit or
cost cap, and it refuses to create paid OpenAI runs unless an administrator
explicitly allows them. Batch settings live in `system_settings` under
`research.batch`, so they need no deployment to change.

**Engine and what is genuinely live.** The default is the local rules engine
(`AI_PROVIDER=rules`): it reads the evidence above and calls no external AI, so
it costs nothing and sends no business data anywhere. Its reports are real
research over recorded data and supplied HTML, not simulated examples, but they
are **not** live web research: there is no search engine, directory, map or
social-media lookup in this environment. `AI_PROVIDER=openai` with
`OPENAI_API_KEY` enables an optional adapter using the Responses API with the
hosted `web_search` tool and Structured Outputs; it is not enabled by default
and has not been exercised in this environment (no key was added). OpenAI bills
web search at $10 per 1,000 calls plus tokens at model rates;
`AI_INPUT_USD_PER_MTOK` and `AI_OUTPUT_USD_PER_MTOK` turn tokens into the stored
estimate. Usage rows store provider, model, requests, tokens and estimated USD
micros, never prompts. A language model on its own has no live web access; only
a provider with an enabled search tool does.

| Endpoint | Does |
| --- | --- |
| `GET /api/admin/research` | Queue, statistics, unresearched leads, engine status |
| `POST /api/admin/research/leads/:leadId` | Start (or refresh) research; 409 while active |
| `GET /api/admin/research/:jobId` | Job, current report and earlier versions |
| `POST /api/admin/research/:jobId/retry` | Retry a failed run without duplicating it |
| `POST /api/admin/research/reports/:id/review` | Approve, reject or request changes |
| `POST /api/admin/research/reports/:id/findings/:findingId/review` | Accept/reject/correct a finding |
| `POST /api/admin/research/reports/:id/override` | Override opportunity with a reason |
| `POST /api/admin/research/reports/:id/drafts/:draftId` | Edit or approve a draft (permission enforced) |
| `GET /api/admin/research/usage` | Aggregate AI usage and estimate |
| `GET /api/admin/research/batch` | Batch settings, expected leads, limits, active batch |
| `PUT /api/admin/research/batch/settings` | Enable/disable and set the limits (off by default) |
| `POST /api/admin/research/batch/start` | Start a bounded batch (409 while disabled or blocked) |
| `POST /api/admin/research/batch/:id/pause`, `/resume`, `/cancel` | Control a batch |

Research runs through `POST /api/internal/tick`, so `JOBS_TICK_SECRET` and an
external scheduler are required for jobs to execute. Without them the request
stays queued, visibly, and never silently spends money. The endpoint is the only
way work runs: a batch does not change that, it only adds `research.batch` jobs
to the same queue.

### Email communication (Stage 5)

Email lives inside the existing dashboard at **`/admin/email`**. It writes to the
same leads, research reports and audit log; there is no second CRM and no second
application. Manual composition works with no AI provider and no approved
research report, so email is never blocked by Prompt 4's open items.

**Architecture.** `src/server/email/provider.ts` is the only place a provider is
called. It defines one transport (`resend`) plus an explicit `test` simulation;
adding Postmark, Brevo or SES later means adding an adapter, not changing the
dashboard. `src/server/email/service.ts` holds the business rules,
`repository.ts` the SQL, `settings.ts` the sender identity and domain state, and
`src/server/routes/email.ts` / `email-public.ts` the API. Approved sends run as
durable `email.send` jobs and follow-ups as `email.followup` jobs, so they get
the same leases, retries and idempotency as research.

**Provider comparison (published rates, checked December 2026).**

| Provider | Sending price | Free tier | Inbound + events |
| --- | --- | --- | --- |
| Resend | Pro $20/mo for 50,000; overage $0.90/1,000 | 3,000/mo, 100/day | Inbound on all plans, delivery/bounce/complaint webhooks |
| Postmark | Basic $15/mo for 10,000; Pro $16.50/mo | 100/mo developer | Inbound only on Pro/Platform; strong delivery webhooks |
| Brevo | Free tier then paid tiers | 300/day free | Inbound parsing exists but plan details must be verified before relying on it |
| Amazon SES | $0.16/1,000 (Essentials) or $0.10/1,000 | No permanent free tier (new-account credits) | Inbound is a separate Mail Manager charge; no turnkey inbound webhook |

**Recommendation: Resend**, configured but not activated. It is the cheapest
option that includes both an API, inbound email and delivery/bounce/complaint
webhooks on the free tier, and its free 100/day limit is comfortably above a
manual, permission-first outreach process. Postmark is the reliability upgrade
once volume or deliverability matters; SES is cheapest at scale but needs more
moving parts (Mail Manager, event destinations, IAM). No account, key,
subscription or real send has been created or authorised.

**Sender and domain.** Sender name, sender email, Reply-To, sending domain,
inbound address, signature, language, timezone and daily limit are editable in
**Settings & usage**. No domain is hardcoded. Domain state is one of *not
configured*, *incomplete*, *awaiting DNS verification*, *verified* or
*suspended*; sending is refused unless it is *verified*. The UI shows SPF, DKIM,
DMARC and inbound MX guidance and says plainly that nothing is verified until
the records exist. In the `test` provider, verification is explicitly labelled
as not having checked DNS.

**Permission and send gates.** Every send re-checks, server-side: the business
exists and is not archived; the recipient is a recorded address for that
business; email contact permission is recorded and not withdrawn; the recipient
is not suppressed; the message is approved; the conversation is open; the sender
domain is verified; the provider is configured; and the daily limit has room.
The API returns the individual checks, and the browser cannot bypass them by
editing a request. A public email address is never treated as consent. Test
sends only go to `EMAIL_TEST_RECIPIENT` and never to the business.

**Threading and inbound mail.** Messages store `Message-ID`, `In-Reply-To` and
`References`; a reply is matched by those headers first. A Resend
`email.received` webhook carries only metadata (`email_id`, from, to[], subject,
`message_id`), so the handler fetches the full message from
`GET /emails/receiving/{email_id}` with `EMAIL_API_KEY` **before** recording the
event; if the fetch fails it returns a retryable 502/503 and Resend redelivers,
so the reply is not lost. Raw provider HTML is never stored or rendered; the
plain-text body is what the inbox shows. `EMAIL_API_BASE_URL` may override the
Resend API base for a local QA stub only; the app ignores it unless
`APP_ENV=development`, and it is unset in production. Without them, a reply
is matched only when the sender address maps to exactly one contact row and one
conversation; anything ambiguous or unknown goes to **Unmatched replies** for a
person to link or discard. Subject lines are never used as the sole match. The
provider webhook verifies Resend's Svix signature (or the generic HMAC used by
the simulation) against the raw body, with a replay window, and stores each
provider event id once. Inbound mail cancels pending follow-ups, marks the
conversation replied and unread, and runs a deterministic keyword classifier
(interested, demo, pricing, meeting, not now, wrong contact, opt-out, unclear)
with a confidence. It is rule-based, not an AI provider, and is always marked
for human review. No reply is ever sent automatically.

**Drafts.** A draft can be manual or prepared from an approved research report.
The research path uses the report's approved email draft when present, otherwise
it assembles a category-specific message (pizza, shawarma, bakery, ready-made
cake studio, custom cake studio) from verified report sections. It never invents
prices, reviews, customer numbers or claims of a website review. AI-prepared and
manual drafts are both editable and both require explicit approval. If no
approved report exists, the endpoint returns `research_required` and manual
composition still works.

**Follow-ups.** A follow-up starts as an editable draft plus an
`awaiting_approval` row. Approval queues a durable job at the scheduled time.
Defaults are 3 days after the first email and 7 after the second, weekdays only,
08:00–18:00 East Africa Time, at least 48 hours apart, maximum three attempts.
Weekend/out-of-hours times move to the next working window. A reply, opt-out,
hard bounce, complaint or withdrawn permission cancels or pauses pending
follow-ups; a cancelled one is never reactivated automatically. If the scheduler
is not configured, follow-ups stay visibly queued and the UI explains why.

**Suppression and unsubscribe.** `email_suppressions` is the central list:
one-click unsubscribe, reply keywords (STOP, UNSUBSCRIBE, REMOVE ME, DO NOT
CONTACT, natural-language opt-outs), hard bounces, complaints and explicit
administrator suppression. The public unsubscribe link carries an HMAC token,
needs no account, records an audit entry and cancels follow-ups. Suppression is
never removed automatically; only an explicit audited administrator action can
remove one. Every message carries a compliance footer at send time.

**Delivery events.** `accepted` means the provider took the message; only a
signed `delivered` webhook moves a message to `delivered`. Deferred, soft
bounce, hard bounce, complaint, rejected and failed events are stored with their
event id and timestamp. Hard bounces and complaints suppress the address and
cancel follow-ups. Duplicate webhooks are acknowledged but not reprocessed, and
a retried send job never sends a message the provider already accepted.

**Security.** Admin session + write-role + same-origin checks on every mutation;
webhook signature verification; HMAC unsubscribe tokens; header injection is
stripped from subject, addresses and threading headers; bodies are stored as
plain text and HTML is escaped; secrets (API key, webhook secret, unsubscribe
secret) are Worker secrets, never in the database, audit log or browser; the
audit log records who created, edited, approved, rejected and sent a message,
its provider id and status. Inbound email is treated as untrusted data.

| Endpoint | Does |
| --- | --- |
| `GET /api/admin/email` | Settings, provider/domain state, DNS guidance, usage |
| `PUT /api/admin/email/settings` | Sender identity, limits, follow-up policy |
| `POST /api/admin/email/settings/domain` | Verify / suspend / reset domain state |
| `GET /api/admin/email/inbox`, `/sent`, `/drafts`, `/followups`, `/unmatched`, `/suppressions` | Lists |
| `POST /api/admin/email/messages` | Create a manual draft |
| `POST /api/admin/email/drafts/from-research` | Prepare a draft from approved research |
| `PUT /api/admin/email/messages/:id` | Edit a draft |
| `POST /api/admin/email/messages/:id/approve`, `/reject`, `/send`, `/test-send`, `/retry` | Review and delivery |
| `POST /api/admin/email/conversations/:id/reply`, `/notes`, `/followups`, `/archive`, `/reopen`, `/read`, `/assign` | Conversation actions |
| `POST /api/admin/email/followups/:id/approve`, `/pause`, `/cancel` | Follow-up control |
| `POST /api/internal/email/events` | Signed provider webhook (inbound + delivery) |
| `GET /api/email/unsubscribe?email=…&token=…` | One-click unsubscribe page |

Email adds migration **v6** (`email_settings`, `email_contacts`,
`email_conversations`, `email_messages`, `email_events`, `email_suppressions`,
`email_followups`, `email_unmatched`). It adds no new public storefront route
and changes no Stage 1–4 behaviour.

**What is not live.** No Resend account, API key, domain or DNS record has been
created, and nothing has been sent to a real business. The test suite and local
UI use the simulation provider: provider acceptance is recorded, delivery is
never claimed, and no email leaves the machine. The deployed preview still runs
Stage 3 code and has not been redeployed. The external scheduler is not
configured in the deployment, so approved sends and follow-ups would wait in the
queue there. Live inbound handling is implemented: a metadata-only `email.received`
webhook is followed by a server-side fetch of the received email, and the reply
lands in the inbox once `EMAIL_API_KEY` is a real key. It was tested against a
local Resend stub (wrong-key and missing-key paths return retryable errors and
store nothing), not against a live Resend account. The remaining blockers
before real outreach are the account, key, verified domain and DNS records.

### Ordering, renewals and maintenance (Prompt 17)

Purchased websites now have a real ordering flow built on the existing
customer website, onboarding, MegaPay and job records. Migration **v18** adds
`restaurant_menu_items`, `restaurant_settings`, `restaurant_orders`,
`restaurant_order_items`, `restaurant_order_events` and `subscription_invoices`.

- **Live site ordering** — a launched website (`/site/:ref` or its subdomain)
  seeds its menu from onboarding data and shows a working cart and checkout.
  Public APIs: `GET /api/public/sites/:ref/menu`,
  `POST /api/public/sites/:ref/orders`, `GET /api/public/sites/:ref/orders/:id?token=`
  and `POST /api/public/sites/:ref/orders/:id/pay`. Prices are always calculated
  on the server from stored menu items; the browser never sends totals.
- **Restaurant payment** — food orders are paid only by an explicit customer
  action through that restaurant's own MegaPay connection (encrypted key).
  Verified webhooks or transaction checks mark the order paid; the merchant
  cannot set payment status from the browser. Failed or cancelled payments
  leave the order unpaid.
- **Merchant management** (customer session token): menu item create/edit/
  delete, order settings (delivery, collection, fees, minimum order, delivery
  areas, hours), order list and status transitions, billing, and maintenance.
  Endpoints live under `/api/public/customers/websites/:id/...`.
- **Pricing** — a fresh database now defaults to **KSh 3,000 setup + KSh 5,000
  monthly = KSh 8,000 initial**, lifetime **KSh 30,000**, and no extra monthly
  maintenance fee (basic maintenance is included for monthly customers).
  Pricing edits are audited and copied into each purchase's price snapshot.
- **Renewals** — the daily `subscriptions.renewals` job only creates invoices
  and reminder records inside the 3-day window and applies the 7-day grace
  period (then suspension, data preserved). It never starts an STK Push. The
  customer chooses **Pay Now**, which calls the platform MegaPay connection;
  lifetime purchases have no subscription row and are never billed or suspended.
- **Maintenance** — monthly requests are included (KSh 0). Lifetime requests
  are KSh 500 each and cannot start until the customer approves the charge and
  pays it. Major development stays separately quoted via service quotations.
- **Burger lock** — the burger template is locked to Deep Green + Golden Yellow;
  other categories can pick any of the six approved themes without changing layout.

The full Prompt 17 audit, acceptance matrix and known gaps are in
[`docs/prompt17-report.md`](docs/prompt17-report.md).

### Database and migrations

D1 is the database (`wrangler.jsonc` for local dev; Sites injects the hosted
binding on deploy). Migrations live in `src/server/db/migrations.ts` and are
versioned, checksummed and applied as one atomic batch each. They apply
automatically on the first admin request; an owner can also run them from
**Settings → Run migrations**, and `GET /api/health/db` reports status.
Never edit a shipped migration — append a new version instead.

### Backup, restore and rollback

Daily verified backups run through the job queue. Operators can find the
retention policy, the restore procedure (including the explicit confirmation
for a non-empty database) and the rollback steps in
[`docs/backup-restore.md`](docs/backup-restore.md).

### Background jobs

`jobs` + `job_attempts` rows with idempotency keys, expiring worker leases and
exponential retries. The Worker runs due jobs from two places:

- **Cron trigger** — `wrangler.jsonc` sets `triggers.crons` to `*/1 * * * *`
  (every minute, UTC). Cloudflare calls the Worker's `scheduled()` handler in
  `src/worker/index.ts`. The handler applies migrations, runs due jobs (limit
  10), records a `system.cron_tick` audit entry, and queues the autonomous
  scheduler when the engine is enabled. No external scheduler is needed.
- **Manual tick** — `POST /api/internal/tick` with
  `Authorization: Bearer $JOBS_TICK_SECRET` (or `X-Tick-Secret`). Without the
  secret the endpoint is disabled.

Failed jobs are visible at `/admin/jobs` and can be retried there.

### Environment

| Variable | Purpose |
| --- | --- |
| `DB` | D1 binding (injected by Sites) |
| `FILES` | Private R2 binding for lead attachments (injected by Sites) |
| `ADMIN_PASSWORD` | Administrator password (secret; required for `/admin`) |
| `ADMIN_EMAILS` | Optional: email given to the provisioned owner (defaults to `admin@forkfast.local`) |
| `AI_PROVIDER` | `rules` (default, no external AI) or `openai` |
| `AI_MODEL`, `OPENAI_API_KEY` | Optional OpenAI engine configuration; key is server-side only |
| `AI_INPUT_USD_PER_MTOK`, `AI_OUTPUT_USD_PER_MTOK` | Optional cost-estimate inputs |
| `APP_ORIGIN`, `APP_ENV` | Origin used for cookie `Secure` and CSRF checks |
| `JOBS_TICK_SECRET` | Enables the scheduler endpoint |
| `EMAIL_API_KEY` | Resend API key (secret; absent means live sending is blocked) |
| `EMAIL_WEBHOOK_SECRET` | Verifies provider webhooks (Svix `whsec_…`) |
| `EMAIL_UNSUBSCRIBE_SECRET` | Signs one-click unsubscribe links; falls back to the webhook secret |
| `EMAIL_TEST_RECIPIENT` | The only address a test send may go to |
| `BUSINESS_TIMEZONE`, `SALES_CURRENCY` | Defaults: `Africa/Nairobi`, `KES` |

See `.dev.vars.example`. Secrets belong in the deployment's secret store, never
in the repo or the client bundle. The storefront demo now uses KES pricing and
Nairobi contact details; AI cost estimates remain in USD because providers bill
in USD.

### Tests

```sh
npm test           # migrations, auth/authz, admin route protection, audit,
                   # job idempotency/retries, leads (create/edit/drafts/
                   # duplicates/permissions/readiness/search/attachments),
                   # the full research pipeline for pizza, shawarma, bakery and
                   # cake studios (ready-made and made-to-order), batch controls
                   # and limits, email drafts/approval/permission/suppression/
                   # domain gates, simulated acceptance, delivery/bounce/complaint
                   # events, inbound matching and unmatched replies, unsubscribe,
                   # follow-ups, duplicate webhooks and retry safety, audit,
                   # tenant resolution, API contract, design tokens
                   # — against real local D1 and an in-memory R2 stand-in
npm run typecheck
npm run build
```

The `hov:`, `foc:` and `prs:` variants also respond to a `data-force`
attribute, which is how the style guide pins hover, focus and pressed states
on the real components.
