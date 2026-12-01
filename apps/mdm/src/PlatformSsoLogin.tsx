import { useEffect, useId, useRef } from 'react'
import { Button, Form, Input } from 'antd'
import { labels } from './AdminUi'
import type { Locale } from './i18n'
import type { Runtime } from './runtime'

export function PlatformSsoLogin({
  runtime,
  locale,
  busy,
  run,
}: {
  runtime: Runtime
  locale: Locale
  busy: boolean
  run: (work: () => Promise<void>) => Promise<unknown>
}) {
  const id = useId(),
    l = labels(locale)
  const active = useRef<AbortController | null>(null)
  useEffect(() => {
    const cancel = () => active.current?.abort()
    const visibility = () => {
      if (document.hidden) cancel()
    }
    window.addEventListener('pagehide', cancel)
    document.addEventListener('visibilitychange', visibility)
    return () => {
      cancel()
      window.removeEventListener('pagehide', cancel)
      document.removeEventListener('visibilitychange', visibility)
    }
  }, [runtime])
  return (
    <details>
      <summary>{l('使用本机 Platform SSO', 'Use native Platform SSO')}</summary>
      <Form<{ bindingId: string }>
        layout="vertical"
        onFinish={({ bindingId }) => {
          if (active.current || busy || document.hidden) return
          const request = new AbortController()
          active.current = request
          void run(() => runtime.platformSsoLogin(bindingId, request.signal)).finally(() => {
            active.current = null
          })
        }}
      >
        <Form.Item
          name="bindingId"
          htmlFor={id}
          label={l('已知用户绑定 UUID', 'Known user binding UUID')}
          rules={[
            {
              required: true,
              pattern: /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/,
              message: l('请输入绑定的 UUID。', 'Enter the binding UUID.'),
            },
          ]}
        >
          <Input id={id} autoComplete="off" disabled={busy} />
        </Form.Item>
        <Button htmlType="submit" disabled={busy}>
          {l('使用本机 SSO 登录', 'Sign in with native SSO')}
        </Button>
      </Form>
      <p>{l('需要已注册的本机扩展。', 'Requires the registered native extension.')}</p>
    </details>
  )
}
