import { useEffect, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { Alert, Button, Form, Input, InputNumber, Popconfirm, Select, Space, Tabs } from 'antd'
import { useDa } from '../../context'
import { useRead } from '../../services/read'
import { useMutation } from '../../services/mutation'
import { ReadState, WriteStatus } from '../../ui/common'
import { Facts } from '../../ui/management'
import { BindingPanel } from './Bindings'
import { RecoveryPanel } from './Recovery'
export const validDevice = (id: string) =>
  /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(id) &&
  id !== '00000000-0000-0000-0000-000000000000'
export function Computers() {
  const [device, setDevice] = useState(''),
    navigate = useNavigate()
  return (
    <>
      <h1>设备定位</h1>
      <p>填写正式 DA 注册返回的设备 UUID。</p>
      <Form layout="inline" onFinish={() => navigate(`/computers/${device.toLowerCase()}/status`)}>
        <Form.Item label="DA 设备 UUID" htmlFor="da-device-locator">
          <Input
            id="da-device-locator"
            value={device}
            onChange={(e) => setDevice(e.target.value)}
          />
        </Form.Item>
        <Button htmlType="submit" disabled={!validDevice(device)}>
          打开设备
        </Button>
      </Form>
      <RegistrationGrant />
    </>
  )
}
export function ComputerDetail() {
  const { deviceId: rawDevice = '', tab = 'status' } = useParams(),
    deviceId = rawDevice.toLowerCase(),
    navigate = useNavigate()
  if (!validDevice(deviceId)) return <Alert type="error" title="无效的 DA 设备标识" />
  return (
    <>
      <Link to="/computers">返回设备定位</Link>
      <h1>设备 {deviceId}</h1>
      <Tabs
        activeKey={tab}
        onChange={(key) => navigate(`/computers/${deviceId}/${key}`)}
        destroyOnHidden
        items={[
          {
            key: 'status',
            label: '访问状态',
            children: <DeviceStatus key={deviceId} device={deviceId} />,
          },
          {
            key: 'accounts',
            label: '账号与绑定',
            children: <BindingPanel key={deviceId} device={deviceId} />,
          },
          {
            key: 'recovery',
            label: '恢复与轮换',
            children: <RecoveryPanel key={deviceId} device={deviceId} />,
          },
          {
            key: 'registration',
            label: '注册与修复',
            children: <Registration key={deviceId} device={deviceId} />,
          },
        ]}
      />
    </>
  )
}
function DeviceStatus({ device }: { device: string }) {
  const r = useDa(),
    [binding, setBinding] = useState(''),
    [selected, setSelected] = useState<string | null>(null),
    [kind, setKind] = useState<'status' | 'application'>('status'),
    [cursor, setCursor] = useState<string | null>(null)
  const status = useRead((signal) => r.client.status(device, signal), device),
    inventory = useRead((signal) => r.client.inventory(device, signal), device),
    configuration = useRead((signal) => r.client.configurationDiagnostics(device, signal), device),
    reports = useRead(
      (signal) => r.client.reports(device, kind, cursor, signal),
      `${device}/${kind}/${cursor}`,
    ),
    platform = useRead(
      (signal) => r.client.platformStatus(device, selected, signal),
      `${device}/${selected}`,
    ),
    platformConfig = useRead((signal) => r.client.platformConfiguration(device, signal), device)
  return (
    <>
      <section aria-label="组件与健康">
        <h2>组件与健康</h2>
        <ReadState {...status} />
        <Facts value={status.data} />
      </section>
      <h2>资产观测</h2>
      <ReadState {...inventory} />
      <Facts value={inventory.data} />
      <h2>配置目标与实际应用</h2>
      <ReadState {...configuration} />
      <Facts value={configuration.data} />
      <h2>Platform SSO</h2>
      <Form layout="inline" onFinish={() => setSelected(binding.toLowerCase() || null)}>
        <Form.Item label="用户绑定 UUID（留空查看设备级状态）" htmlFor="da-status-binding">
          <Input
            id="da-status-binding"
            value={binding}
            onChange={(e) => setBinding(e.target.value)}
          />
        </Form.Item>
        <Button htmlType="submit" disabled={!!binding && !validDevice(binding)}>
          读取所选绑定状态
        </Button>
      </Form>
      <ReadState {...platform} />
      <Facts value={platform.data} />
      <details>
        <summary>Platform SSO 配置</summary>
        <ReadState {...platformConfig} />
        <Facts value={platformConfig.data} />
      </details>
      <h2>报告历史</h2>
      <Select
        aria-label="报告类型"
        value={kind}
        options={['status', 'application'].map((value) => ({ value, label: value }))}
        onChange={(v) => {
          setKind(v)
          setCursor(null)
        }}
      />
      <ReadState {...reports} />
      <Facts value={reports.data?.items} />
      <Space>
        <Button onClick={() => setCursor(null)}>首页</Button>
        <Button
          disabled={!reports.data?.nextCursor}
          onClick={() => setCursor(reports.data?.nextCursor ?? null)}
        >
          下一页报告
        </Button>
      </Space>
      <p>设备自报与独立验证分别显示；配置可读不证明注册或登录就绪。</p>
    </>
  )
}
function Registration({ device }: { device: string }) {
  return (
    <>
      <RegistrationGrant device={device} />
      <RegistrationRevocation device={device} />
    </>
  )
}
function RegistrationGrant({ device }: { device?: string }) {
  const r = useDa(),
    [csr, setCsr] = useState(''),
    [secret, setSecret] = useState(''),
    [expires, setExpires] = useState(600),
    [result, setResult] = useState<unknown>(),
    mutation = useMutation(device ? `${device}/registration/repair` : 'registration/new')
  useEffect(() => {
    const hide = () => {
      if (document.hidden) setSecret('')
    }
    document.addEventListener('visibilitychange', hide)
    return () => document.removeEventListener('visibilitychange', hide)
  }, [])
  const originalExpiry =
    mutation.state.receipt?.kind === 'grant' ? mutation.state.receipt.expiresInSeconds : expires
  async function issue(recover = false) {
    const original = mutation.state.receipt
    const input = {
      csr: recover && original?.kind === 'grant' ? original.csr : csr,
      secret,
      expiresInSeconds: recover ? originalExpiry : expires,
    }
    setSecret('')
    const work = (operationId: string, signal: AbortSignal) =>
      device
        ? r.client.recoverRegistration(device, { ...input, operationId }, signal)
        : r.client.grant({ ...input, operationId }, signal)
    const value = recover
      ? await mutation.query(work, () => true)
      : await mutation.run((operationId, signal) => {
          mutation.remember({
            kind: 'grant',
            object: device ?? r.tenant,
            expiresInSeconds: input.expiresInSeconds,
            csr: input.csr,
          })
          return work(operationId, signal)
        })
    if (value) setResult(value)
  }
  return (
    <section aria-label={device ? '设备修复授权' : '首次注册授权'}>
      <h2>{device ? '设备修复授权' : '首次注册授权'}</h2>
      <Form layout="vertical" onFinish={() => void issue()}>
        <Form.Item label="设备 CSR（Base64 DER）" htmlFor="da-registration-csr">
          <Input.TextArea
            id="da-registration-csr"
            disabled={mutation.locked}
            value={
              mutation.locked && mutation.state.receipt?.kind === 'grant'
                ? mutation.state.receipt.csr
                : csr
            }
            onChange={(event) => setCsr(event.target.value)}
          />
        </Form.Item>
        <Form.Item label="设备 bootstrap secret" htmlFor="da-registration-secret">
          <Input.Password
            id="da-registration-secret"
            value={secret}
            onChange={(event) => setSecret(event.target.value)}
            autoComplete="off"
          />
        </Form.Item>
        <Form.Item label="授权有效秒数" htmlFor="da-registration-lifetime">
          <InputNumber
            id="da-registration-lifetime"
            min={60}
            max={604800}
            precision={0}
            disabled={mutation.locked}
            value={expires}
            onChange={(value) => setExpires(value ?? 600)}
          />
        </Form.Item>
        <Button htmlType="submit" disabled={mutation.locked || !csr || !secret}>
          明确签发授权
        </Button>
      </Form>
      <WriteStatus state={mutation.state} />
      {['unknown', 'accepted'].includes(mutation.state.state) && (
        <Button disabled={!secret} onClick={() => void issue(true)}>
          使用原编号和原输入明确重试授权
        </Button>
      )}
      <p>
        授权受理不代表设备完成注册。未知结果只能使用原 CSR、secret
        和操作编号明确重试；若原请求未到达，重试可能签发新授权。不会自动重发。
      </p>
      <Facts value={result} />
    </section>
  )
}
function RegistrationRevocation({ device }: { device: string }) {
  const r = useDa(),
    [result, setResult] = useState<unknown>(),
    mutation = useMutation(`${device}/registration/revoke`)
  return (
    <section>
      <h2>撤销当前注册</h2>
      <Button
        danger
        disabled={mutation.locked}
        onClick={() =>
          void mutation
            .run(
              (operationId, signal) => r.client.revokeRegistration(device, operationId, signal),
              true,
            )
            .then((value) => {
              if (value) setResult(value)
            })
        }
      >
        明确撤销此 DA 注册
      </Button>
      <WriteStatus state={mutation.state} />
      {['unknown', 'accepted'].includes(mutation.state.state) && (
        <Popconfirm
          title="明确重试撤销当前注册？"
          description="若原请求未送达，本次会撤销当前注册，可能包括后来替换的凭据。取消可保留原结果未知。"
          okText="明确重试撤销"
          cancelText="保留未知"
          onConfirm={() =>
            void mutation
              .query(
                (operationId, signal) => r.client.revokeRegistration(device, operationId, signal),
                () => true,
              )
              .then((value) => {
                if (value) setResult(value)
              })
          }
        >
          <Button danger>以原操作编号明确重试撤销当前注册</Button>
        </Popconfirm>
      )}
      <p>撤销回执确认服务端事实；离线设备实际应用需要设备观察。</p>
      <Facts value={result} />
    </section>
  )
}
