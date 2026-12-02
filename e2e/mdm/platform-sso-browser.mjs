import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { chromium } from 'playwright'

const { origin, tenant, bindingId, port } = JSON.parse(readFileSync(0, 'utf8'))
const host = new URL(origin).hostname
const browser = await chromium.launch({
  args: ['--host-resolver-rules=MAP ' + host + ' 127.0.0.1:' + port],
})
try {
  const context = await browser.newContext({
    ignoreHTTPSErrors: true,
    // Route only the installed host directly, even when the OS configures a proxy.
    proxy: { server: 'http://127.0.0.1:9', bypass: host },
  })
  const page = await context.newPage()
  page.setDefaultTimeout(12000)
  const base = origin + '/api/v1/apple/platform-sso/' + tenant + '/browser/'
  const session = origin + '/api/v1/identity/tenants/' + tenant + '/session'
  const login = origin + '/tenants/' + tenant + '/login'
  const requests = []
  page.on('request', (request) => {
    if (request.url().startsWith(base)) requests.push(request.url().slice(base.length))
  })
  await page.goto(login)
  await page.getByText('使用本机 Platform SSO', { exact: true }).click()
  await page.getByLabel('已知用户绑定 UUID').fill(bindingId)
  const [begin, complete] = await Promise.all([
    page.waitForResponse(base + 'begin'),
    page.waitForResponse(base + 'complete'),
    page.getByRole('button', { name: '使用本机 SSO 登录' }).click(),
  ])
  assert.equal(begin.status(), 200)
  const input = begin.request().postDataJSON()
  assert.ok(
    Object.keys(input).length === 1 && input.bindingId === bindingId,
    'unexpected begin body',
  )
  const challenge = await begin.json()
  assert.ok(challenge.id && challenge.nonce && challenge.expiresAt * 1000 > Date.now())
  assert.equal(challenge.audience, origin + '/login')
  const request = complete.request().postDataJSON()
  assert.deepEqual(Object.keys(request).sort(), ['challengeId', 'nonce', 'proof'])
  assert.ok(
    request.challengeId === challenge.id &&
      request.nonce === challenge.nonce &&
      request.proof === '',
    'unexpected completion body',
  )
  assert.equal(complete.status(), 401)
  const failure = await complete.json()
  assert.ok(
    Object.keys(failure).length === 1 && failure.code === 'invalid_identity',
    'unexpected rejection',
  )
  const cookies = await context.cookies(origin)
  const challengeCookie = cookies.find((c) => c.name === '__Host-rss-psso')
  assert.ok(
    challengeCookie?.httpOnly && challengeCookie.secure && challengeCookie.sameSite === 'Strict',
  )
  assert.ok(!cookies.some((c) => c.name === '__Host-identity-session'))
  const cookiesSent = await complete.request().headerValue('cookie')
  assert.ok(
    cookiesSent
      ?.split(';')
      .some((part) => part.trim() === '__Host-rss-psso=' + challengeCookie.value),
    'challenge Cookie missing from completion',
  )
  await page
    .getByRole('alert')
    .getByText(/请检查已注册的扩展和用户绑定/)
    .waitFor()
  assert.equal(
    await page.evaluate(async (url) => (await globalThis.fetch(url)).status, session),
    401,
  )
  assert.equal(page.url(), login)
  assert.deepEqual(requests, ['begin', 'complete'])
  // A transport failure during native proof collection must leave a usable login page.
  await page.route(base + 'complete', (route) => route.abort('failed'))
  await page.getByRole('button', { name: '使用本机 SSO 登录' }).click()
  await page
    .getByRole('alert')
    .getByText(/本机登录未确认。请使用密码/)
    .waitFor()
  assert.equal(page.url(), login)
  console.log(
    'Platform SSO: enrolled binding reached begin (200), empty native proof rejected (401 invalid_identity)',
  )
} finally {
  await browser.close()
}
