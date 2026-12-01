/** MOCK_SOURCE: query evaluation for loopback fixtures only. */
import { createHash } from 'node:crypto'
import { parseFilter, type Filter } from '@rss/api/mdm-filter'
export function directoryPage(
  items: Record<string, unknown>[],
  query: URLSearchParams,
  identity: string,
) {
  if (
    [...query.keys()].some((key) => !['filter', 'sort', 'fields', 'limit', 'cursor'].includes(key))
  )
    throw new Error('Unsupported query')
  const limit = Number(query.get('limit') ?? 50)
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) throw new Error('Invalid limit')
  const fields = query.get('fields')?.split(',')
  const available = Object.keys(items[0] ?? {})
  if (
    fields &&
    (!fields.length ||
      fields.length > 16 ||
      new Set(fields).size !== fields.length ||
      (items.length && fields.some((f) => !available.includes(f))))
  )
    throw new Error('Invalid fields')
  function value(row: Record<string, unknown>, key: string): unknown {
    return key
      .split('.')
      .reduce<unknown>(
        (v, part) => (v && typeof v === 'object' ? Reflect.get(v, part) : undefined),
        row,
      )
  }
  function matches(row: Record<string, unknown>, node: Filter): boolean {
    if (node.kind === 'and') return node.children.every((n) => matches(row, n))
    if (node.kind === 'or') return node.children.some((n) => matches(row, n))
    if (node.kind !== 'compare') throw new Error('Invalid filter')
    const v = value(row, node.field),
      actual = String(v),
      expected = node.values[0]!
    switch (node.operator) {
      case '==':
        return actual === expected
      case '!=':
        return actual !== expected
      case '=icontains=':
        return actual.toLowerCase().includes(expected.toLowerCase())
      case '=in=':
        return node.values.includes(actual)
      case '=out=':
        return !node.values.includes(actual)
      case '=lt=':
        return typeof v === 'number' ? v < Number(expected) : actual < expected
      case '=le=':
        return typeof v === 'number' ? v <= Number(expected) : actual <= expected
      case '=gt=':
        return typeof v === 'number' ? v > Number(expected) : actual > expected
      case '=ge=':
        return typeof v === 'number' ? v >= Number(expected) : actual >= expected
      default:
        throw new Error('Unsupported fixture operator')
    }
  }
  const filter = query.get('filter')
  const rows = filter ? items.filter((v) => matches(v, parseFilter(filter))) : [...items]
  const identityFields = ['id']
  const sort = query.get('sort')?.split(',') ?? identityFields
  rows.sort((a, b) => {
    for (const term of [...sort, ...identityFields]) {
      const key = term.replace(/^-/, '')
      const x = value(a, key),
        y = value(b, key)
      const c =
        typeof x === 'number' && typeof y === 'number' ? x - y : String(x).localeCompare(String(y))
      if (c) return term.startsWith('-') ? -c : c
    }
    return 0
  })
  const frozen = new URLSearchParams(query)
  frozen.delete('cursor')
  const binding = createHash('sha256')
    .update(identity + frozen.toString() + JSON.stringify(items))
    .digest('hex')
  const token = query.get('cursor')
  let offset = 0
  if (token) {
    const decoded = JSON.parse(Buffer.from(token, 'base64url').toString()) as {
      offset: number
      binding: string
    }
    if (decoded.binding !== binding || !Number.isSafeInteger(decoded.offset) || decoded.offset < 0)
      throw new Error('Invalid cursor')
    offset = decoded.offset
  }
  const page = rows
    .slice(offset, offset + limit)
    .map((row) => (fields ? Object.fromEntries(fields.map((f) => [f, row[f]])) : row))
  return {
    items: page,
    nextCursor:
      offset + limit < rows.length
        ? Buffer.from(JSON.stringify({ offset: offset + limit, binding })).toString('base64url')
        : null,
  }
}
