// Email sender identity and domain state. Credentials never live in this
// table: only the provider choice and the identity we intend to send from.
// Sending is allowed only when the stored domain state is `verified`; nothing
// here checks DNS on its own, and the UI says so.
import type { DnsRecordDto, DomainStatus, EmailProviderId, EmailSettingsDto } from '../../shared/email'
import { normaliseEmail } from '../../shared/leads'
import type { Env } from '../env'
import { first, nowIso, run } from '../db/client'
import { ApiError } from '../http/errors'

interface SettingsRow {
  id: string
  provider: EmailProviderId
  from_name: string
  from_email: string
  reply_to: string
  sending_domain: string
  inbound_address: string
  signature: string
  default_language: string
  timezone: string
  domain_status: DomainStatus
  domain_verified_at: string | null
  domain_note: string | null
  dns_records: string
  daily_send_limit: number
  followup_enabled: number
  followup_first_days: number
  followup_second_days: number
  min_followup_hours: number
  max_attempts: number
  updated_at: string
  updated_by: string | null
}

export const DEFAULT_DNS_RECORDS: DnsRecordDto[] = [
  {
    purpose: 'spf',
    type: 'TXT',
    host: '@',
    value: 'v=spf1 include:amazonses.com ~all',
    status: 'required',
    note: 'Resend uses Amazon SES for delivery. Merge this with any existing SPF record instead of adding a second one.',
  },
  {
    purpose: 'dkim',
    type: 'TXT',
    host: 'resend._domainkey',
    value: '<DKIM value from the Resend dashboard>',
    status: 'required',
    note: 'Copy the exact DKIM record Resend shows for the sending domain.',
  },
  {
    purpose: 'dmarc',
    type: 'TXT',
    host: '_dmarc',
    value: 'v=DMARC1; p=none; rua=mailto:dmarc@your-domain',
    status: 'required',
    note: 'Start with p=none, review reports, then tighten the policy.',
  },
  {
    purpose: 'mx',
    type: 'MX',
    host: 'inbound',
    value: 'inbound-smtp.us-east-1.amazonaws.com (priority 10)',
    status: 'required',
    note: 'Only needed on the inbound subdomain. Do not replace the MX records of your main mailbox.',
  },
]

const toDto = (row: SettingsRow): EmailSettingsDto => ({
  provider: row.provider,
  fromName: row.from_name,
  fromEmail: row.from_email,
  replyTo: row.reply_to,
  sendingDomain: row.sending_domain,
  inboundAddress: row.inbound_address,
  signature: row.signature,
  defaultLanguage: row.default_language,
  timezone: row.timezone,
  domainStatus: row.domain_status,
  domainVerifiedAt: row.domain_verified_at,
  domainNote: row.domain_note,
  dailySendLimit: row.daily_send_limit,
  followupEnabled: row.followup_enabled === 1,
  followupFirstDays: row.followup_first_days,
  followupSecondDays: row.followup_second_days,
  minFollowupHours: row.min_followup_hours,
  maxAttempts: row.max_attempts,
  updatedAt: row.updated_at,
  updatedBy: row.updated_by,
})

export async function readEmailSettings(db: D1Database): Promise<EmailSettingsDto> {
  const row = await first<SettingsRow>(db, "SELECT * FROM email_settings WHERE id = 'default'")
  if (!row) {
    // The migration inserts this row; a missing one means the schema is behind.
    throw new ApiError(503, 'email_not_ready', 'Email settings are not initialised. Apply the database migrations.')
  }
  return toDto(row)
}

export function dnsRecordsFor(settings: EmailSettingsDto, env: Env): DnsRecordDto[] {
  void env
  const domain = settings.sendingDomain || 'your-domain'
  const provider = settings.provider === 'resend' ? 'amazonses.com' : null
  return DEFAULT_DNS_RECORDS.map((record) => {
    if (record.purpose === 'spf') {
      return { ...record, value: provider ? `v=spf1 include:${provider} ~all` : record.value }
    }
    if (record.purpose === 'dmarc') {
      return { ...record, value: `v=DMARC1; p=none; rua=mailto:dmarc@${domain}` }
    }
    if (record.purpose === 'mx') {
      return { ...record, host: settings.inboundAddress ? settings.inboundAddress.split('@')[1] ?? 'inbound' : 'inbound', value: 'Check the Resend inbound MX target for your region.' }
    }
    return record
  })
}

/** Domain state derived from the fields, never guessed as verified. */
export function deriveDomainStatus(settings: EmailSettingsDto): DomainStatus {
  const from = normaliseEmail(settings.fromEmail)
  if (!from || !settings.sendingDomain.trim()) return 'not_configured'
  if (from.split('@')[1] !== settings.sendingDomain.trim().toLowerCase()) return 'incomplete'
  if (settings.domainStatus === 'verified' || settings.domainStatus === 'suspended') return settings.domainStatus
  return 'awaiting_dns'
}

export function settingsProblem(input: Record<string, unknown>): string | null {
  const email = 'fromEmail' in input ? normaliseEmail(String(input.fromEmail ?? '')) : undefined
  if ('fromEmail' in input && input.fromEmail !== '' && !email) return 'Enter a valid sender email address.'
  if ('replyTo' in input && input.replyTo !== '' && !normaliseEmail(String(input.replyTo ?? ''))) {
    return 'Enter a valid Reply-To address, or leave it empty.'
  }
  if ('provider' in input && input.provider !== 'resend' && input.provider !== 'test') {
    return 'Choose Resend or the simulation provider.'
  }
  for (const [key, min, max] of [
    ['dailySendLimit', 1, 200],
    ['followupFirstDays', 1, 30],
    ['followupSecondDays', 2, 60],
    ['minFollowupHours', 24, 336],
    ['maxAttempts', 1, 3],
  ] as const) {
    if (!(key in input)) continue
    const value = Number(input[key])
    if (!Number.isInteger(value) || value < min || value > max) return `${key} must be a whole number between ${min} and ${max}.`
  }
  if ('followupEnabled' in input && typeof input.followupEnabled !== 'boolean') return 'The follow-up switch must be true or false.'
  return null
}

export async function saveEmailSettings(
  db: D1Database,
  adminId: string,
  patch: Record<string, unknown>,
): Promise<EmailSettingsDto> {
  const current = await readEmailSettings(db)
  const str = (key: keyof EmailSettingsDto, max = 200): string => {
    if (!(key in patch)) return String(current[key] ?? '')
    return String(patch[key] ?? '').replace(/[\r\n]+/g, ' ').trim().slice(0, max)
  }
  const num = (key: keyof EmailSettingsDto, fallback: number): number => {
    const raw = patch[key]
    if (raw === undefined) return fallback
    const parsed = Number(raw)
    return Number.isFinite(parsed) ? Math.floor(parsed) : fallback
  }
  const next: EmailSettingsDto = {
    ...current,
    provider: patch.provider === 'test' || patch.provider === 'resend' ? patch.provider : current.provider,
    fromName: str('fromName', 120),
    fromEmail: str('fromEmail', 320),
    replyTo: str('replyTo', 320),
    sendingDomain: str('sendingDomain', 253).toLowerCase(),
    inboundAddress: str('inboundAddress', 320),
    signature: typeof patch.signature === 'string' ? patch.signature.replace(/\r\n/g, '\n').slice(0, 2000) : current.signature,
    defaultLanguage: str('defaultLanguage', 10) || 'en',
    timezone: str('timezone', 64) || 'Africa/Nairobi',
    dailySendLimit: num('dailySendLimit', current.dailySendLimit),
    followupEnabled: typeof patch.followupEnabled === 'boolean' ? patch.followupEnabled : current.followupEnabled,
    followupFirstDays: num('followupFirstDays', current.followupFirstDays),
    followupSecondDays: num('followupSecondDays', current.followupSecondDays),
    minFollowupHours: num('minFollowupHours', current.minFollowupHours),
    maxAttempts: Math.min(3, num('maxAttempts', current.maxAttempts)),
    updatedAt: current.updatedAt,
    updatedBy: current.updatedBy,
  }
  const derived = deriveDomainStatus(next)
  const senderUnchanged =
    next.fromEmail.trim().toLowerCase() === current.fromEmail.trim().toLowerCase() &&
    next.sendingDomain.trim().toLowerCase() === current.sendingDomain.trim().toLowerCase()
  // Suspension is an explicit administrator state and is not cleared by editing
  // the sender fields. An unrelated setting change (a daily limit, say) must not
  // silently undo a recorded verification, but changing the sender does.
  const status =
    current.domainStatus === 'suspended'
      ? 'suspended'
      : current.domainStatus === 'verified' && senderUnchanged
        ? 'verified'
        : derived
  const now = nowIso()
  await run(
    db,
    `UPDATE email_settings SET provider = ?, from_name = ?, from_email = ?, reply_to = ?, sending_domain = ?,
       inbound_address = ?, signature = ?, default_language = ?, timezone = ?, domain_status = ?,
       domain_verified_at = ?, domain_note = ?, daily_send_limit = ?, followup_enabled = ?,
       followup_first_days = ?, followup_second_days = ?, min_followup_hours = ?, max_attempts = ?,
       updated_at = ?, updated_by = ? WHERE id = 'default'`,
    next.provider,
    next.fromName,
    next.fromEmail,
    next.replyTo,
    next.sendingDomain,
    next.inboundAddress,
    next.signature,
    next.defaultLanguage,
    next.timezone,
    status,
    status === 'verified' ? current.domainVerifiedAt : null,
    status === 'verified' ? current.domainNote : null,
    next.dailySendLimit,
    next.followupEnabled ? 1 : 0,
    next.followupFirstDays,
    next.followupSecondDays,
    next.minFollowupHours,
    next.maxAttempts,
    now,
    adminId,
  )
  return readEmailSettings(db)
}

/**
 * Records an administrator's explicit domain verification. In simulation mode
 * this is labelled as such; no DNS lookup happens here. A live provider still
 * requires the provider dashboard to show the domain as verified.
 */
export async function setDomainState(
  db: D1Database,
  adminId: string,
  action: 'verify' | 'suspend' | 'reset',
  note: string,
): Promise<EmailSettingsDto> {
  const current = await readEmailSettings(db)
  const now = nowIso()
  if (action === 'verify') {
    if (deriveDomainStatus(current) === 'not_configured' || deriveDomainStatus(current) === 'incomplete') {
      throw new ApiError(409, 'sender_incomplete', 'Enter the sender name, sender email and sending domain first.')
    }
    await run(
      db,
      "UPDATE email_settings SET domain_status = 'verified', domain_verified_at = ?, domain_note = ?, updated_at = ?, updated_by = ? WHERE id = 'default'",
      now,
      note || (current.provider === 'test' ? 'Test mode: no DNS records were checked.' : 'Marked verified by an administrator.'),
      now,
      adminId,
    )
  } else if (action === 'suspend') {
    await run(
      db,
      "UPDATE email_settings SET domain_status = 'suspended', domain_note = ?, updated_at = ?, updated_by = ? WHERE id = 'default'",
      note || 'Sending suspended by an administrator.',
      now,
      adminId,
    )
  } else {
    await run(
      db,
      "UPDATE email_settings SET domain_status = 'awaiting_dns', domain_verified_at = NULL, domain_note = NULL, updated_at = ?, updated_by = ? WHERE id = 'default'",
      now,
      adminId,
    )
  }
  return readEmailSettings(db)
}
