import { expect, it, vi } from 'vitest'
import axios from 'axios'
import AxiosMockAdapter from 'axios-mock-adapter'
import { createMdmIdentityTransport, createMdmTransport, decodeMdmError } from './mdm'
import {
  postApiV1TenantsByTenantGroupsById,
  getApiV1TenantsByTenantPoliciesByPolicyAssignments,
} from './generated/mdm'

it('accepts product and embedded authentication errors without exposing server detail', () => {
  expect(decodeMdmError(403, { code: 'csrf_rejected' })).toMatchObject({
    cause: 'wire',
    code: 'csrf_rejected',
  })
  expect(decodeMdmError(503, { code: 'operation_unknown' })).toMatchObject({
    cause: 'wire',
    code: 'operation_unknown',
  })
  expect(
    decodeMdmError(409, { code: 'stale_plan', device: null, stage: 'capability' }),
  ).toMatchObject({ cause: 'protocol' })
  expect(decodeMdmError(409, { code: 'stale_plan', device: {}, stage: 'capability' }).cause).toBe(
    'protocol',
  )
  expect(decodeMdmError(401, { code: 'permission_denied' }).cause).toBe('wire')
})

it('keeps gateway deadlines and unknown settlement on the MDM identity transport', async () => {
  const instance = axios.create()
  const mock = new AxiosMockAdapter(instance)
  const create = vi.spyOn(axios, 'create').mockReturnValueOnce(instance)
  const transport = createMdmIdentityTransport()
  create.mockRestore()
  const refresh = () =>
    transport.request({
      method: 'POST',
      path: '/api/v1/identity/tenants/{tenant}/session/refresh',
      pathParams: { tenant: '11111111-1111-4111-8111-111111111111' },
      successStatus: 200,
      decode: (value) => value,
    })
  try {
    mock.onPost().replyOnce(429, { code: 'request_limited' }, { 'Retry-After': '1' })
    await expect(refresh()).rejects.toMatchObject({
      cause: 'wire',
      code: 'request_limited',
      retryAfterSeconds: 1,
    })
    mock.onPost().replyOnce(429, { code: 'request_limited' }, { 'Retry-After': '3' })
    await expect(refresh()).rejects.toMatchObject({ cause: 'wire', retryAfterSeconds: 3 })
    mock.onPost().replyOnce(429, { code: 'request_limited' })
    await expect(refresh()).rejects.toMatchObject({ cause: 'protocol', status: 429 })
    mock.onPost().replyOnce(503, { code: 'identity_unavailable' })
    await expect(refresh()).rejects.toMatchObject({ cause: 'wire', code: 'identity_unavailable' })
    mock.onPost().replyOnce(504, { code: 'request_deadline' })
    await expect(refresh()).rejects.toMatchObject({ cause: 'wire', code: 'request_deadline' })
    mock.onPost().replyOnce(409, { code: 'enrollment_paused', issuanceId: null })
    await expect(refresh()).rejects.toMatchObject({ cause: 'protocol', status: 409 })
    expect(mock.history.post).toHaveLength(6)
  } finally {
    mock.restore()
  }
})

it('distinguishes registration quotas from the service and nginx request limits', () => {
  const limited = { code: 'request_limited' }
  expect(decodeMdmError(429, { code: 'registration_limit' })).toMatchObject({
    cause: 'wire',
    code: 'registration_limit',
  })
  expect(decodeMdmError(429, limited, '1').retryAfterSeconds).toBe(1)
  expect(decodeMdmError(429, limited, '3').cause).toBe('protocol')
  expect(decodeMdmError(429, limited, '2').cause).toBe('protocol')
  expect(decodeMdmError(429, { code: 'rate_limited' }, '31').retryAfterSeconds).toBe(31)
})

it('retains the nginx request limit on generated MDM operations', async () => {
  const instance = axios.create()
  const mock = new AxiosMockAdapter(instance)
  const create = vi.spyOn(axios, 'create').mockReturnValueOnce(instance)
  const transport = createMdmTransport()
  create.mockRestore()
  const id = '11111111-1111-4111-8111-111111111111'
  const read = () =>
    getApiV1TenantsByTenantPoliciesByPolicyAssignments(transport, {
      pathParams: { tenant: id, policy: id },
    })
  const limited = { code: 'request_limited' }
  const headers = (retryAfter: string) => ({
    'Content-Type': 'application/json',
    'Retry-After': retryAfter,
  })
  try {
    mock.onGet().replyOnce(429, limited, headers('3'))
    await expect(read()).rejects.toMatchObject({
      cause: 'wire',
      code: 'request_limited',
      retryAfterSeconds: 3,
    })
    mock.onGet().replyOnce(429, limited, headers('1'))
    await expect(read()).rejects.toMatchObject({ cause: 'wire', retryAfterSeconds: 1 })
    mock.onGet().replyOnce(429, limited, headers('2'))
    await expect(read()).rejects.toMatchObject({ cause: 'protocol', status: 429 })
    mock.onGet().replyOnce(429, { ...limited, detail: 'private' }, headers('3'))
    await expect(read()).rejects.toMatchObject({ cause: 'protocol', status: 429 })
    expect(mock.history.get).toHaveLength(4)
  } finally {
    mock.restore()
  }
})

it('decodes the current Agent pause envelope without classifying a rejected create as unknown', () => {
  expect(decodeMdmError(409, { code: 'enrollment_paused', issuanceId: null })).toMatchObject({
    cause: 'wire',
    status: 409,
    code: 'enrollment_paused',
  })
  expect(decodeMdmError(409, { code: 'enrollment_paused', issuanceId: 'bad' }).cause).toBe(
    'protocol',
  )
  expect(decodeMdmError(418, { code: 'enrollment_paused', issuanceId: null }).cause).toBe(
    'protocol',
  )
})

it('preserves closed package rejection reasons while rejecting malformed status/envelopes', () => {
  for (const code of [
    'agent_package_installer_mismatch',
    'agent_package_lifecycle_not_admitted',
    'agent_package_source_not_admitted',
    'agent_package_binding_not_admitted',
  ]) {
    expect(decodeMdmError(409, { code })).toMatchObject({ cause: 'wire', code })
    expect(decodeMdmError(409, { code, detail: 'secret' }).cause).toBe('protocol')
  }
})

it('rejects raw domain requests instead of accepting a parallel handwritten contract', async () => {
  const transport = createMdmTransport()
  await expect(
    transport.request({
      method: 'GET',
      path: '/api/v1/tenants/{tenant}/policies',
      successStatus: 200,
      decode: (v) => v,
    }),
  ).rejects.toMatchObject({ cause: 'client' })
})
it('keeps caller credentials and tenant authority out of generated requests', async () => {
  for (const header of ['Authorization', 'X-Tenant-ID', 'X-CSRF-Token'])
    await expect(
      getApiV1TenantsByTenantPoliciesByPolicyAssignments(createMdmTransport(), {
        pathParams: { id: '11111111-1111-4111-8111-111111111111' },
        headers: { [header]: 'secret' },
      } as never),
    ).rejects.toMatchObject({ cause: 'client' })
})
it('enforces the complete UTF-8 JSON ingress budget on generated operations', async () => {
  const instance = axios.create(),
    mock = new AxiosMockAdapter(instance),
    spy = vi.spyOn(axios, 'create').mockReturnValueOnce(instance)
  const transport = createMdmTransport()
  spy.mockRestore()
  const id = '11111111-1111-4111-8111-111111111111'
  const body = {
    operationId: id,
    expectedRevision: 0,
    input: { action: 'edit' as const, presentation: { extension: '' } },
  }
  const base = new TextEncoder().encode(JSON.stringify(body)).byteLength
  mock.onPost(`/api/v1/tenants/11111111-1111-4111-8111-111111111111/groups/${id}`).reply(
    200,
    {
      operation: id,
      group: {
        id,
        kind: 'static',
        systemSelector: null,
        assetContext: 'endpoint',
        presentation: {},
        revision: 1,
        calculationRevision: 1,
        memberVersion: 1,
        memberCount: 0,
        ruleVersion: null,
        deleted: false,
      },
      added: 0,
      removed: 0,
      task: null,
    },
    { 'Content-Type': 'application/json' },
  )
  body.input.presentation.extension = 'a'.repeat(16384 - base)
  await postApiV1TenantsByTenantGroupsById(transport, {
    pathParams: { tenant: '11111111-1111-4111-8111-111111111111', id },
    body,
  })
  body.input.presentation.extension += '界'
  await expect(
    postApiV1TenantsByTenantGroupsById(transport, {
      pathParams: { tenant: '11111111-1111-4111-8111-111111111111', id },
      body,
    }),
  ).rejects.toMatchObject({
    status: 413,
    cause: 'wire',
    code: 'request_too_large',
  })
  expect(mock.history.post).toHaveLength(1)
  expect(new TextEncoder().encode(mock.history.post[0]!.data).byteLength).toBe(16384)
  mock.restore()
})

it('preserves only a public HTTP response request UUID and leaves response loss unlocated', async () => {
  const instance = axios.create()
  const mock = new AxiosMockAdapter(instance)
  const spy = vi.spyOn(axios, 'create').mockReturnValueOnce(instance)
  const transport = createMdmTransport()
  spy.mockRestore()
  const id = '11111111-1111-4111-8111-111111111111'
  const url = `/api/v1/tenants/11111111-1111-4111-8111-111111111111/policies/${id}/assignments`
  const read = () =>
    getApiV1TenantsByTenantPoliciesByPolicyAssignments(transport, {
      pathParams: { tenant: '11111111-1111-4111-8111-111111111111', policy: id },
    })
  mock
    .onGet(url)
    .replyOnce(
      403,
      { code: 'permission_denied' },
      { 'Content-Type': 'application/json', 'X-Request-Id': id },
    )
  await expect(read()).rejects.toMatchObject({ code: 'permission_denied', requestId: id })
  mock
    .onGet(url)
    .replyOnce(
      403,
      { code: 'permission_denied' },
      { 'Content-Type': 'application/json', 'X-Request-Id': 'private-header' },
    )
  await expect(read()).rejects.not.toHaveProperty('requestId')
  mock.onGet(url).networkErrorOnce()
  await expect(read()).rejects.not.toHaveProperty('requestId')
})
