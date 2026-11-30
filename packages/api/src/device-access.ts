import axios from 'axios'
import { routes } from './generated/da/routes'
import { decodeIdentityError } from './identity'
import { errorResponses } from './generated/da/errors'
import { execute } from './transport'
import { clientError, identityWireFailure, agentWireFailure } from './wire-error'
import type { HttpTransport, NoContentRequest, RequestOptions } from './types'

const configPath = '/api/v1/da-host/config.json'

// The pinned business carrier is open; only the product's known code/status pairs are authoritative.
const businessStatus: Readonly<Record<string, readonly number[]>> = {
  malformed_request: [400],
  request_too_large: [413],
  invalid_identity: [401],
  permission_denied: [403],
  operation_conflict: [409],
  inventory_not_found: [404],
  operation_not_found: [404],
  action_not_supported: [400],
  operation_unknown: [503],
  operation_rollback_unconfirmed: [503],
  service_unavailable: [503],
  query_cursor_invalidated: [409],
  query_read_conflict: [409],
  registration_limit: [409, 429],
  enrollment_paused: [409],
  credential_retired: [401],
  credential_revoked: [401],
  certificate_expired: [401],
  grant_expired: [403],
  grant_revoked: [403],
  activation_unknown: [503],
  issuance_unknown: [503],
}
function decodeDaError(status: number, value: unknown, retryAfter?: unknown) {
  const identity = decodeIdentityError(status, value, retryAfter)
  if (identity.cause === 'wire') return identity
  if (!value || typeof value !== 'object' || Array.isArray(value)) return identity
  const code = Reflect.get(value, 'code'),
    issuance = Reflect.get(value, 'issuanceId')
  if (
    typeof code !== 'string' ||
    !businessStatus[code]?.includes(status) ||
    Object.keys(value).some((key) => key !== 'code' && key !== 'issuanceId') ||
    !errorResponses.some((branch) => branch.status === status && branch.validate(value))
  )
    return identity
  if (issuance !== undefined) {
    if (
      typeof issuance !== 'string' ||
      !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(issuance) ||
      issuance === '00000000-0000-0000-0000-000000000000'
    )
      return identity
    return agentWireFailure(status, code, issuance)
  }
  return identityWireFailure(status, code)
}

/** Cookie-only DA management over the generated browser contract. No replay. */
export function createDeviceAccessTransport(): HttpTransport {
  const instance = axios.create({ baseURL: '' })
  return {
    async request(options: NoContentRequest | RequestOptions<unknown>) {
      const { path, method, contract } = options
      const host = !contract && method === 'GET' && path === configPath
      if (
        (!host &&
          (!contract ||
            contract.method !== method ||
            contract.path !== path ||
            !routes.some((route) => route.method === method && route.path === path))) ||
        'responseType' in options ||
        Object.entries(options.headers ?? {}).some(
          ([key, value]) =>
            !(
              ['x-identity-request', 'x-csrf-token'].includes(key.toLowerCase()) && method !== 'GET'
            ) && !(key.toLowerCase() === 'content-type' && value === contract?.contentType),
        )
      )
        throw clientError()
      return execute(instance, 30_000, options, decodeDaError, !!contract)
    },
  } as HttpTransport
}

export interface DeviceAccessHostConfig {
  readonly canonicalOrigin: string
  readonly tenant: string
  readonly oidcEnabled: boolean
}

export function loadDeviceAccessHostConfig(
  transport: HttpTransport,
  origin: string,
): Promise<DeviceAccessHostConfig> {
  return transport.request({
    method: 'GET',
    path: configPath,
    successStatus: 200,
    decode(value) {
      if (
        !value ||
        typeof value !== 'object' ||
        Array.isArray(value) ||
        Object.keys(value).sort().join() !== 'canonicalOrigin,oidcEnabled,tenant'
      )
        throw new Error('Invalid DA host configuration')
      const { canonicalOrigin, tenant, oidcEnabled } = value as Record<string, unknown>
      const url = new URL(origin)
      if (
        canonicalOrigin !== origin ||
        url.protocol !== 'https:' ||
        url.origin !== origin ||
        typeof tenant !== 'string' ||
        !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(tenant) ||
        tenant === '00000000-0000-0000-0000-000000000000' ||
        typeof oidcEnabled !== 'boolean'
      )
        throw new Error('Invalid DA origin, business tenant or OIDC setting')
      return Object.freeze({ canonicalOrigin, tenant, oidcEnabled })
    },
  })
}
