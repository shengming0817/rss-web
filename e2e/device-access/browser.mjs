import { Buffer } from 'node:buffer'
import { createHash, createHmac, X509Certificate } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { request as httpsRequest } from 'node:https'
import { basename, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import process from 'node:process'
import { setTimeout as delay } from 'node:timers/promises'
import { chromium } from 'playwright'

const fixture = JSON.parse(await readFile(process.env.RSS_DA_BROWSER_FIXTURE, 'utf8'))
const { origin, tenant, management, account, reader, idp, rp, rpCallback } = fixture
const ca = await readFile(fixture.ca)
const tenantPath = '/tenants/' + tenant
const identity = '/api/v1/identity' + tenantPath
const directory = '/api/v1' + tenantPath + '/device-access/enterprise/configuration'
const callbackPath = '/api/v1/identity/oidc/callback'
let phase = 'start'
const checks = []

class JourneyError extends Error {}
function require(value, message) {
  if (!value) throw new JourneyError(message)
}

async function spki(path) {
  const certificate = new X509Certificate(await readFile(path))
  return createHash('sha256')
    .update(certificate.publicKey.export({ type: 'spki', format: 'der' }))
    .digest('base64')
}

const browser = await chromium.launch({
  executablePath: fileURLToPath(new URL('../mdm/chromium-fixture-launcher.py', import.meta.url)),
  env: {
    ...process.env,
    RSS_WEB_MDM_CHROMIUM_EXECUTABLE: chromium.executablePath(),
    RSS_WEB_MDM_BROWSER_OWNER: basename(dirname(process.env.RSS_DA_BROWSER_FIXTURE)),
  },
  args: [
    '--no-proxy-server',
    `--ignore-certificate-errors-spki-list=${(await Promise.all([fixture.cert, ...(idp ? [idp.cert] : [])].map(spki))).join(',')}`,
  ],
})
const unexpected = []
async function newPage() {
  const context = await browser.newContext()
  const page = await context.newPage()
  page.setDefaultTimeout(15000)
  page.on('request', (request) => {
    const { pathname } = new URL(request.url())
    if (
      /^\/api\/v1\/(?:mdm-host|identity-host)\//.test(pathname) ||
      pathname.includes('/device-views')
    )
      unexpected.push(pathname)
  })
  return { context, page }
}
const button = (page, name) =>
  page.getByRole('button', { name, exact: true }).filter({ visible: true })
const overview = (page) =>
  page.getByRole('heading', { name: 'Device Access', exact: true }).waitFor()
const loginUrl = origin + tenantPath + '/login'
async function response(page, method, path, action, expected) {
  const [result] = await Promise.all([
    page.waitForResponse(
      (r) => r.request().method() === method && new URL(r.url()).pathname === path,
    ),
    action(),
  ])
  require(result.status() ===
    expected, `${method} ${path.replace(tenant, '{tenant}')} status ${result.status()}`)
  return result
}

async function emptyDirectory(page, name) {
  try {
    await page
      .getByRole('region', { name, exact: true })
      .getByRole('status')
      .filter({ hasText: '当前页 0 条' })
      .waitFor()
  } catch (error) {
    console.error(
      JSON.stringify({
        phase,
        alerts: await page.getByRole('alert').allTextContents(),
        statuses: await page.getByRole('status').allTextContents(),
        regions: await page
          .getByRole('region')
          .evaluateAll((nodes) => nodes.map((node) => node.getAttribute('aria-label'))),
      }),
    )
    throw error
  }
}

async function localLogin(page, credentials = account) {
  await page.goto(loginUrl)
  await page.getByLabel('账号', { exact: true }).fill(credentials.login)
  await page.getByLabel('密码', { exact: true }).fill(credentials.password)
  const signedIn = await response(
    page,
    'POST',
    identity + '/login',
    () => button(page, '登录').click(),
    200,
  )
  await overview(page)
  return signedIn.json()
}

async function virtualAuthenticator(page) {
  const cdp = await page.context().newCDPSession(page)
  await cdp.send('WebAuthn.enable')
  await cdp.send('WebAuthn.addVirtualAuthenticator', {
    options: {
      protocol: 'ctap2',
      transport: 'internal',
      hasResidentKey: true,
      hasUserVerification: true,
      isUserVerified: true,
      automaticPresenceSimulation: true,
    },
  })
}

const credentials = identity + '/webauthn/credentials'
async function openAccountSecurity(page) {
  await response(
    page,
    'GET',
    credentials,
    () => page.getByRole('link', { name: '账户安全', exact: true }).first().click(),
    200,
  )
}

async function accountSecurity(page) {
  phase = 'account-security'
  await openAccountSecurity(page)
  await virtualAuthenticator(page)
  await button(page, '注册 WebAuthn 凭据').click()
  const label = 'DA fixture credential'
  await page.getByLabel('凭据名称', { exact: true }).fill(label)
  const completion = Promise.withResolvers()
  await page.route(
    '**/webauthn/register/finish',
    async (route) => {
      let status
      try {
        const result = await route.fetch({ maxRetries: 0 })
        status = result.status()
        await result.dispose()
      } finally {
        await route.abort('failed').catch(() => undefined)
        completion.resolve(status)
      }
    },
    { times: 1 },
  )
  await button(page, '明确注册').click()
  const record = page
    .locator('.da-surface')
    .getByRole('status')
    .filter({ hasText: '凭据变更结果未知' })
  await record.waitFor()
  require((await completion.promise) === 200, 'unknown registration did not reach the fixed DA')
  require(await button(page, '明确注册').isDisabled(), 'unknown registration was retryable')
  await response(
    page,
    'GET',
    identity + '/session',
    () => page.evaluate(() => document.dispatchEvent(new Event('visibilitychange'))),
    200,
  )
  await record.waitFor()
  await page.evaluate(() =>
    window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true })),
  )
  await page.getByRole('dialog').waitFor({ state: 'hidden' })
  await response(
    page,
    'GET',
    identity + '/session',
    () =>
      page.evaluate(() =>
        window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true })),
      ),
    200,
  )
  await record.waitFor()
  require(await button(
    page,
    '注册 WebAuthn 凭据',
  ).isDisabled(), 'page-cache restore unlocked unknown registration')
  await button(page, '刷新凭据目录').click()
  checks.push('unknown-webauthn-write-survives-session-and-page-cache-revalidation')

  await managementJourney(page)
  await openAccountSecurity(page)
  phase = 'account-security-remove'
  const row = page.getByRole('row').filter({ hasText: label })
  await row.getByRole('button', { name: '移除', exact: true }).click()
  const [removed] = await Promise.all([
    page.waitForResponse(
      (r) => r.request().method() === 'POST' && new URL(r.url()).pathname.endsWith('/remove'),
    ),
    button(page, '确认移除').click(),
  ])
  require(removed.status() === 200, 'WebAuthn removal failed')
  await row.waitFor({ state: 'detached' })
  checks.push('real-webauthn-register-and-purpose-bound-remove')
}

async function fixtureWrite(page, suffix, csrf, expected, body) {
  const cookies = await page.context().cookies(origin)
  const payload = body === undefined ? null : JSON.stringify(body)
  const result = await new Promise((resolve, reject) => {
    const req = httpsRequest(
      {
        hostname: '127.0.0.1',
        port: fixture.upstreamPort,
        servername: 'da.fixture',
        ca,
        method: 'POST',
        path: identity + suffix,
        timeout: 10000,
        headers: {
          Host: new URL(origin).host,
          Origin: origin,
          Cookie: cookies.map(({ name, value }) => name + '=' + value).join('; '),
          'X-Identity-Request': '1',
          'X-CSRF-Token': csrf,
          ...(payload === null
            ? {}
            : {
                'Content-Type': 'application/json',
                'Content-Length': Buffer.byteLength(payload),
              }),
        },
      },
      (res) => {
        if (res.statusCode !== expected) {
          res.resume()
          reject(new JourneyError('fixture setup returned status ' + res.statusCode))
          return
        }
        res.setEncoding('utf8')
        let received = ''
        res.on('data', (chunk) => {
          received += chunk
        })
        res.on('error', reject)
        res.on('end', () => {
          try {
            resolve({
              body: received ? JSON.parse(received) : undefined,
              cookies: res.headers['set-cookie'] ?? [],
            })
          } catch {
            reject(new JourneyError('fixture setup returned invalid JSON'))
          }
        })
      },
    )
    req.on('error', reject)
    req.on('timeout', () => req.destroy(new JourneyError('fixture setup request timed out')))
    req.end(payload ?? undefined)
  })
  const binding =
    /^(__Host-identity-oidc-browser)=([\w-]{43}); Path=\/; Secure; HttpOnly; SameSite=Lax; Max-Age=3600$/
  const issued = result.cookies.map((header) => binding.exec(header)).find(Boolean)
  if (issued) {
    const [, name, value] = issued
    await page.context().addCookies([
      {
        name,
        value,
        url: origin,
        secure: true,
        httpOnly: true,
        sameSite: 'Lax',
      },
    ])
  }
  return result.body
}

async function verifyAuthorization(page, csrf) {
  phase = 'enterprise-denial'
  await fixtureWrite(page, '/accounts', csrf, 201, reader)
  const denied = await newPage()
  const revoke = await newPage()
  try {
    await localLogin(denied.page, reader)
    await response(
      denied.page,
      'GET',
      directory,
      () => denied.page.getByRole('link', { name: '企业应用', exact: true }).first().click(),
      403,
    )
    await denied.page.getByRole('alert').filter({ hasText: '当前账号没有此操作权限' }).waitFor()
    await button(denied.page, '退出').waitFor()
    require((await denied.page.getByRole('row').filter({ hasText: rp }).count()) ===
      0, 'denied reader saw protected directory data')
    checks.push('business-denial-keeps-session')

    phase = 'external-session-revocation'
    const active = await localLogin(revoke.page, reader)
    await fixtureWrite(revoke.page, '/sessions/logout-all', active.csrfToken, 204)
    await response(
      denied.page,
      'GET',
      identity + '/session',
      () => denied.page.evaluate(() => document.dispatchEvent(new Event('visibilitychange'))),
      401,
    )
    await denied.page.getByLabel('账号', { exact: true }).waitFor()
    checks.push('revoked-session-returns-to-login')
  } finally {
    await denied.context.close()
    await revoke.context.close()
  }
}

async function verifyDirectory401() {
  phase = 'directory-401-session-and-notice'
  const { context, page } = await newPage()
  const open = () => page.getByRole('link', { name: '企业应用', exact: true }).first().click()
  async function readWith(code) {
    // Exercise the UI and session owner for both wire shapes against an active fixed host.
    await page.route(
      (url) => url.pathname === directory,
      (route) => route.fulfill({ status: 401, json: { code } }),
      { times: 1 },
    )
    await response(page, 'GET', directory, open, 401)
  }
  try {
    await localLogin(page)
    await readWith('unknown_error')
    await page.getByRole('alert').filter({ hasText: '暂时无法确认结果' }).waitFor()
    await button(page, '退出').waitFor()
    require((await page.getByText('会话已失效，请重新登录。', { exact: true }).count()) ===
      0, 'malformed 401 was displayed as a lost session')
    await page.goBack()
    await overview(page)
    await readWith('invalid_identity')
    await page.getByRole('alert').filter({ hasText: '登录仍有效' }).waitFor()
    await button(page, '退出').waitFor()
    checks.push('directory-401-confirms-live-identity-without-replay')
  } finally {
    await context.close()
  }
}

async function managementJourney(page) {
  const item = fixture.managementCase
  phase = 'da-exact-device-observation'
  const devicePath = '/api/v1' + tenantPath + '/da/admin/devices/' + item.device
  await response(
    page,
    'GET',
    devicePath + '/status',
    () => page.goto(origin + tenantPath + '/computers/' + item.device + '/status'),
    200,
  )
  phase = 'da-device-status-render'
  await page
    .getByRole('region', { name: '组件与健康', exact: true })
    .getByText('尚无当前观察', { exact: true })
    .waitFor()
  const bindings = '/api/v1' + tenantPath + '/devices/' + item.device + '/device-access'
  await response(
    page,
    'GET',
    bindings,
    () => page.getByRole('tab', { name: '账号与绑定', exact: true }).click(),
    200,
  )
  phase = 'da-bindings-render'
  await emptyDirectory(page, '设备绑定目录')
  await response(
    page,
    'GET',
    bindings + '/materials',
    () => page.getByRole('tab', { name: '恢复与轮换', exact: true }).click(),
    200,
  )
  phase = 'da-materials-render'
  await emptyDirectory(page, '恢复材料目录')
  checks.push('exact-da-device-empty-observation-binding-and-materials-real-http')
  phase = 'da-configuration-purpose-and-unknown'
  await page.goto(origin + tenantPath + '/configurations')
  const row = page.getByRole('row').filter({ hasText: item.policy })
  await row.getByRole('button', { name: '读取详情', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: '登录配置', exact: true })
  await dialog.getByLabel('windows', { exact: true }).check()
  const write = '/api/v1' + tenantPath + '/device-access/configurations'
  let configurationWrites = 0
  const countWrite = (request) => {
    if (request.method() === 'POST' && new URL(request.url()).pathname === write)
      configurationWrites++
  }
  page.on('request', countWrite)
  await dialog.getByRole('button', { name: '明确发布', exact: true }).click()
  await dialog.getByRole('button', { name: '验证此操作用途', exact: true }).waitFor()
  require(configurationWrites === 0, 'protected draft was submitted before purpose authentication')
  require(await dialog
    .getByRole('button', { name: '明确发布', exact: true })
    .isDisabled(), 'protected draft was not fenced before proof')
  await dialog.getByRole('button', { name: '验证此操作用途', exact: true }).click()
  await dialog.getByText('用途认证完成，请明确再次提交原请求。', { exact: true }).waitFor()
  let committed, operationId
  await page.route(
    (url) => url.pathname === write,
    async (route) => {
      operationId = JSON.parse(route.request().postData()).operationId
      const result = await route.fetch({ maxRetries: 0 })
      committed = result.status()
      await result.dispose()
      await route.abort('failed')
    },
    { times: 1 },
  )
  await dialog.getByRole('button', { name: '明确发布', exact: true }).click()
  await dialog.getByRole('button', { name: '查询原操作', exact: true }).waitFor()
  require(committed === 200, 'configuration change was not committed before response loss')
  await response(
    page,
    'GET',
    '/api/v1' + tenantPath + '/da/admin/configuration-operations/' + operationId,
    () => dialog.getByRole('button', { name: '查询原操作', exact: true }).click(),
    200,
  )
  await dialog.getByRole('button', { name: '原操作已确认，返回目录', exact: true }).waitFor()
  require(configurationWrites === 1, 'protected configuration was replayed')
  page.off('request', countWrite)
  checks.push('configuration-purpose-cas-and-original-receipt-after-response-loss')
  await dialog.getByRole('button', { name: '原操作已确认，返回目录', exact: true }).click()
  // A second protected success must retire its one-use Cookie before an ordinary write.
  await page
    .getByRole('row')
    .filter({ hasText: item.policy })
    .getByRole('button', { name: '读取详情', exact: true })
    .click()
  const nextDialog = page.getByRole('dialog', { name: '登录配置', exact: true })
  await nextDialog.getByLabel('windows', { exact: true }).uncheck()
  await nextDialog.getByRole('button', { name: '明确发布', exact: true }).click()
  await nextDialog.getByRole('button', { name: '验证此操作用途', exact: true }).click()
  await nextDialog.getByText('用途认证完成，请明确再次提交原请求。', { exact: true }).waitFor()
  const cancellation = Promise.withResolvers(),
    releaseCancel = Promise.withResolvers()
  await page.route(
    '**/webauthn/operation/cancel',
    async (route) => {
      cancellation.resolve()
      await releaseCancel.promise
      await route.continue()
    },
    { times: 1 },
  )
  await response(
    page,
    'POST',
    write,
    () => nextDialog.getByRole('button', { name: '明确发布', exact: true }).click(),
    200,
  )
  await cancellation.promise
  let ordinarySent = false
  const observe = (request) => {
    if (request.method() === 'POST' && new URL(request.url()).pathname === write)
      ordinarySent = true
  }
  page.on('request', observe)
  await nextDialog.getByRole('button', { name: '明确发布', exact: true }).click()
  // The handler's definite pre-dispatch rejection is the observable barrier.
  await nextDialog.getByRole('status').filter({ hasText: '另一个认证任务' }).waitFor()
  require(!ordinarySent, 'ordinary write raced purpose Cookie cancellation')
  const cancelled = page.waitForResponse(
    (r) =>
      r.request().method() === 'POST' &&
      new URL(r.url()).pathname === identity + '/webauthn/operation/cancel',
  )
  releaseCancel.resolve()
  await cancelled
  await page.waitForFunction(
    async () =>
      !(await globalThis.navigator.locks.query()).held.some(
        (lock) => lock.name === 'rss.identity.operation-cookie',
      ),
  )
  await page.route(
    '**/webauthn/operation/cancel',
    (route) => route.fulfill({ status: 503, json: { code: 'unavailable' } }),
    { times: 1 },
  )
  await response(
    page,
    'POST',
    identity + '/webauthn/operation/cancel',
    () => nextDialog.getByRole('button', { name: '明确发布', exact: true }).click(),
    503,
  )
  await nextDialog.getByRole('status').filter({ hasText: 'idle' }).waitFor()
  require(!ordinarySent, 'ordinary publication dispatched after failed cleanup')
  require((await nextDialog.getByRole('button', { name: '查询原操作', exact: true }).count()) ===
    0, 'unsent publication was recorded as unknown')
  await response(
    page,
    'POST',
    write,
    () => nextDialog.getByRole('button', { name: '明确发布', exact: true }).click(),
    200,
  )
  page.off('request', observe)
  await page.keyboard.press('Escape')
  await nextDialog.waitFor({ state: 'hidden' })
  checks.push('confirmed-purpose-cookie-retirement-before-next-ordinary-publication')
  phase = 'shared-purpose-cookie-reload-and-two-tabs'
  await row.getByRole('button', { name: '读取详情', exact: true }).click()
  const orphan = page.getByRole('dialog', { name: '登录配置', exact: true })
  await orphan.getByLabel('windows', { exact: true }).check()
  await orphan.getByRole('button', { name: '明确发布', exact: true }).click()
  await orphan.getByRole('button', { name: '验证此操作用途', exact: true }).click()
  await orphan.getByText('用途认证完成，请明确再次提交原请求。', { exact: true }).waitFor()
  const hasCookie = async () =>
    (await page.context().cookies(origin)).some(
      (cookie) => cookie.name === '__Host-identity-operation',
    )
  require(await hasCookie(), 'real purpose finish did not set operation cookie')
  // Deliberately lose page-exit cleanup; the next client must handle the real orphan cookie.
  await page.route('**/webauthn/operation/cancel', (route) => route.abort('failed'))
  await page.reload()
  await row.getByRole('button', { name: '读取详情', exact: true }).waitFor()
  await page.unroute('**/webauthn/operation/cancel')
  require(await hasCookie(), 'reload fixture did not retain the orphan cookie')
  await row.getByRole('button', { name: '读取详情', exact: true }).click()
  const fresh = page.getByRole('dialog', { name: '登录配置', exact: true })
  const sibling = await page.context().newPage()
  try {
    await sibling.goto(origin + tenantPath + '/configurations')
    await sibling.evaluate(
      () =>
        new Promise((ready) => {
          void globalThis.navigator.locks.request('rss.identity.operation-cookie', async () => {
            await new Promise((release) => {
              globalThis.releaseFixtureCookie = release
              ready()
            })
          })
        }),
    )
    let sent = false
    const observe = (request) => {
      if (request.method() === 'POST' && new URL(request.url()).pathname === write) sent = true
    }
    page.on('request', observe)
    await fresh.getByRole('button', { name: '明确发布', exact: true }).click()
    await fresh.getByRole('status').filter({ hasText: '另一个认证任务' }).waitFor()
    require(!sent &&
      (await hasCookie()), 'another tab lease was bypassed or its cookie was cleared')
    await sibling.evaluate(() => globalThis.releaseFixtureCookie())
    await page.waitForFunction(
      async () =>
        !(await globalThis.navigator.locks.query()).held.some(
          (lock) => lock.name === 'rss.identity.operation-cookie',
        ),
    )
    await response(
      page,
      'POST',
      write,
      () => fresh.getByRole('button', { name: '明确发布', exact: true }).click(),
      200,
    )
    require(!(await hasCookie()), 'fresh client failed to retire orphan cookie before ordinary publish')
    page.off('request', observe)
    checks.push('two-tabs-coordinate-cookie-and-reloaded-client-cleans-real-orphan')
  } finally {
    await sibling.close()
  }
  await page.keyboard.press('Escape')
  await fresh.waitFor({ state: 'hidden' })
}

async function localJourney() {
  const { context, page } = await newPage()
  try {
    phase = 'configuration'
    await page.goto(origin + '/tenants/' + management + '/login')
    await page.getByRole('alert').filter({ hasText: '无法打开 Device Access' }).waitFor()
    require((await page.locator('#da-login').count()) === 0, 'foreign tenant mounted login')
    const config = '/api/v1/da-host/config.json'
    await page.route('**' + config, (route) =>
      route.fulfill({
        json: { canonicalOrigin: 'https://different.example.test', tenant, oidcEnabled: false },
      }),
    )
    await page.goto(loginUrl)
    await page.getByRole('alert').filter({ hasText: '无法打开 Device Access' }).waitFor()
    await page.unroute('**' + config)
    checks.push('invalid-origin-and-management-tenant')

    phase = 'local-login'
    const signin = await localLogin(page)
    require(!idp, 'local journey expects OIDC disabled')
    await response(page, 'GET', identity + '/session', () => page.reload(), 200)
    await overview(page)
    checks.push('cookie-session-after-reload')

    phase = 'refresh'
    const refreshed = await response(
      page,
      'POST',
      identity + '/session/refresh',
      () => button(page, '刷新会话').click(),
      200,
    )
    const current = await refreshed.json()
    require(current.csrfToken && current.csrfToken !== signin.csrfToken, 'CSRF did not rotate')
    require(current.identity.principalId ===
      signin.identity.principalId, 'principal changed on refresh')
    checks.push('csrf-rotation')

    phase = 'enterprise-list'
    const list = await response(
      page,
      'GET',
      directory,
      () => page.getByRole('link', { name: '企业应用', exact: true }).first().click(),
      200,
    )
    const headers = await list.request().allHeaders()
    require(headers.cookie &&
      !headers.authorization &&
      !headers['x-api-key'], 'enterprise request must use Cookie only')
    const row = page.getByRole('row').filter({ hasText: rp })
    await row.waitFor()
    await page.setViewportSize({ width: 390, height: 844 })
    try {
      // Ant Design's responsive menu settles through ResizeObserver after the viewport changes.
      await page.waitForFunction(
        () => document.documentElement.scrollWidth <= window.innerWidth,
        undefined,
        { timeout: 5000 },
      )
    } catch {
      console.error(
        JSON.stringify({
          phase,
          overflow: await page.evaluate(() =>
            Array.from(document.querySelectorAll('body *'))
              .map((e) => ({
                tag: e.tagName,
                classes: typeof e.className === 'string' ? e.className : '',
                x: e.getBoundingClientRect().x,
                width: e.getBoundingClientRect().width,
              }))
              .filter((e) => e.x + e.width > innerWidth + 1)
              .slice(0, 12),
          ),
        }),
      )
      throw new JourneyError('long RP callback overflowed the mobile page')
    }
    phase = 'enterprise-detail'
    await response(
      page,
      'GET',
      directory + '/rp%3A' + rp,
      () => row.getByRole('button', { name: '读取详情', exact: true }).click(),
      200,
    )
    const detail = page.getByRole('dialog', { name: '企业配置' })
    await detail.getByText(rpCallback, { exact: true }).waitFor()
    await detail.getByText('a'.repeat(64), { exact: true }).waitFor()
    await page.keyboard.press('Escape')
    await detail.waitFor({ state: 'hidden' })
    checks.push('cookie-only-rp-list-detail-and-long-callback-at-390px')
    await page.setViewportSize({ width: 1280, height: 720 })

    phase = 'da-configuration-directory'
    await response(
      page,
      'GET',
      '/api/v1' + tenantPath + '/da/admin/configurations',
      () => page.getByRole('link', { name: '登录配置', exact: true }).first().click(),
      200,
    )
    await page.getByRole('heading', { name: '登录配置', exact: true }).waitFor()
    checks.push('standalone-configuration-directory-real-cookie')
    await accountSecurity(page)
    await verifyAuthorization(page, current.csrfToken)
    await verifyDirectory401()

    phase = 'logout'
    const logout = await response(
      page,
      'POST',
      identity + '/session/logout',
      () => button(page, '退出').click(),
      204,
    )
    require((await logout.request().allHeaders())['x-csrf-token'] ===
      current.csrfToken, 'logout did not use rotated CSRF')
    await page.getByLabel('账号', { exact: true }).waitFor()
    const statuses = await page.evaluate(
      async ({ session, callback }) => {
        const get = async (path) => (await globalThis.fetch(path, { cache: 'no-store' })).status
        return [await get(session), await get(callback)]
      },
      { session: identity + '/session', callback: callbackPath },
    )
    require(statuses[0] === 401 &&
      statuses[1] === 404, 'session remained active or disabled OIDC route resolved')
    const denied = await page.evaluate(
      async ({ session, identity }) => {
        const status = async (path, method = 'GET', headers) =>
          (await globalThis.fetch(path, { headers, method, cache: 'no-store' })).status
        return [
          await status(session, 'GET', { Authorization: 'Bearer fixture-invalid' }),
          await status(session, 'GET', { 'X-Api-Key': 'fixture-invalid' }),
          await status(identity + '/bearer/login', 'POST'),
          await status(identity + '/accounts', 'POST'),
          await status(identity + '/providers', 'POST'),
          await status(identity + '/sessions/logout-all', 'POST'),
        ]
      },
      { session: identity + '/session', identity },
    )
    require(denied[0] === 403 &&
      denied[1] === 403 &&
      denied.slice(2).every((status) => status === 404), 'web gateway exposed a non-Web route')
    checks.push('logout-401-and-oidc-disabled')
  } finally {
    await context.close()
  }
}

let lastOtpCounter = -1
async function keycloakOtp() {
  // Same RFC 6238 fixture settings as rss-mdm/hack/test-support/identity_keycloak.py.
  const now = Date.now()
  const counter = Math.floor(now / 30000)
  const remaining = (counter + 1) * 30000 - now
  if (counter === lastOtpCounter || remaining < 1500) await delay(remaining + 200)
  lastOtpCounter = Math.floor(Date.now() / 30000)
  const message = Buffer.alloc(8)
  message.writeBigUInt64BE(BigInt(lastOtpCounter))
  const digest = createHmac('sha1', idp.otp).update(message).digest()
  return String((digest.readUInt32BE(digest.at(-1) & 15) & 0x7fffffff) % 1_000_000).padStart(6, '0')
}

async function keycloakSignIn(page, start, mode = 'sso', interleave = 'hold') {
  const journey = phase
  await start()
  phase = journey + '-keycloak-form'
  const user = page.locator('#username')
  const password = page.locator('#password')
  const otp = page.locator('#otp')
  try {
    await password.or(otp).first().waitFor()
  } catch {
    const at = new URL(page.url())
    const surface =
      at.origin === origin
        ? at.pathname.replace(tenant, '{tenant}')
        : at.origin === new URL(idp.issuer).origin
          ? 'Keycloak'
          : 'unknown origin'
    const keycloakError = (await page.locator('#kc-error-message').count()) !== 0
    throw new JourneyError(
      'no authentication form at ' + surface + (keycloakError ? ' error page' : ''),
    )
  }
  if (await password.isVisible()) {
    if ((await user.isVisible()) && (await user.isEditable())) await user.fill(idp.login)
    await password.fill(idp.password)
    if (mode === 'step-up') await page.locator('#kc-login').click()
  }
  if (mode === 'step-up') {
    phase = journey + '-keycloak-otp'
    await otp.waitFor()
    await otp.fill(await keycloakOtp())
  }
  let holder = null
  if (mode === 'step-up') {
    holder = await page.context().newPage()
    await holder.goto(origin + tenantPath + '/configurations')
    await holder.evaluate(
      () =>
        new Promise((ready) => {
          void globalThis.navigator.locks.request('rss.identity.operation-cookie', async () => {
            await new Promise((release) => {
              globalThis.releaseCallbackFence = release
              ready()
            })
          })
        }),
    )
  }
  try {
    phase = journey + '-callback'
    const result = await response(
      page,
      'GET',
      callbackPath,
      () => page.locator('#kc-login').click(),
      303,
    )
    if (holder) {
      await page.getByRole('status').filter({ hasText: '正在等待其他标签页结束用途操作' }).waitFor()
      require((await page.getByRole('alert').count()) ===
        0, 'temporary callback contention became an error page')
      if (interleave === 'clear-cookie') {
        await holder.evaluate(async (identity) => {
          const session = await globalThis.fetch(identity + '/session').then((r) => r.json())
          const cancelled = await globalThis.fetch(identity + '/webauthn/operation/cancel', {
            method: 'POST',
            headers: { 'X-Identity-Request': '1', 'X-CSRF-Token': session.csrfToken },
          })
          if (cancelled.status !== 200) throw new Error('cookie cleanup fixture failed')
        }, identity)
        require(!(await page.context().cookies(origin)).some(
          (cookie) => cookie.name === '__Host-identity-operation',
        ), 'interleaved cleanup did not remove the callback purpose')
      }
      await holder.evaluate(() => globalThis.releaseCallbackFence())
      await page.getByRole('heading', { name: '账户安全', exact: true }).waitFor()
      checks.push('federated-callback-waits-for-preexisting-tab-lease-and-resumes')
    }
    require(result.headers()['cache-control']?.includes('no-store'), 'missing callback no-store')
    require(result.headers()['referrer-policy'] === 'no-referrer', 'missing callback no-referrer')
    const target = new URL(result.headers().location, origin)
    const expected = origin + '/auth/resume' + (mode === 'link' ? '?identity_result=linked' : '')
    require(target.href === expected, 'callback did not settle as expected at ' + target.pathname)
    if (mode === 'step-up') {
      require((await result.headerValue('set-cookie'))?.includes(
        '__Host-identity-operation=',
      ), 'step-up callback did not issue the HttpOnly purpose cookie')
    }
  } finally {
    if (holder) await holder.close()
  }
}

async function verifyOidcPurposes(page, provider, principal) {
  await openAccountSecurity(page)
  await virtualAuthenticator(page)
  const label = 'DA federated-purpose credential'
  const registration = page.getByRole('dialog', { name: '注册账户 WebAuthn 凭据' })
  const row = page.getByRole('row').filter({ hasText: label })
  const writes = []
  page.on('request', (request) => {
    const path = new URL(request.url()).pathname
    if (
      request.method() === 'POST' &&
      path.startsWith(identity + '/webauthn/') &&
      (path.endsWith('/register/begin') ||
        path.endsWith('/register/finish') ||
        path.endsWith('/remove'))
    )
      writes.push(path)
  })
  async function proof(dialog, action, clearPurpose = false) {
    const purpose = phase
    const before = writes.length
    phase = purpose + '-eligible-provider'
    const security = await response(
      page,
      'GET',
      identity + '/session/security',
      () => button(dialog, '读取可用认证 Provider').click(),
      200,
    )
    const eligible = (await security.json()).eligibleStepUpProviders.find(
      (entry) => entry.providerId === provider.providerId,
    )
    require(eligible, 'linked provider was not eligible for step-up')
    phase = purpose + '-select-provider'
    await dialog.locator('.ant-select').click()
    phase = purpose + '-select-option'
    const option = page
      .locator('.ant-select-dropdown:visible .ant-select-item-option-content')
      .getByText(eligible.label, { exact: true })
    await option.waitFor()
    phase = purpose + '-choose-option'
    await option.click()
    const target = identity + '/oidc/' + provider.providerId + '/step-up'
    phase = purpose + '-begin'
    await keycloakSignIn(
      page,
      async () => {
        const proof = await response(
          page,
          'POST',
          target,
          () => button(dialog, action).click(),
          200,
        )
        const headers = await proof.request().allHeaders()
        require(headers.cookie && headers['x-csrf-token'], 'purpose request omitted Cookie or CSRF')
      },
      'step-up',
      clearPurpose ? 'clear-cookie' : 'hold',
    )
    phase = purpose + '-resume'
    await page.waitForURL(origin + tenantPath + '/security')
    await page.getByRole('heading', { name: '账户安全', exact: true }).waitFor()
    const current = await page.evaluate(async (path) => {
      const session = await globalThis.fetch(path)
      return session.ok ? (await session.json()).identity.principalId : null
    }, identity + '/session')
    require(current === principal &&
      writes.length === before, 'purpose resume misbound session or replayed a write')
  }

  phase = 'oidc-register-purpose'
  await button(page, '注册 WebAuthn 凭据').click()
  await proof(registration, '认证注册用途', true)
  phase = 'oidc-interleaved-cleanup-requires-new-explicit-proof'
  await button(page, '注册 WebAuthn 凭据').click()
  await registration.getByLabel('凭据名称', { exact: true }).fill(label)
  const refused = page.waitForResponse(
    (r) =>
      r.request().method() === 'POST' &&
      new URL(r.url()).pathname === identity + '/webauthn/register/begin',
  )
  await button(registration, '明确注册').click()
  const rejection = await refused
  require(rejection.status() >= 400 &&
    rejection.status() < 500, 'lost callback purpose was accepted')
  await page.getByRole('heading', { name: '账户安全', exact: true }).waitFor()
  require((await page.evaluate(
    async (path) => (await globalThis.fetch(path)).status,
    identity + '/session',
  )) === 200, 'purpose cleanup invalidated a valid login')
  checks.push('interleaved-callback-cookie-cleanup-refuses-write-and-keeps-live-session')
  await proof(registration, '认证注册用途')
  phase = 'oidc-purpose-cookie-two-tabs'
  await page.getByRole('alert').filter({ hasText: '联邦用途验证已返回' }).waitFor()
  const callbackCookie = (await page.context().cookies(origin)).find(
    (cookie) => cookie.name === '__Host-identity-operation',
  )?.value
  require(callbackCookie, 'federated callback cookie was not present')
  const sibling = await page.context().newPage()
  try {
    let posted = false
    sibling.on('request', (request) => {
      if (
        request.method() === 'POST' &&
        [
          '/api/v1' + tenantPath + '/device-access/configurations',
          identity + '/webauthn/operation/cancel',
        ].includes(new URL(request.url()).pathname)
      )
        posted = true
    })
    await sibling.goto(origin + tenantPath + '/configurations')
    await sibling
      .getByRole('row')
      .filter({ hasText: fixture.managementCase.policy })
      .getByRole('button', { name: '读取详情', exact: true })
      .click()
    const editor = sibling.getByRole('dialog', { name: '登录配置', exact: true })
    await editor.getByRole('button', { name: '明确发布', exact: true }).click()
    await editor.getByRole('status').filter({ hasText: '另一个认证任务' }).waitFor()
    require(!posted, 'another tab dispatched cleanup or publication over a federated purpose')
    require((await page.context().cookies(origin)).find(
      (cookie) => cookie.name === '__Host-identity-operation',
    )?.value === callbackCookie, 'another tab cleared the federated callback purpose')
    checks.push('federated-callback-cookie-held-until-explicit-consumption-across-tabs')
  } finally {
    await sibling.close()
  }
  phase = 'oidc-explicit-register'
  await button(page, '注册 WebAuthn 凭据').click()
  await registration.getByLabel('凭据名称', { exact: true }).fill(label)
  await response(
    page,
    'POST',
    identity + '/webauthn/register/finish',
    () => button(registration, '明确注册').click(),
    200,
  )
  await row.waitFor()

  phase = 'oidc-remove-purpose'
  await button(row, '移除').click()
  const removal = page.getByRole('dialog', { name: '移除 ' + label })
  await proof(removal, '认证所选凭据移除用途')
  phase = 'oidc-explicit-remove'
  await button(row, '移除').click()
  await button(removal, '确认移除').click()
  await row.waitFor({ state: 'detached' })
  require(writes.length ===
    4, 'explicit credential actions did not settle once each after the definite refusal')
  checks.push('oidc-register-and-remove-purpose-cookie-resume-and-explicit-writes')
}

async function oidcJourney() {
  const setup = await newPage()
  let principal
  try {
    phase = 'oidc-provider-and-account-link'
    const signin = await localLogin(setup.page)
    principal = signin.identity.principalId
    const provider = await fixtureWrite(setup.page, '/providers', signin.csrfToken, 201, {
      settings: {
        issuer: idp.issuer,
        clientId: idp.clientId,
        redirectUri: idp.callback,
        scopes: ['openid'],
        claims: { subject: { kind: 'oidc' }, profile: { maxAgeSeconds: 14400 } },
        jit: false,
      },
      clientSecret: idp.clientSecret,
      caPem: ca.toString('utf8'),
    })
    await fixtureWrite(
      setup.page,
      '/providers/' + provider.id + '/enabled',
      signin.csrfToken,
      200,
      {
        expectedVersion: provider.version,
        enabled: true,
      },
    )
    const link = await fixtureWrite(
      setup.page,
      '/oidc/' + provider.id + '/link',
      signin.csrfToken,
      200,
      {
        returnTarget: 'resume',
        password: account.password,
      },
    )
    await keycloakSignIn(setup.page, () => setup.page.goto(link.authorizationUrl), 'link')
  } finally {
    await setup.context.close()
  }
  const { context, page } = await newPage()
  try {
    phase = 'oidc-sso'
    const callbacks = []
    page.on('request', (request) => {
      if (new URL(request.url()).pathname === callbackPath) callbacks.push(request.method())
    })
    await page.goto(loginUrl)
    const providers = await page.evaluate(async (base) => {
      const result = await globalThis.fetch(base + '/login-options')
      return result.ok ? (await result.json()).providers : []
    }, identity)
    require(providers.length === 1 &&
      providers[0].label, 'SSO provider did not reach the login page')
    await keycloakSignIn(page, () => button(page, providers[0].label).click())
    await overview(page)
    const resumed = await page.evaluate(async (base) => {
      const result = await globalThis.fetch(base + '/session')
      return result.ok ? (await result.json()).identity.principalId : null
    }, identity)
    require(resumed === principal, 'SSO resumed a different principal')
    require(callbacks.length === 1 &&
      callbacks[0] === 'GET', 'browser did not use one backend callback')
    checks.push('real-keycloak-single-callback-and-cookie-resume')
    await verifyOidcPurposes(page, providers[0], principal)

    phase = 'oidc-invalid-callback'
    const denied = await response(
      page,
      'GET',
      callbackPath,
      () => page.goto(origin + callbackPath + '?state=invalid&code=invalid'),
      303,
    )
    const target = new URL(denied.headers().location, origin)
    require(target.origin === origin &&
      target.pathname === '/auth/error', 'invalid callback escaped the DA error page')
    await page.getByRole('alert').filter({ hasText: '无法打开 Device Access' }).waitFor()
    checks.push('invalid-callback-safe-error')
  } finally {
    await context.close()
  }
}

try {
  if (idp) await oidcJourney()
  else await localJourney()
  require(unexpected.length === 0, 'standalone DA called a retired host route')
  console.log(JSON.stringify({ chromium: browser.version(), checks }))
} catch (error) {
  console.error(
    JSON.stringify({
      phase,
      reason: error instanceof JourneyError ? error.message : error.name,
    }),
  )
  process.exitCode = 1
} finally {
  await browser.close()
}
