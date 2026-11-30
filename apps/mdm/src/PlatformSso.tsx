import { useState } from 'react'
import { Alert, Button, Card, Form, Input } from 'antd'
import type { Runtime } from './runtime'
import type { Locale } from './i18n'
import { labels, ReadState, usePageRead } from './AdminUi'
import { useAdministration } from './useAdministration'
export function PlatformSso({
  runtime,
  locale,
  device,
}: {
  runtime: Runtime
  locale: Locale
  device: string
}) {
  const l = labels(locale),
    { deviceAccess, binding } = useAdministration(runtime),
    read = usePageRead(`${binding}/platform-sso/${device}`, () => deviceAccess.platformSso(device)),
    [draft, setDraft] = useState(''),
    [selected, setSelected] = useState<string>(),
    status = usePageRead(`${binding}/platform-sso-status/${device}/${selected ?? ''}`, () =>
      deviceAccess.platformStatus(device, selected),
    )

  return (
    <Card title={l('Platform SSO 管理配置', 'Platform SSO management configuration')}>
      <Button onClick={read.reload}>
        {l('读取当前 Platform SSO 配置', 'Read current Platform SSO configuration')}
      </Button>
      <ReadState diagnosticContext="da" locale={locale} busy={read.busy} error={read.error} />
      {read.value && (
        <>
          <dl className="device-facts">
            <div>
              <dt>Team / Extension</dt>
              <dd>
                {read.value.teamId} / {read.value.extensionId}
              </dd>
            </div>
            <div>
              <dt>{l('应用 / 版本', 'Application / version')}</dt>
              <dd>
                {read.value.applicationId} / {read.value.applicationVersion}
              </dd>
            </div>
            <div>
              <dt>Client / Issuer</dt>
              <dd>
                {read.value.clientId} / {read.value.issuer}
              </dd>
            </div>
            <div>
              <dt>Profile</dt>
              <dd>
                {read.value.profileId} / {read.value.profileUuid}
              </dd>
            </div>
            <div>
              <dt>{l('注册信任 / 硬件证明要求', 'Registration trust / hardware attestation')}</dt>
              <dd>
                {read.value.registrationTrust} /{' '}
                {read.value.hardwareAttested ? l('是', 'Yes') : l('否', 'No')}
              </dd>
            </div>
          </dl>
          <ol>
            {read.value.deploymentOrder.map((step, index) => (
              <li key={`${index}/${step}`}>{step}</li>
            ))}
          </ol>
        </>
      )}
      <h3>{l('注册与登录状态', 'Registration and login status')}</h3>
      <Form layout="inline" onFinish={() => setSelected(draft.toLowerCase() || undefined)}>
        <Form.Item
          label={l('用户绑定 UUID（留空查看设备）', 'User binding UUID (empty for device)')}
          htmlFor="mdm-platform-binding"
        >
          <Input
            id="mdm-platform-binding"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
          />
        </Form.Item>
        <Button htmlType="submit">{l('读取所选绑定', 'Read selected binding')}</Button>
      </Form>
      <Button onClick={status.reload}>{l('刷新状态', 'Refresh status')}</Button>
      <ReadState diagnosticContext="da" locale={locale} busy={status.busy} error={status.error} />
      {status.value && (
        <dl className="device-facts">
          {Object.entries(status.value).map(([key, value]) => (
            <div key={key}>
              <dt>{key}</dt>
              <dd>
                {typeof value === 'object'
                  ? JSON.stringify(value)
                  : String(value ?? l('未知', 'Unknown'))}
              </dd>
            </div>
          ))}
        </dl>
      )}
      <Alert
        type="info"
        showIcon
        title={l(
          '此入口显示已有正式配置；配置可读不证明设备已注册或登录就绪。',
          'This entry reads the formal configuration. A readable configuration does not prove registration or login readiness.',
        )}
      />
    </Card>
  )
}
