// Versioned, ordered migrations. Each statement runs on its own (D1 rejects
// multiple statements in one prepared statement); a migration is applied as a
// single atomic batch together with its schema_migrations row.
//
// Rules for adding one: never edit a shipped migration, append a new version.
// The checksum of every applied migration is verified on each startup, so an
// edited historical migration is reported as drift instead of being ignored.

export interface Migration {
  version: number
  name: string
  statements: string[]
}

export const MIGRATIONS: Migration[] = [
  {
    version: 1,
    name: 'foundation',
    statements: [
      `CREATE TABLE IF NOT EXISTS schema_migrations (
        version INTEGER PRIMARY KEY,
        name TEXT NOT NULL,
        checksum TEXT NOT NULL,
        applied_at TEXT NOT NULL
      )`,

      // --- Administrators ---------------------------------------------------
      `CREATE TABLE IF NOT EXISTS admins (
        id TEXT PRIMARY KEY,
        auth_subject TEXT NOT NULL UNIQUE,
        email TEXT NOT NULL,
        display_name TEXT,
        role TEXT NOT NULL DEFAULT 'admin' CHECK (role IN ('owner', 'admin', 'viewer')),
        status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended')),
        created_at TEXT NOT NULL,
        created_by TEXT,
        last_seen_at TEXT
      )`,
      `CREATE UNIQUE INDEX IF NOT EXISTS admins_email_unique ON admins (lower(email))`,
      `CREATE INDEX IF NOT EXISTS admins_status ON admins (status)`,

      // Sign-in history. The session cookie itself is managed by the auth SDK;
      // suspending an administrator is what revokes access.
      `CREATE TABLE IF NOT EXISTS admin_signins (
        id TEXT PRIMARY KEY,
        admin_id TEXT NOT NULL REFERENCES admins (id) ON DELETE CASCADE,
        signed_in_at TEXT NOT NULL,
        last_seen_at TEXT NOT NULL,
        user_agent TEXT,
        ip_hash TEXT
      )`,
      `CREATE INDEX IF NOT EXISTS admin_signins_admin ON admin_signins (admin_id, signed_in_at DESC)`,

      // --- Audit log (append-only) -----------------------------------------
      `CREATE TABLE IF NOT EXISTS audit_log (
        id TEXT PRIMARY KEY,
        actor_admin_id TEXT,
        actor_email TEXT,
        action TEXT NOT NULL,
        entity_type TEXT,
        entity_id TEXT,
        outcome TEXT NOT NULL DEFAULT 'success' CHECK (outcome IN ('success', 'failure', 'denied')),
        metadata TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(metadata)),
        ip_hash TEXT,
        user_agent TEXT,
        created_at TEXT NOT NULL
      )`,
      `CREATE INDEX IF NOT EXISTS audit_log_created ON audit_log (created_at DESC)`,
      `CREATE INDEX IF NOT EXISTS audit_log_entity ON audit_log (entity_type, entity_id)`,
      `CREATE INDEX IF NOT EXISTS audit_log_actor ON audit_log (actor_admin_id, created_at DESC)`,
      `CREATE INDEX IF NOT EXISTS audit_log_action ON audit_log (action, created_at DESC)`,
      // No administrator can rewrite history through the API, and the database
      // refuses it too.
      `CREATE TRIGGER IF NOT EXISTS audit_log_is_append_only_update
        BEFORE UPDATE ON audit_log
        BEGIN SELECT RAISE(ABORT, 'audit_log is append-only'); END`,
      `CREATE TRIGGER IF NOT EXISTS audit_log_is_append_only_delete
        BEFORE DELETE ON audit_log
        BEGIN SELECT RAISE(ABORT, 'audit_log is append-only'); END`,

      // --- Background jobs --------------------------------------------------
      `CREATE TABLE IF NOT EXISTS jobs (
        id TEXT PRIMARY KEY,
        type TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'running', 'succeeded', 'failed', 'canceled')),
        priority INTEGER NOT NULL DEFAULT 100,
        payload TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(payload)),
        idempotency_key TEXT,
        attempts INTEGER NOT NULL DEFAULT 0,
        max_attempts INTEGER NOT NULL DEFAULT 5,
        run_at TEXT NOT NULL,
        locked_at TEXT,
        locked_by TEXT,
        lock_expires_at TEXT,
        last_error TEXT,
        result TEXT,
        created_by TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        finished_at TEXT
      )`,
      `CREATE UNIQUE INDEX IF NOT EXISTS jobs_idempotency_key ON jobs (idempotency_key) WHERE idempotency_key IS NOT NULL`,
      `CREATE INDEX IF NOT EXISTS jobs_due ON jobs (status, run_at)`,
      `CREATE INDEX IF NOT EXISTS jobs_type ON jobs (type, created_at DESC)`,

      `CREATE TABLE IF NOT EXISTS job_attempts (
        id TEXT PRIMARY KEY,
        job_id TEXT NOT NULL REFERENCES jobs (id) ON DELETE CASCADE,
        attempt INTEGER NOT NULL,
        worker TEXT,
        status TEXT NOT NULL CHECK (status IN ('running', 'succeeded', 'failed')),
        started_at TEXT NOT NULL,
        finished_at TEXT,
        duration_ms INTEGER,
        error TEXT
      )`,
      `CREATE INDEX IF NOT EXISTS job_attempts_job ON job_attempts (job_id, attempt)`,

      // --- Settings ---------------------------------------------------------
      `CREATE TABLE IF NOT EXISTS system_settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL CHECK (json_valid(value)),
        updated_at TEXT NOT NULL,
        updated_by TEXT
      )`,

      // --- Tenant foundation ------------------------------------------------
      // Minimal on purpose: identity and routing only. Branding, menus, orders
      // and the rest arrive with their own stages.
      `CREATE TABLE IF NOT EXISTS restaurants (
        id TEXT PRIMARY KEY,
        slug TEXT NOT NULL UNIQUE,
        name TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'prospect' CHECK (status IN ('prospect', 'demo', 'active', 'paused', 'archived')),
        currency TEXT NOT NULL DEFAULT 'KES',
        timezone TEXT NOT NULL DEFAULT 'Africa/Nairobi',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      )`,
      `CREATE TABLE IF NOT EXISTS restaurant_domains (
        host TEXT PRIMARY KEY,
        restaurant_id TEXT NOT NULL REFERENCES restaurants (id) ON DELETE CASCADE,
        kind TEXT NOT NULL CHECK (kind IN ('demo', 'custom')),
        is_primary INTEGER NOT NULL DEFAULT 0 CHECK (is_primary IN (0, 1)),
        created_at TEXT NOT NULL
      )`,
      `CREATE INDEX IF NOT EXISTS restaurant_domains_restaurant ON restaurant_domains (restaurant_id)`,
    ],
  },
  {
    version: 2,
    name: 'admin_email_unique_partial',
    // Accounts without an email share the empty string, so the original unique
    // index would let the second email-less administrator create a 500 on their
    // very first sign-in. Emails that do exist stay unique.
    statements: [
      `DROP INDEX IF EXISTS admins_email_unique`,
      `CREATE UNIQUE INDEX IF NOT EXISTS admins_email_unique ON admins (lower(email)) WHERE email <> ''`,
    ],
  },
  {
    version: 3,
    name: 'lead_management',
    statements: [
      // --- Configurable classification --------------------------------------
      // Categories, subcategories and product specialities are rows, not code,
      // so a new food-business category can be added without a deployment.
      `CREATE TABLE IF NOT EXISTS lead_categories (
        slug TEXT PRIMARY KEY,
        label TEXT NOT NULL,
        kind TEXT NOT NULL CHECK (kind IN ('category', 'subcategory', 'speciality')),
        parent_slug TEXT,
        sort_order INTEGER NOT NULL DEFAULT 100,
        active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
        created_at TEXT NOT NULL
      )`,
      `CREATE INDEX IF NOT EXISTS lead_categories_kind ON lead_categories (kind, parent_slug, sort_order)`,

      // --- Leads ------------------------------------------------------------
      // One table for every suitable food business: restaurants, takeaways,
      // bakeries, cake studios. Category is data, never a separate system.
      `CREATE TABLE IF NOT EXISTS leads (
        id TEXT PRIMARY KEY,
        business_name TEXT NOT NULL DEFAULT '',
        name_key TEXT NOT NULL DEFAULT '',
        category TEXT,
        subcategory TEXT,
        description TEXT NOT NULL DEFAULT '',
        business_model TEXT NOT NULL DEFAULT 'unknown' CHECK (business_model IN ('ready_made', 'made_to_order', 'both', 'unknown')),
        offerings TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(offerings)),
        website_status TEXT NOT NULL DEFAULT 'unknown' CHECK (website_status IN ('none', 'has', 'needs_improvement', 'unknown')),
        website_url TEXT,
        website_domain TEXT,
        website_issues TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(website_issues)),
        location TEXT NOT NULL DEFAULT '',
        town TEXT,
        county TEXT,
        shopping_mall TEXT,
        branch TEXT,
        maps_url TEXT,
        status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'new', 'research_pending', 'research_in_progress', 'ready_for_review', 'qualified', 'not_qualified', 'contact_permission_pending', 'ready_for_outreach', 'contacted', 'interested', 'not_interested', 'follow_up', 'converted', 'archived')),
        qualification TEXT NOT NULL DEFAULT 'incomplete' CHECK (qualification IN ('incomplete', 'qualified')),
        outreach_ready INTEGER NOT NULL DEFAULT 0 CHECK (outreach_ready IN (0, 1)),
        sources TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(sources)),
        source_url TEXT,
        verification TEXT NOT NULL DEFAULT 'unverified' CHECK (verification IN ('manual', 'personally_verified', 'supplied_by_business', 'public_source', 'unverified')),
        physically_visited INTEGER NOT NULL DEFAULT 0 CHECK (physically_visited IN (0, 1)),
        contacted INTEGER NOT NULL DEFAULT 0 CHECK (contacted IN (0, 1)),
        priority INTEGER NOT NULL DEFAULT 0,
        archived_at TEXT,
        previous_status TEXT,
        duplicate_of TEXT,
        created_by TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      )`,
      `CREATE INDEX IF NOT EXISTS leads_name_key ON leads (name_key)`,
      `CREATE INDEX IF NOT EXISTS leads_status ON leads (status, updated_at DESC)`,
      `CREATE INDEX IF NOT EXISTS leads_category ON leads (category, subcategory)`,
      `CREATE INDEX IF NOT EXISTS leads_location ON leads (county, town)`,
      `CREATE INDEX IF NOT EXISTS leads_website ON leads (website_status)`,
      `CREATE INDEX IF NOT EXISTS leads_outreach ON leads (outreach_ready, status)`,
      `CREATE INDEX IF NOT EXISTS leads_updated ON leads (updated_at DESC)`,
      `CREATE INDEX IF NOT EXISTS leads_archived ON leads (archived_at)`,

      // Channels are rows so a lead can keep every phone, WhatsApp, email and
      // social profile it has, with both email-only and WhatsApp-only leads
      // supported without a second code path.
      `CREATE TABLE IF NOT EXISTS lead_contact_channels (
        id TEXT PRIMARY KEY,
        lead_id TEXT NOT NULL REFERENCES leads (id) ON DELETE CASCADE,
        kind TEXT NOT NULL CHECK (kind IN ('phone', 'whatsapp', 'email', 'instagram', 'facebook', 'tiktok', 'website')),
        value TEXT NOT NULL,
        normalized TEXT NOT NULL,
        is_primary INTEGER NOT NULL DEFAULT 0 CHECK (is_primary IN (0, 1)),
        verified INTEGER NOT NULL DEFAULT 0 CHECK (verified IN (0, 1)),
        created_at TEXT NOT NULL,
        UNIQUE (lead_id, kind, normalized)
      )`,
      `CREATE INDEX IF NOT EXISTS lead_channels_lead ON lead_contact_channels (lead_id, kind)`,
      `CREATE INDEX IF NOT EXISTS lead_channels_normalized ON lead_contact_channels (kind, normalized)`,

      `CREATE TABLE IF NOT EXISTS lead_contacts (
        id TEXT PRIMARY KEY,
        lead_id TEXT NOT NULL REFERENCES leads (id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        position TEXT,
        phone TEXT,
        email TEXT,
        preferred_channel TEXT,
        created_at TEXT NOT NULL
      )`,
      `CREATE INDEX IF NOT EXISTS lead_contacts_lead ON lead_contacts (lead_id)`,

      `CREATE TABLE IF NOT EXISTS lead_attachments (
        id TEXT PRIMARY KEY,
        lead_id TEXT NOT NULL REFERENCES leads (id) ON DELETE CASCADE,
        category TEXT NOT NULL,
        original_filename TEXT NOT NULL,
        content_type TEXT NOT NULL,
        size_bytes INTEGER NOT NULL,
        storage_key TEXT NOT NULL UNIQUE,
        sha256 TEXT,
        description TEXT,
        uploaded_by TEXT NOT NULL,
        created_at TEXT NOT NULL
      )`,
      `CREATE INDEX IF NOT EXISTS lead_attachments_lead ON lead_attachments (lead_id, created_at DESC)`,

      `CREATE TABLE IF NOT EXISTS lead_notes (
        id TEXT PRIMARY KEY,
        lead_id TEXT NOT NULL REFERENCES leads (id) ON DELETE CASCADE,
        kind TEXT NOT NULL DEFAULT 'research' CHECK (kind IN ('research', 'note')),
        body TEXT NOT NULL,
        source TEXT,
        source_url TEXT,
        author_admin_id TEXT NOT NULL,
        created_at TEXT NOT NULL
      )`,
      `CREATE INDEX IF NOT EXISTS lead_notes_lead ON lead_notes (lead_id, created_at DESC)`,

      // Facts carry their provenance so an unverified observation can never be
      // mistaken for something the business confirmed.
      `CREATE TABLE IF NOT EXISTS lead_facts (
        id TEXT PRIMARY KEY,
        lead_id TEXT NOT NULL REFERENCES leads (id) ON DELETE CASCADE,
        key TEXT NOT NULL,
        value TEXT NOT NULL,
        provenance TEXT NOT NULL DEFAULT 'unverified' CHECK (provenance IN ('manual', 'personally_verified', 'supplied_by_business', 'public_source', 'unverified')),
        source_url TEXT,
        recorded_by TEXT NOT NULL,
        recorded_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        UNIQUE (lead_id, key)
      )`,
      `CREATE INDEX IF NOT EXISTS lead_facts_lead ON lead_facts (lead_id)`,

      // Marketing permission is separate from qualification and from merely
      // having a public phone number or email address.
      `CREATE TABLE IF NOT EXISTS lead_permissions (
        lead_id TEXT PRIMARY KEY REFERENCES leads (id) ON DELETE CASCADE,
        status TEXT NOT NULL DEFAULT 'not_obtained' CHECK (status IN ('not_obtained', 'email', 'whatsapp', 'phone', 'multiple', 'do_not_contact')),
        channels TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(channels)),
        obtained_at TEXT,
        method TEXT,
        evidence TEXT,
        obtained_by TEXT,
        withdrawn_at TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      )`,

      `INSERT OR IGNORE INTO lead_categories (slug, label, kind, parent_slug, sort_order, created_at) VALUES
        ('burger_restaurant', 'Burger restaurant', 'category', NULL, 10, '2026-12-03T00:00:00.000Z'),
        ('pizza_restaurant', 'Pizza restaurant', 'category', NULL, 20, '2026-12-03T00:00:00.000Z'),
        ('fried_chicken', 'Fried chicken', 'category', NULL, 30, '2026-12-03T00:00:00.000Z'),
        ('grilled_chicken', 'Grilled chicken', 'category', NULL, 40, '2026-12-03T00:00:00.000Z'),
        ('shawarma', 'Shawarma', 'category', NULL, 50, '2026-12-03T00:00:00.000Z'),
        ('fast_food', 'Fast food', 'category', NULL, 60, '2026-12-03T00:00:00.000Z'),
        ('restaurant', 'General restaurant', 'category', NULL, 70, '2026-12-03T00:00:00.000Z'),
        ('takeaway', 'Takeaway', 'category', NULL, 80, '2026-12-03T00:00:00.000Z'),
        ('nyama_choma', 'Nyama choma', 'category', NULL, 90, '2026-12-03T00:00:00.000Z'),
        ('barbecue', 'Barbecue', 'category', NULL, 100, '2026-12-03T00:00:00.000Z'),
        ('bakery', 'Bakery', 'category', NULL, 110, '2026-12-03T00:00:00.000Z'),
        ('cake_shop', 'Cake shop', 'category', NULL, 120, '2026-12-03T00:00:00.000Z'),
        ('cake_studio', 'Cake studio', 'category', NULL, 130, '2026-12-03T00:00:00.000Z'),
        ('wedding_cakes', 'Wedding cakes', 'category', NULL, 140, '2026-12-03T00:00:00.000Z'),
        ('birthday_cakes', 'Birthday cakes', 'category', NULL, 150, '2026-12-03T00:00:00.000Z'),
        ('cupcakes', 'Cupcakes', 'category', NULL, 160, '2026-12-03T00:00:00.000Z'),
        ('doughnuts', 'Doughnuts', 'category', NULL, 170, '2026-12-03T00:00:00.000Z'),
        ('pastry', 'Pastry shop', 'category', NULL, 180, '2026-12-03T00:00:00.000Z'),
        ('dessert', 'Dessert shop', 'category', NULL, 190, '2026-12-03T00:00:00.000Z'),
        ('bread', 'Bread business', 'category', NULL, 200, '2026-12-03T00:00:00.000Z'),
        ('cafe', 'Café', 'category', NULL, 210, '2026-12-03T00:00:00.000Z'),
        ('other', 'Other food business', 'category', NULL, 999, '2026-12-03T00:00:00.000Z'),
        ('smash_burgers', 'Smash burgers', 'subcategory', 'burger_restaurant', 10, '2026-12-03T00:00:00.000Z'),
        ('gourmet_burgers', 'Gourmet burgers', 'subcategory', 'burger_restaurant', 20, '2026-12-03T00:00:00.000Z'),
        ('wood_fired_pizza', 'Wood-fired pizza', 'subcategory', 'pizza_restaurant', 10, '2026-12-03T00:00:00.000Z'),
        ('pizza_delivery', 'Pizza delivery', 'subcategory', 'pizza_restaurant', 20, '2026-12-03T00:00:00.000Z'),
        ('broasted_chicken', 'Broasted chicken', 'subcategory', 'fried_chicken', 10, '2026-12-03T00:00:00.000Z'),
        ('charcoal_chicken', 'Charcoal-grilled chicken', 'subcategory', 'grilled_chicken', 10, '2026-12-03T00:00:00.000Z'),
        ('shawarma_grill', 'Shawarma grill', 'subcategory', 'shawarma', 10, '2026-12-03T00:00:00.000Z'),
        ('artisan_bakery', 'Artisan bakery', 'subcategory', 'bakery', 10, '2026-12-03T00:00:00.000Z'),
        ('wholesale_bakery', 'Wholesale bakery', 'subcategory', 'bakery', 20, '2026-12-03T00:00:00.000Z'),
        ('retail_cakes', 'Retail cake shop', 'subcategory', 'cake_shop', 10, '2026-12-03T00:00:00.000Z'),
        ('custom_cake_studio', 'Custom cake studio', 'subcategory', 'cake_studio', 10, '2026-12-03T00:00:00.000Z'),
        ('wedding_cake_studio', 'Wedding cake studio', 'subcategory', 'cake_studio', 20, '2026-12-03T00:00:00.000Z'),
        ('french_pastry', 'French pastry', 'subcategory', 'pastry', 10, '2026-12-03T00:00:00.000Z'),
        ('coffee_shop', 'Coffee shop', 'subcategory', 'cafe', 10, '2026-12-03T00:00:00.000Z'),
        ('cafe_bistro', 'Café bistro', 'subcategory', 'cafe', 20, '2026-12-03T00:00:00.000Z'),
        ('burgers', 'Burgers', 'speciality', NULL, 10, '2026-12-03T00:00:00.000Z'),
        ('pizza', 'Pizza', 'speciality', NULL, 20, '2026-12-03T00:00:00.000Z'),
        ('fried_chicken_speciality', 'Fried chicken', 'speciality', NULL, 30, '2026-12-03T00:00:00.000Z'),
        ('grilled_chicken_speciality', 'Grilled chicken', 'speciality', NULL, 40, '2026-12-03T00:00:00.000Z'),
        ('shawarma_speciality', 'Shawarma', 'speciality', NULL, 50, '2026-12-03T00:00:00.000Z'),
        ('grilled_meat', 'Grilled meat', 'speciality', NULL, 60, '2026-12-03T00:00:00.000Z'),
        ('cakes', 'Cakes', 'speciality', NULL, 70, '2026-12-03T00:00:00.000Z'),
        ('custom_cakes', 'Custom cakes', 'speciality', NULL, 80, '2026-12-03T00:00:00.000Z'),
        ('wedding_cakes_speciality', 'Wedding cakes', 'speciality', NULL, 90, '2026-12-03T00:00:00.000Z'),
        ('birthday_cakes_speciality', 'Birthday cakes', 'speciality', NULL, 100, '2026-12-03T00:00:00.000Z'),
        ('cupcakes_speciality', 'Cupcakes', 'speciality', NULL, 110, '2026-12-03T00:00:00.000Z'),
        ('doughnuts_speciality', 'Doughnuts', 'speciality', NULL, 120, '2026-12-03T00:00:00.000Z'),
        ('pastries', 'Pastries', 'speciality', NULL, 130, '2026-12-03T00:00:00.000Z'),
        ('bread_speciality', 'Bread', 'speciality', NULL, 140, '2026-12-03T00:00:00.000Z'),
        ('desserts', 'Desserts', 'speciality', NULL, 150, '2026-12-03T00:00:00.000Z'),
        ('coffee', 'Coffee', 'speciality', NULL, 160, '2026-12-03T00:00:00.000Z'),
        ('smoothies', 'Smoothies', 'speciality', NULL, 170, '2026-12-03T00:00:00.000Z'),
        ('other_speciality', 'Other food products', 'speciality', NULL, 999, '2026-12-03T00:00:00.000Z')`,
    ],
  },
  {
    version: 4,
    name: 'ai_research',
    statements: [
      // --- Research jobs ----------------------------------------------------
      // The job row is the durable, user-visible research request; the generic
      // `jobs` row is the worker lease that executes it. Keeping both means a
      // retry does not lose the research history or its progress stage.
      `CREATE TABLE IF NOT EXISTS research_jobs (
        id TEXT PRIMARY KEY,
        lead_id TEXT NOT NULL REFERENCES leads (id) ON DELETE CASCADE,
        status TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'running', 'awaiting_review', 'approved', 'rejected', 'failed')),
        request_kind TEXT NOT NULL DEFAULT 'initial' CHECK (request_kind IN ('initial', 'refresh', 'retry')),
        progress_stage TEXT NOT NULL DEFAULT 'queued' CHECK (progress_stage IN ('queued', 'collecting', 'auditing', 'analysing', 'drafting', 'saving', 'done')),
        progress_note TEXT,
        attempts INTEGER NOT NULL DEFAULT 0,
        max_attempts INTEGER NOT NULL DEFAULT 3,
        context TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(context)),
        engine TEXT NOT NULL DEFAULT 'rules',
        error TEXT,
        report_id TEXT,
        requested_by TEXT NOT NULL,
        created_at TEXT NOT NULL,
        started_at TEXT,
        finished_at TEXT,
        updated_at TEXT NOT NULL
      )`,
      // One active research request per lead: repeated clicks cannot start a
      // second run while the first is queued or working.
      `CREATE UNIQUE INDEX IF NOT EXISTS research_jobs_active ON research_jobs (lead_id) WHERE status IN ('queued', 'running')`,
      `CREATE INDEX IF NOT EXISTS research_jobs_lead ON research_jobs (lead_id, created_at DESC)`,
      `CREATE INDEX IF NOT EXISTS research_jobs_status ON research_jobs (status, created_at DESC)`,

      // --- Reports ----------------------------------------------------------
      // Reports are immutable snapshots. Refreshing creates a new version; the
      // earlier report is retained and only marked superseded on approval.
      `CREATE TABLE IF NOT EXISTS research_reports (
        id TEXT PRIMARY KEY,
        job_id TEXT NOT NULL UNIQUE REFERENCES research_jobs (id) ON DELETE CASCADE,
        lead_id TEXT NOT NULL REFERENCES leads (id) ON DELETE CASCADE,
        version INTEGER NOT NULL,
        status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'approved', 'rejected', 'superseded')),
        engine TEXT NOT NULL CHECK (engine IN ('rules', 'openai')),
        provider TEXT NOT NULL,
        model TEXT,
        sections TEXT NOT NULL CHECK (json_valid(sections)),
        website_snapshot TEXT CHECK (website_snapshot IS NULL OR json_valid(website_snapshot)),
        created_at TEXT NOT NULL,
        approved_at TEXT,
        approved_by TEXT,
        UNIQUE (lead_id, version)
      )`,
      `CREATE INDEX IF NOT EXISTS research_reports_lead ON research_reports (lead_id, version DESC)`,
      `CREATE INDEX IF NOT EXISTS research_reports_status ON research_reports (status, created_at DESC)`,

      `CREATE TABLE IF NOT EXISTS research_sources (
        id TEXT PRIMARY KEY,
        report_id TEXT NOT NULL REFERENCES research_reports (id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        url TEXT,
        source_type TEXT NOT NULL CHECK (source_type IN ('official_website', 'admin_input', 'admin_document', 'admin_url', 'public_directory', 'social_media', 'search_result', 'other')),
        official INTEGER NOT NULL DEFAULT 0 CHECK (official IN (0, 1)),
        accessed_at TEXT NOT NULL,
        evidence TEXT NOT NULL,
        confidence TEXT NOT NULL CHECK (confidence IN ('low', 'medium', 'high')),
        verified INTEGER NOT NULL DEFAULT 0 CHECK (verified IN (0, 1)),
        created_at TEXT NOT NULL
      )`,
      `CREATE INDEX IF NOT EXISTS research_sources_report ON research_sources (report_id)`,

      `CREATE TABLE IF NOT EXISTS research_findings (
        id TEXT PRIMARY KEY,
        report_id TEXT NOT NULL REFERENCES research_reports (id) ON DELETE CASCADE,
        source_id TEXT REFERENCES research_sources (id) ON DELETE SET NULL,
        section TEXT NOT NULL,
        key TEXT NOT NULL,
        statement TEXT NOT NULL,
        kind TEXT NOT NULL CHECK (kind IN ('fact', 'inference', 'missing')),
        confidence TEXT NOT NULL CHECK (confidence IN ('low', 'medium', 'high')),
        verified INTEGER NOT NULL DEFAULT 0 CHECK (verified IN (0, 1)),
        review_status TEXT NOT NULL DEFAULT 'pending' CHECK (review_status IN ('pending', 'accepted', 'rejected')),
        corrected_value TEXT,
        reviewed_by TEXT,
        reviewed_at TEXT,
        created_at TEXT NOT NULL
      )`,
      `CREATE INDEX IF NOT EXISTS research_findings_report ON research_findings (report_id, section)`,

      `CREATE TABLE IF NOT EXISTS research_assessments (
        report_id TEXT PRIMARY KEY REFERENCES research_reports (id) ON DELETE CASCADE,
        readiness_score INTEGER CHECK (readiness_score IS NULL OR (readiness_score >= 0 AND readiness_score <= 100)),
        criteria TEXT NOT NULL CHECK (json_valid(criteria)),
        opportunity TEXT NOT NULL CHECK (opportunity IN ('high', 'medium', 'low', 'insufficient')),
        opportunity_reason TEXT NOT NULL,
        confidence TEXT NOT NULL CHECK (confidence IN ('low', 'medium', 'high')),
        methodology TEXT NOT NULL,
        insufficient_evidence INTEGER NOT NULL DEFAULT 0 CHECK (insufficient_evidence IN (0, 1)),
        override_opportunity TEXT CHECK (override_opportunity IS NULL OR override_opportunity IN ('high', 'medium', 'low', 'insufficient')),
        override_reason TEXT,
        override_admin_id TEXT,
        override_at TEXT
      )`,

      `CREATE TABLE IF NOT EXISTS research_drafts (
        id TEXT PRIMARY KEY,
        report_id TEXT NOT NULL REFERENCES research_reports (id) ON DELETE CASCADE,
        channel TEXT NOT NULL CHECK (channel IN ('whatsapp', 'email', 'follow_up', 'enquiry_response', 'talking_points')),
        language TEXT NOT NULL DEFAULT 'en',
        body TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'approved', 'not_authorized', 'rejected')),
        permission_channel TEXT,
        permission_required INTEGER NOT NULL DEFAULT 1 CHECK (permission_required IN (0, 1)),
        permission_note TEXT NOT NULL,
        reviewed_by TEXT,
        reviewed_at TEXT,
        created_at TEXT NOT NULL
      )`,
      `CREATE INDEX IF NOT EXISTS research_drafts_report ON research_drafts (report_id, channel)`,

      // --- Human review history ---------------------------------------------
      `CREATE TABLE IF NOT EXISTS research_reviews (
        id TEXT PRIMARY KEY,
        report_id TEXT NOT NULL REFERENCES research_reports (id) ON DELETE CASCADE,
        job_id TEXT NOT NULL,
        admin_id TEXT NOT NULL,
        decision TEXT NOT NULL CHECK (decision IN ('approved', 'rejected', 'changes_requested')),
        reason TEXT,
        created_at TEXT NOT NULL
      )`,
      `CREATE INDEX IF NOT EXISTS research_reviews_report ON research_reviews (report_id, created_at DESC)`,

      // --- AI usage and estimated cost --------------------------------------
      // Costs are stored in USD micros (1e-6 USD) so integer arithmetic stays
      // exact; the rules engine writes zero-cost rows and says so.
      `CREATE TABLE IF NOT EXISTS ai_usage (
        id TEXT PRIMARY KEY,
        job_id TEXT,
        report_id TEXT,
        provider TEXT NOT NULL,
        model TEXT,
        requests INTEGER NOT NULL DEFAULT 0,
        input_tokens INTEGER NOT NULL DEFAULT 0,
        output_tokens INTEGER NOT NULL DEFAULT 0,
        estimated_cost_micros INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL
      )`,
      `CREATE INDEX IF NOT EXISTS ai_usage_created ON ai_usage (created_at DESC)`,
      `CREATE INDEX IF NOT EXISTS ai_usage_report ON ai_usage (report_id)`,
    ],
  },
  {
    version: 5,
    name: 'batch_research',
    statements: [
      // Optional batch research. A batch is a bounded, pausable list of leads
      // that a batch job may research one at a time. The feature is off unless
      // an administrator enables it in system_settings; nothing here starts a
      // run on its own.
      `CREATE TABLE IF NOT EXISTS research_batches (
        id TEXT PRIMARY KEY,
        status TEXT NOT NULL DEFAULT 'running' CHECK (status IN ('running', 'paused', 'cancelled', 'completed')),
        max_leads INTEGER NOT NULL CHECK (max_leads > 0 AND max_leads <= 50),
        advance_seq INTEGER NOT NULL DEFAULT 0,
        note TEXT,
        created_by TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        finished_at TEXT
      )`,
      `CREATE INDEX IF NOT EXISTS research_batches_status ON research_batches (status, created_at DESC)`,

      // `pending` items have not created a research request yet, so pausing or
      // cancelling a batch stops work before it starts. `started` items point at
      // the research request they created.
      `CREATE TABLE IF NOT EXISTS research_batch_items (
        id TEXT PRIMARY KEY,
        batch_id TEXT NOT NULL REFERENCES research_batches (id) ON DELETE CASCADE,
        lead_id TEXT NOT NULL REFERENCES leads (id) ON DELETE CASCADE,
        status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'started', 'skipped', 'cancelled')),
        research_job_id TEXT,
        note TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        UNIQUE (batch_id, lead_id)
      )`,
      `CREATE UNIQUE INDEX IF NOT EXISTS research_batch_items_active ON research_batch_items (lead_id) WHERE status IN ('pending', 'started')`,
      `CREATE INDEX IF NOT EXISTS research_batch_items_batch ON research_batch_items (batch_id, status)`,
    ],
  },

  {
    version: 6,
    name: 'email_communication',
    statements: [
      // Provider-neutral email settings. Credentials are never stored here:
      // the API key and webhook secret live in Worker secrets, and this table
      // only records which provider and sender identity is intended.
      `CREATE TABLE IF NOT EXISTS email_settings (
        id TEXT PRIMARY KEY CHECK (id = 'default'),
        provider TEXT NOT NULL DEFAULT 'resend' CHECK (provider IN ('resend', 'test')),
        from_name TEXT NOT NULL DEFAULT '',
        from_email TEXT NOT NULL DEFAULT '',
        reply_to TEXT NOT NULL DEFAULT '',
        sending_domain TEXT NOT NULL DEFAULT '',
        inbound_address TEXT NOT NULL DEFAULT '',
        signature TEXT NOT NULL DEFAULT '',
        default_language TEXT NOT NULL DEFAULT 'en',
        timezone TEXT NOT NULL DEFAULT 'Africa/Nairobi',
        domain_status TEXT NOT NULL DEFAULT 'not_configured' CHECK (domain_status IN ('not_configured', 'incomplete', 'awaiting_dns', 'verified', 'suspended')),
        domain_verified_at TEXT,
        domain_note TEXT,
        dns_records TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(dns_records)),
        daily_send_limit INTEGER NOT NULL DEFAULT 20 CHECK (daily_send_limit >= 1 AND daily_send_limit <= 200),
        followup_enabled INTEGER NOT NULL DEFAULT 1 CHECK (followup_enabled IN (0, 1)),
        followup_first_days INTEGER NOT NULL DEFAULT 3 CHECK (followup_first_days >= 1 AND followup_first_days <= 30),
        followup_second_days INTEGER NOT NULL DEFAULT 7 CHECK (followup_second_days >= 2 AND followup_second_days <= 60),
        min_followup_hours INTEGER NOT NULL DEFAULT 48 CHECK (min_followup_hours >= 24 AND min_followup_hours <= 336),
        max_attempts INTEGER NOT NULL DEFAULT 3 CHECK (max_attempts >= 1 AND max_attempts <= 3),
        updated_at TEXT NOT NULL,
        updated_by TEXT
      )`,
      `INSERT OR IGNORE INTO email_settings (id, updated_at) VALUES ('default', '2026-12-03T00:00:00.000Z')`,

      // One row per address we write to. A lead may have several; an address
      // is only ever associated with the business it belongs to here.
      `CREATE TABLE IF NOT EXISTS email_contacts (
        id TEXT PRIMARY KEY,
        lead_id TEXT NOT NULL REFERENCES leads (id) ON DELETE CASCADE,
        name TEXT NOT NULL DEFAULT '',
        email TEXT NOT NULL,
        normalized TEXT NOT NULL,
        is_primary INTEGER NOT NULL DEFAULT 0 CHECK (is_primary IN (0, 1)),
        created_at TEXT NOT NULL,
        UNIQUE (lead_id, normalized)
      )`,
      `CREATE INDEX IF NOT EXISTS email_contacts_normalized ON email_contacts (normalized)`,
      `CREATE INDEX IF NOT EXISTS email_contacts_lead ON email_contacts (lead_id)`,

      `CREATE TABLE IF NOT EXISTS email_conversations (
        id TEXT PRIMARY KEY,
        lead_id TEXT NOT NULL REFERENCES leads (id) ON DELETE CASCADE,
        contact_id TEXT REFERENCES email_contacts (id) ON DELETE SET NULL,
        subject TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'replied', 'archived', 'closed')),
        assigned_admin_id TEXT,
        unread INTEGER NOT NULL DEFAULT 0 CHECK (unread >= 0),
        provider_thread_id TEXT,
        last_message_at TEXT,
        last_inbound_at TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      )`,
      `CREATE INDEX IF NOT EXISTS email_conversations_lead ON email_conversations (lead_id, updated_at DESC)`,
      `CREATE INDEX IF NOT EXISTS email_conversations_status ON email_conversations (status, updated_at DESC)`,

      // Messages are immutable once sent. Drafts are editable until approval.
      // `accepted` means the provider took the message; only a delivery event
      // may move it to `delivered`.
      `CREATE TABLE IF NOT EXISTS email_messages (
        id TEXT PRIMARY KEY,
        conversation_id TEXT NOT NULL REFERENCES email_conversations (id) ON DELETE CASCADE,
        direction TEXT NOT NULL CHECK (direction IN ('outbound', 'inbound', 'note')),
        status TEXT NOT NULL CHECK (status IN ('draft', 'pending_approval', 'approved', 'rejected', 'queued', 'sending', 'accepted', 'delivered', 'bounced', 'complained', 'failed', 'received', 'note')),
        from_email TEXT NOT NULL DEFAULT '',
        to_email TEXT NOT NULL DEFAULT '',
        cc_email TEXT,
        subject TEXT NOT NULL DEFAULT '',
        body_text TEXT NOT NULL DEFAULT '',
        body_html TEXT,
        ai_generated INTEGER NOT NULL DEFAULT 0 CHECK (ai_generated IN (0, 1)),
        is_test INTEGER NOT NULL DEFAULT 0 CHECK (is_test IN (0, 1)),
        author_admin_id TEXT,
        approved_by TEXT,
        approved_at TEXT,
        sent_by TEXT,
        provider TEXT,
        provider_message_id TEXT,
        internet_message_id TEXT,
        in_reply_to TEXT,
        references_header TEXT,
        classification TEXT,
        classification_confidence REAL,
        classification_reviewed INTEGER NOT NULL DEFAULT 0 CHECK (classification_reviewed IN (0, 1)),
        error TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        sent_at TEXT,
        delivered_at TEXT
      )`,
      `CREATE UNIQUE INDEX IF NOT EXISTS email_messages_provider_id ON email_messages (provider, provider_message_id) WHERE provider_message_id IS NOT NULL`,
      `CREATE INDEX IF NOT EXISTS email_messages_conversation ON email_messages (conversation_id, created_at ASC)`,
      `CREATE INDEX IF NOT EXISTS email_messages_internet_id ON email_messages (internet_message_id)`,
      `CREATE INDEX IF NOT EXISTS email_messages_status ON email_messages (status, updated_at DESC)`,

      // Every provider event is stored once. The unique index is the
      // idempotency guard: a retried webhook cannot be processed twice.
      `CREATE TABLE IF NOT EXISTS email_events (
        id TEXT PRIMARY KEY,
        provider TEXT NOT NULL,
        provider_event_id TEXT NOT NULL,
        message_id TEXT REFERENCES email_messages (id) ON DELETE SET NULL,
        conversation_id TEXT REFERENCES email_conversations (id) ON DELETE SET NULL,
        type TEXT NOT NULL,
        occurred_at TEXT NOT NULL,
        payload TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(payload)),
        created_at TEXT NOT NULL
      )`,
      `CREATE UNIQUE INDEX IF NOT EXISTS email_events_provider_event ON email_events (provider, provider_event_id)`,
      `CREATE INDEX IF NOT EXISTS email_events_message ON email_events (message_id, created_at DESC)`,

      // Suppression survives unsubscribe, bounce, complaint and manual blocks.
      // It is never removed automatically.
      `CREATE TABLE IF NOT EXISTS email_suppressions (
        id TEXT PRIMARY KEY,
        email TEXT NOT NULL,
        normalized TEXT NOT NULL UNIQUE,
        reason TEXT NOT NULL CHECK (reason IN ('unsubscribe', 'opt_out', 'hard_bounce', 'complaint', 'manual')),
        source TEXT,
        note TEXT,
        created_by TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      )`,

      `CREATE TABLE IF NOT EXISTS email_followups (
        id TEXT PRIMARY KEY,
        conversation_id TEXT NOT NULL REFERENCES email_conversations (id) ON DELETE CASCADE,
        lead_id TEXT NOT NULL REFERENCES leads (id) ON DELETE CASCADE,
        sequence INTEGER NOT NULL CHECK (sequence >= 1 AND sequence <= 3),
        scheduled_at TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'awaiting_approval' CHECK (status IN ('awaiting_approval', 'scheduled', 'paused', 'cancelled', 'sent', 'failed')),
        message_id TEXT REFERENCES email_messages (id) ON DELETE SET NULL,
        note TEXT,
        created_by TEXT,
        approved_by TEXT,
        approved_at TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      )`,
      `CREATE INDEX IF NOT EXISTS email_followups_status ON email_followups (status, scheduled_at)`,
      `CREATE INDEX IF NOT EXISTS email_followups_conversation ON email_followups (conversation_id, sequence)`,

      // Replies that cannot be tied to a lead with confidence wait here for a
      // person. They are never attached automatically.
      `CREATE TABLE IF NOT EXISTS email_unmatched (
        id TEXT PRIMARY KEY,
        provider TEXT NOT NULL,
        provider_message_id TEXT,
        from_email TEXT NOT NULL,
        to_email TEXT NOT NULL DEFAULT '',
        subject TEXT NOT NULL DEFAULT '',
        body_text TEXT NOT NULL DEFAULT '',
        reason TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'linked', 'discarded')),
        conversation_id TEXT REFERENCES email_conversations (id) ON DELETE SET NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      )`,
      `CREATE INDEX IF NOT EXISTS email_unmatched_status ON email_unmatched (status, created_at DESC)`,
    ],
  },
  {
    version: 7,
    name: 'whatsapp_communication',
    statements: [
      `CREATE TABLE IF NOT EXISTS whatsapp_settings (
        id TEXT PRIMARY KEY CHECK (id = 'default'),
        service_url TEXT NOT NULL DEFAULT '',
        service_secret_configured INTEGER NOT NULL DEFAULT 0 CHECK (service_secret_configured IN (0, 1)),
        daily_send_limit INTEGER NOT NULL DEFAULT 50 CHECK (daily_send_limit >= 1 AND daily_send_limit <= 500),
        followup_enabled INTEGER NOT NULL DEFAULT 1 CHECK (followup_enabled IN (0, 1)),
        followup_first_days INTEGER NOT NULL DEFAULT 3 CHECK (followup_first_days >= 1 AND followup_first_days <= 30),
        followup_second_days INTEGER NOT NULL DEFAULT 7 CHECK (followup_second_days >= 2 AND followup_second_days <= 60),
        min_followup_hours INTEGER NOT NULL DEFAULT 48 CHECK (min_followup_hours >= 24 AND min_followup_hours <= 336),
        max_attempts INTEGER NOT NULL DEFAULT 3 CHECK (max_attempts >= 1 AND max_attempts <= 3),
        updated_at TEXT NOT NULL,
        updated_by TEXT
      )`,
      `INSERT OR IGNORE INTO whatsapp_settings (id, updated_at) VALUES ('default', '2026-12-15T00:00:00.000Z')`,

      `CREATE TABLE IF NOT EXISTS whatsapp_connections (
        id TEXT PRIMARY KEY CHECK (id = 'default'),
        status TEXT NOT NULL DEFAULT 'not_connected' CHECK (status IN ('not_connected', 'initialising', 'qr_required', 'awaiting_scan', 'connecting', 'connected', 'reconnecting', 'disconnected', 'logged_out', 'auth_failed', 'error')),
        phone_number TEXT,
        display_name TEXT,
        qr_code TEXT,
        qr_expires_at TEXT,
        last_connected_at TEXT,
        last_incoming_at TEXT,
        last_outgoing_at TEXT,
        last_health_check_at TEXT,
        reconnect_attempts INTEGER NOT NULL DEFAULT 0,
        last_error TEXT,
        service_url TEXT,
        updated_at TEXT NOT NULL
      )`,
      `INSERT OR IGNORE INTO whatsapp_connections (id, updated_at) VALUES ('default', '2026-12-15T00:00:00.000Z')`,

      `CREATE TABLE IF NOT EXISTS whatsapp_contacts (
        id TEXT PRIMARY KEY,
        lead_id TEXT NOT NULL REFERENCES leads (id) ON DELETE CASCADE,
        phone TEXT NOT NULL,
        jid TEXT NOT NULL,
        name TEXT NOT NULL DEFAULT '',
        is_primary INTEGER NOT NULL DEFAULT 0 CHECK (is_primary IN (0, 1)),
        created_at TEXT NOT NULL,
        UNIQUE (lead_id, phone)
      )`,
      `CREATE INDEX IF NOT EXISTS whatsapp_contacts_lead ON whatsapp_contacts (lead_id)`,
      `CREATE INDEX IF NOT EXISTS whatsapp_contacts_phone ON whatsapp_contacts (phone)`,

      `CREATE TABLE IF NOT EXISTS whatsapp_conversations (
        id TEXT PRIMARY KEY,
        lead_id TEXT NOT NULL REFERENCES leads (id) ON DELETE CASCADE,
        contact_id TEXT REFERENCES whatsapp_contacts (id) ON DELETE SET NULL,
        jid TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'replied', 'archived', 'closed')),
        assigned_admin_id TEXT,
        stage TEXT NOT NULL DEFAULT 'new_contact',
        automation_paused INTEGER NOT NULL DEFAULT 0 CHECK (automation_paused IN (0, 1)),
        unread INTEGER NOT NULL DEFAULT 0 CHECK (unread >= 0),
        last_message_at TEXT,
        last_inbound_at TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      )`,
      `CREATE INDEX IF NOT EXISTS whatsapp_conversations_lead ON whatsapp_conversations (lead_id, updated_at DESC)`,
      `CREATE INDEX IF NOT EXISTS whatsapp_conversations_status ON whatsapp_conversations (status, updated_at DESC)`,

      `CREATE TABLE IF NOT EXISTS whatsapp_messages (
        id TEXT PRIMARY KEY,
        conversation_id TEXT NOT NULL REFERENCES whatsapp_conversations (id) ON DELETE CASCADE,
        direction TEXT NOT NULL CHECK (direction IN ('outbound', 'inbound', 'note')),
        status TEXT NOT NULL CHECK (status IN ('draft', 'pending_approval', 'approved', 'rejected', 'queued', 'sending', 'sent', 'delivered', 'read', 'failed', 'received', 'note')),
        from_jid TEXT NOT NULL DEFAULT '',
        to_jid TEXT NOT NULL DEFAULT '',
        body_text TEXT NOT NULL DEFAULT '',
        message_type TEXT NOT NULL DEFAULT 'text' CHECK (message_type IN ('text', 'image', 'document', 'audio', 'video', 'sticker', 'location', 'contact', 'other')),
        media_id TEXT,
        provider_message_id TEXT,
        from_me INTEGER NOT NULL DEFAULT 0 CHECK (from_me IN (0, 1)),
        message_timestamp TEXT,
        ai_generated INTEGER NOT NULL DEFAULT 0 CHECK (ai_generated IN (0, 1)),
        is_test INTEGER NOT NULL DEFAULT 0 CHECK (is_test IN (0, 1)),
        author_admin_id TEXT,
        approved_by TEXT,
        approved_at TEXT,
        sent_by TEXT,
        classification TEXT,
        classification_confidence REAL,
        classification_reviewed INTEGER NOT NULL DEFAULT 0 CHECK (classification_reviewed IN (0, 1)),
        error TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        sent_at TEXT,
        delivered_at TEXT,
        read_at TEXT
      )`,
      `CREATE UNIQUE INDEX IF NOT EXISTS whatsapp_messages_provider_id ON whatsapp_messages (provider_message_id) WHERE provider_message_id IS NOT NULL`,
      `CREATE INDEX IF NOT EXISTS whatsapp_messages_conversation ON whatsapp_messages (conversation_id, created_at ASC)`,
      `CREATE INDEX IF NOT EXISTS whatsapp_messages_status ON whatsapp_messages (status, updated_at DESC)`,

      `CREATE TABLE IF NOT EXISTS whatsapp_media (
        id TEXT PRIMARY KEY,
        message_id TEXT REFERENCES whatsapp_messages (id) ON DELETE CASCADE,
        file_name TEXT NOT NULL DEFAULT '',
        content_type TEXT NOT NULL DEFAULT '',
        size_bytes INTEGER NOT NULL DEFAULT 0,
        storage_key TEXT NOT NULL,
        sha256 TEXT,
        created_at TEXT NOT NULL
      )`,
      `CREATE INDEX IF NOT EXISTS whatsapp_media_message ON whatsapp_media (message_id)`,

      `CREATE TABLE IF NOT EXISTS whatsapp_unmatched (
        id TEXT PRIMARY KEY,
        from_jid TEXT NOT NULL,
        from_phone TEXT NOT NULL DEFAULT '',
        body_text TEXT NOT NULL DEFAULT '',
        message_type TEXT NOT NULL DEFAULT 'text',
        media_id TEXT,
        reason TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'linked', 'discarded')),
        conversation_id TEXT REFERENCES whatsapp_conversations (id) ON DELETE SET NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      )`,
      `CREATE INDEX IF NOT EXISTS whatsapp_unmatched_status ON whatsapp_unmatched (status, created_at DESC)`,

      `CREATE TABLE IF NOT EXISTS whatsapp_suppressions (
        id TEXT PRIMARY KEY,
        phone TEXT NOT NULL,
        normalized TEXT NOT NULL UNIQUE,
        reason TEXT NOT NULL CHECK (reason IN ('opt_out', 'manual', 'blocked')),
        source TEXT,
        note TEXT,
        created_by TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      )`,

      `CREATE TABLE IF NOT EXISTS whatsapp_followups (
        id TEXT PRIMARY KEY,
        conversation_id TEXT NOT NULL REFERENCES whatsapp_conversations (id) ON DELETE CASCADE,
        lead_id TEXT NOT NULL REFERENCES leads (id) ON DELETE CASCADE,
        sequence INTEGER NOT NULL CHECK (sequence >= 1 AND sequence <= 3),
        scheduled_at TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'awaiting_approval' CHECK (status IN ('awaiting_approval', 'scheduled', 'paused', 'cancelled', 'sent', 'failed')),
        message_id TEXT REFERENCES whatsapp_messages (id) ON DELETE SET NULL,
        note TEXT,
        created_by TEXT,
        approved_by TEXT,
        approved_at TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      )`,
      `CREATE INDEX IF NOT EXISTS whatsapp_followups_status ON whatsapp_followups (status, scheduled_at)`,

      `CREATE TABLE IF NOT EXISTS whatsapp_reply_candidates (
        id TEXT PRIMARY KEY,
        message_id TEXT NOT NULL REFERENCES whatsapp_messages (id) ON DELETE CASCADE,
        candidates TEXT NOT NULL CHECK (json_valid(candidates)),
        selected_index INTEGER NOT NULL,
        selected_text TEXT NOT NULL,
        reasoning TEXT,
        auto_sent INTEGER NOT NULL DEFAULT 0 CHECK (auto_sent IN (0, 1)),
        created_at TEXT NOT NULL
      )`,
      `CREATE INDEX IF NOT EXISTS whatsapp_reply_candidates_message ON whatsapp_reply_candidates (message_id)`,

      `CREATE TABLE IF NOT EXISTS whatsapp_automation_settings (
        id TEXT PRIMARY KEY CHECK (id = 'default'),
        auto_reply_enabled INTEGER NOT NULL DEFAULT 1 CHECK (auto_reply_enabled IN (0, 1)),
        auto_followup_enabled INTEGER NOT NULL DEFAULT 1 CHECK (auto_followup_enabled IN (0, 1)),
        max_followups INTEGER NOT NULL DEFAULT 2 CHECK (max_followups >= 0 AND max_followups <= 5),
        followup_first_days INTEGER NOT NULL DEFAULT 3 CHECK (followup_first_days >= 1 AND followup_first_days <= 30),
        followup_second_days INTEGER NOT NULL DEFAULT 4 CHECK (followup_second_days >= 1 AND followup_second_days <= 30),
        business_hours_start INTEGER NOT NULL DEFAULT 8 CHECK (business_hours_start >= 0 AND business_hours_start <= 23),
        business_hours_end INTEGER NOT NULL DEFAULT 18 CHECK (business_hours_end >= 1 AND business_hours_end <= 24),
        timezone TEXT NOT NULL DEFAULT 'Africa/Nairobi',
        manual_takeover_default INTEGER NOT NULL DEFAULT 0 CHECK (manual_takeover_default IN (0, 1)),
        allowed_auto_types TEXT NOT NULL DEFAULT '["text"]' CHECK (json_valid(allowed_auto_types)),
        pause_all INTEGER NOT NULL DEFAULT 0 CHECK (pause_all IN (0, 1)),
        updated_at TEXT NOT NULL,
        updated_by TEXT
      )`,
      `INSERT OR IGNORE INTO whatsapp_automation_settings (id, updated_at) VALUES ('default', '2026-12-15T00:00:00.000Z')`,
    ],
  },
  {
    version: 8,
    name: 'demo_studio',
    statements: [
      `CREATE TABLE IF NOT EXISTS demo_previews (
        id TEXT PRIMARY KEY,
        lead_id TEXT NOT NULL REFERENCES leads (id) ON DELETE CASCADE,
        template_key TEXT NOT NULL DEFAULT 'forkfast-core',
        template_version INTEGER NOT NULL DEFAULT 1,
        category TEXT NOT NULL,
        theme TEXT NOT NULL,
        business_name TEXT NOT NULL,
        content TEXT NOT NULL CHECK (json_valid(content)),
        status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'pending_review', 'approved', 'rejected', 'shared')),
        preview_url TEXT NOT NULL,
        approved_by TEXT,
        approved_at TEXT,
        created_by TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      )`,
      `CREATE INDEX IF NOT EXISTS demo_previews_lead ON demo_previews (lead_id, updated_at DESC)`,
      `CREATE INDEX IF NOT EXISTS demo_previews_status ON demo_previews (status, updated_at DESC)`,

      `CREATE TABLE IF NOT EXISTS demo_preview_versions (
        id TEXT PRIMARY KEY,
        preview_id TEXT NOT NULL REFERENCES demo_previews (id) ON DELETE CASCADE,
        version INTEGER NOT NULL,
        content TEXT NOT NULL CHECK (json_valid(content)),
        theme TEXT NOT NULL,
        created_by TEXT,
        created_at TEXT NOT NULL
      )`,
      `CREATE INDEX IF NOT EXISTS demo_preview_versions_preview ON demo_preview_versions (preview_id, version DESC)`,
    ],
  },
  {
    version: 9,
    name: 'smart_preview_purchase',
    statements: [
      `CREATE TABLE IF NOT EXISTS website_pricing (
        id TEXT PRIMARY KEY CHECK (id = 'default'),
        currency TEXT NOT NULL DEFAULT 'KES',
        standard_price_minor INTEGER NOT NULL DEFAULT 0,
        setup_fee_minor INTEGER NOT NULL DEFAULT 0,
        maintenance_monthly_minor INTEGER NOT NULL DEFAULT 0,
        deposit_minor INTEGER NOT NULL DEFAULT 0,
        active INTEGER NOT NULL DEFAULT 0 CHECK (active IN (0, 1)),
        payment_methods TEXT NOT NULL DEFAULT '["mpesa"]' CHECK (json_valid(payment_methods)),
        updated_at TEXT NOT NULL,
        updated_by TEXT
      )`,
      `INSERT OR IGNORE INTO website_pricing (id, updated_at) VALUES ('default', '2026-12-15T00:00:00.000Z')`,
      `CREATE TABLE IF NOT EXISTS website_purchases (
        id TEXT PRIMARY KEY,
        preview_id TEXT NOT NULL REFERENCES demo_previews (id) ON DELETE CASCADE,
        lead_id TEXT REFERENCES leads (id) ON DELETE SET NULL,
        business_name TEXT NOT NULL,
        package_name TEXT NOT NULL DEFAULT 'standard',
        currency TEXT NOT NULL DEFAULT 'KES',
        amount_minor INTEGER NOT NULL,
        setup_fee_minor INTEGER NOT NULL DEFAULT 0,
        maintenance_monthly_minor INTEGER NOT NULL DEFAULT 0,
        theme_key TEXT NOT NULL,
        customer_name TEXT NOT NULL,
        customer_phone TEXT NOT NULL,
        customer_email TEXT,
        status TEXT NOT NULL DEFAULT 'pending_payment' CHECK (status IN ('pending_payment', 'paid', 'failed', 'cancelled')),
        payment_provider TEXT NOT NULL DEFAULT 'mpesa',
        checkout_request_id TEXT,
        merchant_request_id TEXT,
        mpesa_receipt TEXT,
        failure_reason TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        paid_at TEXT
      )`,
      `CREATE INDEX IF NOT EXISTS website_purchases_preview ON website_purchases (preview_id, created_at DESC)`,
      `CREATE INDEX IF NOT EXISTS website_purchases_status ON website_purchases (status, created_at DESC)`,
      `CREATE TABLE IF NOT EXISTS preview_events (
        id TEXT PRIMARY KEY,
        preview_id TEXT NOT NULL REFERENCES demo_previews (id) ON DELETE CASCADE,
        event_type TEXT NOT NULL,
        theme_key TEXT,
        metadata TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(metadata)),
        ip TEXT,
        user_agent TEXT,
        created_at TEXT NOT NULL
      )`,
      `CREATE INDEX IF NOT EXISTS preview_events_preview ON preview_events (preview_id, created_at DESC)`,
      `CREATE INDEX IF NOT EXISTS preview_events_type ON preview_events (event_type, created_at DESC)`,
      `ALTER TABLE demo_previews ADD COLUMN purchased_at TEXT`,
    ],
  },
  {
    version: 10,
    name: 'business_intelligence_engine',
    statements: [
      // Leads created through the flexible intake are marked autonomous so the
      // scheduler can pick them up without changing behaviour for older leads.
      `ALTER TABLE leads ADD COLUMN autonomous INTEGER NOT NULL DEFAULT 0 CHECK (autonomous IN (0, 1))`,
      `CREATE INDEX IF NOT EXISTS leads_autonomous ON leads (autonomous, status, updated_at)`,

      // Evidence-level details on findings (value, verification status, conflict).
      `ALTER TABLE research_findings ADD COLUMN value TEXT`,
      `ALTER TABLE research_findings ADD COLUMN verification_status TEXT NOT NULL DEFAULT 'unknown'`,
      `ALTER TABLE research_findings ADD COLUMN conflict_note TEXT`,
      `ALTER TABLE research_findings ADD COLUMN research_date TEXT`,
      `ALTER TABLE research_sources ADD COLUMN source_status TEXT NOT NULL DEFAULT 'ok'`,
      `ALTER TABLE research_sources ADD COLUMN http_status INTEGER`,

      `ALTER TABLE demo_previews ADD COLUMN source TEXT NOT NULL DEFAULT 'manual'`,
      `ALTER TABLE demo_previews ADD COLUMN quality_status TEXT NOT NULL DEFAULT 'unchecked'`,

      `CREATE TABLE IF NOT EXISTS intelligence_settings (
        id TEXT PRIMARY KEY CHECK (id = 'default'),
        engine_enabled INTEGER NOT NULL DEFAULT 1 CHECK (engine_enabled IN (0, 1)),
        research_enabled INTEGER NOT NULL DEFAULT 1 CHECK (research_enabled IN (0, 1)),
        auto_preview_enabled INTEGER NOT NULL DEFAULT 1 CHECK (auto_preview_enabled IN (0, 1)),
        auto_communication_enabled INTEGER NOT NULL DEFAULT 1 CHECK (auto_communication_enabled IN (0, 1)),
        allow_paid_ai INTEGER NOT NULL DEFAULT 0 CHECK (allow_paid_ai IN (0, 1)),
        research_frequency_minutes INTEGER NOT NULL DEFAULT 720 CHECK (research_frequency_minutes >= 5 AND research_frequency_minutes <= 43200),
        max_attempts INTEGER NOT NULL DEFAULT 3 CHECK (max_attempts >= 1 AND max_attempts <= 10),
        max_jobs_per_tick INTEGER NOT NULL DEFAULT 5 CHECK (max_jobs_per_tick >= 1 AND max_jobs_per_tick <= 50),
        daily_research_limit INTEGER NOT NULL DEFAULT 20 CHECK (daily_research_limit >= 1 AND daily_research_limit <= 500),
        max_cost_micros_per_day INTEGER NOT NULL DEFAULT 0 CHECK (max_cost_micros_per_day >= 0),
        updated_at TEXT NOT NULL,
        updated_by TEXT
      )`,
      `INSERT OR IGNORE INTO intelligence_settings (id, updated_at) VALUES ('default', '2026-12-16T00:00:00.000Z')`,

      // One current profile per lead. Reports remain immutable snapshots; this
      // table holds the latest working understanding and qualification.
      `CREATE TABLE IF NOT EXISTS business_profiles (
        lead_id TEXT PRIMARY KEY REFERENCES leads (id) ON DELETE CASCADE,
        qualification TEXT NOT NULL DEFAULT 'needs_more_research' CHECK (qualification IN ('qualified', 'needs_more_research', 'needs_clarification', 'not_suitable', 'duplicate', 'already_has_website')),
        qualification_reason TEXT NOT NULL DEFAULT '',
        identity_name TEXT,
        identity_source TEXT,
        identity_confidence TEXT,
        category TEXT,
        demo_category TEXT,
        confirmed_products TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(confirmed_products)),
        inferred_products TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(inferred_products)),
        all_products TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(all_products)),
        location_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(location_json)),
        contacts_json TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(contacts_json)),
        brand_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(brand_json)),
        summary_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(summary_json)),
        confidence TEXT NOT NULL DEFAULT 'low' CHECK (confidence IN ('low', 'medium', 'high')),
        quality_score INTEGER NOT NULL DEFAULT 0 CHECK (quality_score >= 0 AND quality_score <= 100),
        uncertain_findings TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(uncertain_findings)),
        conflicts TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(conflicts)),
        latest_report_id TEXT,
        research_job_id TEXT,
        researched_at TEXT,
        next_research_at TEXT,
        updated_at TEXT NOT NULL,
        created_at TEXT NOT NULL
      )`,
      `CREATE INDEX IF NOT EXISTS business_profiles_qualification ON business_profiles (qualification, updated_at DESC)`,
      `CREATE INDEX IF NOT EXISTS business_profiles_next_research ON business_profiles (next_research_at)`,

      // Every public source attempt is logged, including refusals and failures.
      `CREATE TABLE IF NOT EXISTS source_fetches (
        id TEXT PRIMARY KEY,
        lead_id TEXT,
        url TEXT NOT NULL,
        host TEXT NOT NULL,
        source_type TEXT NOT NULL,
        status TEXT NOT NULL CHECK (status IN ('ok', 'inaccessible', 'blocked', 'error', 'rate_limited', 'cached')),
        http_status INTEGER,
        note TEXT,
        duration_ms INTEGER,
        attempt INTEGER NOT NULL DEFAULT 1,
        fetched_at TEXT NOT NULL
      )`,
      `CREATE INDEX IF NOT EXISTS source_fetches_lead ON source_fetches (lead_id, fetched_at DESC)`,
      `CREATE INDEX IF NOT EXISTS source_fetches_status ON source_fetches (status, fetched_at DESC)`,
      `CREATE INDEX IF NOT EXISTS source_fetches_host ON source_fetches (host, fetched_at DESC)`,

      // Durable record of outcome signals used to improve research.
      `CREATE TABLE IF NOT EXISTS research_outcomes (
        id TEXT PRIMARY KEY,
        lead_id TEXT,
        research_job_id TEXT,
        outcome_type TEXT NOT NULL,
        details TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(details)),
        created_by TEXT,
        created_at TEXT NOT NULL
      )`,
      `CREATE INDEX IF NOT EXISTS research_outcomes_lead ON research_outcomes (lead_id, created_at DESC)`,
      `CREATE INDEX IF NOT EXISTS research_outcomes_type ON research_outcomes (outcome_type, created_at DESC)`,

      `CREATE TABLE IF NOT EXISTS preview_quality_checks (
        id TEXT PRIMARY KEY,
        preview_id TEXT NOT NULL REFERENCES demo_previews (id) ON DELETE CASCADE,
        lead_id TEXT NOT NULL REFERENCES leads (id) ON DELETE CASCADE,
        passed INTEGER NOT NULL CHECK (passed IN (0, 1)),
        score INTEGER NOT NULL CHECK (score >= 0 AND score <= 100),
        checks TEXT NOT NULL CHECK (json_valid(checks)),
        issues TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(issues)),
        created_at TEXT NOT NULL
      )`,
      `CREATE INDEX IF NOT EXISTS preview_quality_checks_preview ON preview_quality_checks (preview_id, created_at DESC)`,

      `CREATE TABLE IF NOT EXISTS intake_submissions (
        id TEXT PRIMARY KEY,
        lead_id TEXT NOT NULL REFERENCES leads (id) ON DELETE CASCADE,
        starting_point TEXT NOT NULL,
        raw_input TEXT NOT NULL CHECK (json_valid(raw_input)),
        merged INTEGER NOT NULL DEFAULT 0 CHECK (merged IN (0, 1)),
        created_by TEXT,
        created_at TEXT NOT NULL
      )`,
      `CREATE INDEX IF NOT EXISTS intake_submissions_lead ON intake_submissions (lead_id, created_at DESC)`,
    ],
  },
  {
    version: 11,
    name: 'automated_website_delivery',
    statements: [
      // --- Customer accounts ------------------------------------------------
      `CREATE TABLE IF NOT EXISTS customers (
        id TEXT PRIMARY KEY,
        lead_id TEXT REFERENCES leads (id) ON DELETE SET NULL,
        purchase_id TEXT REFERENCES website_purchases (id) ON DELETE SET NULL,
        preview_id TEXT REFERENCES demo_previews (id) ON DELETE SET NULL,
        email TEXT,
        phone TEXT,
        name TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended', 'cancelled')),
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      )`,
      `CREATE UNIQUE INDEX IF NOT EXISTS customers_purchase ON customers (purchase_id) WHERE purchase_id IS NOT NULL`,
      `CREATE INDEX IF NOT EXISTS customers_lead ON customers (lead_id)`,
      `CREATE INDEX IF NOT EXISTS customers_email ON customers (lower(email))`,

      // --- Customer sessions (simple token-based auth) ----------------------
      `CREATE TABLE IF NOT EXISTS customer_sessions (
        id TEXT PRIMARY KEY,
        customer_id TEXT NOT NULL REFERENCES customers (id) ON DELETE CASCADE,
        token_hash TEXT NOT NULL UNIQUE,
        expires_at TEXT NOT NULL,
        created_at TEXT NOT NULL,
        last_seen_at TEXT
      )`,
      `CREATE INDEX IF NOT EXISTS customer_sessions_customer ON customer_sessions (customer_id)`,

      // --- Website projects (lifecycle) ------------------------------------
      `CREATE TABLE IF NOT EXISTS customer_websites (
        id TEXT PRIMARY KEY,
        customer_id TEXT NOT NULL REFERENCES customers (id) ON DELETE CASCADE,
        lead_id TEXT REFERENCES leads (id) ON DELETE SET NULL,
        purchase_id TEXT REFERENCES website_purchases (id) ON DELETE SET NULL,
        preview_id TEXT REFERENCES demo_previews (id) ON DELETE SET NULL,
        project_ref TEXT NOT NULL UNIQUE,
        business_name TEXT NOT NULL,
        package_name TEXT NOT NULL DEFAULT 'standard',
        theme_key TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'payment_pending' CHECK (status IN ('payment_pending', 'payment_verified', 'onboarding_started', 'awaiting_customer_info', 'configuration_in_progress', 'quality_assurance', 'awaiting_customer_approval', 'awaiting_admin_approval', 'live', 'suspended', 'maintenance', 'cancelled')),
        base_url TEXT,
        production_url TEXT,
        subdomain TEXT,
        custom_domain TEXT,
        domain_status TEXT NOT NULL DEFAULT 'not_configured' CHECK (domain_status IN ('not_configured', 'pending', 'verified', 'active', 'failed')),
        ssl_status TEXT NOT NULL DEFAULT 'not_configured' CHECK (ssl_status IN ('not_configured', 'pending', 'active', 'failed')),
        currency TEXT NOT NULL DEFAULT 'KES',
        timezone TEXT NOT NULL DEFAULT 'Africa/Nairobi',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        launched_at TEXT
      )`,
      `CREATE INDEX IF NOT EXISTS customer_websites_customer ON customer_websites (customer_id, updated_at DESC)`,
      `CREATE INDEX IF NOT EXISTS customer_websites_status ON customer_websites (status, updated_at DESC)`,

      // --- Website status history (audit trail) -----------------------------
      `CREATE TABLE IF NOT EXISTS website_status_history (
        id TEXT PRIMARY KEY,
        website_id TEXT NOT NULL REFERENCES customer_websites (id) ON DELETE CASCADE,
        from_status TEXT,
        to_status TEXT NOT NULL,
        reason TEXT,
        changed_by TEXT,
        created_at TEXT NOT NULL
      )`,
      `CREATE INDEX IF NOT EXISTS website_status_history_website ON website_status_history (website_id, created_at DESC)`,

      // --- Onboarding data --------------------------------------------------
      `CREATE TABLE IF NOT EXISTS onboarding_submissions (
        id TEXT PRIMARY KEY,
        website_id TEXT NOT NULL REFERENCES customer_websites (id) ON DELETE CASCADE,
        customer_id TEXT NOT NULL REFERENCES customers (id) ON DELETE CASCADE,
        business_name TEXT,
        business_description TEXT,
        products_json TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(products_json)),
        product_prices_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(product_prices_json)),
        product_photos_json TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(product_photos_json)),
        logo_url TEXT,
        phone TEXT,
        whatsapp TEXT,
        email TEXT,
        location TEXT,
        opening_hours TEXT,
        delivery_arrangements TEXT,
        collection_arrangements TEXT,
        payment_preferences TEXT,
        cake_options_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(cake_options_json)),
        custom_fields_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(custom_fields_json)),
        completion_percent INTEGER NOT NULL DEFAULT 0 CHECK (completion_percent >= 0 AND completion_percent <= 100),
        status TEXT NOT NULL DEFAULT 'in_progress' CHECK (status IN ('in_progress', 'completed', 'submitted')),
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      )`,
      `CREATE UNIQUE INDEX IF NOT EXISTS onboarding_submissions_website ON onboarding_submissions (website_id)`,
      `CREATE INDEX IF NOT EXISTS onboarding_submissions_customer ON onboarding_submissions (customer_id)`,

      // --- Website quality checks ------------------------------------------
      `CREATE TABLE IF NOT EXISTS website_quality_checks (
        id TEXT PRIMARY KEY,
        website_id TEXT NOT NULL REFERENCES customer_websites (id) ON DELETE CASCADE,
        passed INTEGER NOT NULL CHECK (passed IN (0, 1)),
        score INTEGER NOT NULL CHECK (score >= 0 AND score <= 100),
        checks TEXT NOT NULL CHECK (json_valid(checks)),
        issues TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(issues)),
        created_at TEXT NOT NULL
      )`,
      `CREATE INDEX IF NOT EXISTS website_quality_checks_website ON website_quality_checks (website_id, created_at DESC)`,

      // --- Customer approvals ----------------------------------------------
      `CREATE TABLE IF NOT EXISTS website_approvals (
        id TEXT PRIMARY KEY,
        website_id TEXT NOT NULL REFERENCES customer_websites (id) ON DELETE CASCADE,
        approval_type TEXT NOT NULL CHECK (approval_type IN ('customer', 'admin')),
        approved INTEGER NOT NULL CHECK (approved IN (0, 1)),
        approved_by TEXT,
        notes TEXT,
        created_at TEXT NOT NULL
      )`,
      `CREATE INDEX IF NOT EXISTS website_approvals_website ON website_approvals (website_id, created_at DESC)`,

      // --- Subscriptions ----------------------------------------------------
      `CREATE TABLE IF NOT EXISTS subscriptions (
        id TEXT PRIMARY KEY,
        customer_id TEXT NOT NULL REFERENCES customers (id) ON DELETE CASCADE,
        website_id TEXT NOT NULL REFERENCES customer_websites (id) ON DELETE CASCADE,
        package_name TEXT NOT NULL DEFAULT 'standard',
        billing_cycle TEXT NOT NULL DEFAULT 'monthly' CHECK (billing_cycle IN ('monthly', 'annual', 'one_time')),
        amount_minor INTEGER NOT NULL DEFAULT 0,
        currency TEXT NOT NULL DEFAULT 'KES',
        status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'paused', 'cancelled', 'past_due', 'expired')),
        next_billing_date TEXT,
        last_payment_at TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        cancelled_at TEXT
      )`,
      `CREATE INDEX IF NOT EXISTS subscriptions_customer ON subscriptions (customer_id)`,
      `CREATE INDEX IF NOT EXISTS subscriptions_status ON subscriptions (status, next_billing_date)`,

      // --- Subscription payments -------------------------------------------
      `CREATE TABLE IF NOT EXISTS subscription_payments (
        id TEXT PRIMARY KEY,
        subscription_id TEXT NOT NULL REFERENCES subscriptions (id) ON DELETE CASCADE,
        amount_minor INTEGER NOT NULL,
        currency TEXT NOT NULL DEFAULT 'KES',
        status TEXT NOT NULL CHECK (status IN ('pending', 'paid', 'failed', 'refunded')),
        payment_provider TEXT NOT NULL DEFAULT 'mpesa',
        receipt TEXT,
        paid_at TEXT,
        created_at TEXT NOT NULL
      )`,
      `CREATE INDEX IF NOT EXISTS subscription_payments_subscription ON subscription_payments (subscription_id, created_at DESC)`,

      // --- Onboarding notifications -----------------------------------------
      `CREATE TABLE IF NOT EXISTS onboarding_notifications (
        id TEXT PRIMARY KEY,
        website_id TEXT NOT NULL REFERENCES customer_websites (id) ON DELETE CASCADE,
        customer_id TEXT NOT NULL REFERENCES customers (id) ON DELETE CASCADE,
        notification_type TEXT NOT NULL,
        channel TEXT NOT NULL DEFAULT 'email',
        status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'sent', 'failed')),
        sent_at TEXT,
        created_at TEXT NOT NULL
      )`,
      `CREATE INDEX IF NOT EXISTS onboarding_notifications_website ON onboarding_notifications (website_id)`,

      // --- Customer assistance requests ------------------------------------
      `CREATE TABLE IF NOT EXISTS assistance_requests (
        id TEXT PRIMARY KEY,
        customer_id TEXT NOT NULL REFERENCES customers (id) ON DELETE CASCADE,
        website_id TEXT REFERENCES customer_websites (id) ON DELETE SET NULL,
        subject TEXT NOT NULL,
        message TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'in_progress', 'resolved', 'closed')),
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      )`,
      `CREATE INDEX IF NOT EXISTS assistance_requests_customer ON assistance_requests (customer_id, created_at DESC)`,
      `CREATE INDEX IF NOT EXISTS assistance_requests_status ON assistance_requests (status, created_at DESC)`,
    ],
  },

  {
    version: 12,
    name: 'customer_auth_and_assets',
    statements: [
      // --- Customer OTP codes for email-based authentication ----------------
      `CREATE TABLE IF NOT EXISTS customer_otp_codes (
        id TEXT PRIMARY KEY,
        customer_id TEXT NOT NULL REFERENCES customers (id) ON DELETE CASCADE,
        code_hash TEXT NOT NULL,
        expires_at TEXT NOT NULL,
        used_at TEXT,
        created_at TEXT NOT NULL,
        ip_address TEXT
      )`,
      `CREATE INDEX IF NOT EXISTS customer_otp_customer ON customer_otp_codes (customer_id, created_at DESC)`,

      // --- Customer password hashes (optional, for password-based auth) ------
      `ALTER TABLE customers ADD COLUMN password_hash TEXT`,

      // --- Customer website assets (logos, photos) --------------------------
      `CREATE TABLE IF NOT EXISTS customer_website_assets (
        id TEXT PRIMARY KEY,
        website_id TEXT NOT NULL REFERENCES customer_websites (id) ON DELETE CASCADE,
        customer_id TEXT NOT NULL REFERENCES customers (id) ON DELETE CASCADE,
        category TEXT NOT NULL CHECK (category IN ('logo', 'product_photo', 'menu_image', 'other')),
        original_filename TEXT NOT NULL,
        content_type TEXT NOT NULL,
        size_bytes INTEGER NOT NULL,
        storage_key TEXT NOT NULL UNIQUE,
        sha256 TEXT NOT NULL,
        created_at TEXT NOT NULL
      )`,
      `CREATE INDEX IF NOT EXISTS customer_assets_website ON customer_website_assets (website_id, created_at DESC)`,
      `CREATE INDEX IF NOT EXISTS customer_assets_customer ON customer_website_assets (customer_id)`,

      // --- Pricing configuration -------------------------------------------
      `CREATE TABLE IF NOT EXISTS pricing_config (
        id TEXT PRIMARY KEY,
        key TEXT NOT NULL UNIQUE,
        value TEXT NOT NULL,
        label TEXT,
        is_test INTEGER NOT NULL DEFAULT 1,
        updated_at TEXT NOT NULL,
        updated_by TEXT
      )`,

      // --- Seed default test pricing ----------------------------------------
      `INSERT OR IGNORE INTO pricing_config (id, key, value, label, is_test, updated_at) VALUES ('pricing_standard', 'standard_price', '500000', 'Standard Website Package (KES minor units)', 1, datetime('now'))`,
      `INSERT OR IGNORE INTO pricing_config (id, key, value, label, is_test, updated_at) VALUES ('pricing_setup', 'setup_fee', '100000', 'One-time Setup Fee (KES minor units)', 1, datetime('now'))`,
      `INSERT OR IGNORE INTO pricing_config (id, key, value, label, is_test, updated_at) VALUES ('pricing_maintenance', 'maintenance_monthly', '50000', 'Monthly Maintenance (KES minor units)', 1, datetime('now'))`,
    ],
  },

  {
    version: 13,
    name: 'megapay_multi_tenant',
    statements: [
      // --- Merchant payment connections (MegaPay accounts) ------------------
      `CREATE TABLE IF NOT EXISTS merchant_payment_connections (
        id TEXT PRIMARY KEY,
        tenant_type TEXT NOT NULL CHECK (tenant_type IN ('platform', 'restaurant')),
        tenant_id TEXT NOT NULL,
        megapay_email TEXT NOT NULL,
        encrypted_api_key TEXT NOT NULL,
        account_label TEXT,
        linked_destination TEXT,
        connection_status TEXT NOT NULL DEFAULT 'disconnected' CHECK (connection_status IN ('disconnected', 'connected', 'verified', 'failed')),
        verification_status TEXT NOT NULL DEFAULT 'unverified' CHECK (verification_status IN ('unverified', 'verified', 'failed')),
        connected_at TEXT,
        last_test_at TEXT,
        last_test_result TEXT,
        last_payment_at TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      )`,
      `CREATE INDEX IF NOT EXISTS merchant_conn_tenant ON merchant_payment_connections (tenant_type, tenant_id)`,
      `CREATE UNIQUE INDEX IF NOT EXISTS merchant_conn_tenant_unique ON merchant_payment_connections (tenant_type, tenant_id)`,

      // --- Payment connection audit log -------------------------------------
      `CREATE TABLE IF NOT EXISTS merchant_connection_audit (
        id TEXT PRIMARY KEY,
        connection_id TEXT NOT NULL REFERENCES merchant_payment_connections (id) ON DELETE CASCADE,
        action TEXT NOT NULL,
        actor_type TEXT NOT NULL,
        actor_id TEXT,
        detail TEXT,
        created_at TEXT NOT NULL
      )`,
      `CREATE INDEX IF NOT EXISTS merchant_audit_conn ON merchant_connection_audit (connection_id, created_at DESC)`,

      // --- MegaPay transactions --------------------------------------------
      `CREATE TABLE IF NOT EXISTS megapay_transactions (
        id TEXT PRIMARY KEY,
        connection_id TEXT NOT NULL REFERENCES merchant_payment_connections (id),
        owner_type TEXT NOT NULL CHECK (owner_type IN ('platform', 'restaurant')),
        owner_id TEXT NOT NULL,
        order_type TEXT NOT NULL CHECK (order_type IN ('website_purchase', 'subscription', 'food_order', 'other')),
        order_id TEXT,
        reference TEXT NOT NULL UNIQUE,
        transaction_request_id TEXT,
        transaction_id TEXT,
        transaction_receipt TEXT,
        amount_minor INTEGER NOT NULL,
        currency TEXT NOT NULL DEFAULT 'KES',
        msisdn TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'completed', 'failed', 'cancelled', 'expired')),
        result_code TEXT,
        result_desc TEXT,
        verified_at TEXT,
        webhook_received_at TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      )`,
      `CREATE INDEX IF NOT EXISTS megapay_tx_connection ON megapay_transactions (connection_id, created_at DESC)`,
      `CREATE INDEX IF NOT EXISTS megapay_tx_owner ON megapay_transactions (owner_type, owner_id, created_at DESC)`,
      `CREATE INDEX IF NOT EXISTS megapay_tx_reference ON megapay_transactions (reference)`,
      `CREATE INDEX IF NOT EXISTS megapay_tx_request_id ON megapay_transactions (transaction_request_id)`,

      // --- Payment receipts -------------------------------------------------
      `CREATE TABLE IF NOT EXISTS payment_receipts (
        id TEXT PRIMARY KEY,
        transaction_id TEXT NOT NULL REFERENCES megapay_transactions (id) ON DELETE CASCADE,
        receipt_number TEXT NOT NULL,
        amount_minor INTEGER NOT NULL,
        currency TEXT NOT NULL DEFAULT 'KES',
        paid_at TEXT NOT NULL,
        created_at TEXT NOT NULL
      )`,
      `CREATE INDEX IF NOT EXISTS payment_receipts_tx ON payment_receipts (transaction_id)`,
    ],
  },

  {
    version: 14,
    name: 'commercial_pricing_and_activation',
    statements: [
      // --- Add package type and price snapshot to website_purchases ----------
      `ALTER TABLE website_purchases ADD COLUMN package_type TEXT NOT NULL DEFAULT 'monthly' CHECK (package_type IN ('monthly', 'lifetime'))`,
      `ALTER TABLE website_purchases ADD COLUMN price_snapshot TEXT`,
      `ALTER TABLE website_purchases ADD COLUMN subscription_type TEXT NOT NULL DEFAULT 'monthly' CHECK (subscription_type IN ('monthly', 'lifetime', 'none'))`,
      `ALTER TABLE website_purchases ADD COLUMN price_version INTEGER NOT NULL DEFAULT 1`,

      // --- Add package type to customer_websites ----------------------------
      `ALTER TABLE customer_websites ADD COLUMN package_type TEXT NOT NULL DEFAULT 'monthly' CHECK (package_type IN ('monthly', 'lifetime'))`,
      `ALTER TABLE customer_websites ADD COLUMN subscription_status TEXT NOT NULL DEFAULT 'active' CHECK (subscription_status IN ('active', 'cancelled', 'expired', 'lifetime'))`,

      // --- Website subscriptions (monthly recurring) ------------------------
      `CREATE TABLE IF NOT EXISTS website_subscriptions (
        id TEXT PRIMARY KEY,
        customer_id TEXT NOT NULL REFERENCES customers (id) ON DELETE CASCADE,
        website_id TEXT NOT NULL REFERENCES customer_websites (id) ON DELETE CASCADE,
        purchase_id TEXT REFERENCES website_purchases (id) ON DELETE SET NULL,
        package_type TEXT NOT NULL DEFAULT 'monthly' CHECK (package_type IN ('monthly')),
        amount_minor INTEGER NOT NULL,
        currency TEXT NOT NULL DEFAULT 'KES',
        status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'cancelled', 'past_due', 'expired')),
        billing_frequency TEXT NOT NULL DEFAULT 'monthly',
        next_billing_date TEXT,
        last_payment_at TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      )`,
      `CREATE INDEX IF NOT EXISTS website_subs_customer ON website_subscriptions (customer_id, created_at DESC)`,
      `CREATE INDEX IF NOT EXISTS website_subs_website ON website_subscriptions (website_id)`,

      // --- Maintenance plans (admin-configurable) ---------------------------
      `CREATE TABLE IF NOT EXISTS maintenance_plans (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        description TEXT,
        price_minor INTEGER NOT NULL DEFAULT 0,
        currency TEXT NOT NULL DEFAULT 'KES',
        billing_frequency TEXT NOT NULL DEFAULT 'monthly' CHECK (billing_frequency IN ('monthly', 'quarterly', 'yearly', 'one_time')),
        inclusions TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(inclusions)),
        exclusions TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(exclusions)),
        active INTEGER NOT NULL DEFAULT 0 CHECK (active IN (0, 1)),
        display_order INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        updated_by TEXT
      )`,

      // --- Maintenance subscriptions (customer plans) ----------------------
      `CREATE TABLE IF NOT EXISTS maintenance_subscriptions (
        id TEXT PRIMARY KEY,
        customer_id TEXT NOT NULL REFERENCES customers (id) ON DELETE CASCADE,
        website_id TEXT NOT NULL REFERENCES customer_websites (id) ON DELETE CASCADE,
        plan_id TEXT NOT NULL REFERENCES maintenance_plans (id),
        status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'active', 'cancelled', 'expired')),
        accepted_at TEXT,
        started_at TEXT,
        cancelled_at TEXT,
        price_minor INTEGER NOT NULL,
        currency TEXT NOT NULL DEFAULT 'KES',
        billing_frequency TEXT NOT NULL,
        next_billing_date TEXT,
        last_payment_at TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      )`,
      `CREATE INDEX IF NOT EXISTS maint_subs_customer ON maintenance_subscriptions (customer_id, created_at DESC)`,
      `CREATE INDEX IF NOT EXISTS maint_subs_website ON maintenance_subscriptions (website_id)`,

      // --- Service quotations (one-time paid work) -------------------------
      `CREATE TABLE IF NOT EXISTS service_quotations (
        id TEXT PRIMARY KEY,
        customer_id TEXT NOT NULL REFERENCES customers (id) ON DELETE CASCADE,
        website_id TEXT REFERENCES customer_websites (id) ON DELETE SET NULL,
        title TEXT NOT NULL,
        description TEXT NOT NULL,
        scope TEXT,
        price_minor INTEGER NOT NULL,
        currency TEXT NOT NULL DEFAULT 'KES',
        status TEXT NOT NULL DEFAULT 'quoted' CHECK (status IN ('quoted', 'accepted', 'rejected', 'paid', 'completed', 'cancelled')),
        accepted_at TEXT,
        paid_at TEXT,
        completed_at TEXT,
        created_by TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      )`,
      `CREATE INDEX IF NOT EXISTS service_quotes_customer ON service_quotations (customer_id, created_at DESC)`,
      `CREATE INDEX IF NOT EXISTS service_quotes_website ON service_quotations (website_id, created_at DESC)`,

      // --- Pricing version tracking ----------------------------------------
      `ALTER TABLE website_pricing ADD COLUMN version INTEGER NOT NULL DEFAULT 1`,
      `ALTER TABLE website_pricing ADD COLUMN effective_date TEXT`,
      `ALTER TABLE website_pricing ADD COLUMN package_descriptions TEXT DEFAULT '{}' CHECK (json_valid(package_descriptions))`,
      `ALTER TABLE website_pricing ADD COLUMN inclusions TEXT DEFAULT '{}' CHECK (json_valid(inclusions))`,
      `ALTER TABLE website_pricing ADD COLUMN exclusions TEXT DEFAULT '{}' CHECK (json_valid(exclusions))`,
      `ALTER TABLE website_pricing ADD COLUMN hosting_disclosure TEXT`,
      `ALTER TABLE website_pricing ADD COLUMN domain_disclosure TEXT`,
      `ALTER TABLE website_pricing ADD COLUMN third_party_disclosure TEXT`,
      `ALTER TABLE website_pricing ADD COLUMN lifetime_price_minor INTEGER NOT NULL DEFAULT 3000000`,
      `UPDATE website_pricing SET standard_price_minor = 500000, setup_fee_minor = 500000, lifetime_price_minor = 3000000, active = 1, version = 1, updated_at = datetime('now') WHERE id = 'default' AND standard_price_minor = 0`,

      // --- Price change audit ----------------------------------------------
      `CREATE TABLE IF NOT EXISTS pricing_audit (
        id TEXT PRIMARY KEY,
        field_name TEXT NOT NULL,
        old_value TEXT,
        new_value TEXT,
        changed_by TEXT,
        changed_at TEXT NOT NULL
      )`,
      `CREATE INDEX IF NOT EXISTS pricing_audit_field ON pricing_audit (field_name, changed_at DESC)`,
    ],
  },

  {
    version: 15,
    name: 'default_maintenance_fee',
    statements: [
      // The first migration inserted the pricing row with a zero monthly fee.
      // Set the default monthly fee to KSh 5,000 only when an administrator
      // has never edited the row, so deliberate custom values are kept.
      `UPDATE website_pricing SET maintenance_monthly_minor = 500000, updated_at = datetime('now') WHERE id = 'default' AND maintenance_monthly_minor = 0 AND updated_by IS NULL`,
    ],
  },
  {
    version: 16,
    name: 'security_backup_monitoring',
    statements: [
      // Persistent rate limiting (replaces per-isolate memory only).
      `CREATE TABLE IF NOT EXISTS auth_rate_limits (
        bucket_key TEXT PRIMARY KEY,
        count INTEGER NOT NULL DEFAULT 0,
        reset_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      )`,
      // Server-side logout revocation for administrator session tokens.
      `CREATE TABLE IF NOT EXISTS admin_session_revocations (
        jti TEXT PRIMARY KEY,
        admin_id TEXT NOT NULL,
        expires_at TEXT NOT NULL,
        revoked_at TEXT NOT NULL
      )`,
      `CREATE INDEX IF NOT EXISTS admin_session_revocations_admin ON admin_session_revocations (admin_id)`,
      // OTP attempt counter (column added to the existing OTP table).
      `ALTER TABLE customer_otp_codes ADD COLUMN attempts INTEGER NOT NULL DEFAULT 0`,
      // Incidents with fingerprint de-duplication so one open issue alerts once.
      `CREATE TABLE IF NOT EXISTS system_incidents (
        id TEXT PRIMARY KEY,
        fingerprint TEXT NOT NULL,
        severity TEXT NOT NULL CHECK (severity IN ('info', 'warning', 'high', 'critical')),
        status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'resolved')),
        title TEXT NOT NULL,
        detail TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(detail)),
        occurrences INTEGER NOT NULL DEFAULT 1,
        first_seen_at TEXT NOT NULL,
        last_seen_at TEXT NOT NULL,
        resolved_at TEXT,
        resolved_by TEXT,
        alert_status TEXT NOT NULL DEFAULT 'recorded',
        alerted_at TEXT
      )`,
      `CREATE UNIQUE INDEX IF NOT EXISTS system_incidents_open_fp ON system_incidents (fingerprint) WHERE status = 'open'`,
      `CREATE INDEX IF NOT EXISTS system_incidents_status ON system_incidents (status, first_seen_at DESC)`,
      // Security-relevant operational events (no secrets are stored).
      `CREATE TABLE IF NOT EXISTS security_events (
        id TEXT PRIMARY KEY,
        kind TEXT NOT NULL,
        severity TEXT NOT NULL CHECK (severity IN ('info', 'warning', 'high', 'critical')),
        summary TEXT NOT NULL,
        detail TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(detail)),
        created_at TEXT NOT NULL
      )`,
      `CREATE INDEX IF NOT EXISTS security_events_kind ON security_events (kind, created_at DESC)`,
      // Backup run history and verification evidence.
      `CREATE TABLE IF NOT EXISTS backup_runs (
        id TEXT PRIMARY KEY,
        status TEXT NOT NULL CHECK (status IN ('running', 'succeeded', 'failed')),
        storage_key TEXT,
        checksum TEXT,
        size_bytes INTEGER,
        table_count INTEGER,
        row_count INTEGER,
        verification TEXT,
        error TEXT,
        triggered_by TEXT,
        started_at TEXT NOT NULL,
        finished_at TEXT,
        verified_at TEXT,
        pruned_at TEXT
      )`,
      `CREATE INDEX IF NOT EXISTS backup_runs_status ON backup_runs (status, started_at DESC)`,
      // Aggregated API request metrics per minute, grouped by path family.
      `CREATE TABLE IF NOT EXISTS api_request_buckets (
        bucket_start TEXT NOT NULL,
        path_group TEXT NOT NULL,
        status_class TEXT NOT NULL,
        count INTEGER NOT NULL DEFAULT 0,
        duration_ms_total INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (bucket_start, path_group, status_class)
      )`,
      `CREATE INDEX IF NOT EXISTS api_request_buckets_start ON api_request_buckets (bucket_start)`,
      // Restaurant team roles (owner/manager/staff/kitchen/delivery) scoped to one tenant.
      `CREATE TABLE IF NOT EXISTS restaurant_members (
        id TEXT PRIMARY KEY,
        restaurant_id TEXT NOT NULL REFERENCES restaurants (id) ON DELETE CASCADE,
        user_ref TEXT NOT NULL,
        role TEXT NOT NULL CHECK (role IN ('owner', 'manager', 'staff', 'kitchen', 'delivery')),
        status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended')),
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        UNIQUE (restaurant_id, user_ref)
      )`,
      `CREATE INDEX IF NOT EXISTS restaurant_members_user ON restaurant_members (user_ref)`,
      // Speed up tenant-scoped reads and payment reconciliation queries.
      `CREATE INDEX IF NOT EXISTS website_purchases_customer_phone ON website_purchases (customer_phone, created_at DESC)`,
      `CREATE INDEX IF NOT EXISTS megapay_tx_status ON megapay_transactions (status, created_at DESC)`,
      `CREATE INDEX IF NOT EXISTS customer_sessions_expiry ON customer_sessions (expires_at)`,
      `CREATE INDEX IF NOT EXISTS customer_otp_lookup ON customer_otp_codes (customer_id, code_hash, used_at)`,
    ],
  },

  {
    version: 17,
    name: 'backup_r2_assets',
    statements: [
      // Asset backup manifest and verification evidence stored beside the DB backup.
      `ALTER TABLE backup_runs ADD COLUMN asset_storage_key TEXT`,
      `ALTER TABLE backup_runs ADD COLUMN asset_checksum TEXT`,
      `ALTER TABLE backup_runs ADD COLUMN asset_count INTEGER NOT NULL DEFAULT 0`,
      `ALTER TABLE backup_runs ADD COLUMN asset_bytes INTEGER NOT NULL DEFAULT 0`,
    ],
  },

  {
    version: 18,
    name: 'tenant_ordering_renewals_maintenance',
    statements: [
      // Prompt 17 pricing: KSh 3,000 setup + KSh 5,000 monthly = KSh 8,000
      // initial. Monthly maintenance is included, so there is no separate
      // recurring maintenance fee on the website price row.
      `UPDATE website_pricing SET setup_fee_minor = 300000, maintenance_monthly_minor = 0, updated_at = datetime('now') WHERE id = 'default' AND updated_by IS NULL`,
      `UPDATE pricing_config SET value = '300000', updated_at = datetime('now') WHERE key = 'setup_fee'`,
      `UPDATE pricing_config SET value = '50000', updated_at = datetime('now') WHERE key = 'maintenance_monthly'`,

      // --- Per-tenant menu items (variants and extras stored as JSON) ------
      `CREATE TABLE IF NOT EXISTS restaurant_menu_items (
        id TEXT PRIMARY KEY,
        website_id TEXT NOT NULL REFERENCES customer_websites (id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        description TEXT,
        category TEXT,
        price_minor INTEGER NOT NULL DEFAULT 0,
        image_url TEXT,
        variants TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(variants)),
        extras TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(extras)),
        available INTEGER NOT NULL DEFAULT 1 CHECK (available IN (0, 1)),
        sort_order INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      )`,
      `CREATE INDEX IF NOT EXISTS restaurant_menu_items_website ON restaurant_menu_items (website_id, sort_order, created_at)`,

      // --- Per-tenant ordering settings and delivery areas ------------------
      `CREATE TABLE IF NOT EXISTS restaurant_settings (
        website_id TEXT PRIMARY KEY REFERENCES customer_websites (id) ON DELETE CASCADE,
        delivery_enabled INTEGER NOT NULL DEFAULT 1 CHECK (delivery_enabled IN (0, 1)),
        collection_enabled INTEGER NOT NULL DEFAULT 1 CHECK (collection_enabled IN (0, 1)),
        delivery_fee_minor INTEGER NOT NULL DEFAULT 0,
        free_delivery_over_minor INTEGER,
        min_order_minor INTEGER NOT NULL DEFAULT 0,
        delivery_areas TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(delivery_areas)),
        operating_hours TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(operating_hours)),
        updated_at TEXT NOT NULL
      )`,

      // --- Food orders scoped to one tenant website -------------------------
      `CREATE TABLE IF NOT EXISTS restaurant_orders (
        id TEXT PRIMARY KEY,
        order_number TEXT NOT NULL UNIQUE,
        website_id TEXT NOT NULL REFERENCES customer_websites (id) ON DELETE CASCADE,
        customer_name TEXT NOT NULL,
        customer_phone TEXT NOT NULL,
        customer_email TEXT,
        fulfilment TEXT NOT NULL CHECK (fulfilment IN ('delivery', 'collection')),
        delivery_address TEXT,
        delivery_area TEXT,
        notes TEXT,
        subtotal_minor INTEGER NOT NULL,
        delivery_fee_minor INTEGER NOT NULL DEFAULT 0,
        total_minor INTEGER NOT NULL,
        currency TEXT NOT NULL DEFAULT 'KES',
        status TEXT NOT NULL DEFAULT 'pending_payment' CHECK (status IN (
          'pending_payment', 'paid_awaiting_confirmation', 'accepted', 'preparing',
          'ready_for_collection', 'ready_for_dispatch', 'out_for_delivery',
          'completed', 'rejected', 'cancelled', 'payment_failed'
        )),
        payment_status TEXT NOT NULL DEFAULT 'pending' CHECK (payment_status IN ('pending', 'paid', 'failed')),
        payment_reference TEXT,
        transaction_request_id TEXT,
        tracking_token TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      )`,
      `CREATE INDEX IF NOT EXISTS restaurant_orders_website ON restaurant_orders (website_id, created_at DESC)`,
      `CREATE INDEX IF NOT EXISTS restaurant_orders_payment ON restaurant_orders (transaction_request_id)`,

      `CREATE TABLE IF NOT EXISTS restaurant_order_items (
        id TEXT PRIMARY KEY,
        order_id TEXT NOT NULL REFERENCES restaurant_orders (id) ON DELETE CASCADE,
        menu_item_id TEXT,
        name TEXT NOT NULL,
        unit_price_minor INTEGER NOT NULL,
        quantity INTEGER NOT NULL,
        variants TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(variants)),
        extras TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(extras)),
        line_total_minor INTEGER NOT NULL
      )`,
      `CREATE INDEX IF NOT EXISTS restaurant_order_items_order ON restaurant_order_items (order_id)`,

      // --- Order status history for customer tracking -----------------------
      `CREATE TABLE IF NOT EXISTS restaurant_order_events (
        id TEXT PRIMARY KEY,
        order_id TEXT NOT NULL REFERENCES restaurant_orders (id) ON DELETE CASCADE,
        status TEXT NOT NULL,
        note TEXT,
        created_by TEXT,
        created_at TEXT NOT NULL
      )`,
      `CREATE INDEX IF NOT EXISTS restaurant_order_events_order ON restaurant_order_events (order_id, created_at)`,

      // --- Monthly renewal invoices (customer-initiated payment only) -------
      `CREATE TABLE IF NOT EXISTS subscription_invoices (
        id TEXT PRIMARY KEY,
        subscription_id TEXT NOT NULL REFERENCES website_subscriptions (id) ON DELETE CASCADE,
        customer_id TEXT NOT NULL,
        website_id TEXT NOT NULL,
        amount_minor INTEGER NOT NULL,
        currency TEXT NOT NULL DEFAULT 'KES',
        due_date TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'unpaid' CHECK (status IN ('unpaid', 'paid', 'failed', 'cancelled')),
        receipt TEXT,
        checkout_request_id TEXT,
        reminder_sent_at TEXT,
        paid_at TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        UNIQUE (subscription_id, due_date)
      )`,
      `CREATE INDEX IF NOT EXISTS subscription_invoices_website ON subscription_invoices (website_id, due_date DESC)`,

      // --- Maintenance request charge and approval --------------------------
      `ALTER TABLE assistance_requests ADD COLUMN charge_minor INTEGER NOT NULL DEFAULT 0`,
      `ALTER TABLE assistance_requests ADD COLUMN approval_status TEXT NOT NULL DEFAULT 'not_required'`,
      `ALTER TABLE assistance_requests ADD COLUMN payment_status TEXT NOT NULL DEFAULT 'not_required'`,
      `ALTER TABLE assistance_requests ADD COLUMN paid_at TEXT`,
    ],
  },

  {
    version: 19,
    name: 'customer_portal_categories_staff_analytics',
    statements: [
      `CREATE TABLE IF NOT EXISTS customer_website_staff (
        id TEXT PRIMARY KEY,
        website_id TEXT NOT NULL REFERENCES customer_websites (id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        email TEXT,
        phone TEXT,
        role TEXT NOT NULL DEFAULT 'staff' CHECK (role IN ('owner', 'manager', 'staff', 'kitchen', 'delivery')),
        status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended')),
        permissions TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(permissions)),
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      )`,
      `CREATE INDEX IF NOT EXISTS customer_website_staff_website ON customer_website_staff (website_id, role, status)`,
    ],
  },
  {
    version: 20,
    name: 'enable_auto_communication_by_default',
    statements: [
      `UPDATE intelligence_settings SET auto_communication_enabled = 1, updated_at = updated_at WHERE id = 'default' AND updated_by IS NULL`,
    ],
  },
  {
    version: 21,
    name: 'pilot_operations',
    statements: [
      // Pilot candidate designation is kept in its own table so the lead record
      // and its audit history stay untouched.
      `CREATE TABLE IF NOT EXISTS pilot_candidates (
        lead_id TEXT PRIMARY KEY REFERENCES leads (id) ON DELETE CASCADE,
        pilot_status TEXT NOT NULL DEFAULT 'candidate' CHECK (pilot_status IN ('candidate', 'active', 'paused', 'completed', 'withdrawn')),
        category_label TEXT,
        notes TEXT,
        designated_by TEXT,
        designated_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      )`,
      `CREATE INDEX IF NOT EXISTS pilot_candidates_status ON pilot_candidates (pilot_status, updated_at DESC)`,

      // Merchant feedback, stored against the correct tenant and customer.
      `CREATE TABLE IF NOT EXISTS pilot_feedback (
        id TEXT PRIMARY KEY,
        lead_id TEXT REFERENCES leads (id) ON DELETE SET NULL,
        website_id TEXT REFERENCES customer_websites (id) ON DELETE SET NULL,
        customer_id TEXT REFERENCES customers (id) ON DELETE SET NULL,
        category TEXT NOT NULL,
        rating INTEGER CHECK (rating IS NULL OR (rating >= 1 AND rating <= 5)),
        comment TEXT NOT NULL DEFAULT '',
        submitted_by TEXT,
        created_at TEXT NOT NULL
      )`,
      `CREATE INDEX IF NOT EXISTS pilot_feedback_website ON pilot_feedback (website_id, created_at DESC)`,
      `CREATE INDEX IF NOT EXISTS pilot_feedback_lead ON pilot_feedback (lead_id, created_at DESC)`,

      // Structured pilot issue tracking.
      `CREATE TABLE IF NOT EXISTS pilot_issues (
        id TEXT PRIMARY KEY,
        lead_id TEXT REFERENCES leads (id) ON DELETE SET NULL,
        website_id TEXT REFERENCES customer_websites (id) ON DELETE SET NULL,
        title TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '',
        category TEXT NOT NULL DEFAULT 'other',
        severity TEXT NOT NULL DEFAULT 'medium' CHECK (severity IN ('critical', 'high', 'medium', 'low')),
        status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'in_progress', 'resolved', 'closed')),
        reported_by TEXT,
        assigned_admin_id TEXT,
        resolution TEXT,
        reported_at TEXT NOT NULL,
        resolved_at TEXT,
        updated_at TEXT NOT NULL
      )`,
      `CREATE INDEX IF NOT EXISTS pilot_issues_status ON pilot_issues (status, reported_at DESC)`,
      `CREATE INDEX IF NOT EXISTS pilot_issues_severity ON pilot_issues (severity, reported_at DESC)`,

      // Pilot expansion control: single row, administrator approval required.
      `CREATE TABLE IF NOT EXISTS pilot_expansion_controls (
        id TEXT PRIMARY KEY CHECK (id = 'default'),
        max_pilot_businesses INTEGER NOT NULL DEFAULT 5 CHECK (max_pilot_businesses >= 1 AND max_pilot_businesses <= 100),
        approved_by TEXT,
        approved_at TEXT,
        notes TEXT,
        updated_at TEXT NOT NULL
      )`,
      `INSERT OR IGNORE INTO pilot_expansion_controls (id, max_pilot_businesses, updated_at) VALUES ('default', 5, datetime('now'))`,
    ],
  },
  {
    version: 22,
    name: 'whatsapp_pairing_code',
    statements: [
      `ALTER TABLE whatsapp_connections ADD COLUMN pairing_code TEXT`,
      `ALTER TABLE whatsapp_connections ADD COLUMN pairing_code_expires_at TEXT`,
    ],
  },
  {
    version: 23,
    name: 'universal_product_builder',
    statements: [
      // Reusable customisation groups owned by one restaurant website.
      // group_type 'select' holds priced options; 'text' and 'date' capture
      // free-form details (for example a cake inscription or collection date).
      `CREATE TABLE IF NOT EXISTS restaurant_customization_groups (
        id TEXT PRIMARY KEY,
        website_id TEXT NOT NULL REFERENCES customer_websites (id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        description TEXT,
        group_type TEXT NOT NULL DEFAULT 'select' CHECK (group_type IN ('select', 'text', 'date')),
        required INTEGER NOT NULL DEFAULT 0 CHECK (required IN (0, 1)),
        multiple INTEGER NOT NULL DEFAULT 0 CHECK (multiple IN (0, 1)),
        min_select INTEGER NOT NULL DEFAULT 0,
        max_select INTEGER NOT NULL DEFAULT 1,
        sort_order INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      )`,
      `CREATE INDEX IF NOT EXISTS restaurant_customization_groups_website ON restaurant_customization_groups (website_id, sort_order, created_at)`,

      `CREATE TABLE IF NOT EXISTS restaurant_customization_options (
        id TEXT PRIMARY KEY,
        group_id TEXT NOT NULL REFERENCES restaurant_customization_groups (id) ON DELETE CASCADE,
        website_id TEXT NOT NULL REFERENCES customer_websites (id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        price_minor INTEGER NOT NULL DEFAULT 0,
        image_url TEXT,
        available INTEGER NOT NULL DEFAULT 1 CHECK (available IN (0, 1)),
        is_default INTEGER NOT NULL DEFAULT 0 CHECK (is_default IN (0, 1)),
        sort_order INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      )`,
      `CREATE INDEX IF NOT EXISTS restaurant_customization_options_group ON restaurant_customization_options (group_id, sort_order, created_at)`,

      // Which customisation groups apply to each menu product, and under which
      // visual builder (auto resolves from the restaurant category).
      `CREATE TABLE IF NOT EXISTS restaurant_product_groups (
        menu_item_id TEXT NOT NULL REFERENCES restaurant_menu_items (id) ON DELETE CASCADE,
        group_id TEXT NOT NULL REFERENCES restaurant_customization_groups (id) ON DELETE CASCADE,
        website_id TEXT NOT NULL REFERENCES customer_websites (id) ON DELETE CASCADE,
        sort_order INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (menu_item_id, group_id)
      )`,
      `CREATE INDEX IF NOT EXISTS restaurant_product_groups_website ON restaurant_product_groups (website_id, menu_item_id)`,

      `ALTER TABLE restaurant_menu_items ADD COLUMN builder_type TEXT NOT NULL DEFAULT 'auto'`,
      // Exact customisation snapshot kept with the order line at purchase time.
      `ALTER TABLE restaurant_order_items ADD COLUMN customizations TEXT NOT NULL DEFAULT '[]'`,
      `ALTER TABLE restaurant_order_items ADD COLUMN builder_type TEXT`,
    ],
  },
  {
    version: 24,
    name: 'pizza_half_and_half',
    statements: [
      // Marks a select group as splittable into a left half and a right half.
      `ALTER TABLE restaurant_customization_groups ADD COLUMN half_and_half INTEGER NOT NULL DEFAULT 0 CHECK (half_and_half IN (0, 1))`,
    ],
  },
  {
    version: 25,
    name: 'animated_food_builder',
    statements: [
      // Weight-priced groups treat option price as price per kg.
      `ALTER TABLE restaurant_customization_groups ADD COLUMN pricing_mode TEXT NOT NULL DEFAULT 'fixed'`,
      // Visual layer order and portion weight for each option.
      `ALTER TABLE restaurant_customization_options ADD COLUMN layer_order INTEGER NOT NULL DEFAULT 0`,
      `ALTER TABLE restaurant_customization_options ADD COLUMN weight_grams INTEGER NOT NULL DEFAULT 0`,
      // Optional product-level discount applied after option pricing.
      `ALTER TABLE restaurant_menu_items ADD COLUMN discount_percent INTEGER NOT NULL DEFAULT 0`,
    ],
  },
]
