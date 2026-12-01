import {
  getApiV1TenantsByTenantDeviceAccessEnterpriseConfiguration as listEnterpriseConfigurations,
  getApiV1TenantsByTenantDeviceAccessEnterpriseConfigurationById as readEnterpriseConfiguration,
} from './generated/da'
import { it, expect, vi } from 'vitest'
import axios from 'axios'
import AxiosMockAdapter from 'axios-mock-adapter'
import { createDeviceAccessTransport, loadDeviceAccessHostConfig } from './device-access'
it('uses the generated DA reads and exact host configuration on one origin', async () => {
  const instance = axios.create()
  const mock = new AxiosMockAdapter(instance)
  const spy = vi.spyOn(axios, 'create').mockReturnValueOnce(instance)
  const transport = createDeviceAccessTransport()
  spy.mockRestore()
  const tenant = '11111111-1111-4111-8111-111111111111'
  const canonicalOrigin = 'https://da.example.test'
  const base = `/api/v1/tenants/${tenant}/device-access/enterprise/configuration`
  const row = {
    id: 'rp:app',
    kind: 'relying_party',
    value: {
      id: 'app',
      revision: 1,
      enabled: true,
      callback: 'https://app.example.test/callback',
      targetFingerprint: 'a'.repeat(64),
      capabilities: ['native_key'],
    },
  }
  const json = { 'content-type': 'application/json' }
  mock.onGet('/api/v1/da-host/config.json').reply(200, {
    tenant,
    canonicalOrigin,
    oidcEnabled: false,
  })
  mock.onGet(base).reply(200, { items: [row], nextCursor: null }, json)
  mock.onGet(base + '/rp%3Aapp').reply(200, row, json)
  expect(await loadDeviceAccessHostConfig(transport, canonicalOrigin)).toEqual({
    tenant,
    canonicalOrigin,
    oidcEnabled: false,
  })
  await expect(
    loadDeviceAccessHostConfig(transport, 'https://other.example.test'),
  ).rejects.toThrow()
  await expect(
    listEnterpriseConfigurations(transport, { pathParams: { tenant } }),
  ).resolves.toEqual({
    items: [row],
    nextCursor: null,
  })
  await expect(
    readEnterpriseConfiguration(transport, { pathParams: { tenant, id: 'rp:app' } }),
  ).resolves.toEqual(row)
  for (const [body, cause, code] of [
    [{ code: 'invalid_credential' }, 'wire', 'invalid_credential'],
    [{ code: 'invalid_identity' }, 'wire', 'invalid_identity'],
    [{ code: 'insufficient_privilege' }, 'protocol', 'INVALID_RESPONSE'],
    [{ code: 'unknown_error' }, 'protocol', 'INVALID_RESPONSE'],
    [{ code: 'invalid_identity', extra: true }, 'protocol', 'INVALID_RESPONSE'],
  ] as const) {
    mock.onGet(base).reply(401, body, json)
    mock.onGet(base + '/rp%3Aapp').reply(401, body, json)
    await expect(
      listEnterpriseConfigurations(transport, { pathParams: { tenant } }),
    ).rejects.toMatchObject({ status: 401, cause, code })
    await expect(
      readEnterpriseConfiguration(transport, { pathParams: { tenant, id: 'rp:app' } }),
    ).rejects.toMatchObject({ status: 401, cause, code })
  }
  for (const path of [base, '/api/v1/mdm-host/config.json'])
    await expect(
      transport.request({ method: 'GET', path, successStatus: 200, decode: (v) => v }),
    ).rejects.toMatchObject({ cause: 'client' })
  await expect(
    transport.request({
      method: 'GET',
      path: '/api/v1/da-host/config.json',
      headers: { Authorization: 'denied' },
      successStatus: 200,
      decode: (v) => v,
    }),
  ).rejects.toMatchObject({ cause: 'client' })
  mock.restore()
})
it('keeps unknown and malformed business errors uncertain instead of authorizing a retry', async () => {
  const instance = axios.create(),
    mock = new AxiosMockAdapter(instance)
  const spy = vi.spyOn(axios, 'create').mockReturnValueOnce(instance)
  const transport = createDeviceAccessTransport()
  spy.mockRestore()
  const tenant = '11111111-1111-4111-8111-111111111111',
    path = '/api/v1/tenants/' + tenant + '/device-access/enterprise/configuration',
    json = { 'content-type': 'application/json' }
  for (const [status, body] of [
    [409, { code: 'future_conflict' }],
    [403, { code: 'reauthentication_required', extra: true }],
    [409, { code: 'operation_conflict', issuanceId: 'bad' }],
    [400, { code: 'action_not_supported', detail: 'untrusted' }],
  ] as const) {
    mock.onGet(path).reply(status, body, json)
    await expect(
      listEnterpriseConfigurations(transport, { pathParams: { tenant } }),
    ).rejects.toMatchObject({ cause: 'protocol' })
  }
  mock.onGet(path).reply(409, { code: 'operation_conflict' }, json)
  await expect(
    listEnterpriseConfigurations(transport, { pathParams: { tenant } }),
  ).rejects.toMatchObject({ cause: 'wire', code: 'operation_conflict' })
  mock.restore()
})
