import { it, expect } from 'vitest'
import { nativeComputer, nativeBinding, nativeMaterial } from './native'
import { bindingDirectory, computerDirectory, materialDirectory } from './directory'
import { viewDecoders as d } from '../model'
const id = '11111111-1111-4111-8111-111111111111',
  other = '22222222-2222-4222-8222-222222222222'
function endpoint() {
  return {
    id: '33333333-3333-4333-8333-333333333333',
    status: 'active',
    assetState: 'active',
    platform: { state: 'known', values: ['windows'] },
    displayName: {
      field: 'device.name',
      sources: [],
      state: { kind: 'known', value: { kind: 'string', value: 'Office PC' } },
    },
    channel: 'agent',
    source: 'agent.builtin',
    registeredAt: null,
    lastCommunicationReceivedAt: 100,
    enrollment: null,
  }
}
function binding() {
  return {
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
    device: '33333333-3333-4333-8333-333333333333',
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
}
function material() {
  return {
    id,
    binding: {
      device: '33333333-3333-4333-8333-333333333333',

      subject: { kind: 'rss_login', binding: id, bindingGeneration: 1, sid: 'S-1-5-21-1' },
    },
    version: 4,
    current: true,
    validity: 'verified',
    escrowed: true,
    operation: id,
    createdAt: 100,
    invalidatedAt: null,
  }
}
it('deduplicates endpoint summaries across direct and associated demo directory rows', () => {
  const device = endpoint()
  const makeRow = (kind: 'endpoint' | 'association', id: string) => ({
    association: null,
    reference: { kind, id },
    endpoints: [device],
  })
  const nextCursor = 'bmV4dA'
  const items = [makeRow('endpoint', device.id), makeRow('association', id)]
  expect(computerDirectory({ items, nextCursor }, {})).toEqual({
    items,
    nextCursor,
    summaries: [nativeComputer(device)],
  })
})
it('binds complete binding and material directory rows to the requested device', () => {
  const b = binding()
  const m = material()
  const bindings = { items: [b], nextCursor: null }
  const materials = { items: [m], nextCursor: null }
  expect(bindingDirectory(bindings, b.device, {}).summaries).toEqual([nativeBinding(b, b.device)])
  expect(materialDirectory(materials, b.device, {}).summaries).toEqual([
    nativeMaterial(m, b.device),
  ])
  expect(() => bindingDirectory(bindings, other, {})).toThrow('Mismatched')
  expect(() => materialDirectory(materials, other, {})).toThrow('Mismatched')
})
it('never infers platform or application success from partial observations', () => {
  expect(
    nativeComputer({
      ...endpoint(),
      platform: { state: 'unknown', values: [] },
      lastCommunicationReceivedAt: null,
      displayName: undefined,
    }),
  ).toMatchObject({
    name: '33333333-3333-4333-8333-333333333333',
    platform: 'unknown',
    lastObservedAt: null,
  })
  expect(() =>
    nativeComputer({ ...endpoint(), platform: { state: 'known', values: [] } }),
  ).toThrow()
  expect(
    nativeComputer({
      ...endpoint(),
      platform: { state: 'conflict', values: ['windows', 'macos'] },
    }).platform,
  ).toBe('unknown')
  const b = nativeBinding(binding(), '33333333-3333-4333-8333-333333333333')
  expect(b.appliedRevision).toBe(1)
  expect(b.observations).toEqual([])
  expect(() => nativeBinding(binding(), 'other')).toThrow()
  expect(
    nativeBinding(
      { ...binding(), account: null, effect: { state: 'unknown' } },
      '33333333-3333-4333-8333-333333333333',
    ).observations[0]?.state,
  ).toBe('unknown')
})
it('keeps Apple facts independent and rejects unrecognized effect enums', () => {
  const b = nativeBinding(
    {
      ...binding(),
      account: { platform: 'macos', generatedUid: id },
      effect: {
        state: 'applied',
        account: { platform: 'macos', generatedUid: id },
        role: 'standard',
        mac: {
          secureToken: 'present',
          volumeOwner: 'unknown',
          filevaultUnlock: 'needs_administrator',
          platformSso: {
            configuration: 'present',
            deviceRegistered: 'present',
            userRegistered: 'absent',
            userSourceId: id,
            userSourceVersion: 1,
          },
        },
        windows: null,
      },
    },
    '33333333-3333-4333-8333-333333333333',
  )
  expect(b.observations.find((o) => o.key === 'filevaultUnlock')?.state).toBe('pending')
  expect(b.observations.find((o) => o.key === 'userRegistered')?.value).toBe('absent')
  expect(
    nativeBinding(
      { ...binding(), effect: { state: 'failed', reason: 'needs_user' } },
      '33333333-3333-4333-8333-333333333333',
    ).observations,
  ).toHaveLength(2)
  expect(() =>
    nativeBinding(
      { ...binding(), effect: { state: 'success' } },
      '33333333-3333-4333-8333-333333333333',
    ),
  ).toThrow()
  expect(
    nativeBinding(
      {
        ...binding(),
        effect: {
          state: 'applied',
          account: binding().account,
          role: 'administrator',
          mac: null,
          windows: null,
        },
      },
      '33333333-3333-4333-8333-333333333333',
    ).observations,
  ).toHaveLength(2)
})
it('bounds candidate view models and rejects cross-device data and personal records', () => {
  const c = d.computerView({
    id: '33333333-3333-4333-8333-333333333333',
    name: 'Computer',
    platform: 'windows',

    status: 'active',
    lastObservedAt: null,
  })
  expect(c.id).toBe('33333333-3333-4333-8333-333333333333')
  const a = {
    device: '33333333-3333-4333-8333-333333333333',
    revision: 1,
    assignee: { id, label: 'A' },
    owner: null,
  }
  expect(d.assignmentView(a, '33333333-3333-4333-8333-333333333333').assignee?.label).toBe('A')
  expect(() => d.assignmentView(a, 'other')).toThrow()
  const p = {
    id,
    device: '33333333-3333-4333-8333-333333333333',
    rp: 'app.test',
    account: 'user',
    label: 'key',
    scope: 'enterprise',
    state: 'synced',
    lastObservedAt: null,
  }
  expect(d.passkeyView(p, '33333333-3333-4333-8333-333333333333').state).toBe('synced')
  expect(() =>
    d.passkeyView({ ...p, scope: 'personal' }, '33333333-3333-4333-8333-333333333333'),
  ).toThrow()
  expect(() => d.passkeyView(p, 'other')).toThrow()
  const m = nativeMaterial(material(), '33333333-3333-4333-8333-333333333333')
  expect(d.materialView(m, '33333333-3333-4333-8333-333333333333')).toEqual(m)
  const b = nativeBinding(binding(), '33333333-3333-4333-8333-333333333333')
  expect(d.bindingView(b, '33333333-3333-4333-8333-333333333333')).toEqual(b)
  expect(
    d.operationView(
      {
        id,
        device: '33333333-3333-4333-8333-333333333333',
        kind: 'rotation',
        state: 'accepted',
        observations: [],
      },
      '33333333-3333-4333-8333-333333333333',
      id,
    ).state,
  ).toBe('accepted')
  const cfg = {
    id,
    revision: 1,
    name: 'A',
    platform: 'windows',
    role: 'preserve',
    selfEnrollment: true,
    scope: { id, label: 'scope' },
    exclusions: [],
    state: 'pending',
    mode: 'rss_factor',
  }
  expect(d.configurationView(cfg).name).toBe('A')
  expect(
    d.applicationView({
      id: 'app',
      revision: 1,
      enabled: false,
      callback: 'https://app.test',
      capabilities: ['native_key' as const],
    }),
  ).toHaveProperty('id', 'app')
  expect(
    d.auditView({
      id,
      recordedAt: 10,
      actor: 'u',
      action: 'change',
      device: null,
      outcome: 'accepted',
      phase: 'service',
    }),
  ).toHaveProperty('device', null)
  expect(d.credentialView({ id, label: 'key' }).id).toBe(id)
  for (const invalid of [null, [], 0, 'x']) expect(() => d.closed(invalid, [])).toThrow()
  expect(() => d.closed({ x: 1 }, [])).toThrow()
  expect(() => d.closed({}, ['x'])).toThrow()
  expect(() => d.uuid('00000000-0000-0000-0000-000000000000')).toThrow()
  expect(() => d.text('bad\nvalue')).toThrow()
  expect(() => d.count(-1)).toThrow()
  expect(() => d.bool('true')).toThrow()
  expect(() => d.list({}, d.text)).toThrow()
  expect(() => d.choice('other', ['known'])).toThrow()
})
