// @vitest-environment node
import { it, expect } from 'vitest'
import { createServer } from 'vite'
import { once } from 'node:events'
import { request } from 'node:http'
import type { AddressInfo } from 'node:net'
import { demoPlugin } from './plugin'
import { TENANT } from './constants'
it('serves the real DA paths through loopback HTTP with Cookie, CSRF and origin checks', async () => {
  const server = await createServer({
    configFile: false,
    appType: 'custom',
    optimizeDeps: { noDiscovery: true },
    plugins: [demoPlugin()],
    server: { hmr: false },
  })
  try {
    const http = server.httpServer!,
      listening = once(http, 'listening')
    http.listen(0, '127.0.0.1')
    await listening
    const port = (http.address() as AddressInfo).port
    const call = (
      path: string,
      method = 'GET',
      body?: unknown,
      headers: Record<string, string> = {},
    ) =>
      new Promise<{ status: number; headers: Record<string, unknown>; body: unknown }>(
        (resolve, reject) => {
          const req = request(
            {
              host: '127.0.0.1',
              port,
              path,
              method,
              headers: { 'Content-Type': 'application/json', ...headers },
            },
            (res) => {
              let text = ''
              res.on('data', (b) => {
                text += String(b)
              })
              res.on('end', () =>
                resolve({
                  status: res.statusCode!,
                  headers: res.headers,
                  body: text ? JSON.parse(text) : null,
                }),
              )
            },
          )
          req.setTimeout(3000, () => req.destroy(new Error('timeout')))
          req.on('error', reject)
          req.end(body === undefined ? undefined : JSON.stringify(body))
        },
      )
    const directory = '/api/v1/tenants/' + TENANT + '/da/admin/configurations'
    expect((await call(directory)).status).toBe(401)
    const login = await call(
      '/api/v1/identity/tenants/' + TENANT + '/login',
      'POST',
      { login: 'demo', password: 'demo' },
      { 'X-Identity-Request': '1' },
    )
    expect(login.status).toBe(200)
    const Cookie = (login.headers['set-cookie'] as string[])[0]!.split(';')[0]!,
      headers = {
        Cookie,
        'X-Identity-Request': '1',
        'X-CSRF-Token': (login.body as { csrfToken: string }).csrfToken,
      }
    expect((await call(directory, 'GET', undefined, { Cookie })).body).toMatchObject({
      items: expect.any(Array),
      nextCursor: null,
    })
    expect(
      (
        await call(
          '/api/v1/tenants/' + TENANT + '/device-access/configurations',
          'POST',
          {},
          { Cookie },
        )
      ).status,
    ).toBe(403)
    expect(
      (
        await call(
          '/api/__demo/scenario',
          'POST',
          { scenario: 'normal' },
          { ...headers, Origin: 'http://evil.test' },
        )
      ).status,
    ).toBe(403)
    expect(
      (await call('/api/__demo/scenario', 'POST', { scenario: 'normal' }, headers)).status,
    ).toBe(200)
  } finally {
    await server.close()
  }
}, 15000)
