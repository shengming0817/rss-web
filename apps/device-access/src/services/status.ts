import { SessionRequestRejected } from '@rss/auth-core'
import { isRssApiError } from '@rss/api/identity'
import { CapabilityUnavailable, WriteNotDispatched } from '@rss/device-access/model'
export function errorMessage(e: unknown): string {
  if (e instanceof SessionRequestRejected)
    return e.identityConfirmed
      ? '登录仍有效；请求被拒绝，请重新验证操作用途并明确提交。'
      : '未能核对登录状态；原操作已保留，请恢复连接后重新核对。'
  if (e instanceof WriteNotDispatched) {
    if (e.reason === 'expired') return '操作用途已过期，请重新验证原操作。'
    if (e.reason === 'cancelled') return '浏览器认证已取消，尚未提交业务变更，可以重新发起。'
    if (e.reason === 'unsupported')
      return '当前浏览器缺少此操作所需的安全能力，请使用支持 Web Locks 和 WebAuthn JSON 的浏览器。'
    if (e.reason === 'busy') return '另一个认证任务正在结束，请稍后明确重试。'
    return errorMessage(e.original)
  }
  if (e instanceof CapabilityUnavailable) return '当前浏览器不支持所需认证能力。'
  if (isRssApiError(e)) {
    if (e.cause === 'client') return '输入不符合当前接口要求，请核对字段后明确提交。'
    if (e.cause === 'aborted') return '操作已取消；已发出的写入结果仍需核对。'
    if (e.cause === 'wire') {
      if (e.status === 401) return '会话已失效，请重新登录。'
      if (e.code === 'reauthentication_required' || e.code === 'reauthentication_failed')
        return '需要重新认证。完成认证后请明确提交，不会自动重试。'
      if (e.status === 403) return '当前账号没有此操作权限。'
      if (e.status === 409) return '内容已变化，请读取当前值并重新核对。'
      if (e.status === 404) return '没有找到已授权的对象；这不能证明原写入失败。'
      if (e.status === 400) return '输入或当前操作条件不符合要求。'
    }
  }
  if (e instanceof DOMException && ['NotAllowedError', 'AbortError'].includes(e.name))
    return '浏览器认证已取消、拒绝或过期。'
  return '暂时无法确认结果。请重新读取；写操作不会自动重放。'
}
export function uncertain(e: unknown) {
  if (e instanceof SessionRequestRejected || e instanceof WriteNotDispatched) return false
  if (isRssApiError(e) && e.cause === 'client') return false
  return !isRssApiError(e) || e.cause !== 'wire' || !e.status || e.status >= 500
}
export function needsProof(e: unknown): boolean {
  if (e instanceof SessionRequestRejected) return true
  if (e instanceof WriteNotDispatched) return e.reason === 'expired' || needsProof(e.original)
  return (
    isRssApiError(e) && ['reauthentication_required', 'reauthentication_failed'].includes(e.code)
  )
}
export function utc(v: number | null) {
  return v === null
    ? '未观察'
    : (new Date(v * 1000).toJSON()?.replace('T', ' ').replace('.000Z', ' UTC') ?? '时间无效')
}
