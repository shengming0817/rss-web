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

// Only operations consumed by the DA management application. Identity owns its protocol.
export function projectDaContract(document) {
  const { formatVersion, schemaDialect } = document
  if (formatVersion !== 1 || schemaDialect !== 'https://json-schema.org/draft/2020-12/schema')
    throw new Error('Unsupported DA HTTP contract format')
  const endpoints = document.endpoints.filter(
    (endpoint) =>
      endpoint.listener === 'browser' &&
      endpoint.path.startsWith('/api/v1/tenants/{tenant}/') &&
      endpoint.authentication?.alternatives?.some(({ kind }) => kind === 'cookie') &&
      (endpoint.path.includes('/device-access/') ||
        endpoint.path.endsWith('/device-access') ||
        endpoint.path.includes('/apple/platform-sso/') ||
        endpoint.path.includes('/da/admin/') ||
        endpoint.path.includes('/da/configuration') ||
        endpoint.path.includes('/da/grants') ||
        endpoint.path.includes('/da/certificates/') ||
        /\/da\/devices\/.*\/registration\//.test(endpoint.path)) &&
      !endpoint.path.includes('/step-up/oidc/'),
  )
  if (!endpoints.length) throw new Error('Missing DA management operations')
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
