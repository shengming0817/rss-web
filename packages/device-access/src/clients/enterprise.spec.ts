import { expect, it } from 'vitest'
import type { NoContentRequest, RequestOptions } from '@rss/api/identity'
import { createApplicationDirectoryClient } from './enterprise'

const tenant = '11111111-1111-4111-8111-111111111111'
const path = '/api/v1/tenants/{tenant}/device-access/enterprise/configuration'
const signal = new AbortController().signal
const rp = {
  id: 'fixture',
  revision: 1,
  enabled: true,
  callback: 'https://app.example.test/callback',
  targetFingerprint: 'a'.repeat(64),
  capabilities: ['native_key'],
}
const row = { id: 'rp:fixture', kind: 'relying_party', value: rp }

function fixture(...replies: unknown[]) {
  const requests: RequestOptions<unknown>[] = []
  function request(options: NoContentRequest): Promise<void>
  function request<T>(options: RequestOptions<T>): Promise<T>
  async function request<T>(options: NoContentRequest | RequestOptions<T>) {
    if (!options.decode) throw new Error('Expected a DA response decoder')
    requests.push(options)
    return options.decode(replies.shift())
  }
  const client = createApplicationDirectoryClient({ request }, tenant)
  return { client, requests }
}

it('binds RP filtering and field projection to the fixed DA browser operation', async () => {
  const full = { items: [row], nextCursor: null }
  const projection = { items: [{ id: row.id }], nextCursor: null }
  const { client, requests } = fixture(full, projection)
  const { targetFingerprint, ...summary } = rp
  expect(targetFingerprint).toHaveLength(64)
  await expect(client.applications({}, signal)).resolves.toEqual({
    ...full,
    summaries: [summary],
  })
  await expect(client.applications({ fields: ['id'], limit: 1 }, signal)).resolves.toEqual({
    ...projection,
    summaries: null,
  })
  const sent = requests[1]!
  expect([sent.method, sent.path, sent.pathParams]).toEqual(['GET', path, { tenant }])
  expect(sent.query).toEqual({ limit: 1, fields: 'id', filter: "(kind=='relying_party')" })
})

it('keeps the authorized target fingerprint in an exact RP detail', async () => {
  const { client, requests } = fixture(row, row)
  await expect(client.readApplication(row.id, signal)).resolves.toEqual(rp)
  expect(requests[0]).toMatchObject({
    method: 'GET',
    path: path + '/{id}',
    pathParams: { tenant, id: row.id },
  })
  await expect(client.readApplication('rp:other', signal)).rejects.toThrow()
})

it('rejects a directory row whose outer locator disagrees with the RP identity', async () => {
  const { client } = fixture({ items: [{ ...row, id: 'rp:other' }], nextCursor: null })
  await expect(client.applications({}, signal)).rejects.toThrow()
})

it('accepts a canonical long callback in both directory and detail', async () => {
  const value = { ...rp, callback: 'https://app.example.test/' + 'a'.repeat(2048) }
  const long = { ...row, value }
  const { client } = fixture({ items: [long], nextCursor: null }, long)
  await expect(client.applications({}, signal)).resolves.toMatchObject({
    summaries: [{ callback: value.callback }],
  })
  await expect(client.readApplication(row.id, signal)).resolves.toEqual(value)
})
