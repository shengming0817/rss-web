import axios from 'axios'
import { routes } from './generated/da/routes'
import { decodeIdentityError } from './identity'
import { errorResponses } from './generated/da/errors'
import { execute } from './transport'
import { clientError, identityWireFailure } from './wire-error'
import type { HttpTransport, NoContentRequest, RequestOptions } from './types'

const configPath = '/api/v1/da-host/config.json'

function decodeDaError(status: number, value: unknown, retryAfter?: unknown) {
  const identity = decodeIdentityError(status, value, retryAfter)
  if (identity.cause === 'wire' || status === 429) return identity
  if (!errorResponses.some((branch) => branch.status === status && branch.validate(value)))
    return identity
  const code = value && typeof value === 'object' && Reflect.get(value, 'code')
  // DA can reject the same Cookie identity again while authorizing the directory read.
  if (typeof code !== 'string' || (status === 401 && code !== 'invalid_identity')) return identity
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
