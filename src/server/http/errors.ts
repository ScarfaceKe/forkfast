import { MigrationError } from '../db/migrator'
import { DatabaseUnavailableError } from '../db/client'
import { jsonError } from './responses'

export class ApiError extends Error {
  readonly status: number
  readonly code: string
  readonly details?: unknown

  constructor(status: number, code: string, message: string, details?: unknown) {
    super(message)
    this.name = 'ApiError'
    this.status = status
    this.code = code
    this.details = details
  }
}

export const unauthorized = (message = 'Sign in is required.') => new ApiError(401, 'unauthorized', message)
export const forbidden = (message = 'This account does not have access.', details?: unknown) =>
  new ApiError(403, 'forbidden', message, details)
export const badRequest = (message: string, details?: unknown) => new ApiError(400, 'bad_request', message, details)
export const notFound = (message = 'Not found.') => new ApiError(404, 'not_found', message)
export const unavailable = (code: string, message: string) => new ApiError(503, code, message)

/** Maps anything thrown by a route to the standard error envelope. */
export function handleApiError(error: unknown): Response {
  if (error instanceof ApiError) return jsonError(error.status, error.code, error.message, error.details)

  if (error instanceof DatabaseUnavailableError) {
    return jsonError(503, 'db_unavailable', 'The sales database is not configured for this deployment.')
  }

  if (error instanceof MigrationError) {
    console.error('migration_failed', error.version, error.message)
    return jsonError(500, 'migration_failed', 'The database schema is not up to date. Check the migration status.')
  }

  console.error('unhandled_api_error', error instanceof Error ? `${error.name}: ${error.message}` : String(error))
  return jsonError(500, 'internal_error', 'Something went wrong on the server.')
}
