import type { RssApiError, RssApiErrorCause } from './types'

class RssApiErrorImpl extends Error implements RssApiError {
  override readonly name = 'RssApiError' as const
  declare readonly requestId?: string
  declare readonly issuanceId?: string
  declare readonly retryAfterSeconds?: number
  declare readonly status?: number
  constructor(
    override readonly cause: RssApiErrorCause,
    readonly code: string,
    status?: number,
    details: { issuanceId?: string; retryAfterSeconds?: number; requestId?: string } = {},
  ) {
    super(code)
    if (status !== undefined) this.status = status
    if (details.requestId !== undefined) this.requestId = details.requestId
    if (details.issuanceId !== undefined) this.issuanceId = details.issuanceId
    if (details.retryAfterSeconds !== undefined) this.retryAfterSeconds = details.retryAfterSeconds
  }
}

export function isRssApiError(value: unknown): value is RssApiError {
  return value instanceof RssApiErrorImpl
}
export function protocolError(status?: number): RssApiError {
  return new RssApiErrorImpl('protocol', 'INVALID_RESPONSE', status)
}
export function clientError(): RssApiError {
  return new RssApiErrorImpl('client', 'INVALID_REQUEST')
}
export function abortedError(): RssApiError {
  return new RssApiErrorImpl('aborted', 'REQUEST_ABORTED')
}
export function timeoutError(): RssApiError {
  return new RssApiErrorImpl('timeout', 'REQUEST_TIMEOUT')
}
export function networkError(): RssApiError {
  return new RssApiErrorImpl('network', 'NETWORK_ERROR')
}
export function retryAfterSeconds(value: unknown): number | undefined {
  if (typeof value !== 'string' || !/^\d+$/.test(value.trim())) return undefined
  const seconds = Number(value.trim())
  return Number.isSafeInteger(seconds) && seconds >= 1 && seconds <= 4_294_967_295
    ? seconds
    : undefined
}

export function identityWireFailure(
  status: number,
  code: string,
  retryAfterSeconds?: number,
): RssApiError {
  return new RssApiErrorImpl(
    'wire',
    code,
    status,
    retryAfterSeconds === undefined ? {} : { retryAfterSeconds },
  )
}

/** Only the closed Agent error decoder supplies this validated locator. */
export function agentWireFailure(status: number, code: string, issuanceId?: string): RssApiError {
  return new RssApiErrorImpl('wire', code, status, issuanceId === undefined ? {} : { issuanceId })
}

export function withRequestId(error: RssApiError, value: unknown): RssApiError {
  if (
    typeof value !== 'string' ||
    !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value) ||
    value === '00000000-0000-0000-0000-000000000000'
  )
    return error
  return new RssApiErrorImpl(error.cause, error.code, error.status, {
    ...error,
    requestId: value.toLowerCase(),
  })
}
