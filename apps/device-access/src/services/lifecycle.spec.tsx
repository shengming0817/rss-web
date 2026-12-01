import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { decodeMdmError } from '@rss/api/mdm'
import { createSession, type AuthPort } from '@rss/auth-core'
import type { Challenge } from '@rss/device-access/client'
import { CapabilityUnavailable, WriteNotDispatched, type Binding } from '@rss/device-access/model'
import { DaContext, type DaRuntime } from '../context'
import { Presentation } from '@rss/core'
import { MemoryRouter } from 'react-router-dom'
import { Computers } from '../features/computers/Computers'
import { BindingPanel } from '../features/computers/Bindings'
import { RecoveryPanel } from '../features/computers/Recovery'
import { PurposeProof } from '../ui/management'
import { useRead } from './read'
import { useMutation } from './mutation'
import { useDirectory } from './directory'
import { errorMessage, needsProof, uncertain, utc } from './status'
const id = '11111111-1111-4111-8111-111111111111'
const testAccount = {
  platform: 'windows',
  sid: 'S-1-5-21-1',
  authority: { kind: 'local' },
} as const
const testBinding: Binding = {
  id,
  device: id,
  operationId: id,
  revision: 1,
  instance: id,
  principal: id,
  policy: id,
  policyVersion: id,
  bindingGeneration: 2,
  factorGeneration: 1,
  account: testAccount,
  accountIntent: { kind: 'existing', account: testAccount },
  accountDisposition: 'keep',
  createdByRss: false,
  desired: {
    enabled: false,
    selfEnrollment: false,
    windows: { kind: 'disabled' },
    mac: null,
    role: null,
  },
  receivedRevision: null,
  appliedRevision: null,
  serverState: 'active',
  effect: null,
}
let host: HTMLDivElement, root: Root, runtime: DaRuntime
beforeEach(async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  const computedStyle = window.getComputedStyle.bind(window)
  vi.spyOn(window, 'getComputedStyle').mockImplementation((element) => computedStyle(element))
  vi.stubGlobal('matchMedia', () => ({
    matches: false,
    addListener() {},
    removeListener() {},
    addEventListener() {},
    removeEventListener() {},
  }))
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  )
  const port = {
    check: vi.fn(async () => ({
      session: { id, issuedAt: 1, idleExpiresAt: 9999999999, absoluteExpiresAt: 9999999999 },
      identity: { principalId: id, hasLocalPassword: true },
      csrfToken: 'a'.repeat(64),
    })),
    classify: () => 'unauthenticated',
  } as unknown as AuthPort
  const session = createSession(port, { oidcEnabled: false })
  await session.check(id)
  runtime = {
    session,
    tenant: id,
    writes: new Map(),
    flows: {},
    client: {},
    security: {},
  } as unknown as DaRuntime
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(async () => {
  await act(async () => root.unmount())
  runtime.session.dispose()
  host.remove()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})
async function render(child: ReturnType<typeof h>) {
  await act(async () => root.render(h(DaContext.Provider, { value: runtime }, child)))
}
function deferred<T>() {
  let resolve!: (value: T) => void, reject!: (error: unknown) => void
  const promise = new Promise<T>((yes, no) => {
    resolve = yes
    reject = no
  })
  return { resolve, reject, promise }
}
it('discards late reads after object changes and page departure, and reports explicit read failure', async () => {
  const first = deferred<string>(),
    second = deferred<string>()
  let current!: ReturnType<typeof useRead<string>>
  function Probe({ target }: { target: string }) {
    current = useRead(() => (target === 'first' ? first.promise : second.promise), target)
    return h('span', null, current.data ?? current.error)
  }
  await render(h(Probe, { target: 'first' }))
  await render(h(Probe, { target: 'second' }))
  await act(async () => first.resolve('stale-private-value'))
  expect(host.textContent).not.toContain('stale-private-value')
  await act(async () => second.resolve('current-value'))
  expect(host.textContent).toContain('current-value')
  await act(async () => current.reset())
  expect(host.textContent).not.toContain('current-value')
  await act(async () => runtime.session.clear())
  expect(current.data).toBeUndefined()
})
it('locks unknown writes across remounts, keeps missing receipts unknown and requires exact recovery', async () => {
  let op!: ReturnType<typeof useMutation>
  function Probe() {
    op = useMutation('binding')
    return h('span', null, op.state.state)
  }
  await render(h(Probe))
  const work = vi.fn(async () => {
    throw { cause: 'transport' }
  })
  await act(async () => {
    await op.run(work)
  })
  expect(op.state.state).toBe('unknown')
  const original = op.state.id
  await render(h('div'))
  await render(h(Probe))
  expect(op.state.id).toBe(original)
  await act(async () => {
    await op.run(work)
  })
  expect(work).toHaveBeenCalledOnce()
  await act(async () => {
    await op.query(async () => null)
  })
  expect(op.state.state).toBe('unknown')
  expect(op.state.message).toContain('仍未知')
  await act(async () => {
    await op.query(async (id) => ({ id, applied: false }))
  })
  expect(op.state.state).toBe('accepted')
  await act(async () => {
    await op.query(
      async (id) => ({ id, applied: true }),
      (value) => value.applied,
    )
  })
  expect(op.state.state).toBe('idle')
  await act(async () => {
    await op.run(async () => true, true)
  })
  expect(op.state.state).toBe('accepted')
})
it('keeps reauthentication explicit, fences cancelled writes and requires CAS review', async () => {
  let op!: ReturnType<typeof useMutation>
  function Probe() {
    op = useMutation('configuration', { cas: true })
    return null
  }
  await render(h(Probe))
  await act(async () => {
    await op.run(async () => {
      throw decodeMdmError(403, { code: 'reauthentication_required' })
    })
  })
  const original = op.state.id
  expect(op.state.proof).toBe(true)
  await act(async () => {
    await op.run(async (id) => {
      expect(id).toBe(original)
      return true
    })
  })
  expect(op.state.state).toBe('idle')
  await act(async () => {
    await op.run(async () => {
      throw decodeMdmError(409, { code: 'conflict' })
    })
  })
  expect(op.state.review).toBe(true)
  const retry = vi.fn(async () => true)
  await act(async () => {
    await op.run(retry)
  })
  expect(retry).not.toHaveBeenCalled()
  await act(async () => op.acceptRevision())
  await act(async () => {
    await op.run(retry)
  })
  expect(retry).toHaveBeenCalledOnce()
  const late = deferred<boolean>()
  let sent!: Promise<unknown>
  await act(async () => {
    sent = op.run(() => late.promise)
  })
  await act(async () => op.cancel())
  await act(async () => {
    late.resolve(true)
    await sent
  })
  expect(op.state.state).toBe('unknown')
})
it('preserves applied query and page size when a candidate page fails and supports explicit restart', async () => {
  let directory!: ReturnType<typeof useDirectory<object>>,
    fail = false
  const read = vi.fn(async (query: { cursor?: string | undefined }) => {
    if (fail) throw { cause: 'wire', status: 409, code: 'query_read_conflict' }
    return { items: [{ id: query.cursor ?? 'first' }], nextCursor: query.cursor ? null : 'next' }
  })
  function Probe() {
    directory = useDirectory(['id'], 100, read)
    return h('span', null, directory.data?.items.length)
  }
  await render(h(Probe))
  expect(directory.data?.items).toEqual([{ id: 'first' }])
  await act(async () => directory.updateDraft({ limit: 50, filter: "id=='first'", sort: 'id' }))
  await act(async () => {
    await directory.apply()
  })
  expect(directory.applied?.limit).toBe(50)
  fail = true
  await act(async () => {
    await directory.following()
  })
  expect(directory.applied?.cursor).toBeUndefined()
  expect(directory.error).toBeTruthy()
  fail = false
  await act(async () => {
    await directory.reload()
  })
  expect(directory.applied?.cursor).toBe('next')
  expect(directory.applied?.limit).toBe(50)
  await act(async () => {
    await directory.previous()
  })
  expect(directory.applied?.cursor).toBeUndefined()
  await act(async () => {
    await directory.first()
  })
  expect(directory.trail).toEqual([])
  await act(async () => directory.updateDraft({ fields: [] }))
  await act(async () => {
    await directory.apply()
  })
  expect(directory.error).toBeTruthy()
})
it('presents closed errors and distinguishes unknown delivery from a ceremony not dispatched', () => {
  for (const [status, code, message] of [
    [401, 'invalid_identity', '会话已失效'],
    [403, 'permission_denied', '没有此操作权限'],
    [409, 'conflict', '内容已变化'],
    [404, 'not_found', '不能证明'],
    [400, 'malformed_request', '不符合要求'],
  ] as const)
    expect(errorMessage(decodeMdmError(status, { code }))).toContain(message)
  for (const reason of ['cancelled', 'unsupported', 'busy'] as const)
    expect(errorMessage(new WriteNotDispatched(reason))).not.toBe('')
  expect(uncertain(new WriteNotDispatched('cancelled'))).toBe(false)
  expect(uncertain({ cause: 'wire', status: 503 })).toBe(true)
  expect(needsProof(decodeMdmError(403, { code: 'reauthentication_failed' }))).toBe(true)
  expect(errorMessage(new DOMException('', 'NotAllowedError'))).toContain('认证已取消')
  expect(errorMessage(new CapabilityUnavailable('webauthn'))).toContain('不支持')
  expect(utc(null)).toBe('未观察')
  expect(utc(1)).toContain('1970')
})
it('retains exact receipt coordinates without retaining a request body or secrets after remount', async () => {
  let op!: ReturnType<typeof useMutation>
  function Probe() {
    op = useMutation('publication', { cas: true })
    return null
  }
  await render(h(Probe))
  const coordinates = { kind: 'publication' as const, object: id, version: id, revision: 2 }
  await act(async () => {
    await op.run(async () => {
      op.remember(coordinates)
      throw { cause: 'transport' }
    })
  })
  await render(h('div'))
  await render(h(Probe))
  expect(op.state.receipt).toEqual(coordinates)
  await act(async () => {
    await op.query(async () => {
      throw new Error('wrong original coordinates')
    })
  })
  expect(op.state.state).toBe('unknown')
  await act(async () => {
    await op.query(
      async () => coordinates,
      () => true,
    )
  })
  expect(op.state.state).toBe('idle')
  expect(op.state.message).not.toContain('已完成')
})

it('cancels a successful purpose grant on page hiding and cancels a late challenge before proof', async () => {
  const cancel = vi.fn(async () => {}),
    prove = vi.fn(
      async (
        _id: string,
        begin: (signal: AbortSignal) => Promise<Challenge>,
        signal: AbortSignal,
      ) => {
        await begin(signal)
        if (signal.aborted) throw new DOMException('Cancelled', 'AbortError')
        return 9999999999
      },
    )
  runtime.security = { cancel, prove } as unknown as DaRuntime['security']
  let late = deferred<Challenge>()
  const begin = vi.fn(() => late.promise)
  function Probe() {
    const mutation = {
      state: { proof: true },
      proved: vi.fn(),
      expireProof: vi.fn(),
    } as unknown as ReturnType<typeof useMutation>
    return h(PurposeProof, { mutation, begin })
  }
  const click = async () => {
    await act(async () => {
      host.querySelector('button')!.click()
    })
  }
  const hidden = () => {
    vi.spyOn(document, 'hidden', 'get').mockReturnValue(true)
    document.dispatchEvent(new Event('visibilitychange'))
  }
  await render(h(Probe))
  await click()
  const challenge = { id, options: { publicKey: { challenge: 'AQID' } }, expiresAt: 9999999999 }
  await act(async () => {
    late.resolve(challenge)
  })
  expect(prove).toHaveBeenCalledOnce()
  const owner = prove.mock.calls[0]?.[2]
  await act(async () => hidden())
  expect(cancel).toHaveBeenCalledWith(owner)
  vi.spyOn(document, 'hidden', 'get').mockReturnValue(false)
  await render(h('div'))
  late = deferred()
  await render(h(Probe))
  await click()
  await act(async () => hidden())
  await act(async () => {
    late.resolve(challenge)
  })
  const lateOwner = prove.mock.calls[1]?.[2]
  expect(lateOwner?.aborted).toBe(true)
  expect(host.textContent).not.toContain('用途认证完成')
})

it.each(['accepted', 'pending_application', 'unchanged'] as const)(
  'recovers a rejected authorization and prepares a safe follow-up from %s',
  async (currentState) => {
    vi.stubGlobal('matchMedia', () => ({
      matches: false,
      addListener() {},
      removeListener() {},
      addEventListener() {},
      removeEventListener() {},
    }))
    const policy = {
      id,
      version: id,
      revision: 3,
      device: id,
      enabled: true,
      notBefore: 1,
      expiresAt: 9999999999,
      runLifetimeSeconds: 300,
      operation: {
        kind: 'verify_rss_login' as const,
        binding: id,
        bindingGeneration: 2,
        sid: 'S-1-5-21-1',
      },
    }
    let publications = 0
    const publishCredentialPolicy = vi.fn(async (_device: string, value: object) => {
      if (publications++ === 0) throw decodeMdmError(400, { code: 'malformed_request' })
      return value
    })
    const requestCredential = vi.fn(
      async (_device: string, request: { operationId: string; replaces: string | null }) => ({
        device: id,
        request,
        receivedAt: null,
        receipt: null,
        state: currentState,
      }),
    )
    runtime.client = {
      materials: async () => ({ items: [], nextCursor: null }),
      binding: async () => testBinding,
      publishCredentialPolicy,
      credentialPolicy: async () => policy,
      requestCredential,
      credentialOperation: async (_device: string, operationId: string) => ({
        device: id,
        request: {
          operationId,
          bindingId: id,
          bindingGeneration: 2,
          policyVersion: id,
          action: 'verify',
          replaces: null,
        },
        receivedAt: 1,
        receipt: null,
        state: currentState,
      }),
    } as unknown as DaRuntime['client']
    await render(h(Presentation, null, h(RecoveryPanel, { device: id })))
    async function input(selector: string, value: string) {
      await act(async () => {
        const node = host.querySelector<HTMLInputElement>(selector)!
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(node, value)
        node.dispatchEvent(new Event('input', { bubbles: true }))
        node
          .closest('form')!
          .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
      })
    }
    const button = (text: string) =>
      Array.from(host.querySelectorAll('button')).find((b) => b.textContent?.trim() === text)!
    await input('#da-credential-binding', id)
    await act(async () => {
      button('明确发布凭据授权版本').click()
    })
    expect(button('修改被拒绝的授权草稿')).toBeDefined()
    await act(async () => {
      button('修改被拒绝的授权草稿').click()
    })
    expect(host.querySelector<HTMLInputElement>('#da-credential-binding')?.disabled).toBe(false)
    await input('#da-existing-credential-version', id)
    await act(async () => {
      button('使用已核对授权版本').click()
    })
    await act(async () => {
      button('明确发起凭据操作').click()
    })
    expect(requestCredential).toHaveBeenCalledOnce()
    await act(async () => {
      button('读取原回执并准备核验').click()
    })
    expect(requestCredential).toHaveBeenCalledOnce()
    expect(button('明确发布凭据授权版本').disabled).toBe(false)
    expect(host.textContent).toContain('下一修订 1')
    const originalId = requestCredential.mock.calls[0]![1].operationId
    expect(host.querySelector<HTMLInputElement>('#da-credential-replaces')!.value).toBe(
      currentState === 'unchanged' ? '' : originalId,
    )
    await act(async () => {
      button('明确发布凭据授权版本').click()
    })
    const nextPolicy = publishCredentialPolicy.mock.calls[1]![1] as { id: string; revision: number }
    expect(nextPolicy.id).not.toBe(policy.id)
    expect(nextPolicy.revision).toBe(1)
    await act(async () => {
      button('明确发起凭据操作').click()
    })
    expect(requestCredential).toHaveBeenCalledTimes(2)
    expect(requestCredential.mock.calls[1]![1].replaces).toBe(
      currentState === 'unchanged' ? null : originalId,
    )
    vi.unstubAllGlobals()
  },
)

it('keeps a newly created object locked when reopened by its directory identity', async () => {
  let op!: ReturnType<typeof useMutation>
  function Probe({ object }: { object: string }) {
    op = useMutation(object, { cas: true })
    return null
  }
  await render(h(Probe, { object: 'configuration/new' }))
  await act(async () => {
    await op.run(async () => {
      op.remember(
        { kind: 'publication', object: id, version: id, revision: 1 },
        `configuration/${id}`,
      )
      throw { cause: 'transport' }
    })
  })
  const original = op.state.id
  await render(h('div'))
  await render(h(Probe, { object: `configuration/${id}` }))
  expect(op.state.id).toBe(original)
  expect(op.locked).toBe(true)
  const write = vi.fn(async () => true)
  await act(async () => {
    await op.run(write)
  })
  expect(write).not.toHaveBeenCalled()
})
it('settles offboarding by the exact target phases and requires explicit reconciliation after a lost response', async () => {
  vi.stubGlobal('matchMedia', () => ({
    matches: false,
    addListener() {},
    removeListener() {},
    addEventListener() {},
    removeEventListener() {},
  }))
  const target = 'abcdefab-abcd-4abc-8abc-abcdefabcdef'
  const operation = {
    operationId: id,
    identity: 'failed',
    idp: [{ id: target, account: 'failed', sessions: 'pending' }],
  }
  let lost = true,
    accountPhase = 'failed'
  const offboardingIdp = vi.fn(
    async (
      _device: string,
      _id: string,
      body: { kind: string; target: string; action?: string },
    ) => {
      if (body.kind === 'execute' && lost) {
        lost = false
        throw { cause: 'transport' }
      }
      if (body.kind === 'execute') accountPhase = 'confirmed'
      return {
        operation: {
          ...operation,
          idp: [
            {
              id: body.target,
              account: body.kind === 'execute' ? 'confirmed' : 'failed',
              sessions: 'pending',
            },
          ],
        },
      }
    },
  )
  const offboardingIdentity = vi.fn(async () => ({ operation }))
  runtime.client = {
    bindings: async () => ({ items: [], nextCursor: null }),
    bindingOperation: async () => ({ ...testBinding, serverState: 'revoked' }),
    execution: async () => null,
    offboarding: async () => ({
      complete: false,
      devices: [],
      operation: {
        ...operation,
        idp: [{ id: target, account: accountPhase, sessions: 'pending' }],
      },
    }),
    offboardingIdentity,
    offboardingIdp,
  } as unknown as DaRuntime['client']
  await render(h(Presentation, null, h(BindingPanel, { device: id })))
  async function submit(selector: string, value: string) {
    await act(async () => {
      const input = host.querySelector<HTMLInputElement>(selector)!
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
      input.dispatchEvent(new Event('input', { bubbles: true }))
      input.closest('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
  }
  const button = (text: string) =>
    Array.from(host.querySelectorAll('button')).find((b) => b.textContent?.trim() === text)!
  await submit('#da-original-binding-operation', id)
  await act(async () => {
    button('执行 Identity 处置').click()
  })
  expect(button('执行 Identity 处置').disabled).toBe(false)
  await act(async () => {
    button('执行 Identity 处置').click()
  })
  expect(offboardingIdentity).toHaveBeenCalledTimes(2)
  await submit('#da-offboarding-idp-target', target)
  await act(async () => {
    button('disable_account').click()
  })
  expect(button('disable_account').disabled).toBe(true)
  await submit('#da-offboarding-idp-target', target.toUpperCase())
  expect(button('disable_account').disabled).toBe(true)
  await act(async () => {
    button('核对 IdP 目标处置').click()
  })
  expect(button('disable_account').disabled).toBe(false)
  await act(async () => {
    button('disable_account').click()
  })
  expect(button('disable_account').disabled).toBe(true)
  expect(button('revoke_sessions').disabled).toBe(false)
  await submit('#da-offboarding-idp-target', '33333333-3333-4333-8333-333333333333')
  await submit('#da-offboarding-idp-target', target)
  expect(button('disable_account').disabled).toBe(true)
  expect(offboardingIdp.mock.calls.map((call) => call[2].kind)).toEqual([
    'execute',
    'reconcile',
    'execute',
  ])
})

it('stages purpose-bound writes without sending them, expires proof on hiding and reuses exact original coordinates', async () => {
  let op!: ReturnType<typeof useMutation>
  function Probe() {
    op = useMutation('protected')
    return null
  }
  await render(h(Probe))
  await act(async () =>
    op.prepare(() => {
      op.remember({ kind: 'binding', object: id, revision: 1 })
    }),
  )
  const original = op.state.id,
    work = vi.fn(async (id: string) => id)
  expect(op.locked).toBe(true)
  await act(async () => {
    await op.run(work)
  })
  expect(work).not.toHaveBeenCalled()
  await act(async () => op.proved(Math.floor(Date.now() / 1000) + 60))
  expect(op.locked).toBe(false)
  await act(async () => op.expireProof())
  expect(op.locked).toBe(true)
  await act(async () => op.proved(Math.floor(Date.now() / 1000) + 60))
  await act(async () => {
    await op.run(work)
  })
  expect(work).toHaveBeenCalledWith(original, expect.any(AbortSignal))
  expect(op.state.prepared).toBe(false)
  expect(op.state.state).toBe('idle')
  await act(async () => op.prepare(() => {}))
  await act(async () => op.discard())
  expect(op.state.id).toBe('')
  expect(op.locked).toBe(false)
})

it('keeps unknown creation scoped to its resource and refuses the same object through another draft', async () => {
  let op!: ReturnType<typeof useMutation>
  function Probe({ scope }: { scope: string }) {
    op = useMutation(scope)
    return null
  }
  await render(h(Probe, { scope: 'configuration/new/first' }))
  await act(async () => {
    await op.run(async () => {
      op.remember(
        { kind: 'publication', object: id, version: id, revision: 1 },
        `configuration/${id}`,
      )
      throw { cause: 'transport' }
    })
  })
  const original = op.state.id
  await render(h(Probe, { scope: 'configuration/new/second' }))
  const dispatched = vi.fn(async () => true)
  await act(async () => {
    await op.run(async () => {
      op.remember(
        { kind: 'publication', object: id, version: id, revision: 1 },
        `configuration/${id}`,
      )
      return dispatched()
    })
  })
  expect(dispatched).not.toHaveBeenCalled()
  expect(op.state.state).toBe('idle')
  const other = 'abcdefab-abcd-4abc-8abc-abcdefabcdef'
  await act(async () => {
    await op.run(async () => {
      op.remember(
        { kind: 'publication', object: other, version: id, revision: 1 },
        `configuration/${other}`,
      )
      return dispatched()
    })
  })
  expect(dispatched).toHaveBeenCalledOnce()
  await render(h(Probe, { scope: `configuration/${id}` }))
  expect(op.state.id).toBe(original)
  expect(op.state.state).toBe('unknown')
})
it('expires a prepared operation before dispatch without dropping its original coordinates', async () => {
  let op!: ReturnType<typeof useMutation>
  function Probe() {
    op = useMutation('expiry')
    return null
  }
  await render(h(Probe))
  await act(async () => op.prepare(() => op.remember({ kind: 'binding', object: id, revision: 1 })))
  const original = op.state.id
  await act(async () => op.proved(Math.floor(Date.now() / 1000) - 1))
  const work = vi.fn(async () => true)
  await act(async () => {
    await op.run(work)
  })
  expect(work).not.toHaveBeenCalled()
  expect(op.state.id).toBe(original)
  expect(op.state.receipt).toMatchObject({ object: id })
  expect(op.state.proof).toBe(true)
})
it('opens an exact material without directory permission and recovers a lost disclosure with original proof', async () => {
  const material = 'abcdefab-abcd-4abc-8abc-abcdefabcdef',
    expiresAt = Math.floor(Date.now() / 1000) + 60,
    reveal = vi
      .fn()
      .mockRejectedValueOnce({ cause: 'transport' })
      .mockResolvedValue({ material: { id: material, version: 1 }, secret: 'recovered-once' })
  runtime.client = {
    materials: vi.fn(async () => {
      throw decodeMdmError(403, { code: 'permission_denied' })
    }),
    materialChallenge: vi.fn(async () => ({ id, options: {}, expiresAt })),
    reveal,
  } as unknown as DaRuntime['client']
  runtime.security = {
    cancel: vi.fn(async () => {}),
    prove: vi.fn(async (_id, begin, signal) => {
      await begin(signal)
      return expiresAt
    }),
    authorized: vi.fn(async (_id, _signal, work) => work()),
  } as unknown as DaRuntime['security']
  vi.stubGlobal('matchMedia', () => ({
    matches: false,
    addListener() {},
    removeListener() {},
    addEventListener() {},
    removeEventListener() {},
  }))
  await render(h(RecoveryPanel, { device: id }))
  const input = host.querySelector<HTMLInputElement>('#da-material-id')!
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(
      input,
      material.toUpperCase(),
    )
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
  const click = async (text: string) => {
    await act(async () =>
      [...document.querySelectorAll('button')].find((node) => node.textContent === text)!.click(),
    )
  }
  await click('打开精确材料披露')
  await click('明确披露 RSS Login 材料')
  await click('验证此操作用途')
  await click('明确披露 RSS Login 材料')
  const original = [...runtime.writes.values()].find((entry) => entry.state === 'unknown')!.id
  await click('使用原操作与原用途证明恢复披露')
  expect(reveal).toHaveBeenCalledTimes(2)
  for (const call of reveal.mock.calls)
    expect(call.slice(0, 4)).toEqual([id, material, 1, original])
  expect(document.body.textContent).toContain('recovered-once')
  await render(h('div'))
  expect(document.body.textContent).not.toContain('recovered-once')
})

it('labels the device locator and freezes the original public CSR across explicit grant retries', async () => {
  const grant = vi
    .fn()
    .mockRejectedValueOnce({ cause: 'transport' })
    .mockResolvedValue({ operationId: id })
  runtime.client = { grant } as unknown as DaRuntime['client']
  await render(h(MemoryRouter, null, h(Computers)))
  const label = [...host.querySelectorAll('label')].find(
    (label) => label.textContent === 'DA 设备 UUID',
  )!
  expect(label.control).toBe(host.querySelector('#da-device-locator'))
  async function input(selector: string, value: string) {
    await act(async () => {
      const node = host.querySelector<HTMLInputElement | HTMLTextAreaElement>(selector)!
      const prototype =
        node instanceof HTMLTextAreaElement
          ? HTMLTextAreaElement.prototype
          : HTMLInputElement.prototype
      Object.getOwnPropertyDescriptor(prototype, 'value')!.set!.call(node, value)
      node.dispatchEvent(new Event('input', { bubbles: true }))
    })
  }
  const click = async (text: string) => {
    await act(async () =>
      [...host.querySelectorAll('button')].find((node) => node.textContent === text)!.click(),
    )
  }
  await input('#da-registration-csr', 'b3JpZ2luYWwtcHVibGljLWNzcg==')
  await input('#da-registration-secret', 'initial-secret')
  await click('明确签发授权')
  expect(host.querySelector<HTMLTextAreaElement>('#da-registration-csr')!.disabled).toBe(true)
  expect(host.querySelector<HTMLInputElement>('#da-registration-secret')!.value).toBe('')
  await input('#da-registration-secret', 'reentered-secret')
  await click('使用原编号和原输入明确重试授权')
  expect(grant).toHaveBeenCalledTimes(2)
  expect(grant.mock.calls[1]![0]).toMatchObject({
    csr: grant.mock.calls[0]![0].csr,
    operationId: grant.mock.calls[0]![0].operationId,
    secret: 'reentered-secret',
  })
  await input('#da-registration-csr', 'bmV3LXB1YmxpYy1jc3I=')
  expect(host.querySelector<HTMLTextAreaElement>('#da-registration-csr')!.value).toBe(
    'bmV3LXB1YmxpYy1jc3I=',
  )
  await input('#da-registration-secret', 'next-secret')
  await click('明确签发授权')
  expect(grant.mock.calls[2]![0].csr).toBe('bmV3LXB1YmxpYy1jc3I=')
  expect(grant.mock.calls[2]![0].operationId).not.toBe(grant.mock.calls[1]![0].operationId)
})
