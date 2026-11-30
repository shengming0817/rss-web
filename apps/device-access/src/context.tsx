import { createContext, useContext, useSyncExternalStore } from 'react'
import type { SessionOwner, AuthenticationFlows } from '@rss/auth-core'
import type { DeviceAccessClient, SecurityClient } from '@rss/device-access/client'
export interface WriteState {
  id: string
  state: 'idle' | 'busy' | 'unknown' | 'accepted'
  message: string
  proof: boolean
  review: boolean
}
export interface DaRuntime {
  session: SessionOwner
  flows: AuthenticationFlows
  security: SecurityClient
  tenant: string
  writes: Map<string, WriteState>
  client: DeviceAccessClient
}
export const DaContext = createContext<DaRuntime | null>(null)
export function useDa() {
  const value = useContext(DaContext)
  if (!value) throw new Error('DA composition missing')
  return value
}
export function identityKey(session: SessionOwner) {
  const s = session.getSnapshot()
  return s.status === 'authenticated'
    ? [s.tenant, s.identity?.principalId, s.session?.id].join('/')
    : null
}
export function useIdentity() {
  const r = useDa()
  return useSyncExternalStore(r.session.subscribe, r.session.getSnapshot)
}
