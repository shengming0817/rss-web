import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { isDeepStrictEqual } from 'node:util'

export const mdmContractCommand = [
  'cargo',
  'run',
  '--quiet',
  '--locked',
  '-p',
  'rss-mdm-app',
  '--bin',
  'rss-mdm',
  '--',
  'http-contract',
]

export async function readContractPin(root = new URL('../', import.meta.url), product = 'mdm') {
  const generator =
    product === 'da'
      ? 'cargo run --quiet --locked -p rss-da-app --bin rss-da -- http-contract'
      : mdmContractCommand.join(' ')
  const source = JSON.parse(
    await readFile(new URL(`contracts/${product}/source.json`, root), 'utf8'),
  )
  if (
    !source ||
    typeof source !== 'object' ||
    Array.isArray(source) ||
    Object.keys(source).sort().join(',') !== 'generator,repository,revision,sha256' ||
    source.repository !== 'https://dev.azure.com/shengming0923/rss/_git/rss-mdm' ||
    !/^[a-f0-9]{40}$/.test(source.revision) ||
    !/^[a-f0-9]{64}$/.test(source.sha256) ||
    source.generator !== generator
  )
    throw new Error(`Invalid fixed ${product.toUpperCase()} source`)
  return source
}

export function contractSha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex')
}

export async function contractSource(root = new URL('../', import.meta.url)) {
  const source = await readContractPin(root)
  const bytes = await readFile(new URL('contracts/mdm/http-v1.json', root))
  if (contractSha256(bytes) !== source.sha256)
    throw new Error('Local MDM contract differs from its pin. Run make prepare-contract first.')
  const document = JSON.parse(bytes.toString())
  if (
    document.formatVersion !== 1 ||
    document.schemaDialect !== 'https://json-schema.org/draft/2020-12/schema' ||
    !Array.isArray(document.endpoints) ||
    !document.endpoints.some((endpoint) => endpoint.listener === 'browser') ||
    !document.schemas ||
    typeof document.schemas !== 'object' ||
    Array.isArray(document.schemas) ||
    Object.keys(document.schemas).length === 0
  )
    throw new Error('Unsupported MDM HTTP contract format')
  return { source, document }
}

const daDirectory = '/api/v1/tenants/{tenant}/device-access/enterprise/configuration'

export function projectDaContract(document) {
  const { formatVersion, schemaDialect } = document
  const endpoints = [daDirectory, daDirectory + '/{id}'].map((path) => {
    const matches = document.endpoints.filter(
      (endpoint) =>
        endpoint.listener === 'browser' && endpoint.method === 'GET' && endpoint.path === path,
    )
    const endpoint = matches[0]
    if (
      matches.length !== 1 ||
      !isDeepStrictEqual(endpoint.conditions, ['device_access']) ||
      !isDeepStrictEqual(
        endpoint.authentication?.alternatives?.map(({ kind }) => kind),
        ['cookie'],
      )
    )
      throw new Error('Missing fixed DA browser directory operation: ' + path)
    return endpoint
  })
  if (formatVersion !== 1 || schemaDialect !== 'https://json-schema.org/draft/2020-12/schema')
    throw new Error('Unsupported DA HTTP contract format')
  const ids = new Set(
    [...JSON.stringify(endpoints).matchAll(/"schemaId":"(sha256-[a-f0-9]{64})"/g)].map(
      (match) => match[1],
    ),
  )
  const schemas = Object.fromEntries(
    [...ids].sort().map((id) => {
      if (!Object.hasOwn(document.schemas, id)) throw new Error('Missing DA schema: ' + id)
      return [id, document.schemas[id]]
    }),
  )
  return { formatVersion, schemaDialect, endpoints, schemas }
}

export async function daContractSource(root = new URL('../', import.meta.url)) {
  const source = await readContractPin(root, 'da')
  const document = JSON.parse(
    await readFile(new URL('contracts/da/http-browser.json', root), 'utf8'),
  )
  if (!isDeepStrictEqual(projectDaContract(document), document))
    throw new Error('Unexpected operation or schema in fixed DA browser projection')
  return { source, document }
}

export async function checkDaCandidate(path, root = new URL('../', import.meta.url)) {
  const { source, document } = await daContractSource(root)
  const bytes = await readFile(path)
  if (
    contractSha256(bytes) !== source.sha256 ||
    !isDeepStrictEqual(projectDaContract(JSON.parse(bytes.toString())), document)
  )
    throw new Error('DA candidate contract differs from the fixed browser projection')
  return source
}
