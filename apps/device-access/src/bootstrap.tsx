import { useEffect, useMemo, useSyncExternalStore } from 'react'
import { createRoot } from 'react-dom/client'
import { BrowserRouter } from 'react-router-dom'
import { Presentation } from '@rss/core'
import { createSession, type AuthenticationFlows } from '@rss/auth-core'
import { createAuthPort, bindSession, type HostConfig } from '@rss/auth-http'
import type { HttpTransport } from '@rss/api/identity'
import { createDeviceAccessTransport } from '@rss/api/device-access'
import {
  createManagementClient,
  createSecurityClient,
  type SecurityClient,
  type OperationCookieLease,
} from '@rss/device-access/client'
import { DaContext, identityKey, type DaRuntime, type WriteState } from './context'
import { App } from './App'
import type { ComponentType } from 'react'
import '@rss/core/styles/tokens.css'
import 'virtual:rss-theme.css'
import './ui/styles.css'
export interface DemoComposition {
  controls: ComponentType
}
export function createDeviceAccess(
  identity: HttpTransport,
  config: HostConfig,
  tenant: string,
  flows: AuthenticationFlows,
  demo?: DemoComposition,
) {
  const session = createSession(createAuthPort(identity, { hostContext: !!demo }), {
    oidcEnabled: config.oidcEnabled,
  })
  const writes = new Map<string, WriteState>()
  const base = demo ? '/' : `/tenants/${tenant}`
  let previous: string | null = null
  let resumed: { scope: string; security: SecurityClient } | undefined
  const unsubscribe = session.subscribe(() => {
    const next = identityKey(session)
    if (next !== previous) {
      writes.clear()
      previous = next
    }
  })
  function Composition() {
    const snapshot = useSyncExternalStore(session.subscribe, session.getSnapshot)
    const scope = snapshot.tenant === tenant ? identityKey(session) : null
    const runtime = useMemo<DaRuntime | null>(() => {
      if (!scope) return null
      const base = { session, tenant, writes, flows }
      return {
        ...base,
        client: createManagementClient(
          bindSession(createDeviceAccessTransport(), session, {
            confirmIdentityOnUnauthorized: true,
          }),
          tenant,
        ),
        security:
          resumed?.scope === scope
            ? resumed.security
            : createSecurityClient(
                bindSession(identity, session, { confirmIdentityOnUnauthorized: true }),
                tenant,
              ),
      }
    }, [scope])
    useEffect(
      () => () => {
        void runtime?.security.cancel().catch(() => undefined)
      },
      [runtime],
    )
    return (
      <Presentation>
        <BrowserRouter basename={base}>
          <DaContext.Provider value={runtime}>
            <App
              session={session}
              flows={flows}
              tenant={tenant}
              oidc={config.oidcEnabled}
              demo={demo}
              {...(snapshot.status === 'authenticated' ? {} : { status: snapshot.status })}
            />
          </DaContext.Provider>
        </BrowserRouter>
      </Presentation>
    )
  }
  return {
    session,
    mount: async (
      resume?: 'sso' | 'step-up',
      cookie?: { lease: OperationCookieLease; until: number },
    ) => {
      if (resume) {
        await session.check(tenant).catch(() => undefined)
        const state = session.getSnapshot()
        if (state.status !== 'authenticated' || state.tenant !== tenant) {
          unsubscribe()
          session.dispose()
          throw new Error('Session not confirmed')
        }
        if (cookie) {
          resumed = {
            scope: identityKey(session)!,
            security: createSecurityClient(
              bindSession(identity, session, { confirmIdentityOnUnauthorized: true }),
              tenant,
              { ...cookie, owner: new AbortController().signal },
            ),
          }
        }
        window.history.replaceState(null, '', resume === 'sso' ? base : base + '/security')
      }
      const root = createRoot(document.getElementById('app')!)
      root.render(<Composition />)
      if (!resume) void session.check(tenant).catch(() => undefined)
      return () => {
        root.unmount()
        unsubscribe()
        session.dispose()
      }
    },
  }
}
