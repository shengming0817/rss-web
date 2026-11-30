import { useEffect, useId, useRef, useState } from 'react'
import { Button, Form, Input } from 'antd'
import type { Runtime } from './runtime'
import type { Locale } from './i18n'
import { labels } from './AdminUi'
/** The registered native extension owns proof creation. Only the existing owner accepts the session. */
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
  const inputId = useId()
  const l = labels(locale),
    [bindingId, setBindingId] = useState(''),
    controller = useRef<AbortController | null>(null)
  useEffect(() => {
    const cancel = () => controller.current?.abort(),
      hidden = () => {
        if (document.hidden) {
          cancel()
          setBindingId('')
        }
      }
    document.addEventListener('visibilitychange', hidden)
    window.addEventListener('pagehide', cancel)
    return () => {
      cancel()
      document.removeEventListener('visibilitychange', hidden)
      window.removeEventListener('pagehide', cancel)
    }
  }, [runtime])
  return (
    <details>
      <summary>{l('使用本机 Platform SSO', 'Use native Platform SSO')}</summary>
      <Form
        layout="vertical"
        onFinish={() => {
          if (busy || document.hidden) return
          const c = new AbortController()
          controller.current?.abort()
          controller.current = c
          void run(() => runtime.platformSsoLogin(bindingId, c.signal))
        }}
      >
        <Form.Item htmlFor={inputId} label={l('已知用户绑定 UUID', 'Known user binding UUID')}>
          <Input
            id={inputId}
            autoComplete="off"
            value={bindingId}
            onChange={(e) => setBindingId(e.target.value)}
            disabled={busy}
          />
        </Form.Item>
        <Button
          htmlType="submit"
          disabled={
            busy ||
            !/^([a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12})$/.test(bindingId)
          }
        >
          {l('使用本机 SSO 登录', 'Sign in with native SSO')}
        </Button>
      </Form>
      <p>
        {l(
          '需要已注册的本机扩展。认证失败后请显式重新发起；不会重放原挑战。',
          'Requires the registered native extension. Explicitly restart after failure; original challenges are never replayed.',
        )}
      </p>
    </details>
  )
}
