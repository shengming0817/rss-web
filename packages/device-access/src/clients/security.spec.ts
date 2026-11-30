import { afterEach, beforeEach, it, expect, vi } from 'vitest'
import type { HttpTransport, RequestOptions } from '@rss/api/identity'
import { createSecurityClient, challenge } from './security'
const tenant = '11111111-1111-4111-8111-111111111111',
  id = '22222222-2222-4222-8222-222222222222',
  signal = new AbortController().signal
let held: Set<string>, create: ReturnType<typeof vi.fn>, get: ReturnType<typeof vi.fn>
beforeEach(() => {
  held = new Set()
  create = vi.fn(async () => ({ toJSON: () => ({ id: 'registration', type: 'public-key' }) }))
  get = vi.fn(async () => ({ toJSON: () => ({ id: 'assertion', type: 'public-key' }) }))
  vi.stubGlobal('PublicKeyCredential', {
    parseCreationOptionsFromJSON: (v: unknown) => v,
    parseRequestOptionsFromJSON: (v: unknown) => v,
  })
  vi.stubGlobal('navigator', {
    credentials: { create, get },
    locks: {
      async request(name: string, _options: unknown, callback: (lock: unknown) => Promise<void>) {
        if (held.has(name)) return callback(null)
        held.add(name)
        try {
          await callback({ name })
        } finally {
          held.delete(name)
        }
      },
    },
  })
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})
function fixture() {
  const replies: unknown[] = [],
    calls: RequestOptions<unknown>[] = []
  let cleanup: (() => Promise<unknown>) | undefined
  const transport = {
    request: async (o: RequestOptions<unknown>) => {
      calls.push(o)
      const value = o.path.endsWith('/cancel')
        ? await (cleanup?.() ?? Promise.resolve({ cancelled: true }))
        : await replies.shift()
      if (value instanceof Error) throw value
      return o.decode(value)
    },
  } as HttpTransport
  return {
    replies,
    calls,
    client: createSecurityClient(transport, tenant),
    cleanup: (work: () => Promise<unknown>) => {
      cleanup = work
    },
  }
}
const c = () =>
  challenge({
    id,
    options: { publicKey: { challenge: 'AQID' } },
    expires_at: Math.floor(Date.now() / 1000) + 100,
  })
function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((r) => {
    resolve = r
  })
  return { resolve, promise }
}
it('keeps a server-issued federated register purpose and commits registration exactly once', async () => {
  const f = fixture()
  f.replies.push(c(), { id, label: 'new' })
  // challenge() consumes raw wire DTOs; the server sends expires_at.
  f.replies[0] = { id, options: c().options }
  expect(await f.client.register('new', signal)).toEqual({ id, label: 'new' })
  expect(f.calls.map((o) => o.path.split('/').at(-1))).toEqual(['begin', 'finish'])
  expect(create).toHaveBeenCalledOnce()
  expect(f.calls[1]?.body).toEqual({ id, response: { id: 'registration', type: 'public-key' } })
})
it('returns the formal grant deadline and protects the same operation only', async () => {
  const f = fixture(),
    until = Math.floor(Date.now() / 1000) + 60
  f.replies.push({ expiresAt: until })
  expect(await f.client.prove(id, async () => c(), signal)).toBe(until)
  const work = vi.fn(async () => 'accepted')
  await expect(f.client.authorized(tenant, signal, work)).rejects.toMatchObject({
    reason: 'expired',
  })
  expect(work).not.toHaveBeenCalled()
  expect(await f.client.authorized(id, signal, work)).toBe('accepted')
  await f.client.cancel(signal)
})
it('coordinates two tabs without clearing another live grant and cleans after release', async () => {
  const a = fixture(),
    b = fixture(),
    begin = vi.fn(async () => c())
  a.replies.push({ expiresAt: Math.floor(Date.now() / 1000) + 60 })
  await a.client.prove(id, begin, signal)
  const work = vi.fn(async () => true)
  await expect(b.client.ordinary(signal, work)).rejects.toMatchObject({ reason: 'busy' })
  expect(b.calls).toHaveLength(0)
  expect(work).not.toHaveBeenCalled()
  await a.client.cancel(signal)
  await Promise.resolve()
  expect(await b.client.ordinary(signal, work)).toBe(true)
  expect(b.calls[0]?.path).toContain('/operation/cancel')
  expect(work).toHaveBeenCalledOnce()
})
it('cleans an orphan cookie on a fresh client and classifies cleanup failure before dispatch', async () => {
  const f = fixture(),
    work = vi.fn(async () => true)
  f.cleanup(async () => {
    throw new Error('cleanup unavailable')
  })
  await expect(f.client.ordinary(signal, work)).rejects.toMatchObject({ reason: 'precondition' })
  expect(work).not.toHaveBeenCalled()
  f.cleanup(async () => ({ cancelled: true }))
  expect(await f.client.ordinary(signal, work)).toBe(true)
})
it('holds the cookie lease while a known cleanup is still in flight', async () => {
  const a = fixture(),
    b = fixture(),
    cleanup = deferred<unknown>(),
    work = vi.fn(async () => true)
  a.cleanup(() => cleanup.promise)
  const first = a.client.ordinary(signal, work)
  await vi.waitFor(() => expect(a.calls).toHaveLength(1))
  await expect(b.client.ordinary(signal, work)).rejects.toMatchObject({ reason: 'busy' })
  expect(work).not.toHaveBeenCalled()
  cleanup.resolve({ cancelled: true })
  await first
  expect(work).toHaveBeenCalledOnce()
})
it('rejects an expired grant before dispatch and releases its shared lease', async () => {
  vi.useFakeTimers()
  const f = fixture(),
    work = vi.fn(async () => true),
    until = Math.floor(Date.now() / 1000) + 1
  f.replies.push({ expiresAt: until })
  await f.client.prove(id, async () => c(), signal)
  await vi.advanceTimersByTimeAsync(1100)
  await expect(f.client.authorized(id, signal, work)).rejects.toMatchObject({ reason: 'expired' })
  expect(work).not.toHaveBeenCalled()
  expect(held.size).toBe(0)
})
it('cancels a late challenge and retains exclusive ownership until the old task settles', async () => {
  const a = fixture(),
    b = fixture(),
    begin = deferred<ReturnType<typeof c>>(),
    entered = vi.fn(() => begin.promise)
  const pending = a.client.prove(id, entered, signal)
  await vi.waitFor(() => expect(entered).toHaveBeenCalledOnce())
  await a.client.cancel(signal)
  await expect(b.client.ordinary(signal, async () => true)).rejects.toMatchObject({
    reason: 'busy',
  })
  begin.resolve(c())
  await expect(pending).rejects.toMatchObject({ reason: 'cancelled' })
  expect(get).not.toHaveBeenCalled()
  expect(a.calls.some((o) => o.path.includes('/{ceremony}/cancel'))).toBe(true)
})
it('fences a late finish cookie before another tab can begin', async () => {
  const a = fixture(),
    b = fixture(),
    finish = deferred<unknown>()
  a.replies.push(finish.promise)
  const pending = a.client.prove(id, async () => c(), signal)
  await vi.waitFor(() => expect(a.calls.some((o) => o.path.endsWith('/finish'))).toBe(true))
  await a.client.cancel(signal)
  await expect(b.client.ordinary(signal, async () => true)).rejects.toMatchObject({
    reason: 'busy',
  })
  finish.resolve({ expiresAt: Math.floor(Date.now() / 1000) + 60 })
  await expect(pending).rejects.toMatchObject({ reason: 'cancelled' })
  expect(a.calls.filter((o) => o.path.endsWith('/operation/cancel'))).toHaveLength(3)
})
it('supports register-purpose reauthentication and does not replay an unknown credential commit', async () => {
  const f = fixture()
  f.replies.push({ id, options: c().options }, { expiresAt: Math.floor(Date.now() / 1000) + 60 })
  await f.client.reauthenticate(signal)
  f.replies.push({ id, options: c().options }, new Error('response lost'))
  await expect(f.client.register('new', signal)).rejects.toThrow('response lost')
  expect(f.calls.filter((o) => o.path.endsWith('/register/finish'))).toHaveLength(1)
  expect(f.calls.filter((o) => o.path.endsWith('/operation/cancel'))).toHaveLength(1)
})
it('scopes cleanup to the departing component and verifies remove purpose before commit', async () => {
  const f = fixture(),
    owner = new AbortController()
  f.replies.push({ expiresAt: Math.floor(Date.now() / 1000) + 60 })
  await f.client.prove(id, async () => c(), owner.signal)
  const before = f.calls.length
  await f.client.cancel(signal)
  expect(f.calls).toHaveLength(before)
  await f.client.cancel(owner.signal)
  f.replies.push(
    { id, options: c().options },
    { expiresAt: Math.floor(Date.now() / 1000) + 60 },
    { removed: true },
  )
  await f.client.remove(id, signal)
  expect(f.calls.find((o) => o.path.endsWith('/authenticate/begin'))?.body).toEqual({
    operation: { kind: 'remove', credential: id },
  })
  expect(f.calls.at(-1)?.path).toContain('/remove')
})
it('fails closed when browser coordination or WebAuthn is unavailable', async () => {
  const f = fixture()
  vi.stubGlobal('navigator', {})
  await expect(f.client.ordinary(signal, async () => true)).rejects.toMatchObject({
    reason: 'unsupported',
  })
  vi.stubGlobal('PublicKeyCredential', undefined)
  await expect(f.client.register('new', signal)).rejects.toMatchObject({ reason: 'unsupported' })
  expect(f.calls).toHaveLength(0)
})

it('explicitly renews the same rejected purpose while preserving its operation identity', async () => {
  const f = fixture(),
    until = Math.floor(Date.now() / 1000) + 60
  f.replies.push({ expiresAt: until }, { expiresAt: until })
  await f.client.prove(id, async () => c(), signal)
  await f.client.prove(id, async () => c(), signal)
  const work = vi.fn(async () => true)
  expect(await f.client.authorized(id, signal, work)).toBe(true)
  await f.client.cancel(signal)
})
it('holds an ordinary write lease through cancellation until the original business work settles', async () => {
  const a = fixture(),
    b = fixture(),
    work = deferred<boolean>()
  const first = a.client.ordinary(signal, () => work.promise)
  await vi.waitFor(() => expect(a.calls).toHaveLength(1))
  const cancelled = a.client.cancel()
  await expect(b.client.ordinary(signal, async () => true)).rejects.toMatchObject({
    reason: 'busy',
  })
  work.resolve(true)
  await first
  await cancelled
  expect(await b.client.ordinary(signal, async () => true)).toBe(true)
})
it('keeps a federated callback cookie reserved until explicit registration or removal', async () => {
  const { claimOperationCookie } = await import('./security')
  const lease = await claimOperationCookie(signal),
    ordinary = fixture()
  const calls: RequestOptions<unknown>[] = []
  const client = createSecurityClient(
    {
      request: async (o: RequestOptions<unknown>) => {
        calls.push(o)
        return o.decode(
          o.path.endsWith('/begin') ? { id, options: c().options } : { id, label: 'federated' },
        )
      },
    } as HttpTransport,
    tenant,
    { lease, owner: signal, until: Date.now() + 300000 },
  )
  expect(client.federated()).toBe(true)
  await expect(ordinary.client.ordinary(signal, async () => true)).rejects.toMatchObject({
    reason: 'busy',
  })
  expect(ordinary.calls).toHaveLength(0)
  await client.register('federated', signal)
  expect(calls.map((o) => o.path.split('/').at(-1))).toEqual(['begin', 'finish'])
  expect(await ordinary.client.ordinary(signal, async () => true)).toBe(true)
  const removalLease = await claimOperationCookie(signal)
  const removeCalls: RequestOptions<unknown>[] = []
  const removal = createSecurityClient(
    {
      request: async (o: RequestOptions<unknown>) => {
        removeCalls.push(o)
        return o.decode({ removed: true })
      },
    } as HttpTransport,
    tenant,
    { lease: removalLease, owner: signal, until: Date.now() + 300000 },
  )
  await removal.remove(id, signal)
  expect(removeCalls.map((o) => o.path)).toEqual([
    '/api/v1/identity/tenants/{tenant}/webauthn/credentials/{credential}/remove',
  ])
})
it('keeps a resumed purpose leased until concurrent removal cleanup has finished', async () => {
  const { claimOperationCookie } = await import('./security')
  const lease = await claimOperationCookie(signal),
    result = deferred<unknown>(),
    cleanup = deferred<unknown>(),
    b = fixture()
  const calls: RequestOptions<unknown>[] = []
  const client = createSecurityClient(
    {
      request: async (o: RequestOptions<unknown>) => {
        calls.push(o)
        return o.decode(await (o.path.endsWith('/remove') ? result.promise : cleanup.promise))
      },
    } as HttpTransport,
    tenant,
    { lease, owner: signal, until: Date.now() + 300000 },
  )
  const removed = client.remove(id, signal)
  await vi.waitFor(() => expect(calls).toHaveLength(1))
  const cancelled = client.cancel()
  result.resolve({ removed: true })
  await vi.waitFor(() => expect(calls.some((o) => o.path.endsWith('/operation/cancel'))).toBe(true))
  await expect(b.client.ordinary(signal, async () => true)).rejects.toMatchObject({
    reason: 'busy',
  })
  cleanup.resolve({ cancelled: true })
  await removed
  await cancelled
  expect(await b.client.ordinary(signal, async () => true)).toBe(true)
})
