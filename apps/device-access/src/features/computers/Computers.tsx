import { useEffect, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { Alert, Button, Form, Input, InputNumber, Popconfirm, Select, Space, Tabs } from 'antd'
import { useDa, type DaRuntime } from '../../context'
import { useRead } from '../../services/read'
import { useMutation } from '../../services/mutation'
import { DetailList, ReadState, WriteStatus } from '../../ui/common'
import { utc } from '../../services/status'
import { BindingPanel } from './Bindings'
import { RecoveryPanel } from './Recovery'
import { LoginConfigurationDetails } from '../login-configurations/Configurations'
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
        {status.data ? (
          <DeviceReport observation={status.data} />
        ) : (
          status.data === null && <p>尚无当前观察</p>
        )}
      </section>
      <h2>资产观测</h2>
      <ReadState {...inventory} />
      {inventory.data && (
        <>
          <p>投影状态：{inventoryStates[inventory.data.projection.state]}</p>
          <ul>
            {inventory.data.assets.map((asset) => (
              <li key={asset.position}>
                {asset.kind === 'status' ? '状态' : '应用'} · 注册代际 {asset.registrationEpoch} ·
                序号 {asset.sequence} · {evidenceNames[asset.evidence]} · {utc(asset.receivedAt)} ·
                {'health' in asset.facts ? (
                  healthStates[asset.facts.health]
                ) : (
                  <>
                    {reportStates[asset.facts.state]}
                    <ReportedSources sources={asset.facts.sources} />
                  </>
                )}
              </li>
            ))}
          </ul>
        </>
      )}
      <h2>配置目标与实际应用</h2>
      <ReadState {...configuration} />
      {configuration.data && (
        <DetailList
          rows={[
            ['目标版本', configuration.data.publication?.version ?? null],
            ['目标修订', configuration.data.publication?.revision ?? null],
            ['投递与应用', applicationStates[configuration.data.application]],
            ['设备自报', configuration.data.reported && reportStates[configuration.data.reported]],
            [
              '托管来源证据',
              configuration.data.evidence && evidenceNames[configuration.data.evidence],
            ],
            ['制品', configuration.data.artifact],
            ['托管配置', managedStates[configuration.data.managedState]],
            [
              '阻断原因',
              configuration.data.resolution.blocked &&
                managedStates[configuration.data.resolution.blocked],
            ],
            [
              '锁定范围',
              configuration.data.lockedFields.map((field) => platformNames[field]).join('、') ||
                '无',
            ],
            [
              '配置来源',
              configuration.data.resolution.fields
                .map(
                  ({ field, source, backendIgnored }) =>
                    `${platformNames[field]}：${sourceNames[source]}${backendIgnored ? '（忽略后端配置）' : ''}`,
                )
                .join('、'),
            ],
          ]}
        />
      )}
      {configuration.data?.resolution.configuration && (
        <details>
          <summary>配置解析结果</summary>
          <LoginConfigurationDetails config={configuration.data.resolution.configuration} />
        </details>
      )}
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
      {platform.data && (
        <>
          <DetailList
            rows={[
              ['部署证据', deploymentStates[platform.data.deployment]],
              ['设备注册', registrationStates[platform.data.deviceRegistration]],
              ['用户注册', registrationStates[platform.data.userRegistration]],
              ['绑定代际', platform.data.bindingGeneration],
              ['登录资格', loginStates[platform.data.login]],
              [
                '密码交换',
                platform.data.passwordExchange && passwordStates[platform.data.passwordExchange],
              ],
            ]}
          />
          <ul>
            {platform.data.evidence.map((evidence) => (
              <li key={evidence.authority}>
                {evidence.applicationId} {evidence.applicationVersion} · 配置{' '}
                {evidence.policyVersion} ·{evidence.profileIdentifier} ({evidence.profileUuid}) ·
                签发方 {evidence.authority} · 签发 {utc(evidence.issuedAt)} · 到期{' '}
                {utc(evidence.expiresAt)}
              </li>
            ))}
          </ul>
        </>
      )}
      <details>
        <summary>Platform SSO 配置</summary>
        <ReadState {...platformConfig} />
        {platformConfig.data && (
          <DetailList
            rows={[
              ['应用', platformConfig.data.configuration.applicationId],
              ['应用版本', platformConfig.data.configuration.applicationVersion],
              ['扩展', platformConfig.data.configuration.extensionId],
              ['配置描述文件', platformConfig.data.profile.identifier],
              ['配置描述文件 UUID', platformConfig.data.profile.uuid],
              [
                '注册信任',
                platformConfig.data.registrationTrust === 'da_device_pop' ? 'DA 设备' : 'MDM 注册',
              ],
              [
                '认证方式',
                platformConfig.data.loginConfiguration.authentication === 'password'
                  ? '密码'
                  : 'Secure Enclave',
              ],
              [
                '密码 Provider',
                platformConfig.data.loginConfiguration.passwordProvider ?? undefined,
              ],
              ['协议版本', platformConfig.data.protocolVersion],
              ['签发方', platformConfig.data.endpoints.issuer],
            ]}
          />
        )}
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
      {reports.data?.items.map((observation) => (
        <details key={observation.receipt.sequence}>
          <summary>
            报告 {observation.receipt.sequence} · {utc(observation.receipt.receivedAt)}
          </summary>
          <DeviceReport observation={observation} />
        </details>
      ))}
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
    [result, setResult] = useState<Awaited<ReturnType<DaRuntime['client']['grant']>>>(),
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
      {result && (
        <DetailList
          rows={[
            ['授权编号', result.grantId],
            ['设备', result.device],
            ['到期时间', utc(result.expiresAt)],
          ]}
        />
      )}
    </section>
  )
}
function RegistrationRevocation({ device }: { device: string }) {
  const r = useDa(),
    [result, setResult] =
      useState<Awaited<ReturnType<DaRuntime['client']['revokeRegistration']>>>(),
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
      {result && (
        <DetailList
          rows={[
            ['已撤销凭据', result.credential],
            ['设备', result.device],
            ['服务实例', result.serviceId],
          ]}
        />
      )}
    </section>
  )
}

const platformNames = { windows: 'Windows', mac: 'macOS' }
const sourceNames = { managed_mandatory: '强制托管', da: 'DA', safe_default: '安全默认值' }
const evidenceNames = { reported: '设备自报', verified: '已核验' }
const inventoryStates = { running: '正常', history_expired: '历史已过期', fenced: '已隔离' }
const managedStates = {
  missing: '缺失',
  present: '存在',
  read_failed: '读取失败',
  invalid: '无效',
  expired: '已过期',
  conflict: '冲突',
  withdrawn: '已撤回',
}
const reportStates = {
  received: '已接收',
  validated: '已校验',
  applied: '自报已应用',
  rejected: '明确拒绝',
  unknown: '未知',
}
const applicationStates = {
  unknown: '未知',
  awaiting_export: '等待签名导出',
  pending: '待应用',
  offline_pending: '离线待应用',
  received: '已接收',
  rejected: '明确拒绝',
  verified_applied: '已验证应用',
}
const deploymentStates = {
  unobserved: '尚无当前观察',
  untrusted: '未受信',
  conflict: '证据冲突',
  expired: '已过期',
  revoked: '已撤销',
  trusted: '已验证部署',
}
const registrationStates = {
  unobserved: '尚无当前观察',
  historical: '历史注册',
  revoked: '已撤销',
  current: '当前注册',
}
const loginStates = { unknown: '未知', incomplete: '尚未就绪', recovering: '恢复中', ready: '可用' }
const passwordStates = {
  verifying: '验证中',
  succeeded: '已验证',
  rejected: '明确拒绝',
  unavailable: '不可用',
  unknown: '未知',
}
const moduleApplicationStates = { ...reportStates, pending: '应用中' }
const healthStates = { unknown: '未知', ready: '正常', degraded: '降级', blocked: '受阻' }

type Observation = NonNullable<Awaited<ReturnType<DaRuntime['client']['status']>>>

function observed(value: boolean | null | undefined, yes: string, no: string) {
  return value == null ? null : value ? yes : no
}

function DeviceReport({ observation }: { observation: Observation }) {
  const { report, receipt, stale } = observation
  return (
    <DetailList
      rows={[
        ['接收时间', utc(receipt.receivedAt)],
        ['证据', evidenceNames[receipt.evidence]],
        ['报告时效', stale ? '已超过时效窗口' : '仍在时效窗口内'],
        ...('health' in report
          ? ([
              ['组件版本', report.clientVersion],
              ['配置摘要', report.configurationDigest],
              ['组件健康', healthStates[report.health]],
              ['绑定健康', healthStates[report.binding]],
              ['因子健康', healthStates[report.factor]],
              ['DA 安装', observed(report.modules.da.installed, '已安装', '未安装')],
              ['DA 启用', observed(report.modules.da.enabled, '已启用', '已停用')],
              ['MDM 安装', observed(report.modules.mdm.installed, '已安装', '未安装')],
              ['MDM 启用', observed(report.modules.mdm.enabled, '已启用', '已停用')],
              ['安装配置自报', moduleApplicationStates[report.modules.application]],
              ['组件报告时间', utc(report.observedAt)],
              ['诊断代码', report.errors.join('、') || undefined],
            ] as const)
          : ([
              ['配置自报', reportStates[report.state]],
              ['原操作', report.operationId],
              ['制品', report.artifact],
              ['配置摘要', report.digest],
              ['设备报告的配置来源', <ReportedSources sources={report.sources} />],
              ['诊断代码', report.error ?? undefined],
            ] as const)),
      ]}
    />
  )
}

type ApplicationReport = Extract<Observation['report'], { state: string }>
const deliveryNames = { da: 'DA 投递', managed_mandatory: '强制托管' }

function ReportedSources({ sources }: { sources: ApplicationReport['sources'] }) {
  if (!sources.length) return <span>尚无来源观察</span>
  return (
    <ul>
      {sources.map((source) => (
        <li key={source.artifact}>
          {deliveryNames[source.delivery]} · {managedStates[source.state]} · 制品 {source.artifact}{' '}
          · 摘要 {source.digest}
        </li>
      ))}
    </ul>
  )
}
