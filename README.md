# Food ordering

Forkfast: a fast-food ordering site. The home page opens on a deep green hero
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
  - `PROMO_CODES`: `FIRSTBITE` (20% off over $15), `FREESHIP` (free delivery
    over $20) and `FEAST10` ($10 off over $50).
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

The `hov:`, `foc:` and `prs:` variants also respond to a `data-force`
attribute, which is how the style guide pins hover, focus and pressed states
on the real components.
