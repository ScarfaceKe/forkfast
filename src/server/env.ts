// Bindings and configuration the Worker can see. Everything optional here is
// optional at runtime: the public storefront must keep working when the sales
// platform is not configured (no D1, no sign-in client), and the admin routes
// answer with a clear 503 instead of crashing.
export interface Env {
  ASSETS: Fetcher
  /** D1 database for the admin/sales platform. Injected by Sites on deploy. */
  DB?: D1Database
  /** Private R2 bucket for lead attachments. Never served as a public URL. */
  FILES?: R2Bucket
  /** Administrator password. Server-side secret; never sent to the browser. */
  ADMIN_PASSWORD?: string
  /** Canonical origin of the deployment. Injected by Sites; never derived from Host. */
  APP_ORIGIN?: string
  /** development | preview | production. Inferred from APP_ORIGIN when absent. */
  APP_ENV?: string
  /** Optional email recorded on the administrator profile (label only). */
  ADMIN_EMAILS?: string
  /** Shared secret for POST /api/internal/tick. Server-side only. */
  JOBS_TICK_SECRET?: string
  /** Legacy selector kept for compatibility: `rules` or `openai`. External AI now routes through the central Gemini/Groq router. */
  AI_PROVIDER?: string
  /** Model override for the configured provider. */
  AI_MODEL?: string
  /** Optional vision model override for screenshot OCR and image understanding. */
  AI_VISION_MODEL?: string
  /** Legacy OpenAI key; no longer used for AI calls (all calls use the central free-only router). */
  OPENAI_API_KEY?: string
  /** Google Gemini API key for the primary free-tier AI provider. Secret; never exposed. */
  GOOGLE_GEMINI_KEY?: string
  /** Groq API key for the automatic free-tier fallback provider. Secret; never exposed. */
  GROQ_API_KEY?: string
  /**
   * Owner confirmation that the Gemini AI Studio project has no billing account
   * linked (free tier only). Without this explicit "true", Gemini requests are
   * blocked to prevent unintended charges.
   */
  GEMINI_FREE_TIER_CONFIRMED?: string
  /** Confirmed free-plan status for Groq (verified from free-plan response headers). */
  GROQ_FREE_TIER_CONFIRMED?: string
  /** Optional pricing inputs for cost estimates, USD per million tokens. */
  AI_INPUT_USD_PER_MTOK?: string
  AI_OUTPUT_USD_PER_MTOK?: string
  BUSINESS_TIMEZONE?: string
  SALES_CURRENCY?: string
  /** Provider API key. Presence enables live sending; never exposed. */
  EMAIL_API_KEY?: string
  /** Shared secret used to verify inbound/delivery webhooks. */
  EMAIL_WEBHOOK_SECRET?: string
  /** Secret for one-click unsubscribe links; falls back to the webhook secret. */
  EMAIL_UNSUBSCRIBE_SECRET?: string
  /** Internal address allowed to receive test sends. */
  EMAIL_TEST_RECIPIENT?: string
  /**
   * QA/live-test override for the Resend API base URL. Unset in production;
   * the adapter always defaults to https://api.resend.com. Exists so a local
   * stub can stand in for Resend while testing inbound handling end to end.
   */
  EMAIL_API_BASE_URL?: string
  /** Base URL of the separate Baileys Node.js service. Empty disables WhatsApp. */
  WHATSAPP_SERVICE_URL?: string
  /** Shared secret for server-to-server calls between My Restaurant and the Baileys service. */
  WHATSAPP_SERVICE_SECRET?: string
  /** Maximum inbound media size in bytes the service may push (default 5 MB). */
  WHATSAPP_MEDIA_MAX_BYTES?: string
  /** M-Pesa/Daraja consumer key. Presence enables M-Pesa checkout. */
  MPESA_CONSUMER_KEY?: string
  /** M-Pesa/Daraja consumer secret. */
  MPESA_CONSUMER_SECRET?: string
  /** M-Pesa business shortcode. */
  MPESA_SHORTCODE?: string
  /** M-Pesa passkey. */
  MPESA_PASSKEY?: string
  /** Public callback URL for M-Pesa results. */
  MPESA_CALLBACK_URL?: string
  /** sandbox or production. */
  MPESA_ENV?: string
  /** When true, simulate payments without calling Safaricom (tests/dev only). */
  MPESA_TEST_MODE?: string
  /** Optional shared secret appended to the Safaricom callback URL/header. */
  MPESA_CALLBACK_SECRET?: string
  /** Required key for encrypting merchant MegaPay API keys at rest (32+ chars). */
  MEGAPAY_ENCRYPTION_KEY?: string
  /** Optional HMAC secret for verifying MegaPay webhook callbacks. */
  MEGAPAY_WEBHOOK_SECRET?: string
  /** Explicitly allows the simulated OTP to be returned in test environments only. */
  OTP_TEST_MODE?: string
}
