import { useEffect, useRef, useState } from 'react'
import { Alert, Button, Form, Input, Space } from 'antd'
import { QueryRows } from '@rss/core'
import type { DirectoryQuery } from '@rss/api/mdm-query'
import type { Challenge } from '@rss/device-access/client'
import { useDa } from '../context'
import { useDirectory } from '../services/directory'
import { useMutation } from '../services/mutation'
import { errorMessage, label } from '../services/status'
import { DirectoryControls, ReadState } from './common'
export function Catalog({
  columns,
  load,
  onOpen,
  scope = '',
}: {
  columns: readonly string[]
  load: (
    query: DirectoryQuery,
    signal: AbortSignal,
  ) => Promise<{ items: object[]; nextCursor: string | null }>
  onOpen: (row: Record<string, unknown>) => void
  scope?: string
}) {
  const directory = useDirectory(columns, 100, load, scope)
  return (
    <>
      <DirectoryControls directory={directory} />
      <ReadState {...directory} />
      {directory.data && (
        <QueryRows items={directory.data.items} required={['id']} onOpen={onOpen} />
      )}
      <p>当前页 {directory.data?.items.length ?? 0} 条</p>
    </>
  )
}
/** Public diagnostics only; secrets are displayed exclusively by the disclosure component. */
export function Facts({ value }: { value: unknown }) {
  if (value === null || value === undefined) return <span>尚无当前观察</span>
  if (Array.isArray(value))
    return (
      <ul>
        {value.map((item, i) => (
          <li key={i}>
            <Facts value={item} />
          </li>
        ))}
      </ul>
    )
  if (typeof value === 'object')
    return (
      <dl className="device-facts">
        {Object.entries(value).map(([key, item]) => (
          <div key={key}>
            <dt>{key}</dt>
            <dd>
              <Facts value={item} />
            </dd>
          </div>
        ))}
      </dl>
    )
  return <span>{typeof value === 'boolean' ? (value ? '是' : '否') : label(String(value))}</span>
}
export function PurposeProof({
  mutation,
  begin,
}: {
  mutation: ReturnType<typeof useMutation>
  begin: (signal: AbortSignal) => Promise<Challenge>
}) {
  const r = useDa(),
    [message, setMessage] = useState(''),
    [password, setPassword] = useState(''),
    [busy, setBusy] = useState(false),
    controller = useRef<AbortController | null>(null),
    epoch = useRef(0)
  useEffect(() => {
    const clear = () => {
      epoch.current++
      controller.current?.abort()
      setPassword('')
      setBusy(false)
      setMessage('')
    }
    const hide = () => {
      if (document.hidden) clear()
    }
    document.addEventListener('visibilitychange', hide)
    return () => {
      epoch.current++
      controller.current?.abort()
      document.removeEventListener('visibilitychange', hide)
    }
  }, [r])
  async function prove() {
    if (busy || document.hidden) return
    const current = epoch.current,
      c = new AbortController()
    controller.current = c
    setBusy(true)
    try {
      await r.security.prove(await begin(c.signal), c.signal)
      if (current === epoch.current && !c.signal.aborted)
        setMessage('用途认证完成，请明确再次提交原请求。')
    } catch (e) {
      if (current === epoch.current) setMessage(errorMessage(e))
    } finally {
      if (current === epoch.current) setBusy(false)
    }
  }
  async function reauthenticate() {
    if (busy || !password || document.hidden) return
    const secret = password,
      current = epoch.current
    setPassword('')
    setBusy(true)
    try {
      await r.session.reauthenticate(secret)
      if (current === epoch.current) setMessage('近期认证完成，请明确再次提交。')
    } catch (e) {
      if (current === epoch.current) setMessage(errorMessage(e))
    } finally {
      if (current === epoch.current) setBusy(false)
    }
  }
  return (
    <>
      {mutation.state.proof && (
        <Space>
          <Button loading={busy} onClick={() => void prove()}>
            验证此操作用途
          </Button>
          {r.session.getSnapshot().identity?.hasLocalPassword && (
            <Form layout="inline" onFinish={() => void reauthenticate()}>
              <Input.Password
                aria-label="当前密码"
                autoComplete="current-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
              />
              <Button htmlType="submit" disabled={!password || busy}>
                重新认证
              </Button>
            </Form>
          )}
        </Space>
      )}
      {message && <Alert type="info" title={message} />}
    </>
  )
}
