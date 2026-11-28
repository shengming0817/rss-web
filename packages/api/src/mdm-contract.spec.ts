import { describe, expect, it, vi } from 'vitest'
import axios from 'axios'
import MockAdapter from 'axios-mock-adapter'
import { createMdmTransport } from './mdm'
import { createMdmDemoTransport } from './mdm-demo'
import {
  getApiV1TenantsByTenantPoliciesByPolicyAssignments,
  getApiV1TenantsByTenantAssetFields,
  getApiV1TenantsByTenantResourcesByIdVersionsByVersionScript,
  getApiV1AgentEnrollPackagesByIdContent,
  postApiV1TenantsByTenantPoliciesByPolicyReruns,
  postApiV1TenantsByTenantResourcesByIdUploadsByUploadComplete,
  getReadyz,
  getApiV1TenantsByTenantDeviceViewsByKindById,
  getApiV1IdentityOidcCallback,
} from './generated/mdm'
import { validateTaskAdmission, validatePolicyDefinition } from './generated/mdm/owner-validators'
import { safeJson, validateEndpointResponse } from './mdm-contract-response'
import * as schemas from './generated/mdm/schemas'
import type { HttpTransport, RequestOptions, NoContentRequest } from './types'

const id = '11111111-1111-4111-8111-111111111111'
describe('fixed producer HTTP operations', () => {
  it('accepts mounted OIDC callback redirects without requiring connection or inaccessible cookie headers', async () => {
    const headers = {
      'cache-control': 'no-store',
      location: '/auth/resume',
      'referrer-policy': 'no-referrer',
      'x-content-type-options': 'nosniff',
      'x-request-id': id,
    }
    const transport = {
      request(options: RequestOptions<unknown>) {
        const contract = options.contract!
        for (const extra of [{}, { 'set-cookie': 'fixture' }, { connection: 'close' }])
          expect(
            validateEndpointResponse(contract, 303, '', { ...headers, ...extra })?.status,
          ).toBe(303)
        expect(() =>
          validateEndpointResponse(contract, 303, '', { ...headers, location: undefined }),
        ).toThrow()
        return Promise.resolve()
      },
    } as HttpTransport
    await getApiV1IdentityOidcCallback(transport, {
      query: { state: 'fixture', iss: 'https://idp.example.test', code: 'fixture' },
    })
  })

  it('passes authenticated middleware rejections through the generated endpoint contract without accepting invalid status, shape or media', async () => {
    const instance = axios.create(),
      mock = new MockAdapter(instance)
    const create = vi.spyOn(axios, 'create').mockReturnValue(instance)
    try {
      const transport = createMdmTransport()
      const request = () =>
        getApiV1TenantsByTenantDeviceViewsByKindById(transport, {
          pathParams: { tenant: '11111111-1111-4111-8111-111111111111', kind: 'endpoint', id },
        })
      for (const [status, body, media, cause] of [
        [401, { code: 'invalid_credential' }, 'application/json', 'wire'],
        [403, { code: 'csrf_rejected' }, 'application/json', 'wire'],
        [403, { code: 'invalid_credential' }, 'application/json', 'protocol'],
        [401, { code: 'invalid_credential', extra: true }, 'application/json', 'protocol'],
        [401, { code: 'invalid_credential' }, 'text/plain', 'protocol'],
      ] as const) {
        mock
          .onGet(`/api/v1/tenants/11111111-1111-4111-8111-111111111111/device-views/endpoint/${id}`)
          .reply(status, body, {
            'content-type': media,
            'cache-control': 'no-store',
            'referrer-policy': 'no-referrer',
            'x-content-type-options': 'nosniff',
            'x-request-id': id,
          })
        await expect(request()).rejects.toMatchObject({
          cause,
          status,
          ...(cause === 'wire' ? { code: body.code } : {}),
        })
        mock.resetHandlers()
      }
      expect(mock.history.get).toHaveLength(5)
    } finally {
      mock.restore()
      create.mockRestore()
    }
  })

  it('validates composed records with shared and branch fields while rejecting unknown core keys', () => {
    const record = {
      id: 'rp:app',
      kind: 'relying_party',
      value: {
        id: 'app',
        revision: 1,
        enabled: true,
        callback: 'https://app.example/callback',
        targetFingerprint: 'fixed',
        capabilities: ['native_key'],
      },
    }
    const validate =
      schemas.getApiV1TenantsByTenantDeviceAccessEnterpriseConfigurationResponse.validateRoot
    expect(validate({ items: [record], nextCursor: null })).toBe(true)
    expect(validate({ items: [{ ...record, unexpected: true }], nextCursor: null })).toBe(false)
    expect(
      validate({
        items: [{ ...record, value: { ...record.value, unexpected: true } }],
        nextCursor: null,
      }),
    ).toBe(false)
    expect(validate({ items: [{ ...record, kind: 'subject' }], nextCursor: null })).toBe(false)
  })
  it('sends declared range headers through the public and authenticated download executor', async () => {
    const instance = axios.create(),
      requestSpy = vi.spyOn(instance, 'request')
    const create = vi.spyOn(axios, 'create').mockReturnValue(instance)
    const bytes = new Uint8Array([1, 2]).buffer
    try {
      const transport = createMdmTransport()
      const headers = { Range: 'bytes=0-1', 'If-Range': '"fixture"' }
      for (const [path, request] of [
        [
          `/api/v1/agent/enroll/packages/${id}/content`,
          () =>
            getApiV1AgentEnrollPackagesByIdContent(transport, {
              pathParams: { id },
              query: { tenantId: id },
              headers,
            }),
        ],
        [
          `/api/v1/tenants/11111111-1111-4111-8111-111111111111/resources/${id}/versions/1/script`,
          () =>
            getApiV1TenantsByTenantResourcesByIdVersionsByVersionScript(transport, {
              query: { variant: 'default', platform: 'macos', architecture: 'aarch64' },
              pathParams: { tenant: '11111111-1111-4111-8111-111111111111', id, version: '1' },
              headers,
            }),
        ],
      ] as const) {
        requestSpy.mockResolvedValue({
          status: 206,
          data: new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(new Uint8Array(bytes.slice(0)))
              controller.close()
            },
          }),
          headers: {
            'content-type': 'application/octet-stream',
            'content-length': '2',
            'content-range': 'bytes 0-1/3',
            etag: '"fixture"',
            'accept-ranges': 'bytes',
            'cache-control': 'private, no-store',
            'content-disposition': 'attachment; filename="fixture"',
          },
        })
        await expect(request()).resolves.toMatchObject({
          bytes,
          status: 206,
          contentRange: 'bytes 0-1/3',
          etag: '"fixture"',
        })
        expect(requestSpy).toHaveBeenLastCalledWith(
          expect.objectContaining({
            url: path,
            adapter: 'fetch',
            responseType: 'stream',
            headers: expect.objectContaining(headers),
          }),
        )
      }
      await expect(
        getApiV1AgentEnrollPackagesByIdContent(transport, {
          pathParams: { id },
          query: { tenantId: id },
          headers: { Authorization: 'caller' } as never,
        }),
      ).rejects.toMatchObject({ cause: 'client' })
    } finally {
      create.mockRestore()
      requestSpy.mockRestore()
    }
  })
  it('keeps unpublished requests in the explicit loopback demo composition', async () => {
    vi.stubGlobal('window', { location: { hostname: 'production.example' } })
    expect(() => createMdmDemoTransport()).toThrow()
    vi.stubGlobal('window', { location: { hostname: '127.0.0.1' } })
    const instance = axios.create(),
      mock = new MockAdapter(instance),
      spy = vi.spyOn(axios, 'create').mockReturnValueOnce(instance)
    try {
      const transport = createMdmDemoTransport()
      mock.onGet('/api/v1/mdm-candidate/runtime-diagnostics').reply(200, { items: [] })
      await expect(
        transport.request({
          method: 'GET',
          path: '/api/v1/mdm-candidate/runtime-diagnostics',
          successStatus: 200,
          decode: (v) => v,
        }),
      ).resolves.toEqual({ items: [] })
      await expect(
        transport.request({
          method: 'GET',
          path: '/api/v1/tenants/{tenant}/devices',
          successStatus: 200,
          decode: (v) => v,
        }),
      ).rejects.toMatchObject({ cause: 'client' })
    } finally {
      spy.mockRestore()
      mock.restore()
      vi.unstubAllGlobals()
    }
  })
  it('accepts the complete producer state union and optional nullable stage without mutation', () => {
    for (const state of [
      'installation_pending',
      'recovery_observation_pending',
      'recovery_retry_exhausted',
      'mdm_software_disabled',
      'projection_pending',
    ]) {
      for (const value of [{ state }, { state, stage: null }, { state, stage: 0 }]) {
        const before = structuredClone(value)
        expect(validateTaskAdmission(value)).toBe(true)
        expect(value).toEqual(before)
      }
    }
    expect(validateTaskAdmission({ state: 'future_state' })).toBe(false)
    expect(validateTaskAdmission({ state: 'eligible', stage: '1' })).toBe(false)
    expect(validateTaskAdmission({ state: 'eligible', stage: Number.MAX_SAFE_INTEGER + 1 })).toBe(
      false,
    )
  })
  it('rejects out of budget requests before invoking transport', async () => {
    const request = vi.fn()
    const transport = { request } as HttpTransport
    await expect(
      getApiV1TenantsByTenantAssetFields(transport, {
        pathParams: { tenant: '11111111-1111-4111-8111-111111111111' },
        query: { limit: 1025 },
      }),
    ).rejects.toMatchObject({
      cause: 'client',
    })
    await expect(
      getApiV1TenantsByTenantPoliciesByPolicyAssignments(transport, {
        pathParams: { tenant: '11111111-1111-4111-8111-111111111111', policy: id },
        query: { limit: 0 },
      }),
    ).rejects.toMatchObject({ cause: 'client' })
    expect(request).not.toHaveBeenCalled()
    await expect(
      postApiV1TenantsByTenantPoliciesByPolicyReruns(transport, {
        pathParams: { tenant: '11111111-1111-4111-8111-111111111111', policy: id },
        body: {
          operationId: id,
          expectedRevision: Number.MAX_SAFE_INTEGER + 1,
          input: { deadline: 1 },
        },
      }),
    ).rejects.toMatchObject({ cause: 'client' })
    expect(request).not.toHaveBeenCalled()
    await getApiV1TenantsByTenantAssetFields(transport, {
      pathParams: { tenant: '11111111-1111-4111-8111-111111111111' },
      query: { limit: 1000 },
    })
    expect(request).toHaveBeenCalledOnce()
    await postApiV1TenantsByTenantPoliciesByPolicyReruns(transport, {
      pathParams: { tenant: '11111111-1111-4111-8111-111111111111', policy: id },
      body: { operationId: id, expectedRevision: Number.MAX_SAFE_INTEGER, input: { deadline: 1 } },
    })
    expect(request).toHaveBeenCalledTimes(2)
  })
  it('binds method/path/status and encodes scalar and tuple path carriers', async () => {
    const request = vi.fn(async (options: RequestOptions<unknown> | NoContentRequest) =>
      options.decode?.({ items: [], nextCursor: null }),
    )
    await getApiV1TenantsByTenantPoliciesByPolicyAssignments({ request } as HttpTransport, {
      pathParams: { tenant: '11111111-1111-4111-8111-111111111111', policy: id },
      query: { limit: 1, cursor: 'YQ' },
    })
    expect(request.mock.calls[0]?.[0]).toMatchObject({
      method: 'GET',
      path: '/api/v1/tenants/{tenant}/policies/{policy}/assignments',
      successStatus: 200,
      query: { limit: 1, cursor: 'YQ' },
    })
    expect(
      getApiV1TenantsByTenantResourcesByIdVersionsByVersionScript.url({
        tenant: '11111111-1111-4111-8111-111111111111',
        id: 'script',
        version: '1',
      }),
    ).toBe(
      '/api/v1/tenants/11111111-1111-4111-8111-111111111111/resources/script/versions/1/script',
    )
    expect(() =>
      getApiV1TenantsByTenantResourcesByIdVersionsByVersionScript.url({
        tenant: '11111111-1111-4111-8111-111111111111',
        id: '..',
        version: '1',
      }),
    ).toThrow()
  })
  it('uses real status and media before exposing a response', async () => {
    const instance = axios.create(),
      mock = new MockAdapter(instance)
    const create = vi.spyOn(axios, 'create').mockReturnValue(instance)
    try {
      const transport = createMdmTransport()
      mock
        .onGet(`/api/v1/tenants/11111111-1111-4111-8111-111111111111/policies/${id}/assignments`)
        .reply(200, { items: [], nextCursor: null }, { 'Content-Type': 'application/json' })
      await expect(
        getApiV1TenantsByTenantPoliciesByPolicyAssignments(transport, {
          pathParams: { tenant: '11111111-1111-4111-8111-111111111111', policy: id },
        }),
      ).resolves.toEqual({ items: [], nextCursor: null })
      mock.resetHandlers()
      mock
        .onGet(`/api/v1/tenants/11111111-1111-4111-8111-111111111111/policies/${id}/assignments`)
        .reply(201, { items: [], nextCursor: null }, { 'Content-Type': 'application/json' })
      await expect(
        getApiV1TenantsByTenantPoliciesByPolicyAssignments(transport, {
          pathParams: { tenant: '11111111-1111-4111-8111-111111111111', policy: id },
        }),
      ).rejects.toMatchObject({ cause: 'protocol', status: 201 })
      mock.resetHandlers()
      mock
        .onGet(`/api/v1/tenants/11111111-1111-4111-8111-111111111111/policies/${id}/assignments`)
        .reply(200, { items: [], nextCursor: null }, { 'Content-Type': 'text/plain' })
      await expect(
        getApiV1TenantsByTenantPoliciesByPolicyAssignments(transport, {
          pathParams: { tenant: '11111111-1111-4111-8111-111111111111', policy: id },
        }),
      ).rejects.toMatchObject({ cause: 'protocol', status: 200 })
    } finally {
      create.mockRestore()
      mock.restore()
    }
  })
  it('keeps empty acknowledgement and readiness branches explicit', async () => {
    const request = vi.fn().mockResolvedValue(undefined),
      transport = { request } as HttpTransport
    await postApiV1TenantsByTenantResourcesByIdUploadsByUploadComplete(transport, {
      pathParams: { tenant: '11111111-1111-4111-8111-111111111111', id: 'script', upload: id },
    })
    expect(request.mock.calls[0]?.[0]).toMatchObject({ successStatus: 201, responseType: 'empty' })
    await getReadyz(transport, {})
    expect(request.mock.calls[1]?.[0]).toMatchObject({ successStatus: [200, 503] })
  })
  it('executes empty acknowledgements and the declared unavailable readiness response', async () => {
    const instance = axios.create(),
      mock = new MockAdapter(instance)
    const create = vi.spyOn(axios, 'create').mockReturnValue(instance)
    try {
      const transport = createMdmTransport()
      mock
        .onPost(
          `/api/v1/tenants/11111111-1111-4111-8111-111111111111/resources/script/uploads/${id}/complete`,
        )
        .reply(201, '')
      await expect(
        postApiV1TenantsByTenantResourcesByIdUploadsByUploadComplete(transport, {
          pathParams: { tenant: '11111111-1111-4111-8111-111111111111', id: 'script', upload: id },
        }),
      ).resolves.toBeUndefined()
      const observation = {
        hostId: id,
        operationId: id,
        revision: 1,
        unavailableTelemetry: [],
        materialDigest: '0'.repeat(64),
        processGeneration: id,
        instanceId: id,
      }
      mock
        .onGet('/readyz')
        .reply(503, { ready: false, observation }, { 'content-type': 'application/json' })
      await expect(getReadyz(transport, {})).resolves.toEqual({ ready: false, observation })
      mock.onGet('/readyz').reply(
        503,
        { code: 'service_unavailable' },
        {
          'content-type': 'application/json',
          'cache-control': 'no-store',
          'referrer-policy': 'no-referrer',
          'x-content-type-options': 'nosniff',
          'x-request-id': id,
        },
      )
      await expect(getReadyz(transport, {})).rejects.toMatchObject({
        cause: 'wire',
        status: 503,
        code: 'service_unavailable',
      })
      mock
        .onGet('/readyz')
        .reply(503, { ready: 'false', observation }, { 'content-type': 'application/json' })
      await expect(getReadyz(transport, {})).rejects.toMatchObject({
        cause: 'protocol',
        status: 503,
      })
    } finally {
      create.mockRestore()
      mock.restore()
    }
  })
  it('preserves Policy extensions and distinguishes missing/null core fields', () => {
    const definition = {
      customEvent: null,
      alias: null,
      scope: { targets: [], limitations: null, exclusions: [] },
      action: {
        kind: 'configuration',
        resource: {
          id: 'r',
          version: '1',
          variant: 'default',
          platform: 'macos',
          architecture: 'aarch64',
        },
        exit: 'retain',
      },
    }
    expect(validatePolicyDefinition(definition)).toBe(true)
    const missing: Record<string, unknown> = { ...definition }
    delete missing['customEvent']
    expect(validatePolicyDefinition(missing)).toBe(false)
    expect(validatePolicyDefinition({ ...definition, action: { kind: 'unknown' } })).toBe(false)
    expect(() => safeJson({ value: 1e20 })).not.toThrow()
    expect(() => safeJson({ value: Infinity })).toThrow()
  })
})

it('validates a discriminator beside a referenced record without opening unknown fields', () => {
  const value = {
    owner: 'device',
    operationId: id,
    commandId: id,
    revision: 1,
    task: { platform: 'windows', kind: 'sync_ml', name: 'SyncML', objects: [] },
    target: { kind: 'device' },
    inputVersion: 'device-control-v1',
    deadline: 100,
    dispatchFailure: null,
    authorization: { state: 'authorized' },
    reauthorization: { state: 'not_applicable' },
    commandStatus: 'queued',
    observation: {
      protocol: 'syncml',
      observationScope: 'native_objects',
      receipts: [],
      progress: 'queued',
      effect: 'waiting',
    },
  }
  expect(
    schemas.getApiV1TenantsByTenantDevicesByDeviceOperationsByIdResponse.validateRoot(value),
  ).toBe(true)
  expect(
    schemas.getApiV1TenantsByTenantDevicesByDeviceOperationsByIdResponse.validateRoot({
      ...value,
      unexpected: true,
    }),
  ).toBe(false)
  expect(
    schemas.getApiV1TenantsByTenantDevicesByDeviceOperationsByIdResponse.validateRoot({
      ...value,
      owner: 'unknown',
    }),
  ).toBe(false)
  const missing: Record<string, unknown> = { ...value }
  delete missing['commandId']
  expect(
    schemas.getApiV1TenantsByTenantDevicesByDeviceOperationsByIdResponse.validateRoot(missing),
  ).toBe(false)
})
