/** MOCK_SOURCE: isolated loopback responses for the same generated DA client. */
import { randomUUID } from 'node:crypto'
import { TENANT, INSTANCE } from './constants'
import { directoryPage } from './directory'
import type { Publication, Binding, EnterpriseChange } from '@rss/device-access/model'
interface Reply {
  status: number
  body?: unknown
  headers?: Record<string, string>
}
export const DEVICE = '22222222-2222-4222-8222-222222222222'
export const POLICY = '33333333-3333-4333-8333-333333333333'
export function createDemoServer() {
  const configurations = new Map<string, Publication>(),
    bindings = new Map<string, Binding>(),
    enterprise = new Map<string, Record<string, unknown>>(),
    operations = new Map<string, unknown>(),
    sessions = new Map<string, { id: string; csrf: string; reader: boolean }>()
  configurations.set(POLICY, {
    id: POLICY,
    revision: 1,
    version: POLICY,
    target: { kind: 'tenant_default' },
    enabled: true,
    managedFields: [],
    configuration: {
      windows: { kind: 'rss_factor', accounts: ['local'] },
      enabled: true,
      selfEnrollment: true,
      role: null,
      mac: null,
    },
  })
  enterprise.set('rp:demo', {
    id: 'rp:demo',
    kind: 'relying_party',
    value: {
      id: 'demo',
      revision: 1,
      enabled: true,
      callback: 'https://app.example.test/callback',
      capabilities: ['native_key'],
      targetFingerprint: 'a'.repeat(64),
    },
  })
  let scenario = 'normal'
  const fail = (status: number, code: string): Reply => ({ status, body: { code } }),
    ok = (body: unknown): Reply => ({ status: 200, body })
  const sessionBody = (s: { id: string; csrf: string }) => ({
    session: {
      id: s.id,
      issuedAt: Math.floor(Date.now() / 1000),
      idleExpiresAt: Math.floor(Date.now() / 1000) + 3600,
      absoluteExpiresAt: Math.floor(Date.now() / 1000) + 7200,
    },
    identity: { principalId: INSTANCE, hasLocalPassword: true },
    csrfToken: s.csrf,
  })
  return {
    handle(
      method: string,
      url: string,
      body: unknown,
      headers: Record<string, string | string[] | undefined>,
    ): Reply {
      const parsed = new URL(url, 'http://127.0.0.1'),
        path = parsed.pathname,
        identity = '/api/v1/identity/tenants/' + TENANT,
        root = '/api/v1/tenants/' + TENANT
      if (path === '/api/__demo/scenario' && method === 'POST') {
        const value = body as { scenario?: string }
        if (
          !value?.scenario ||
          ![
            'normal',
            'readonly',
            'forbidden',
            'empty',
            'conflict',
            'unknown',
            'unavailable',
            'expired',
            'stepup',
          ].includes(value.scenario)
        )
          return fail(400, 'malformed_request')
        scenario = value.scenario
        return ok({ scenario })
      }
      if (path === identity + '/login-options' && method === 'GET') return ok({ providers: [] })
      if (path === identity + '/login' && method === 'POST') {
        const v = body as { login?: string; password?: string }
        if (!v || !['demo', 'reader'].includes(v.login ?? '') || v.password !== 'demo')
          return fail(401, 'invalid_credential')
        const s = {
          id: randomUUID(),
          csrf: randomUUID().replaceAll('-', '').repeat(2),
          reader: v.login === 'reader',
        }
        sessions.set(s.id, s)
        return {
          ...ok(sessionBody(s)),
          headers: { 'Set-Cookie': 'rss-da-demo=' + s.id + '; Path=/; HttpOnly; SameSite=Strict' },
        }
      }
      const id = String(headers['cookie'] ?? '')
          .split(';')
          .map((x) => x.trim())
          .find((x) => x.startsWith('rss-da-demo='))
          ?.slice(12),
        session = id ? sessions.get(id) : undefined
      if (!session)
        return fail(401, path.includes('/identity/') ? 'invalid_credential' : 'invalid_identity')
      if (scenario === 'expired') {
        scenario = 'normal'
        sessions.delete(session.id)
        return fail(401, 'invalid_credential')
      }
      if (
        method !== 'GET' &&
        (headers['x-csrf-token'] !== session.csrf || headers['x-identity-request'] !== '1')
      )
        return fail(403, 'csrf_rejected')
      if (path === identity + '/session' && method === 'GET') return ok(sessionBody(session))
      if (path === identity + '/session/refresh' && method === 'POST') {
        session.csrf = randomUUID().replaceAll('-', '').repeat(2)
        return ok(sessionBody(session))
      }
      if (path === identity + '/session/reauthenticate' && method === 'POST')
        return ok(sessionBody(session))
      if (path === identity + '/session/logout' && method === 'POST') {
        sessions.delete(session.id)
        return {
          status: 204,
          headers: { 'Set-Cookie': 'rss-da-demo=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0' },
        }
      }
      if (path === '/api/v1/identity-host/tenants/' + TENANT + '/context' && method === 'GET')
        return ok({
          tenantId: TENANT,
          principalId: INSTANCE,
          sessionId: session.id,
          navigation: { manageAccounts: false, manageProviders: false },
        })
      if (path === identity + '/webauthn/operation/cancel' && method === 'POST')
        return ok({ cancelled: true })
      if (path === identity + '/webauthn/credentials' && method === 'GET') return ok([])
      if (scenario === 'forbidden') return fail(403, 'permission_denied')
      if (scenario === 'unavailable') return fail(503, 'service_unavailable')
      if (method !== 'GET') {
        if (session.reader || scenario === 'readonly') return fail(403, 'permission_denied')
        if (scenario === 'conflict') return fail(409, 'operation_conflict')
        if (scenario === 'stepup') return fail(403, 'reauthentication_required')
      }
      const directory = (items: object[]) =>
        ok(
          directoryPage(
            scenario === 'empty' ? [] : items.map((item) => ({ ...item })),
            parsed.searchParams,
            session.id + path,
          ),
        )
      if (path === root + '/da/admin/configurations' && method === 'GET')
        return directory([...configurations.values()])
      const config = path.match(/\/da\/admin\/configurations\/([^/]+)(\/versions)?$/)
      if (config && method === 'GET') {
        const value = configurations.get(config[1]!)
        return value
          ? config[2]
            ? ok({ items: [value], nextCursor: null })
            : ok(value)
          : fail(404, 'inventory_not_found')
      }
      const operation = path.match(/\/da\/admin\/configuration-operations\/([^/]+)$/)
      if (operation && method === 'GET')
        return operations.has(operation[1]!)
          ? ok(operations.get(operation[1]!))
          : fail(404, 'operation_not_found')
      const enterpriseOperation = path.match(
        /\/device-access\/enterprise\/configuration\/operations\/([^/]+)$/,
      )
      if (enterpriseOperation && method === 'GET')
        return operations.has(enterpriseOperation[1]!)
          ? ok(operations.get(enterpriseOperation[1]!))
          : fail(404, 'operation_not_found')
      if (path === root + '/device-access/configurations' && method === 'POST') {
        const v = body as {
          operationId: string
          expectedRevision: number
          publication: Publication
        }
        if (configurations.get(v.publication.id)?.revision !== (v.expectedRevision || undefined))
          return fail(409, 'operation_conflict')
        configurations.set(v.publication.id, v.publication)
        operations.set(v.operationId, v.publication)
        return scenario === 'unknown' ? fail(503, 'service_unavailable') : ok(v.publication)
      }
      if (path === root + '/device-access/enterprise/configuration' && method === 'GET')
        return directory([...enterprise.values()])
      if (path === root + '/device-access/enterprise/configuration' && method === 'POST') {
        const v = body as EnterpriseChange,
          c = v.configuration
        if (c.kind === 'windows_key') return fail(400, 'malformed_request')
        const key =
            c.kind === 'relying_party'
              ? 'rp:' + c.id
              : `subject:${c.provider}:${c.person.principal}`,
          record = {
            id: key,
            kind: c.kind,
            value: {
              ...c,
              kind: undefined,
              revision: v.expectedRevision + 1,
              ...(c.kind === 'relying_party' ? { targetFingerprint: 'a'.repeat(64) } : {}),
            },
          }
        enterprise.set(key, record)
        if (c.kind === 'relying_party')
          operations.set(v.operationId, {
            operationId: v.operationId,
            applicationId: c.id,
            revision: v.expectedRevision + 1,
            enabled: c.enabled,
          })
        return scenario === 'unknown' ? fail(503, 'service_unavailable') : ok(record)
      }
      const rp = path.match(/\/device-access\/enterprise\/configuration\/([^/]+)$/)
      if (rp && method === 'GET')
        return enterprise.has(decodeURIComponent(rp[1]!))
          ? ok(enterprise.get(decodeURIComponent(rp[1]!)))
          : fail(404, 'inventory_not_found')
      const device = path.match(/\/da\/admin\/devices\/([^/]+)\/(status|reports|inventory)$/)
      if (device && method === 'GET') {
        if (device[1] !== DEVICE) return fail(404, 'inventory_not_found')
        if (device[2] === 'status') return ok(null)
        if (device[2] === 'reports') return ok({ items: [], nextCursor: null })
        return fail(503, 'service_unavailable')
      }
      const bindingList = path.match(/\/devices\/([^/]+)\/device-access$/)
      if (bindingList && method === 'GET')
        return directory([...bindings.values()].filter((v) => v.device === bindingList[1]))
      if (/\/devices\/[^/]+\/device-access\/materials$/.test(path) && method === 'GET')
        return directory([])
      return fail(400, 'action_not_supported')
    },
  }
}
