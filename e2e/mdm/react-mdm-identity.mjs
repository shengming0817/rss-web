import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

export async function createProvider(page, { issuer, caFile, clientSecret }, profileClaim) {
  const dialog = (name) => page.getByRole('dialog', { name, exact: true })
  const button = (p, name) => p.getByRole('button', { name, exact: true })
  await page.getByRole('tab', { name: 'Providers', exact: true }).click()
  await button(page, '创建 Provider').click()
  const editor = dialog('Provider 配置')
  await editor.getByLabel('Issuer', { exact: true }).fill(issuer)
  await editor.getByLabel('Client ID', { exact: true }).fill('identity-test')
  await editor.getByLabel('Client secret', { exact: true }).fill(clientSecret)
  await editor
    .getByLabel('专用 CA PEM（可留空）', { exact: true })
    .fill(readFileSync(caFile, 'utf8'))
  if (profileClaim)
    await editor.getByLabel('资料扩展声明根（可留空）', { exact: true }).fill(profileClaim)
  await editor.getByLabel('即时创建联合主体', { exact: true }).click()
  const [response] = await Promise.all([
    page.waitForResponse(
      (r) => r.request().method() === 'POST' && new URL(r.url()).pathname.endsWith('/providers'),
    ),
    button(editor, '创建 Provider').click(),
  ])
  assert.equal(response.status(), 201)
  const provider = await response.json()
  await editor.waitFor({ state: 'hidden' })
  const edit = () =>
    page
      .locator('.main tbody tr')
      .filter({ hasText: provider.id })
      .getByRole('button')
      .first()
      .click()
  await edit()
  if (profileClaim)
    assert.equal(
      await editor.getByLabel('资料扩展声明根（可留空）', { exact: true }).inputValue(),
      profileClaim,
    )
  assert.equal(await editor.getByLabel('Client secret', { exact: true }).inputValue(), '')
  await button(editor, '启用 Provider').click()
  await button(dialog('变更 Provider 启用状态？'), '确定').click()
  await editor.waitFor({ state: 'hidden' })
  await edit()
  await button(editor, '测试连接').click()
  await editor
    .getByText('连接测试返回成功；仅证明列出的检查，不代表完整登录验收。', { exact: true })
    .waitFor()
  await editor.locator('.ant-modal-close').click()
  await editor.waitFor({ state: 'hidden' })
  return provider
}

export async function signInWithProvider(page, origin, tenant, { issuer, idpPassword }) {
  await page.goto(`${origin}/tenants/${tenant}/login`)
  await Promise.all([
    page.waitForURL((url) => url.origin === new URL(issuer).origin),
    page.getByRole('button', { name: issuer }).click(),
  ])
  await page.locator('#username').fill('alice')
  await page.locator('#password').fill(idpPassword)
  const [redirected] = await Promise.all([
    page.waitForResponse((response) => {
      const url = new URL(response.url())
      return url.origin === origin && url.pathname === '/api/v1/identity/oidc/callback'
    }),
    page.locator('#kc-login').click(),
  ])
  assert.equal(redirected.status(), 303)
  assert.equal(await redirected.headerValue('cache-control'), 'no-store')
  assert.equal(await redirected.headerValue('referrer-policy'), 'no-referrer')
  assert.equal(
    new URL(await redirected.headerValue('location'), origin).href,
    origin + '/auth/resume',
  )
  await page.waitForURL(
    (url) => url.origin === origin && url.pathname.startsWith('/tenants/' + tenant),
  )
  assert.equal(await page.evaluate(() => sessionStorage.getItem('rss.authentication-flow')), null)
}
