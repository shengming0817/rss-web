// @vitest-environment node
import { expect, it } from 'vitest'
import { createDemoServer, POLICY } from './server'
import { TENANT } from './constants'
import * as schemas from '@rss/api/da-schemas'
it('serves formal configuration and RP schemas and recovers an unknown committed publication', () => {
  const server = createDemoServer(),
    base = '/api/v1/tenants/' + TENANT
  const login = server.handle(
      'POST',
      '/api/v1/identity/tenants/' + TENANT + '/login',
      { login: 'demo', password: 'demo' },
      {},
    ),
    headers = {
      cookie: login.headers!['Set-Cookie']!.split(';')[0]!,
      'x-identity-request': '1',
      'x-csrf-token': (login.body as { csrfToken: string }).csrfToken,
    }
  const current = server.handle(
    'GET',
    base + '/da/admin/configurations/' + POLICY,
    undefined,
    headers,
  )
  expect(
    schemas.getApiV1TenantsByTenantDaAdminConfigurationsByIdResponse.validateRoot(current.body),
  ).toBe(true)
  const rp = server.handle(
    'GET',
    base + '/device-access/enterprise/configuration/rp%3Ademo',
    undefined,
    headers,
  )
  expect(
    schemas.getApiV1TenantsByTenantDeviceAccessEnterpriseConfigurationByIdResponse.validateRoot(
      rp.body,
    ),
  ).toBe(true)
  const publication = current.body as { revision: number }
  const operationId = '55555555-5555-4555-8555-555555555555'
  server.handle('POST', '/api/__demo/scenario', { scenario: 'unknown' }, headers)
  expect(
    server.handle(
      'POST',
      base + '/device-access/configurations',
      { operationId, expectedRevision: 1, publication: { ...publication, revision: 2 } },
      headers,
    ).status,
  ).toBe(503)
  expect(
    server.handle(
      'GET',
      base + '/da/admin/configuration-operations/' + operationId,
      undefined,
      headers,
    ).body,
  ).toMatchObject({ revision: 2 })
  expect(
    server.handle('POST', base + '/device-access/configurations', {}, { cookie: headers.cookie })
      .status,
  ).toBe(403)
})

it('expires the original session once and allows a fresh demo login', () => {
  const server = createDemoServer(),
    root = '/api/v1/identity/tenants/' + TENANT
  function login() {
    return server.handle('POST', root + '/login', { login: 'demo', password: 'demo' }, {})
  }
  const first = login(),
    cookie = first.headers!['Set-Cookie']!.split(';')[0]!
  server.handle('POST', '/api/__demo/scenario', { scenario: 'expired' }, {})
  expect(server.handle('GET', root + '/session', undefined, { cookie }).status).toBe(401)
  const next = login()
  expect(
    server.handle('GET', root + '/session', undefined, {
      cookie: next.headers!['Set-Cookie']!.split(';')[0]!,
    }).status,
  ).toBe(200)
  expect(server.handle('POST', '/api/__demo/scenario', { scenario: 'offline' }, {}).status).toBe(
    400,
  )
})
