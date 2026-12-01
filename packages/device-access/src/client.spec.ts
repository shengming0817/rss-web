import { expect, it, vi } from 'vitest'
import type { HttpTransport, RequestOptions } from '@rss/api/identity'
import { createManagementClient } from './client'
import type {
  Binding,
  BindingInput,
  ConfigurationChange,
  CredentialPolicy,
  EnterpriseChange,
} from './model'
const tenant = '11111111-1111-4111-8111-111111111111',
  device = '22222222-2222-4222-8222-222222222222',
  id = '33333333-3333-4333-8333-333333333333',
  signal = new AbortController().signal
const publication: ConfigurationChange = {
  operationId: id,
  expectedRevision: 0,
  publication: {
    id,
    version: id,
    revision: 1,
    target: { kind: 'device', device },
    enabled: false,
    managedFields: [],
    configuration: {
      enabled: false,
      selfEnrollment: false,
      windows: { kind: 'disabled' },
      mac: null,
      role: null,
    },
  },
}
const input = {
  operationId: id,
  expectedRevision: 0,
  action: {
    kind: 'put' as const,
    instance: id,
    principal: id,
    policy: id,
    account: { kind: 'create' as const, platform: 'windows' as const, name: 'rss' },
  },
}
const policy: CredentialPolicy = {
  id,
  version: id,
  revision: 1,
  device,
  enabled: true,
  notBefore: 1,
  expiresAt: 9999999999,
  runLifetimeSeconds: 300,
  operation: { kind: 'rotate_rss_login', binding: id, bindingGeneration: 1, sid: 'S-1-5-21-1' },
}
const enterprise: EnterpriseChange = {
  operationId: id,
  expectedRevision: 0,
  configuration: {
    kind: 'relying_party',
    id: 'app',
    enabled: false,
    callback: 'https://app.example.test/callback',
    capabilities: ['native_key'],
  },
}
function fixture(value: unknown) {
  const request = vi.fn(async (o: RequestOptions<unknown>) => o.decode(value))
  return {
    request,
    client: createManagementClient({ request } as unknown as HttpTransport, tenant),
  }
}
it('never replays unknown mutations across the DA management owners', async () => {
  const unknown = { cause: 'transport', code: 'NETWORK' },
    request = vi.fn(async (_options: RequestOptions<unknown>) => {
      throw unknown
    }),
    c = createManagementClient({ request } as unknown as HttpTransport, tenant)
  const grant = {
    operationId: id,
    secret: 'a'.repeat(43),
    csr: 'ZGVtby1jc3I=',
    expiresInSeconds: 600,
  }
  const writes = [
    () => c.publish(publication, signal),
    () => c.configurationChallenge(publication, signal),
    () => c.changeBinding(device, id, input, signal),
    () => c.bindingChallenge(device, id, input, signal),
    () => c.materialChallenge(device, id, 1, id, signal),
    () => c.reveal(device, id, 1, id, signal),
    () => c.publishCredentialPolicy(device, policy, signal),
    () =>
      c.requestCredential(
        device,
        {
          operationId: id,
          bindingId: id,
          bindingGeneration: 1,
          policyVersion: id,
          action: 'rotate',
          replaces: null,
        },
        signal,
      ),
    () => c.changeEnterprise(enterprise, signal),
    () => c.enterpriseChallenge(enterprise, signal),
    () => c.grant(grant, signal),
    () => c.recoverRegistration(device, grant, signal),
    () => c.revokeRegistration(device, id, signal),
    () =>
      c.exportConfiguration(
        { operationId: id, policy: id, version: id, delivery: 'da', lifetimeSeconds: 600 },
        signal,
      ),
    () => c.offboardingIdentity(device, id, { kind: 'execute' }, signal),
    () =>
      c.offboardingIdp(
        device,
        id,
        { kind: 'execute', target: id, action: 'disable_account' },
        signal,
      ),
  ]
  for (const write of writes) {
    request.mockClear()
    await expect(write()).rejects.toEqual(unknown)
    expect(request).toHaveBeenCalledOnce()
  }
})
it('keeps protected reads on the fixed DA contract and forwards cancellation without synthesizing data', async () => {
  const denied = { cause: 'wire', status: 403, code: 'permission_denied' },
    request = vi.fn(async (_options: RequestOptions<unknown>) => {
      throw denied
    }),
    c = createManagementClient({ request } as unknown as HttpTransport, tenant)
  const reads = [
    () => c.configurations({ limit: 100 }, signal),
    () => c.configuration(id, signal),
    () => c.configurationVersions(id, null, signal),
    () => c.configurationOperation(id, { object: id, version: id, revision: 1 }, signal),
    () => c.configurationDiagnostics(device, signal),
    () => c.inventory(device, signal),
    () => c.status(device, signal),
    () => c.reports(device, 'status', null, signal),
    () => c.platformConfiguration(device, signal),
    () => c.platformStatus(device, id, signal),
    () => c.bindings(device, { limit: 100 }, signal),
    () => c.binding(device, id, signal),
    () => c.bindingOperation(device, id, signal),
    () => c.execution(device, id, signal),
    () => c.offboarding(device, id, signal),
    () => c.materials(device, { limit: 100 }, signal),
    () => c.credentialPolicy(device, id, signal),
    () => c.credentialOperation(device, id, signal),
    () => c.enterprise({ limit: 100 }, signal),
    () => c.enterpriseDetail('rp:app', signal),
    () => c.applicationOperation(id, { object: 'app', revision: 1 }, signal),
    () => c.exportOperation(id, signal),
    () => c.templates(id, { macosVersion: '15.0' }, signal),
  ]
  for (const read of reads) {
    request.mockClear()
    await expect(read()).rejects.toEqual(denied)
    expect(request).toHaveBeenCalledOnce()
    expect(request.mock.calls[0]?.[0]).toMatchObject({
      method: 'GET',
      pathParams: { tenant },
      signal,
    })
  }
})
it('checks original object and intent before accepting successful binding/publication receipts', async () => {
  const binding: Binding = {
    id,
    device,
    operationId: id,
    revision: 1,
    instance: id,
    principal: id,
    policy: id,
    policyVersion: id,
    bindingGeneration: 1,
    factorGeneration: 1,
    account: null,
    accountIntent: input.action.account,
    accountDisposition: 'keep',
    createdByRss: true,
    desired: {
      enabled: false,
      selfEnrollment: false,
      windows: { kind: 'disabled' },
      mac: null,
      role: null,
    },
    receivedRevision: null,
    appliedRevision: null,
    serverState: 'pending',
    effect: null,
  }
  expect(await fixture(binding).client.changeBinding(device, id, input, signal)).toMatchObject({
    receivedRevision: null,
    appliedRevision: null,
  })
  expect(await fixture(binding).client.binding(device, id, signal)).toEqual(binding)
  expect(await fixture(binding).client.bindingOperation(device, id, signal)).toEqual(binding)
  await expect(
    fixture({ ...binding, principal: device }).client.changeBinding(device, id, input, signal),
  ).rejects.toThrow('Mismatched')
  await expect(
    fixture({ ...binding, device: id }).client.binding(device, id, signal),
  ).rejects.toThrow('Mismatched')
  expect(await fixture(publication.publication).client.publish(publication, signal)).toEqual(
    publication.publication,
  )
  expect(await fixture(publication.publication).client.configuration(id, signal)).toEqual(
    publication.publication,
  )
  await expect(
    fixture({ ...publication.publication, version: device }).client.publish(publication, signal),
  ).rejects.toThrow('Mismatched')
  const applicationReceipt = { operationId: id, applicationId: 'app', revision: 1, enabled: false }
  const applicationCoordinates = { object: applicationReceipt.applicationId, revision: 1 }
  await expect(
    fixture(applicationReceipt).client.applicationOperation(id, applicationCoordinates, signal),
  ).resolves.toEqual(applicationReceipt)
  await expect(
    fixture({ ...applicationReceipt, revision: 2 }).client.applicationOperation(
      id,
      applicationCoordinates,
      signal,
    ),
  ).rejects.toThrow('Mismatched')
  await expect(
    fixture({ ...publication.publication, version: device }).client.configurationOperation(
      id,
      { object: id, version: id, revision: publication.publication.revision },
      signal,
    ),
  ).rejects.toThrow('Mismatched')
  const record = {
    id: 'rp:app',
    kind: 'relying_party',
    value: {
      id: 'app',
      revision: 1,
      enabled: false,
      callback: 'https://app.example.test/callback',
      targetFingerprint: 'a'.repeat(64),
      capabilities: ['native_key'],
    },
  }
  expect(await fixture(record).client.enterpriseDetail('rp:app', signal)).toEqual(record)
})
it('refuses disclosure for another device, material version, or ordinary recovery purpose', async () => {
  const material = {
    id,
    version: 1,
    current: true,
    validity: 'verified',
    escrowed: true,
    operation: id,
    createdAt: 1,
    invalidatedAt: null,
    binding: {
      device,
      subject: { kind: 'rss_login', binding: id, bindingGeneration: 1, sid: 'S-1-5-21-1' },
    },
  }
  expect(
    await fixture({ material, secret: 'synthetic-secret' }).client.reveal(
      device,
      id,
      1,
      id,
      signal,
    ),
  ).toMatchObject({ secret: 'synthetic-secret' })
  await expect(
    fixture({ material: { ...material, version: 2 }, secret: 'synthetic-secret' }).client.reveal(
      device,
      id,
      1,
      id,
      signal,
    ),
  ).rejects.toThrow('Mismatched')
  await expect(
    fixture({
      material: {
        ...material,
        binding: { device, subject: { kind: 'bitlocker', volume: 'volume', protector: id } },
      },
      secret: 'synthetic-secret',
    }).client.reveal(device, id, 1, id, signal),
  ).rejects.toThrow()
})

it('forwards macOS parameters and rejects a malformed template response without retry', async () => {
  const f = fixture({ operation: id, templates: [] })
  await expect(
    f.client.templates(
      id,
      { macosVersion: '15.0', profileUrl: 'https://da.example.test/profile' },
      signal,
    ),
  ).rejects.toThrow()
  expect(f.request.mock.calls[0]?.[0]).toMatchObject({
    query: { macosVersion: '15.0', profileUrl: 'https://da.example.test/profile' },
    signal,
  })
})
it('normalizes UUID request and receipt coordinates without changing freeform RP identifiers', async () => {
  const lower = 'abcdefab-abcd-4abc-8abc-abcdefabcdef',
    upper = lower.toUpperCase()
  const change = {
    ...publication,
    operationId: upper,
    publication: {
      ...publication.publication,
      id: upper,
      version: upper,
      target: { kind: 'device' as const, device: upper },
    },
  }
  const expected = {
    ...change.publication,
    id: lower,
    version: lower,
    target: { kind: 'device', device: lower },
  }
  const f = fixture(expected)
  expect(await f.client.publish(change, signal)).toEqual(expected)
  expect(f.request.mock.calls[0]?.[0].body).toMatchObject({
    operationId: lower,
    publication: expected,
  })
  expect(
    await f.client.configurationOperation(
      upper,
      { object: lower, version: lower, revision: expected.revision },
      signal,
    ),
  ).toEqual(expected)
  expect(f.request.mock.calls[1]?.[0].pathParams?.['id']).toBe(lower)
  const record = {
    kind: 'relying_party',
    value: {
      id: upper,
      revision: 1,
      enabled: false,
      callback: 'https://app.example.test/Case',
      capabilities: [],
      targetFingerprint: 'a'.repeat(64),
    },
  }
  expect(
    await fixture(record).client.changeEnterprise(
      {
        ...enterprise,
        configuration: {
          ...enterprise.configuration,
          kind: 'relying_party',
          id: upper,
          enabled: false,
          callback: record.value.callback,
          capabilities: [],
        },
      },
      signal,
    ),
  ).toMatchObject({ id: 'rp:' + upper })
})
it('refuses enterprise replies with valid shape for another requested RP or subject', async () => {
  const rp = {
    kind: 'relying_party',
    value: {
      id: 'wrong',
      revision: 1,
      enabled: false,
      callback: 'https://app.example.test/callback',
      capabilities: ['native_key'],
      targetFingerprint: 'a'.repeat(64),
    },
  }
  await expect(fixture(rp).client.changeEnterprise(enterprise, signal)).rejects.toThrow(
    'Mismatched',
  )
  const body: EnterpriseChange = {
    operationId: id,
    expectedRevision: 0,
    configuration: {
      kind: 'subject',
      enabled: true,
      provider: id,
      person: { instance: id, principal: id },
      subject: 'SubjectCase',
      username: 'UserCase',
    },
  }
  const value = {
    enabled: true,
    provider: id,
    subject: 'SubjectCase',
    username: 'UserCase',
    revision: 1,
    person: { instance: device, principal: id },
  }
  await expect(
    fixture({ kind: 'subject', value }).client.changeEnterprise(body, signal),
  ).rejects.toThrow('Mismatched')
  value.person = { instance: id, principal: device }
  await expect(
    fixture({ kind: 'subject', value }).client.changeEnterprise(body, signal),
  ).rejects.toThrow('Mismatched')
})

it('rejects Platform SSO facts for another device or requested binding', async () => {
  const value = {
    device,
    binding: id,
    bindingGeneration: 1,
    deployment: 'unobserved',
    deviceRegistration: 'unobserved',
    evidence: [],
    installation: id,
    login: 'incomplete',
    passwordExchange: null,
    userRegistration: 'unobserved',
  }
  expect(await fixture(value).client.platformStatus(device, id, signal)).toEqual(value)
  await expect(fixture(value).client.platformStatus(device, null, signal)).rejects.toThrow()
  expect(
    await fixture({ ...value, binding: null, bindingGeneration: null }).client.platformStatus(
      device,
      null,
      signal,
    ),
  ).toMatchObject({ binding: null })
  await expect(
    fixture({ ...value, device: id }).client.platformStatus(device, id, signal),
  ).rejects.toThrow()
  await expect(
    fixture({ ...value, binding: device }).client.platformStatus(device, id, signal),
  ).rejects.toThrow()
})

it.each(['macos', 'entra'] as const)(
  'sends canonical %s account coordinates while preserving account text',
  async (platform) => {
    const lower = 'abcdefab-abcd-4abc-8abc-abcdefabcdef',
      upper = lower.toUpperCase(),
      denied = { cause: 'wire', status: 403, code: 'permission_denied' }
    const request = vi.fn(async (_options: RequestOptions<unknown>) => {
        throw denied
      }),
      client = createManagementClient({ request } as unknown as HttpTransport, tenant)
    const account: BindingInput['action'] = {
      kind: 'put',
      instance: upper,
      principal: upper,
      policy: upper,
      account: {
        kind: 'existing',
        account:
          platform === 'macos'
            ? { platform: 'macos', generatedUid: upper }
            : {
                platform: 'windows',
                sid: 'S-1-5-21-1001',
                authority: { kind: 'entra', tenantId: upper, objectId: upper },
              },
      },
    }
    await expect(
      client.changeBinding(upper, upper, { ...input, operationId: upper, action: account }, signal),
    ).rejects.toEqual(denied)
    expect(request).toHaveBeenCalledOnce()
    expect(request.mock.calls[0]![0]).toMatchObject({
      pathParams: { tenant, device: lower, id: lower },
      body: {
        operationId: lower,
        action: {
          instance: lower,
          principal: lower,
          policy: lower,
          account: {
            account:
              platform === 'macos'
                ? { platform: 'macos', generatedUid: lower }
                : {
                    platform: 'windows',
                    sid: 'S-1-5-21-1001',
                    authority: { kind: 'entra', tenantId: lower, objectId: lower },
                  },
          },
        },
      },
    })
  },
)
it('canonicalizes subject locators and rejects invalid UUID input before dispatch', async () => {
  const lower = 'abcdefab-abcd-4abc-8abc-abcdefabcdef',
    upper = lower.toUpperCase(),
    denied = { cause: 'wire', status: 403, code: 'permission_denied' }
  const request = vi.fn(async (_options: RequestOptions<unknown>) => {
      throw denied
    }),
    client = createManagementClient({ request } as unknown as HttpTransport, tenant)
  await expect(client.enterpriseDetail(`subject:${upper}:${upper}`, signal)).rejects.toEqual(denied)
  expect(request.mock.calls[0]![0].pathParams?.['id']).toBe(`subject:${lower}:${lower}`)
  request.mockClear()
  expect(() => client.configuration('00000000-0000-0000-0000-000000000000', signal)).toThrow()
  expect(() => client.enterpriseDetail(`subject:${upper}:${upper}:extra`, signal)).toThrow()
  expect(request).not.toHaveBeenCalled()
})
