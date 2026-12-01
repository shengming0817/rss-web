import type { AuthPort, SessionEnvelope, SessionState, StepUpOperation } from './model'

/** A rejected business request while the server confirms the same login still exists. */
export class SessionRequestRejected extends Error {
  constructor(
    readonly original: unknown,
    readonly identityConfirmed = true,
  ) {
    super('session_request_rejected')
  }
}

/** One authority owner. Controls exclude business requests; neither path replays writes. */
export function createSession(
  port: AuthPort,
  options: { oidcEnabled: boolean; now?: () => number },
) {
  const now = options.now ?? Date.now
  const listeners = new Set<() => void>()
  let state: SessionState = Object.freeze({
    status: 'anonymous',
    revalidating: false,
    tenant: null,
    session: null,
    identity: null,
    host: null,
    security: null,
    navigation: 'idle',
    invalidated: false,
    logoutOutcome: 'idle',
  })
  let csrf: string | undefined
  let generation = 0
  let lifetime = 0
  let page = 0
  let selection = 0
  let disposed = false
  let unconfirmedCookie = false
  let timer: ReturnType<typeof setTimeout> | undefined
  let pending: Promise<void> | undefined
  let rotation: Promise<void> | undefined
  let departure: Promise<void> | undefined
  let validation: { check?: Promise<void> } | undefined
  const leases = new Set<Promise<void>>()
  function publish(patch: Partial<SessionState>) {
    state = Object.freeze({ ...state, ...patch })
    for (const listener of listeners) listener()
  }
  function clear(status: 'anonymous' | 'unavailable' = 'anonymous', invalidated = false) {
    generation++
    lifetime++
    csrf = undefined
    validation = undefined
    clearTimeout(timer)
    publish({
      status,
      revalidating: false,
      session: null,
      identity: null,
      host: null,
      security: null,
      navigation: 'idle',
      invalidated,
    })
  }
  function assertLive(expected: number) {
    if (disposed || expected !== generation) throw new Error('Operation abandoned')
  }
  function scope() {
    return state.status === 'authenticated'
      ? `${state.tenant}/${state.identity?.principalId}/${state.session?.id}`
      : null
  }
  function credentials() {
    if (state.status !== 'authenticated' || !state.tenant || !csrf)
      throw new Error('Session required')
    return { tenant: state.tenant, csrf }
  }
  function serial<T>(work: () => Promise<T>, waitForBusiness = true): Promise<T> {
    const drained = async () => {
      if (waitForBusiness) await Promise.all([...leases])
      return work()
    }
    const result = pending ? pending.then(drained, drained) : drained()
    const settled = result.then(
      () => undefined,
      () => undefined,
    )
    pending = settled
    void settled.then(() => {
      if (pending === settled) pending = undefined
    })
    return result
  }
  function expire() {
    clearTimeout(timer)
    if (!state.session) return
    const remaining =
      Math.min(state.session.idleExpiresAt, state.session.absoluteExpiresAt) * 1000 - now()
    if (remaining <= 0) {
      clear('anonymous', true)
      return
    }
    timer = setTimeout(expire, Math.min(remaining, 2_147_483_647))
  }
  function accept(tenant: string, value: SessionEnvelope, expected: number) {
    assertLive(expected)
    unconfirmedCookie = false
    generation++
    csrf = value.csrfToken
    publish({
      status: 'authenticated',
      tenant,
      session: Object.freeze({ ...value.session }),
      identity: Object.freeze({ ...value.identity }),
      host: null,
      security: null,
      navigation: 'idle',
      invalidated: false,
    })
    expire()
  }
  function failure(error: unknown, expected: number) {
    if (expected !== generation || disposed) return
    const kind = port.classify(error)
    if (kind === 'unauthenticated') clear('anonymous', true)
    else if (kind === 'unavailable' || kind === 'protocol') clear('unavailable')
  }
  async function loadContext() {
    if (!port.context) return
    const { tenant } = credentials()
    const expected = generation
    publish({ host: null, navigation: 'loading' })
    try {
      const value = await port.context(tenant)
      assertLive(expected)
      if (
        value.tenantId !== tenant ||
        value.principalId !== state.identity?.principalId ||
        value.sessionId !== state.session?.id
      ) {
        clear('unavailable')
        throw new Error('Mismatched host context')
      }
      publish({
        host: Object.freeze({ ...value, navigation: Object.freeze({ ...value.navigation }) }),
        navigation: 'ready',
      })
    } catch (error) {
      if (expected === generation) {
        const kind = port.classify(error)
        if (kind === 'unavailable' || kind === 'rate_limited' || kind === 'rejected') {
          publish({ host: null, navigation: 'unavailable' })
          return
        }
        failure(error, expected)
      }
      throw error
    }
  }
  function assertPage(boundPage: number, selected: number) {
    if (disposed || page !== boundPage || selected !== selection)
      throw new Error('Operation abandoned')
  }
  // An uncertain native response may have installed a Cookie. Explicit replacement needs its CSRF.
  async function predecessorCsrf(tenant: string) {
    try {
      return (await port.check(tenant)).csrfToken
    } catch (error) {
      if (port.classify(error) === 'unauthenticated') return undefined
      throw error
    }
  }
  async function restore(tenant: string, selected: number) {
    if (disposed || selected !== selection) throw new Error('Operation abandoned')
    if (unconfirmedCookie) {
      clear()
      publish({ tenant })
      return
    }
    const known = state.status === 'authenticated' && state.tenant === tenant
    clear()
    publish({
      tenant,
      status: 'checking',
      ...(state.tenant === tenant ? {} : { logoutOutcome: 'idle' as const }),
    })
    const expected = generation
    try {
      accept(tenant, await port.check(tenant), expected)
      if (state.status === 'authenticated') await loadContext()
    } catch (error) {
      if (expected === generation) {
        if (port.classify(error) === 'unauthenticated') {
          clear('anonymous', known)
          return
        }
        failure(error, expected)
        if (state.status === 'checking') clear('unavailable')
      }
      throw error
    }
  }
  function pauseRevalidation() {
    page++
    if (!scope()) return
    const attempt: NonNullable<typeof validation> = {}
    validation = attempt
    publish({ revalidating: true })
    return attempt
  }
  function revalidate(tenant: string) {
    const binding = scope()
    if (!binding || state.tenant !== tenant) return Promise.resolve()
    const attempt = validation ?? pauseRevalidation()
    if (!attempt) return Promise.resolve()
    if (attempt.check) return attempt.check
    // Checking the current binding is read-only. Fence old responses before asking the server.
    attempt.check = serial(async () => {
      if (disposed || validation !== attempt || scope() !== binding) return
      const expected = generation
      try {
        const value = await port.check(tenant)
        if (validation !== attempt) return
        assertLive(expected)
        if (
          value.identity.principalId !== state.identity?.principalId ||
          value.session.id !== state.session?.id
        ) {
          clear('anonymous', true)
          return
        }
        csrf = value.csrfToken
        publish({
          session: Object.freeze({ ...value.session }),
          identity: Object.freeze({ ...value.identity }),
        })
        expire()
      } catch (error) {
        if (validation !== attempt) return
        if (expected !== generation) throw error
        if (port.classify(error) === 'unauthenticated') {
          clear('anonymous', true)
          return
        }
        clear('unavailable')
        throw error
      }
    }, false).finally(() => {
      if (validation === attempt) {
        validation = undefined
        publish({ revalidating: false })
      }
    })
    return attempt.check
  }
  async function business<T>(
    work: (credentials: { tenant: string; csrf: string }) => Promise<T>,
    options: { confirmIdentityOnUnauthorized?: boolean } = {},
  ): Promise<T> {
    const bound = scope(),
      boundPage = page,
      owner = lifetime
    if (!bound || state.revalidating) throw new Error('Session required')
    while (pending) await pending
    if (disposed || lifetime !== owner) throw new Error('Operation abandoned')
    const expected = generation
    if (scope() !== bound || page !== boundPage) throw new Error('Operation abandoned')
    let release!: () => void
    const lease = new Promise<void>((resolve) => {
      release = resolve
    })
    leases.add(lease)
    try {
      const result = await work(credentials())
      assertLive(expected)
      if (page !== boundPage) throw new Error('Stale response')
      return result
    } catch (error) {
      if (page !== boundPage) throw new Error('Stale response')
      if (port.classify(error) === 'unauthenticated') {
        if (options.confirmIdentityOnUnauthorized) {
          try {
            const value = await port.check(credentials().tenant)
            assertLive(expected)
            if (page !== boundPage || scope() !== bound) throw new Error('Stale response')
            if (
              value.session.id === state.session?.id &&
              value.identity.principalId === state.identity?.principalId
            ) {
              csrf = value.csrfToken
              publish({
                session: Object.freeze({ ...value.session }),
                identity: Object.freeze({ ...value.identity }),
              })
              expire()
              if (scope() !== bound) throw error
              throw new SessionRequestRejected(error)
            }
            clear('anonymous', true)
          } catch (checkError) {
            if (checkError instanceof SessionRequestRejected) throw checkError
            if (expected === generation && page === boundPage) {
              if (port.classify(checkError) === 'unauthenticated') failure(checkError, expected)
              else if (scope() === bound) throw new SessionRequestRejected(error, false)
            }
            throw checkError
          }
        } else failure(error, expected)
      }
      throw error
    } finally {
      leases.delete(lease)
      release()
    }
  }
  function refresh() {
    if (rotation) return rotation
    if (departure) return departure
    const bound = scope(),
      boundPage = page
    rotation = serial(async () => {
      if (!bound || scope() !== bound || page !== boundPage) throw new Error('Operation abandoned')
      const { tenant, csrf: token } = credentials(),
        expected = generation
      try {
        accept(tenant, await port.refresh(tenant, token), expected)
        if (state.status === 'authenticated') await loadContext()
      } catch (error) {
        if (generation === expected && port.classify(error) !== 'rate_limited') {
          clear('unavailable')
          failure(error, generation)
        }
        throw error
      }
    }).finally(() => {
      rotation = undefined
    })
    return rotation
  }
  function logout(all = false) {
    if (departure) return departure
    const bound = scope()
    if (!bound) return Promise.resolve()
    departure = serial(async () => {
      if (scope() !== bound) throw new Error('Operation abandoned')
      const { tenant, csrf: token } = credentials()
      clear()
      publish({ logoutOutcome: 'pending' })
      const expected = generation
      try {
        await port.logout(tenant, token, all)
        assertLive(expected)
        publish({ logoutOutcome: 'idle' })
      } catch (error) {
        if (generation === expected) publish({ logoutOutcome: 'unconfirmed' })
        throw error
      }
    }).finally(() => {
      departure = undefined
    })
    return departure
  }
  return {
    getSnapshot: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    clear,
    business,
    refresh,
    logout,
    pauseRevalidation,
    revalidate,
    check(tenant: string) {
      const selected = selection
      return serial(() => restore(tenant, selected))
    },
    /** Tenant switches invalidate authority immediately, including queued and late work. */
    switchTenant(tenant: string) {
      const selected = ++selection
      page++
      clear()
      publish({ tenant, logoutOutcome: 'idle' })
      return serial(() => restore(tenant, selected))
    },
    login(tenant: string, login: string, password: string) {
      const boundPage = page,
        selected = selection
      return serial(async () => {
        assertPage(boundPage, selected)
        const previousState = state
        let previous = state.tenant === tenant ? csrf : undefined
        clear()
        publish({ tenant, status: 'checking', logoutOutcome: 'idle' })
        const expected = generation
        try {
          if (unconfirmedCookie) {
            previous = await predecessorCsrf(tenant)
            assertLive(expected)
            assertPage(boundPage, selected)
          }
          accept(tenant, await port.login(tenant, login, password, previous), expected)
          if (state.status === 'authenticated') await loadContext()
        } catch (error) {
          if (generation === expected) {
            if (
              port.classify(error) === 'rate_limited' &&
              previousState.status === 'authenticated' &&
              previousState.tenant === tenant
            ) {
              csrf = previous
              publish(previousState)
              expire()
            } else
              clear(
                ['unavailable', 'protocol'].includes(port.classify(error))
                  ? 'unavailable'
                  : 'anonymous',
              )
          }
          throw error
        }
      })
    },
    loginExternal(
      tenant: string,
      signal: AbortSignal,
      begin: () => Promise<{
        expiresAt: number
        complete(): Promise<{ sessionId: string; principalId: string }>
        confirm(result: { sessionId: string; principalId: string }): Promise<void>
      }>,
    ) {
      const boundPage = page,
        selected = selection
      return serial(async () => {
        assertPage(boundPage, selected)
        signal.throwIfAborted()
        clear()
        publish({ tenant, status: 'checking', logoutOutcome: 'idle' })
        const expected = generation
        const current = () => {
          assertLive(expected)
          assertPage(boundPage, selected)
          signal.throwIfAborted()
        }
        try {
          const challenge = await begin()
          current()
          if (challenge.expiresAt * 1000 <= now())
            throw new Error('Authentication challenge expired')
          const result = await challenge.complete()
          current()
          unconfirmedCookie = true
          await challenge.confirm(result)
          current()
          const envelope = await port.check(tenant, signal)
          current()
          if (
            result.sessionId !== envelope.session.id ||
            result.principalId !== envelope.identity.principalId
          )
            throw new Error('Native authentication Cookie changed')
          accept(tenant, envelope, expected)
          if (state.status === 'authenticated') await loadContext()
        } catch (error) {
          if (expected === generation) clear()
          throw error
        }
      })
    },
    reauthenticate(password: string) {
      const bound = scope(),
        boundPage = page
      return serial(async () => {
        if (!bound || scope() !== bound || boundPage !== page)
          throw new Error('Operation abandoned')
        const { tenant, csrf: token } = credentials(),
          expected = generation
        try {
          accept(tenant, await port.reauthenticate(tenant, token, password), expected)
          if (state.status === 'authenticated') await loadContext()
        } catch (error) {
          failure(error, expected)
          throw error
        }
      })
    },
    loadContext: () => serial(loadContext),
    async loadSecurity() {
      if (!options.oidcEnabled) return
      const value = await business(({ tenant }) => port.security(tenant))
      if (value.sessionId !== state.session?.id) throw new Error('Mismatched security snapshot')
      publish({ security: Object.freeze(value) })
    },
    providers(tenant: string) {
      if (!options.oidcEnabled) return Promise.resolve([])
      return port.providers(tenant)
    },
    beginSso(tenant: string, provider: string) {
      if (!options.oidcEnabled) return Promise.reject(new Error('OIDC disabled'))
      const selected = selection,
        boundPage = page
      return serial(async () => {
        assertPage(boundPage, selected)
        const expected = generation
        let previous = state.tenant === tenant ? csrf : undefined
        if (unconfirmedCookie) {
          previous = await predecessorCsrf(tenant)
          assertLive(expected)
          assertPage(boundPage, selected)
        }
        const value = await port.beginSso(tenant, provider, previous)
        assertLive(expected)
        assertPage(boundPage, selected)
        return value
      })
    },
    sessions(cursor?: string, limit = 100) {
      return business(({ tenant }) => port.sessions(tenant, cursor, limit))
    },
    link(provider: string, password: string | null) {
      if (!options.oidcEnabled) return Promise.reject(new Error('OIDC disabled'))
      return business(({ tenant, csrf: token }) => port.link(tenant, token, provider, password))
    },
    stepUp(provider: string, operation: StepUpOperation) {
      if (!options.oidcEnabled) return Promise.reject(new Error('OIDC disabled'))
      return business(({ tenant, csrf: token }) => port.stepUp(tenant, token, provider, operation))
    },
    activity() {
      return !state.revalidating &&
        state.session &&
        state.session.idleExpiresAt * 1000 - now() < 120_000
        ? refresh()
        : Promise.resolve()
    },
    leavePage() {
      page++
      publish({ security: null })
    },
    /** A self-management mutation may invalidate the server session even if its response is lost. */
    invalidate() {
      page++
      clear('anonymous', true)
    },
    suspend() {
      page++
      clear()
      publish({
        status: 'checking',
        logoutOutcome: state.logoutOutcome === 'pending' ? 'unconfirmed' : state.logoutOutcome,
      })
    },
    dispose() {
      disposed = true
      page++
      clear()
      listeners.clear()
    },
  }
}
export type SessionOwner = ReturnType<typeof createSession>
