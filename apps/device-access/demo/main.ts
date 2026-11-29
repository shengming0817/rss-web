/** MOCK_SOURCE: explicitly selected demo entry; never a production recovery path. */
import { bindSession } from '@rss/auth-http'
import { createIdentityTransport } from '@rss/api/identity'
import { createDeviceAccessDemoTransport } from '@rss/api/device-access-demo'
import { createFlows } from '@rss/auth-core'
import { createDeviceAccess } from '../src/bootstrap'
import { createDemoClients } from './client'
import DemoControls from './DemoControls'
import { ApplicationEditor } from './ApplicationEditor'
import { ComputerList, ComputerDetail } from '../src/features/computers/Computers'
import { Configurations } from '../src/features/login-configurations/Configurations'
import { Audit } from '../src/features/audit/Audit'
import { TENANT } from './constants'
createDeviceAccess(
  createIdentityTransport(),
  { canonicalOrigin: window.location.origin, oidcEnabled: false },
  TENANT,
  createFlows(window.sessionStorage),
  {
    controls: DemoControls,
    pages: [
      { path: '/computers', title: '计算机', component: ComputerList },
      { path: '/computers/:deviceId/:tab?', component: ComputerDetail },
      { path: '/configurations', title: '登录配置', component: Configurations },
      { path: '/audit', title: '审计', component: Audit },
    ],
    applicationEditor: ApplicationEditor,
    clients: (session) =>
      createDemoClients(bindSession(createDeviceAccessDemoTransport(), session)),
  },
).mount()
