import { createIdentityTransport } from '@rss/api/identity'
import { createDeviceAccessTransport, loadDeviceAccessHostConfig } from '@rss/api/device-access'
import { claimOperationCookie, type OperationCookieLease } from '@rss/device-access/client'
import { createFlows } from '@rss/auth-core'
import { createDeviceAccess } from './bootstrap'

const { origin, pathname } = window.location
let login: string | undefined
async function start() {
  const flows = createFlows(window.sessionStorage)
  const pending = pathname === '/auth/resume' ? flows.read() : null
  let lease: OperationCookieLease | undefined
  if (pending?.kind === 'step-up') lease = await claimOperationCookie(new AbortController().signal)
  try {
    const transport = createDeviceAccessTransport()
    const config = await loadDeviceAccessHostConfig(transport, origin)
    const prefix = `/tenants/${config.tenant}`
    if (pathname === '/auth/resume' || pathname === '/auth/error') {
      const flow = flows.take()
      if (!config.oidcEnabled || !flow || flow.tenant !== config.tenant || flow.kind === 'link')
        throw new Error('Invalid flow')
      login = prefix + '/login'
      if (pathname === '/auth/error') throw new Error('Authentication failed')
      await createDeviceAccess(createIdentityTransport(), config, config.tenant, flows).mount(
        flow.kind,
        lease ? { lease, until: flow.created + 300000 } : undefined,
      )
      lease = undefined
      return
    }
    if (pathname !== prefix && !pathname.startsWith(prefix + '/'))
      throw new Error('Invalid tenant locator')
    await createDeviceAccess(createIdentityTransport(), config, config.tenant, flows).mount()
  } finally {
    lease?.release()
  }
}
void start().catch(() => {
  const root = document.getElementById('app')
  if (!root) return
  root.textContent = '无法打开 Device Access。请使用当前业务租户的入口链接。'
  root.setAttribute('role', 'alert')
  if (login) {
    const link = document.createElement('a')
    link.href = login
    link.textContent = '返回登录'
    root.append(' ', link)
  }
})
