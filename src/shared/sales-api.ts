// Types shared by the admin dashboard and the Worker. Type-only: nothing here
// reaches the client bundle except at build time.
import type { LeadStats } from './leads'

export type AdminRole = 'owner' | 'admin' | 'viewer'

export interface AdminProfile {
  id: string
  email: string
  displayName: string | null
  role: AdminRole
  status: 'active' | 'suspended'
  lastSeenAt: string | null
}

export interface MigrationSummary {
  applied: number
  pending: number
  drifted: number
  latest: number
}

export interface JobCounts {
  queued: number
  running: number
  succeeded: number
  failed: number
  canceled: number
}

export interface SystemSummary {
  appEnv: 'development' | 'preview' | 'production'
  timezone: string
  currency: string
  origin: string | null
  authConfigured: boolean
  dbConfigured: boolean
  migrations: MigrationSummary
  jobs: JobCounts
  admins: number
}

export interface SessionResponse {
  admin: AdminProfile
  system: SystemSummary
  canWrite: boolean
}

export interface OverviewResponse {
  system: SystemSummary
  activity: { last24h: number; deniedLast24h: number; recent: AuditEntryDto[] }
  jobs: { due: number; failed: number; oldestFailedAt: string | null }
  leads: LeadStats
}

export interface AuditEntryDto {
  id: string
  action: string
  outcome: 'success' | 'failure' | 'denied'
  actorEmail: string | null
  actorAdminId: string | null
  entityType: string | null
  entityId: string | null
  metadata: Record<string, unknown>
  createdAt: string
}

export interface JobDto {
  id: string
  type: string
  status: 'queued' | 'running' | 'succeeded' | 'failed' | 'canceled'
  attempts: number
  maxAttempts: number
  runAt: string
  lastError: string | null
  createdAt: string
  updatedAt: string
  finishedAt: string | null
  idempotencyKey: string | null
}

export interface JobListResponse {
  jobs: JobDto[]
  counts: JobCounts
}

export interface AdminListResponse {
  admins: AdminProfile[]
}

export interface TickResponse {
  claimed: number
  succeeded: number
  failed: number
  durationMs: number
}
