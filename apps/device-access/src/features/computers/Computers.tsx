import { useEffect, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { Alert, Button, Form, Input, InputNumber, Select, Space, Tabs } from 'antd'
import { useDa } from '../../context'
import { useRead } from '../../services/read'
import { useMutation } from '../../services/mutation'
import { ReadState, WriteStatus } from '../../ui/common'
import { Facts } from '../../ui/management'
import { BindingPanel } from './Bindings'
import { RecoveryPanel } from './Recovery'
export const validDevice = (id: string) =>
  /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(id) &&
  id !== '00000000-0000-0000-0000-000000000000'
export function Computers() {
  const [device, setDevice] = useState(''),
    navigate = useNavigate()
  return (
    <>
      <h1>设备定位</h1>
      <p>填写正式 DA 注册返回的设备 UUID。</p>
      <Form layout="inline" onFinish={() => navigate(`/computers/${device}/status`)}>
        <Form.Item label="DA 设备 UUID">
          <Input value={device} onChange={(e) => setDevice(e.target.value)} />
        </Form.Item>
        <Button htmlType="submit" disabled={!validDevice(device)}>
          打开设备
        </Button>
      </Form>
    </>
  )
}
export function ComputerDetail() {
  const { deviceId = '', tab = 'status' } = useParams(),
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
      <h2>组件与健康</h2>
      <ReadState {...status} />
      <Facts value={status.data} />
      <h2>资产观测</h2>
      <ReadState {...inventory} />
      <Facts value={inventory.data} />
      <h2>配置目标与实际应用</h2>
      <ReadState {...configuration} />
      <Facts value={configuration.data} />
      <h2>Platform SSO</h2>
      <Form layout="inline" onFinish={() => setSelected(binding || null)}>
        <Form.Item label="用户绑定 UUID（留空查看设备级状态）">
          <Input value={binding} onChange={(e) => setBinding(e.target.value)} />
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
  const r = useDa(),
    [csr, setCsr] = useState(''),
    [secret, setSecret] = useState(''),
    [expires, setExpires] = useState(600),
    [mode, setMode] = useState<'grant' | 'repair'>('repair'),
    [result, setResult] = useState<unknown>(),
    grant = useMutation(`${device}/registration/grant`),
    revoke = useMutation(`${device}/registration/revoke`)
  useEffect(() => {
    const clear = () => {
      if (document.hidden) setSecret('')
    }
    document.addEventListener('visibilitychange', clear)
    return () => document.removeEventListener('visibilitychange', clear)
  }, [])
  async function issue() {
    const input = { csr, secret, expiresInSeconds: expires }
    setSecret('')
    const value = await grant.run((operationId, signal) =>
      mode === 'repair'
        ? r.client.recoverRegistration(device, { operationId, ...input }, signal)
        : r.client.grant({ operationId, ...input }, signal),
    )
    if (value) setResult(value)
  }
  return (
    <>
      <h2>注册与修复授权</h2>
      <Select
        aria-label="注册授权用途"
        value={mode}
        onChange={setMode}
        options={[
          { value: 'grant', label: '注册授权' },
          { value: 'repair', label: '修复授权' },
        ]}
      />
      <Form layout="vertical" onFinish={() => void issue()}>
        <Form.Item label="设备 CSR（Base64 DER）">
          <Input.TextArea value={csr} onChange={(e) => setCsr(e.target.value)} />
        </Form.Item>
        <Form.Item label="设备 bootstrap secret">
          <Input.Password
            value={secret}
            onChange={(e) => setSecret(e.target.value)}
            autoComplete="off"
          />
        </Form.Item>
        <Form.Item label="授权有效秒数">
          <InputNumber
            min={60}
            max={604800}
            value={expires}
            onChange={(v) => setExpires(v ?? 600)}
          />
        </Form.Item>
        <Button htmlType="submit" disabled={grant.locked || !secret || !csr}>
          明确签发授权
        </Button>
      </Form>
      <WriteStatus state={grant.state} />
      <p>
        此入口授权设备提交注册，不代表设备已经完成本机注册。未知结果保留原请求编号，不能恢复秘密。
      </p>
      <h2>撤销当前注册</h2>
      <Button
        danger
        disabled={revoke.locked}
        onClick={() =>
          void revoke
            .run((id, signal) => r.client.revokeRegistration(device, id, signal), true)
            .then((value) => {
              if (value) setResult(value)
            })
        }
      >
        明确撤销此 DA 注册
      </Button>
      <WriteStatus state={revoke.state} />
      <p>撤销回执确认服务端事实，离线设备实际应用需要设备观察。</p>
      <Facts value={result} />
    </>
  )
}
