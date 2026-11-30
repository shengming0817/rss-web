import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { decodeMdmError } from '@rss/api/mdm'
import { createSession, type AuthPort } from '@rss/auth-core'
import { CapabilityUnavailable, CredentialWriteNotDispatched } from '@rss/device-access/model'
import { DaContext, type DaRuntime } from '../context'
import { useRead } from './read'
import { useMutation } from './mutation'
import { useDirectory } from './directory'
import { errorMessage, label, needsProof, uncertain, utc } from './status'
const id = '11111111-1111-4111-8111-111111111111'
let host: HTMLDivElement, root: Root, runtime: DaRuntime
beforeEach(async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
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
    op = useMutation('configuration')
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
    expect(errorMessage(new CredentialWriteNotDispatched(reason))).not.toBe('')
  expect(uncertain(new CredentialWriteNotDispatched('cancelled'))).toBe(false)
  expect(uncertain({ cause: 'wire', status: 503 })).toBe(true)
  expect(needsProof(decodeMdmError(403, { code: 'reauthentication_failed' }))).toBe(true)
  expect(errorMessage(new DOMException('', 'NotAllowedError'))).toContain('认证已取消')
  expect(errorMessage(new CapabilityUnavailable('webauthn'))).toContain('不支持')
  expect(utc(null)).toBe('未观察')
  expect(utc(1)).toContain('1970')
  expect(label('offline_pending')).toBe('离线待应用')
  expect(label(null)).toBe('未观察')
  expect(label('new-reason')).toBe('new-reason')
})
