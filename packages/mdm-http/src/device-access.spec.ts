import { expect, it, vi } from 'vitest'
import type { HttpTransport, RequestOptions } from '@rss/api/mdm'
import { createDeviceAccess } from '@rss/mdm-device-access'
import { createDeviceAccessAdapter } from './device-access'
const id = '11111111-1111-4111-8111-111111111111',
  other = '22222222-2222-4222-8222-222222222222'
const binding = {
  id,
  operationId: id,

  accountDisposition: 'keep',
  accountIntent: { kind: 'create', platform: 'windows', name: 'rss' },
  createdByRss: true,
  policy: id,
  policyVersion: other,
  desired: {
    enabled: true,
    selfEnrollment: true,
    role: null,
    mac: null,
    windows: { kind: 'rss_factor', accounts: ['local'] },
  },
  device: '54a2df5e-528c-5a64-a3d8-be0e4859f63b',
  revision: 2,
  principal: id,
  instance: other,
  bindingGeneration: 1,
  factorGeneration: 2,
  account: { platform: 'windows', sid: 'S-1-5-21-1', authority: { kind: 'local' } },
  receivedRevision: 2,
  appliedRevision: 1,
  serverState: 'active',
  effect: null,
}
function fixture(reply: unknown) {
  const request = vi.fn(async (o: RequestOptions<unknown>) => o.decode(reply))
  return {
    request,
    core: createDeviceAccess(
      createDeviceAccessAdapter(
        { request } as unknown as HttpTransport,
        '11111111-1111-4111-8111-111111111111',
      ),
    ),
  }
}
it('keeps desired, received, applied and missing effect separate in an original receipt', async () => {
  expect(
    await fixture(binding).core.operation('54a2df5e-528c-5a64-a3d8-be0e4859f63b', id),
  ).toMatchObject({
    revision: 2,
    receivedRevision: 2,
    appliedRevision: 1,
    effect: null,
  })
  await expect(
    fixture(binding).core.operation('54a2df5e-528c-5a64-a3d8-be0e4859f63b', other),
  ).rejects.toThrow('Wrong binding operation')
  await expect(fixture(binding).core.binding(other, id)).rejects.toThrow('Wrong device')
})
it('validates enterprise composite identity rather than trusting display names or projected omissions', async () => {
  const value = {
    id: 'app',
    revision: 2,
    enabled: false,
    callback: 'https://app.example.test/callback',
    targetFingerprint: 'fixed',
    capabilities: ['native_key'],
  }
  expect(
    (
      await fixture({
        items: [{ id: 'rp:app', kind: 'relying_party', value }],
        nextCursor: null,
      }).core.enterprise()
    ).items[0],
  ).toMatchObject({ enabled: false, revision: 2 })
  await expect(
    fixture({
      items: [{ id: 'rp:another', kind: 'relying_party', value }],
      nextCursor: null,
    }).core.enterprise(),
  ).rejects.toThrow('Wrong relying')
  await expect(
    fixture({ items: [{ id: 'rp:app' }], nextCursor: null }).core.enterprise(),
  ).rejects.toThrow()
})
it('sends the exact binding CAS and operation intent while preserving pending application facts', async () => {
  const f = fixture({ ...binding, serverState: 'pending', appliedRevision: null, effect: null }),
    input = {
      operationId: id,
      expectedRevision: 1,
      action: {
        kind: 'put' as const,
        instance: other,
        principal: id,
        policy: id,
        account: { kind: 'create' as const, platform: 'windows' as const, name: 'rss' },
      },
    }
  expect(
    await f.core.changeBinding('54a2df5e-528c-5a64-a3d8-be0e4859f63b', id, input),
  ).toMatchObject({
    serverState: 'pending',
    appliedRevision: null,
    effect: null,
  })
  expect(f.request).toHaveBeenCalledTimes(1)
  expect(f.request.mock.calls[0]![0]).toMatchObject({
    method: 'PUT',
    path: '/api/v1/tenants/{tenant}/devices/{device}/device-access/bindings/{id}',
    pathParams: {
      tenant: '11111111-1111-4111-8111-111111111111',
      device: '54a2df5e-528c-5a64-a3d8-be0e4859f63b',
      id,
    },
    body: input,
  })
})
it('recovers only the exact original RP result and reads PSSO status independently of configuration', async () => {
  const input = {
    operationId: id,
    expectedRevision: 1,
    configuration: {
      kind: 'relying_party' as const,
      id: 'app',
      enabled: false,
      callback: 'https://app.example.test/callback',
      capabilities: ['native_key' as const],
    },
  }
  expect(
    await fixture({
      operationId: id,
      applicationId: 'app',
      revision: 2,
      enabled: false,
    }).core.applicationOperation(input),
  ).toMatchObject({ operationId: id, revision: 2 })
  await expect(
    fixture({
      operationId: id,
      applicationId: 'different',
      revision: 2,
      enabled: false,
    }).core.applicationOperation(input),
  ).rejects.toThrow('Wrong original')
  const state = {
    installation: id,
    device: binding.device,
    binding: id,
    bindingGeneration: 1,
    deployment: 'trusted',
    evidence: [],
    deviceRegistration: 'current',
    userRegistration: 'historical',
    login: 'recovering',
    passwordExchange: null,
  }
  expect(await fixture(state).core.platformStatus(binding.device, id)).toMatchObject({
    userRegistration: 'historical',
    login: 'recovering',
  })
  await expect(fixture(state).core.platformStatus(binding.device, other)).rejects.toThrow(
    'Wrong Platform',
  )
})
it('delegates native proof to the extension and never replays completion after a lost result', async () => {
  const { platformSsoLogin } = await import('./device-access')
  const request = vi.fn(async (o: RequestOptions<unknown>) => {
    if (o.path.endsWith('/begin'))
      return o.decode({
        id,
        nonce: 'native-nonce',
        expiresAt: Math.floor(Date.now() / 1000) + 120,
        audience: 'rss-mdm-browser',
      })
    throw { cause: 'transport' }
  })
  const current = vi.fn()
  await expect(
    platformSsoLogin(
      { request } as unknown as HttpTransport,
      id,
      other,
      new AbortController().signal,
      current,
    ),
  ).rejects.toMatchObject({ cause: 'transport' })
  expect(request).toHaveBeenCalledTimes(2)
  expect(request.mock.calls[1]?.[0]).toMatchObject({
    method: 'POST',
    path: '/api/v1/apple/platform-sso/{tenant}/browser/complete',
    body: { challengeId: id, nonce: 'native-nonce', proof: '' },
  })
  expect(current).toHaveBeenCalledOnce()
})
it('returns only native completion coordinates for the existing session owner to compare with its Cookie', async () => {
  const { platformSsoLogin } = await import('./device-access')
  const request = vi.fn(async (o: RequestOptions<unknown>) =>
    o.decode(
      o.path.endsWith('/begin')
        ? {
            id,
            nonce: 'nonce',
            expiresAt: Math.floor(Date.now() / 1000) + 120,
            audience: 'rss-mdm-browser',
          }
        : {
            session: { id, issuedAt: 1, idleExpiresAt: 9999999999, absoluteExpiresAt: 9999999999 },
            identity: { principalId: other, hasLocalPassword: false },
            csrfToken: 'a'.repeat(64),
          },
    ),
  )
  await expect(
    platformSsoLogin(
      { request } as unknown as HttpTransport,
      id,
      other,
      new AbortController().signal,
      () => {},
    ),
  ).resolves.toEqual({ sessionId: id, principalId: other })
  expect(request.mock.calls[1]?.[0].body).toEqual({ challengeId: id, nonce: 'nonce', proof: '' })
})
