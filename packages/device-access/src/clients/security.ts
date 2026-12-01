import type { HttpTransport } from '@rss/api/identity'
import type { Credential } from '../model'
import { CapabilityUnavailable, WriteNotDispatched } from '../model'
import { closed, object, text, count, uuid, list, same } from '../model/decode'
import type { SecurityClient } from '../client'
export interface Challenge {
  id: string
  options: Record<string, unknown>
  expiresAt: number | null
}
export function challenge(value: unknown): Challenge {
  const v = closed(value, ['id', 'options'], ['expires_at'])
  return {
    id: uuid(v['id']),
    options: object(v['options']),
    expiresAt: v['expires_at'] === undefined ? null : count(v['expires_at']),
  }
}
interface JsonCredential extends PublicKeyCredential {
  toJSON(): unknown
}
interface BrowserCodec {
  parseCreationOptionsFromJSON(value: unknown): PublicKeyCredentialCreationOptions
  parseRequestOptionsFromJSON(value: unknown): PublicKeyCredentialRequestOptions
}
interface Task {
  owner: AbortSignal
  controller: AbortController
  epoch: number
  credentialWriteSent: boolean
  proofFinishSent: boolean
}
export interface OperationCookieLease {
  release(): void
}
/** Claim before any asynchronous resume work; no cookie is read or changed here. */
export async function claimOperationCookie(
  signal: AbortSignal,
  wait = false,
): Promise<OperationCookieLease> {
  if (!navigator.locks) throw new WriteNotDispatched('unsupported')
  return new Promise((resolve, reject) => {
    void navigator.locks
      .request(
        'rss.identity.operation-cookie',
        wait ? { signal } : { ifAvailable: true },
        async (lock) => {
          if (!lock) {
            reject(new WriteNotDispatched('busy'))
            return
          }
          await new Promise<void>((release) => {
            if (signal.aborted) {
              release()
              reject(new WriteNotDispatched('cancelled'))
              return
            }
            let released = false
            resolve({
              release() {
                if (!released) {
                  released = true
                  release()
                }
              },
            })
          })
        },
      )
      .catch(reject)
  })
}
/** ref: W3C WebAuthn Level 3 §5.1.8/5.1.9/5.1.10. One cancellable browser ceremony owner. */
export function createSecurityClient(
  transport: HttpTransport,
  tenant: string,
  resumed?: { lease: OperationCookieLease; owner: AbortSignal; until: number },
): SecurityClient {
  let task: Task | null = null,
    active: string | null = null,
    epoch = 0,
    grantMayExist = false
  let grantOwner: AbortSignal | null = null,
    cancelling: Promise<void> | null = null,
    cancellingGrant: Promise<void> | null = null,
    cancellationUnconfirmed = false
  let releaseLock: (() => void) | null = null,
    acquiring = false,
    businessDone: Promise<void> | null = null,
    grantOperation: string | null = null,
    grantExpiresAt = 0,
    expiryTimer: ReturnType<typeof setTimeout> | undefined
  function releaseLease() {
    clearTimeout(expiryTimer)
    grantMayExist = false
    grantOwner = null
    grantOperation = null
    grantExpiresAt = 0
    cancellationUnconfirmed = false
    releaseLock?.()
    releaseLock = null
  }
  async function releaseAfterCancellation() {
    if (cancelling) await cancelling.catch(() => undefined)
    releaseLease()
  }
  // The HttpOnly operation cookie is shared by the origin, across tenants and tabs.
  // Web Locks automatically releases a crashed or reloaded document's lease.
  async function acquire(signal: AbortSignal, clearOrphan = true) {
    if (releaseLock || acquiring || cancelling || task) throw new WriteNotDispatched('busy')
    if (!navigator.locks) throw new WriteNotDispatched('unsupported')
    acquiring = true
    const ownerEpoch = epoch
    try {
      const lease = await claimOperationCookie(signal)
      releaseLock = lease.release
      if (signal.aborted) throw new WriteNotDispatched('cancelled')
      // Ordinary writes and new proofs clear orphan cookies; registration consumes its server-issued purpose.
      if (clearOrphan) await cancelGrant()
      if (ownerEpoch !== epoch || signal.aborted) throw new WriteNotDispatched('cancelled')
    } catch (error) {
      await releaseAfterCancellation()
      throw error instanceof WriteNotDispatched
        ? error
        : new WriteNotDispatched('precondition', error)
    } finally {
      acquiring = false
    }
  }
  function holdGrant(operation: string, expiresAt: number) {
    grantOperation = operation
    grantExpiresAt = expiresAt
    clearTimeout(expiryTimer)
    expiryTimer = setTimeout(
      () => {
        void cancel().catch(() => undefined)
      },
      Math.max(0, Math.min(2147483647, expiresAt * 1000 - Date.now())),
    )
  }
  const root = '/api/v1/identity/tenants/{tenant}/webauthn',
    params = { tenant: uuid(tenant) }
  function codec() {
    if (typeof PublicKeyCredential === 'undefined' || !navigator.credentials)
      throw new CapabilityUnavailable('webauthn_browser')
    const api = PublicKeyCredential as unknown as BrowserCodec
    if (
      typeof api.parseCreationOptionsFromJSON !== 'function' ||
      typeof api.parseRequestOptionsFromJSON !== 'function'
    )
      throw new CapabilityUnavailable('webauthn_browser')
    return api
  }
  function check(t: Task) {
    if (t.epoch !== epoch || t.controller.signal.aborted)
      throw new DOMException('Ceremony cancelled', 'AbortError')
  }
  async function cancelCeremony(id: string) {
    await transport.request({
      method: 'POST',
      path: root + '/{ceremony}/cancel',
      pathParams: { ...params, ceremony: id },
      successStatus: 200,
      decode: (v) => {
        same(closed(v, ['cancelled'])['cancelled'], true)
      },
    })
  }
  function cancelGrant(): Promise<void> {
    if (cancellingGrant) return cancellingGrant
    cancellationUnconfirmed = true
    const pending = transport
      .request({
        method: 'POST',
        path: root + '/operation/cancel',
        pathParams: params,
        successStatus: 200,
        decode: (v) => {
          same(closed(v, ['cancelled'])['cancelled'], true)
        },
      })
      .then(() => {
        grantMayExist = false
        grantOwner = null
        cancellationUnconfirmed = false
      })
    cancellingGrant = pending.finally(() => {
      cancellingGrant = null
    })
    return cancellingGrant
  }
  function cancel(owner?: AbortSignal): Promise<void> {
    if (owner && (task ? task.owner !== owner : grantOwner !== owner)) return Promise.resolve()
    if (cancelling) return cancelling
    epoch++
    task?.controller.abort()
    const id = active,
      grant = grantMayExist
    active = null
    const pending = (async () => {
      try {
        if (businessDone) await businessDone
        if (id) await cancelCeremony(id)
      } finally {
        if (grant) await cancelGrant()
      }
    })()
    cancelling = pending.finally(() => {
      cancelling = null
      if (!task && !acquiring) releaseLease()
    })
    return cancelling
  }
  async function run<T>(external: AbortSignal, work: (t: Task) => Promise<T>): Promise<T> {
    if (task || cancelling || cancellingGrant) throw new WriteNotDispatched('busy')
    if (cancellationUnconfirmed) {
      try {
        await cancel()
      } catch (error) {
        throw new WriteNotDispatched('precondition', error)
      }
      if (task || cancelling || cancellingGrant) throw new WriteNotDispatched('busy')
    }
    const t: Task = {
      owner: external,
      controller: new AbortController(),
      epoch,
      credentialWriteSent: false,
      proofFinishSent: false,
    }
    task = t
    const abort = () => t.controller.abort()
    external.addEventListener('abort', abort, { once: true })
    if (external.aborted) abort()
    try {
      check(t)
      codec()
      return await work(t)
    } catch (error) {
      const pending = active
      active = null
      if (!t.credentialWriteSent) {
        if (pending) await cancelCeremony(pending).catch(() => undefined)
        if (t.proofFinishSent && t.epoch === epoch) await cancelGrant().catch(() => undefined)
        throw new WriteNotDispatched(
          error instanceof CapabilityUnavailable
            ? 'unsupported'
            : error instanceof DOMException
              ? 'cancelled'
              : 'precondition',
          error,
        )
      }
      throw error
    } finally {
      external.removeEventListener('abort', abort)
      if (task === t) task = null
      if (t.epoch !== epoch) {
        if (t.proofFinishSent) await cancelGrant().catch(() => undefined)
        await releaseAfterCancellation()
      } else if (!grantMayExist) await releaseAfterCancellation()
    }
  }
  async function prove(value: Challenge, t: Task) {
    active = value.id
    check(t)
    if (value.expiresAt !== null && value.expiresAt <= Date.now() / 1000)
      throw new DOMException('Ceremony expired', 'NotAllowedError')
    const cred = await navigator.credentials.get({
      publicKey: codec().parseRequestOptionsFromJSON(value.options['publicKey']),
      signal: t.controller.signal,
    })
    check(t)
    if (!cred) throw new DOMException('Ceremony cancelled', 'NotAllowedError')
    if (typeof (cred as JsonCredential).toJSON !== 'function')
      throw new CapabilityUnavailable('webauthn_browser')
    grantMayExist = true
    grantOwner = t.owner
    t.proofFinishSent = true
    const expiresAt = await transport.request({
      method: 'POST',
      path: root + '/authenticate/finish',
      pathParams: params,
      body: { id: value.id, response: (cred as JsonCredential).toJSON() },
      signal: t.controller.signal,
      successStatus: 200,
      decode: (v) => count(closed(v, ['expiresAt'])['expiresAt']),
    })
    check(t)
    active = null
    return expiresAt
  }
  async function authenticate(
    operation: { kind: 'register' } | { kind: 'remove'; credential: string },
    t: Task,
  ) {
    const value = await transport.request({
      method: 'POST',
      path: root + '/authenticate/begin',
      pathParams: params,
      body: { operation },
      signal: t.controller.signal,
      successStatus: 200,
      decode: challenge,
    })
    return prove(value, t)
  }
  async function business<T>(work: () => Promise<T>): Promise<T> {
    if (businessDone || task || cancelling) throw new WriteNotDispatched('busy')
    let finished!: () => void
    businessDone = new Promise<void>((resolve) => {
      finished = resolve
    })
    try {
      return await work()
    } finally {
      businessDone = null
      finished()
    }
  }
  if (resumed) {
    releaseLock = resumed.lease.release
    grantMayExist = true
    grantOwner = resumed.owner
    grantOperation = 'federated'
    // This bounds local occupancy to the existing flow locator lifetime, not server grant authority.
    expiryTimer = setTimeout(
      () => {
        void cancel().catch(() => undefined)
      },
      Math.max(0, resumed.until - Date.now()),
    )
  }
  async function ceremony<T>(
    signal: AbortSignal,
    work: (t: Task) => Promise<T>,
    useRegistrationGrant = false,
  ): Promise<T> {
    if (task || acquiring || cancelling || businessDone) throw new WriteNotDispatched('busy')
    try {
      codec()
    } catch (error) {
      throw new WriteNotDispatched('unsupported', error)
    }
    if (
      !(
        useRegistrationGrant &&
        releaseLock &&
        (grantOperation === 'federated' ||
          (grantOperation === 'register' && grantExpiresAt > Date.now() / 1000))
      )
    )
      await acquire(signal, !useRegistrationGrant)
    try {
      return await run(signal, work)
    } catch (error) {
      if (!task && !grantMayExist) await releaseAfterCancellation()
      throw error
    }
  }
  return {
    authorized: async (operationId, signal, work) => {
      if (!releaseLock || grantOperation !== operationId || grantExpiresAt <= Date.now() / 1000)
        throw new WriteNotDispatched('expired')
      if (signal.aborted) throw new WriteNotDispatched('cancelled')
      return business(work)
    },
    ordinary: async (signal, work) => {
      await acquire(signal)
      try {
        if (signal.aborted) throw new WriteNotDispatched('cancelled')
        return await business(work)
      } finally {
        await releaseAfterCancellation()
      }
    },
    federated: () => grantOperation === 'federated',
    list: (signal) =>
      transport.request({
        method: 'GET',
        path: root + '/credentials',
        pathParams: params,
        signal,
        successStatus: 200,
        decode: (v) =>
          list(v, (raw) => {
            const r = closed(raw, ['id', 'label'])
            return { id: uuid(r['id']), label: text(r['label']) }
          }),
      }),
    register: (label, signal) =>
      ceremony(
        signal,
        async (t) => {
          const value = await transport.request({
            method: 'POST',
            path: root + '/register/begin',
            pathParams: params,
            body: { label: text(label, 128), recover: false },
            signal: t.controller.signal,
            successStatus: 200,
            decode: challenge,
          })
          active = value.id
          check(t)
          if (value.expiresAt !== null && value.expiresAt <= Date.now() / 1000)
            throw new DOMException('Ceremony expired', 'NotAllowedError')
          const cred = await navigator.credentials.create({
            publicKey: codec().parseCreationOptionsFromJSON(value.options['publicKey']),
            signal: t.controller.signal,
          })
          check(t)
          if (!cred) throw new DOMException('Ceremony cancelled', 'NotAllowedError')
          if (typeof (cred as JsonCredential).toJSON !== 'function')
            throw new CapabilityUnavailable('webauthn_browser')
          t.credentialWriteSent = true
          const result = await transport.request({
            method: 'POST',
            path: root + '/register/finish',
            pathParams: params,
            body: { id: value.id, response: (cred as JsonCredential).toJSON() },
            signal: t.controller.signal,
            successStatus: 200,
            decode(v): Credential {
              const r = closed(v, ['id', 'label'])
              return { id: uuid(r['id']), label: text(r['label']) }
            },
          })
          check(t)
          active = null
          grantMayExist = false
          return result
        },
        true,
      ),
    remove: async (id, signal) => {
      if (releaseLock && grantOperation === 'federated') {
        if (signal.aborted) throw new WriteNotDispatched('cancelled')
        await business(async () => {
          await transport.request({
            method: 'POST',
            path: root + '/credentials/{credential}/remove',
            pathParams: { ...params, credential: id },
            signal,
            successStatus: 200,
            decode: (v) => {
              same(closed(v, ['removed'])['removed'], true)
            },
          })
        })
        grantMayExist = false
        await releaseAfterCancellation()
        return
      }
      return ceremony(signal, async (t) => {
        await authenticate({ kind: 'remove', credential: uuid(id) }, t)
        check(t)
        t.credentialWriteSent = true
        await transport.request({
          method: 'POST',
          path: root + '/credentials/{credential}/remove',
          pathParams: { ...params, credential: id },
          signal: t.controller.signal,
          successStatus: 200,
          decode: (v) => {
            same(closed(v, ['removed'])['removed'], true)
          },
        })
        check(t)
        grantMayExist = false
      })
    },
    reauthenticate: async (signal) => {
      if (releaseLock && grantOperation === 'register') await cancel(grantOwner ?? undefined)
      return ceremony(signal, async (t) => {
        const expiresAt = await authenticate({ kind: 'register' }, t)
        holdGrant('register', expiresAt)
      })
    },
    prove: async (operationId, begin, signal) => {
      if (releaseLock && grantOperation === uuid(operationId)) await cancel(grantOwner ?? undefined)
      return ceremony(signal, async (t) => {
        const value = await begin(t.controller.signal)
        active = value.id
        check(t)
        const expiresAt = await prove(value, t)
        holdGrant(uuid(operationId), expiresAt)
        return expiresAt
      })
    },
    cancel,
  }
}
