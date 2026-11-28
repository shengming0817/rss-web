import { Buffer } from 'node:buffer'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtemp, mkdir, readFile, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { contractSource } from './contract-source.mjs'

const current = JSON.parse(
  await readFile(new URL('../contracts/mdm/source.json', import.meta.url), 'utf8'),
)
const snapshot = await readFile(new URL('../contracts/mdm/http-v1.json', import.meta.url))
async function withSnapshot(bytes, changes, work) {
  const temporary = await mkdtemp(join(tmpdir(), 'rss-contract-source-'))
  try {
    await mkdir(join(temporary, 'contracts/mdm'), { recursive: true })
    const source = {
      ...current,
      sha256: createHash('sha256').update(bytes).digest('hex'),
      ...changes,
    }
    await writeFile(join(temporary, 'contracts/mdm/source.json'), JSON.stringify(source))
    await writeFile(join(temporary, 'contracts/mdm/http-v1.json'), bytes)
    await work(pathToFileURL(temporary + '/'))
  } finally {
    await rm(temporary, { recursive: true, force: true })
  }
}
test('reads the prepared contract without a backend checkout or Git object store', async () => {
  const { document, source } = await contractSource()
  assert.equal(source.revision, current.revision)
  assert.equal(document.formatVersion, 1)
  assert.ok(
    document.endpoints.some(
      (e) => e.operationId === 'browser:POST:/api/v1/tenants/{tenant}/policies/{policy}/previews',
    ),
  )
})

test('uses mounted MDM identity routes and their browser credential requirements', async () => {
  const { document } = await contractSource()
  const identity = '/api/v1/identity/tenants/{tenant}/'
  function endpoint(method, path) {
    const entry = document.endpoints.find(
      (candidate) => candidate.operationId === `browser:${method}:${path}`,
    )
    assert.ok(entry, `${method} ${path}`)
    return entry
  }
  const session = endpoint('GET', identity + 'session')
  assert.deepEqual(
    session.authentication.alternatives.map((entry) => entry.kind),
    ['cookie'],
  )
  assert.deepEqual(session.request.required_headers, ['cookie'])
  for (const suffix of ['session/refresh', 'session/logout']) {
    const write = endpoint('POST', identity + suffix)
    assert.deepEqual(write.request.required_headers, ['cookie', 'origin', 'x-csrf-token'])
  }
  assert.ok(
    endpoint('POST', identity + 'accounts').responses.some((response) => response.status === 201),
  )
  assert.deepEqual(endpoint('GET', identity + 'login-options').conditions, ['identity.oidc'])
  assert.deepEqual(endpoint('POST', identity + 'providers').conditions, ['identity.oidc'])
  const callback = endpoint('GET', '/api/v1/identity/oidc/callback')
  assert.deepEqual(callback.conditions, ['identity.oidc'])
  assert.equal(callback.authentication, null)
  const redirects = callback.responses.filter((response) => response.status === 303)
  assert.equal(redirects.length, 3)
  for (const branch of redirects) {
    for (const name of ['cache-control', 'location', 'referrer-policy'])
      assert.ok(branch.headers[name])
  }
  assert.deepEqual(
    redirects
      .map((branch) =>
        Object.keys(branch.headers).filter((name) => ['connection', 'set-cookie'].includes(name)),
      )
      .sort(),
    [[], ['connection'], ['set-cookie']],
  )
  const retryAfter = callback.responses.find((response) => response.status === 429)?.headers[
    'retry-after'
  ]
  assert.equal(document.schemas[retryAfter?.schemaId]?.const, '1')
})
test('rejects invalid provenance or a snapshot that differs from its pin', async () => {
  for (const replacement of [
    { revision: 'develop' },
    { repository: 'https://untrusted.invalid/mdm' },
    { generator: 'unregistered-generator' },
    { path: 'contracts/http-v1.json' },
    { sha256: '0'.repeat(64) },
    { blob: '0'.repeat(40) },
  ])
    await withSnapshot(snapshot, replacement, (root) => assert.rejects(contractSource(root)))
  await withSnapshot(snapshot, {}, async (root) => {
    await writeFile(
      new URL('contracts/mdm/http-v1.json', root),
      Buffer.concat([snapshot, Buffer.from('\n')]),
    )
    await assert.rejects(contractSource(root), /differs from its pin/)
    await rm(new URL('contracts/mdm/http-v1.json', root))
    await assert.rejects(contractSource(root), { code: 'ENOENT' })
  })
})
test('rejects malformed JSON and unsupported contract formats even with matching pins', async () => {
  await withSnapshot(Buffer.from('{'), {}, (root) =>
    assert.rejects(contractSource(root), SyntaxError),
  )
  for (const replacement of [
    { formatVersion: 2 },
    { schemaDialect: 'https://json-schema.org/draft-07/schema' },
    { endpoints: [] },
    { schemas: {} },
  ]) {
    const document = { ...JSON.parse(snapshot), ...replacement }
    await withSnapshot(Buffer.from(JSON.stringify(document)), {}, (root) =>
      assert.rejects(contractSource(root), /Unsupported MDM HTTP contract format/),
    )
  }
})
