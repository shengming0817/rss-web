/** MDM browser protocol policy over the shared HTTP executor. No retries. */
import { errorResponses } from './generated/mdm/errors'
import { createIdentityTransport, decodeIdentityError } from './identity'
import { createMdmHttpTransport } from './mdm-http'
import {
  identityWireFailure,
  agentWireFailure,
  protocolError,
  retryAfterSeconds,
} from './wire-error'
import type { HttpTransport, RssApiError } from './types'
export type {
  BinaryResponse,
  HttpTransport,
  NoContentRequest,
  RequestOptions,
  RssApiError,
} from './types'
export { isRssApiError } from './wire-error'
export function decodeMdmError(status: number, value: unknown, retryAfter?: unknown): RssApiError {
  if (status === 413) return identityWireFailure(413, 'request_too_large')
  const identity = decodeIdentityError(status, value, retryAfter)
  if (identity.cause === 'wire') return identity
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    !errorResponses.some((r) => r.status === status && r.validate(value))
  )
    return protocolError(status)
  const code = Reflect.get(value, 'code')
  if (typeof code !== 'string') return protocolError(status)
  if (status === 429) {
    const seconds = retryAfterSeconds(retryAfter)
    return seconds === undefined
      ? protocolError(status)
      : identityWireFailure(status, code, seconds)
  }
  const issuance = Reflect.get(value, 'issuanceId')
  return typeof issuance === 'string'
    ? agentWireFailure(status, code, issuance)
    : identityWireFailure(status, code)
}
export function createMdmTransport(): HttpTransport {
  return createMdmHttpTransport(decodeMdmError)
}

// MDM admission can reject before the shared Identity handler runs.
const identityIngressStatus: Readonly<Record<string, number>> = {
  permission_denied: 403,
  request_limited: 429,
  operation_unknown: 503,
  operation_rollback_unconfirmed: 503,
  request_deadline: 504,
}

function decodeMdmIdentityError(status: number, value: unknown, retryAfter?: unknown): RssApiError {
  if (status === 413) return decodeMdmError(status, value)
  if (value && typeof value === 'object' && Object.keys(value).join() === 'code') {
    const code = Reflect.get(value, 'code')
    if (typeof code === 'string' && identityIngressStatus[code] === status)
      return decodeMdmError(status, value, retryAfter)
  }
  return decodeIdentityError(status, value, retryAfter)
}

export function createMdmIdentityTransport(): HttpTransport {
  return createIdentityTransport(decodeMdmIdentityError)
}

export { loadMdmHostConfig, mdmTenantFromPath, type MdmHostConfig } from './mdm-host'
