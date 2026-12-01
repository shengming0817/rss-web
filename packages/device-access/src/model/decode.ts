export function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid object')
  return value as Record<string, unknown>
}
export function closed(value: unknown, keys: readonly string[], optional: readonly string[] = []) {
  const v = object(value)
  if (
    keys.some((k) => !(k in v)) ||
    Object.keys(v).some((k) => !keys.includes(k) && !optional.includes(k))
  )
    throw new Error('Invalid fields')
  return v
}
export function text(v: unknown, max = 1024): string {
  if (
    typeof v !== 'string' ||
    !v.trim() ||
    v.length > max ||
    [...v].some((c) => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127)
  )
    throw new Error('Invalid text')
  return v
}
export function count(v: unknown): number {
  if (typeof v !== 'number' || !Number.isSafeInteger(v) || v < 0) throw new Error('Invalid count')
  return v
}
export function uuid(v: unknown): string {
  const s = text(v, 36)
  if (
    !/^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i.test(s) ||
    /^0{8}-0{4}-0{4}-0{4}-0{12}$/.test(s)
  )
    throw new Error('Invalid UUID')
  return s.toLowerCase()
}
export function list<V, T>(v: readonly V[], decode: (v: V) => T, max?: number): T[]
export function list<T>(v: unknown, decode: (v: unknown) => T, max?: number): T[]
export function list<T>(v: unknown, decode: (v: never) => T, max = 1000): T[] {
  if (!Array.isArray(v) || v.length > max) throw new Error('Invalid list')
  return v.map((x) => decode(x as never))
}
export function same(actual: unknown, expected: unknown) {
  if (actual !== expected) throw new Error('Mismatched context')
}
