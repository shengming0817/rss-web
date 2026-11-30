/** MOCK_SOURCE: explicitly selected loopback composition. */
import { createIdentityTransport } from '@rss/api/identity'
import { createFlows } from '@rss/auth-core'
import { createDeviceAccess } from '../src/bootstrap'
import DemoControls from './DemoControls'
import { TENANT } from './constants'
void createDeviceAccess(
  createIdentityTransport(),
  { canonicalOrigin: window.location.origin, oidcEnabled: false },
  TENANT,
  createFlows(window.sessionStorage),
  { controls: DemoControls },
).mount()
