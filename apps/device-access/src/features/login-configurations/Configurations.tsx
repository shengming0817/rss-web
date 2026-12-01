import { canonicalConfiguration } from '@rss/device-access/model'
import { useState } from 'react'
import { Button, Checkbox, Form, Input, InputNumber, Modal, Select, Space, Switch } from 'antd'
import type { ConfigurationChange, Publication } from '@rss/device-access/model'
import { useDa, type DaRuntime } from '../../context'
import { useRead } from '../../services/read'
import { useMutation } from '../../services/mutation'
import { Catalog, PurposeProof, UnresolvedOperations } from '../../ui/management'
import { DetailList, ReadState, WriteStatus } from '../../ui/common'
const columns = ['id', 'revision', 'version', 'target', 'enabled', 'managedFields', 'configuration']
export function Configurations() {
  const r = useDa(),
    [id, setId] = useState<string | null>(null),
    [creating, setCreating] = useState(false),
    [refresh, setRefresh] = useState(0)
  const detail = useRead((signal) => r.client.configuration(id!, signal), id ?? '', !!id)
  return (
    <>
      <h1>登录配置</h1>
      <UnresolvedOperations prefix="configuration/" />
      <Button
        onClick={() => {
          setId(null)
          setCreating(true)
        }}
      >
        新建登录配置
      </Button>
      <Catalog
        key={refresh}
        columns={columns}
        load={r.client.configurations}
        onOpen={(row) => {
          if (typeof row['id'] === 'string') {
            setCreating(false)
            setId(row['id'])
          }
        }}
      />
      <ReadState {...detail} />
      {(creating || detail.data) && (
        <ConfigurationEditor
          key={creating ? 'new' : id}
          initial={creating ? null : detail.data!}
          close={() => {
            setCreating(false)
            setId(null)
          }}
          saved={() => setRefresh((x) => x + 1)}
        />
      )}
    </>
  )
}
interface Values {
  id: string
  target: 'tenant_default' | 'device'
  device: string
  enabled: boolean
  loginEnabled: boolean
  selfEnrollment: boolean
  role: 'preserve' | 'standard' | 'administrator'
  windows: 'disabled' | 'rss_factor' | 'whfb'
  accounts: ('local' | 'active_directory' | 'entra')[]
  managedFields: ('windows' | 'mac')[]
  mac: boolean
  authentication: 'secure_enclave' | 'password'
  passwordProvider: string
  login: 'local' | 'attempt' | 'require'
  unlock: 'local' | 'attempt' | 'require'
  filevault: 'local' | 'attempt' | 'require'
  offlineGraceSeconds: number | null
  registrationGraceSeconds: number | null
  maintenanceAccounts: string[]
}
function ConfigurationEditor({
  initial,
  close,
  saved,
}: {
  initial: Publication | null
  close: () => void
  saved: () => void
}) {
  const r = useDa(),
    [known, setKnown] = useState(initial),
    [observed, setObserved] = useState<Publication>(),
    [recovered, setRecovered] = useState<Publication>(),
    [pending, setPending] = useState<ConfigurationChange | null>(null),
    [form] = Form.useForm<Values>(),
    [draftId] = useState(() => crypto.randomUUID()),
    op = useMutation(`configuration/${initial?.id ?? `new/${draftId}`}`, { cas: true })
  const target = Form.useWatch('target', form),
    windows = Form.useWatch('windows', form),
    mac = Form.useWatch('mac', form),
    authentication = Form.useWatch('authentication', form)
  const history = useRead(
    (signal) => r.client.configurationVersions(initial!.id, null, signal),
    initial?.id ?? '',
    !!initial,
  )
  const [historyCursor, setHistoryCursor] = useState<string | null>(null),
    more = useRead(
      (signal) => r.client.configurationVersions(initial!.id, historyCursor, signal),
      `${initial?.id}/${historyCursor}`,
      !!initial && !!historyCursor,
    )
  const reviewId = known?.id ?? pending?.publication.id ?? '',
    latest = useRead((signal) => r.client.configuration(reviewId, signal), reviewId, false)
  function draft(v: Values, operationId: string) {
    const body = canonicalConfiguration(
      pending
        ? { ...pending, operationId }
        : {
            operationId,
            expectedRevision: known?.revision ?? 0,
            publication: {
              id: v.id,
              revision: (known?.revision ?? 0) + 1,
              version: crypto.randomUUID(),
              enabled: v.enabled,
              target:
                v.target === 'device'
                  ? { kind: 'device' as const, device: v.device }
                  : { kind: 'tenant_default' as const },
              managedFields: (['mac', 'windows'] as const).filter((field) =>
                v.managedFields.includes(field),
              ),
              configuration: {
                enabled: v.loginEnabled,
                selfEnrollment: v.selfEnrollment,
                role: v.role === 'preserve' ? null : v.role,
                windows:
                  v.windows === 'rss_factor'
                    ? { kind: 'rss_factor' as const, accounts: v.accounts }
                    : { kind: v.windows },
                mac: v.mac
                  ? {
                      authentication: v.authentication,
                      passwordProvider: v.authentication === 'password' ? v.passwordProvider : null,
                      login: v.login,
                      unlock: v.unlock,
                      filevault: v.filevault,
                      offlineGraceSeconds: v.offlineGraceSeconds ?? null,
                      registrationGraceSeconds: v.registrationGraceSeconds ?? null,
                      maintenanceAccounts: v.maintenanceAccounts,
                    }
                  : null,
              },
            },
          },
    )
    op.remember(
      {
        kind: 'publication',
        object: body.publication.id,
        version: body.publication.version,
        revision: body.expectedRevision + 1,
      },
      `configuration/${body.publication.id}`,
    )
    setPending(body)
    return body
  }
  async function save(v: Values) {
    const fields = (['mac', 'windows'] as const).filter((field) => v.managedFields.includes(field))
    const managed = !!fields.length || !!known?.managedFields.length
    const needsPurpose =
      managed &&
      (JSON.stringify(known?.managedFields) !== JSON.stringify(fields) ||
        known?.enabled !== v.enabled)
    if (!pending && needsPurpose) {
      op.prepare((id) => {
        draft(v, id)
      })
      return
    }
    const value = await op.run(async (id, signal) => {
      const body = draft(v, id)
      const publish = () => r.client.publish(body, signal)
      return op.state.prepared
        ? r.security.authorized(id, signal, publish)
        : r.security.ordinary(signal, publish)
    })
    if (value) {
      setKnown(value)
      setPending(null)
      saved()
      await r.security.cancel().catch(() => undefined)
    }
  }
  async function query() {
    const expected = op.state.receipt
    if (expected?.kind !== 'publication') return
    const value = await op.query(
      (id, signal) => r.client.configurationOperation(id, expected, signal),
      () => true,
    )
    if (value) {
      setKnown(value)
      setPending(null)
      setRecovered(value)
      saved()
    }
  }
  const config = initial?.configuration,
    m = config?.mac
  return (
    <Modal open title="登录配置" footer={null} onCancel={close} destroyOnHidden width={800}>
      <Form
        form={form}
        layout="vertical"
        onFinish={(v) => void save(v)}
        initialValues={{
          id: initial?.id ?? crypto.randomUUID(),
          target: initial?.target.kind ?? 'tenant_default',
          device: initial?.target.kind === 'device' ? initial.target.device : '',
          enabled: initial?.enabled ?? false,
          loginEnabled: config?.enabled ?? false,
          selfEnrollment: config?.selfEnrollment ?? false,
          role: config?.role ?? 'preserve',
          windows: config?.windows.kind ?? 'disabled',
          accounts: config?.windows.kind === 'rss_factor' ? config.windows.accounts : [],
          managedFields: initial?.managedFields ?? [],
          mac: !!m,
          authentication: m?.authentication ?? 'secure_enclave',
          passwordProvider: m?.passwordProvider ?? '',
          login: m?.login ?? 'local',
          unlock: m?.unlock ?? 'local',
          filevault: m?.filevault ?? 'local',
          offlineGraceSeconds: m?.offlineGraceSeconds ?? null,
          registrationGraceSeconds: m?.registrationGraceSeconds ?? null,
          maintenanceAccounts: m?.maintenanceAccounts ?? [],
        }}
        disabled={op.locked || !!pending || !!recovered}
      >
        <Form.Item name="id" label="配置 ID" rules={[{ required: true }]}>
          <Input disabled={!!known || !!pending || op.locked} />
        </Form.Item>
        <Form.Item name="target" label="分配目标">
          <Select
            disabled={!!known || !!pending || op.locked || !!recovered}
            options={[
              { value: 'tenant_default', label: '租户默认' },
              { value: 'device', label: '指定 DA 设备' },
            ]}
          />
        </Form.Item>
        {target === 'device' && (
          <Form.Item name="device" label="DA 设备 UUID" rules={[{ required: true }]}>
            <Input disabled={!!known || !!pending || op.locked || !!recovered} />
          </Form.Item>
        )}
        <Form.Item
          name="enabled"
          label="启用此分配（禁用设备覆盖会排除此设备）"
          valuePropName="checked"
        >
          <Switch />
        </Form.Item>
        <Form.Item name="loginEnabled" label="启用 RSS 登录集成" valuePropName="checked">
          <Switch />
        </Form.Item>
        <Form.Item name="selfEnrollment" label="允许本机首次关联" valuePropName="checked">
          <Switch />
        </Form.Item>
        <Form.Item name="role" label="账户权限">
          <Select
            options={['preserve', 'standard', 'administrator'].map((value) => ({
              value,
              label: value,
            }))}
          />
        </Form.Item>
        <Form.Item name="windows" label="Windows 登录方式">
          <Select
            options={['disabled', 'rss_factor', 'whfb'].map((value) => ({ value, label: value }))}
          />
        </Form.Item>
        {windows === 'rss_factor' && (
          <Form.Item name="accounts" label="允许的 Windows 账户来源">
            <Checkbox.Group options={['local', 'active_directory', 'entra']} />
          </Form.Item>
        )}
        <Form.Item name="managedFields" label="授权强制管理的配置组">
          <Checkbox.Group options={['mac', 'windows']} />
        </Form.Item>
        <Form.Item name="mac" label="配置 macOS Platform SSO" valuePropName="checked">
          <Switch />
        </Form.Item>
        {mac && (
          <>
            <Form.Item name="authentication" label="macOS 认证方式">
              <Select
                options={['secure_enclave', 'password'].map((value) => ({ value, label: value }))}
              />
            </Form.Item>
            {authentication === 'password' && (
              <Form.Item
                name="passwordProvider"
                label="密码 Provider UUID"
                rules={[{ required: true }]}
              >
                <Input />
              </Form.Item>
            )}
            {(['login', 'unlock', 'filevault'] as const).map((name) => (
              <Form.Item key={name} name={name} label={name}>
                <Select
                  options={['local', 'attempt', 'require'].map((value) => ({
                    value,
                    label: value,
                  }))}
                />
              </Form.Item>
            ))}
            <Form.Item name="offlineGraceSeconds" label="离线宽限（秒，留空表示未设置）">
              <InputNumber min={0} />
            </Form.Item>
            <Form.Item name="registrationGraceSeconds" label="未注册宽限（秒，留空表示未设置）">
              <InputNumber min={0} />
            </Form.Item>
            <Form.Item name="maintenanceAccounts" label="维护账户短名称">
              <Select mode="tags" />
            </Form.Item>
          </>
        )}
      </Form>
      <Space>
        <Button
          type="primary"
          disabled={op.locked || op.state.review || !!recovered}
          onClick={() => {
            if (pending) void save(form.getFieldsValue())
            else form.submit()
          }}
        >
          明确发布
        </Button>
        {pending &&
          op.state.state === 'idle' &&
          (op.state.prepared || !op.state.proof) &&
          !op.state.review && (
            <Button
              onClick={() => {
                setPending(null)
                op.discard()
              }}
            >
              结束本次草稿
            </Button>
          )}
        <Button
          disabled={op.locked || !reviewId}
          onClick={() =>
            void latest.reload().then((value) => {
              if (value) setObserved(value)
            })
          }
        >
          读取最新版本以核对
        </Button>
        {observed && (
          <Button
            onClick={() => {
              setKnown(observed)
              form.setFieldsValue({
                target: observed.target.kind,
                device: observed.target.kind === 'device' ? observed.target.device : '',
              })
              latest.reset()
              setObserved(undefined)
              setPending(null)
              op.acceptRevision()
            }}
          >
            采用已核对版本，保留草稿
          </Button>
        )}
      </Space>
      <ReadState {...latest} />
      <PurposeProof
        mutation={op}
        begin={(signal) =>
          r.client.configurationChallenge({ ...pending!, operationId: op.state.id }, signal)
        }
      />
      <WriteStatus state={op.state} query={() => void query()} />
      {recovered && (
        <>
          <PublicationDetails publication={recovered} />
          <Button onClick={close}>原操作已确认，返回目录</Button>
        </>
      )}
      {observed && <PublicationDetails publication={observed} />}
      <p>当前修订 {known?.revision ?? 0}；发布受理不证明设备已应用。</p>
      <details>
        <summary>不可变历史版本</summary>
        <ReadState {...history} />
        <ReadState {...more} />
        {(more.data ?? history.data)?.items.map((publication) => (
          <details key={publication.version}>
            <summary>
              修订 {publication.revision} · {publication.version}
            </summary>
            <PublicationDetails publication={publication} />
          </details>
        ))}
        <Button
          disabled={!(more.data ?? history.data)?.nextCursor}
          onClick={() => setHistoryCursor((more.data ?? history.data)?.nextCursor ?? null)}
        >
          下一页历史
        </Button>
      </details>
      {known && <ConfigurationExport key={known.version} publication={known} />}
    </Modal>
  )
}
function ConfigurationExport({ publication }: { publication: Publication }) {
  const r = useDa(),
    [lifetime, setLifetime] = useState(3600),
    [delivery, setDelivery] = useState<'da' | 'managed_mandatory'>('da'),
    [value, setValue] = useState<Awaited<ReturnType<DaRuntime['client']['exportOperation']>>>(),
    [macosVersion, setMacosVersion] = useState(''),
    [profileUrl, setProfileUrl] = useState(''),
    op = useMutation(`configuration-export/${publication.id}/${publication.version}`)
  const templateOptions = publication.configuration.mac
    ? { macosVersion, ...(profileUrl ? { profileUrl } : {}) }
    : {}
  const templates = useRead(
    (signal) => r.client.templates(op.state.id, templateOptions, signal),
    `${op.state.id}/${macosVersion}/${profileUrl}`,
    false,
  )
  return (
    <section>
      <h2>导出签名配置</h2>
      <InputNumber
        aria-label="签名配置有效秒数"
        min={1}
        value={lifetime}
        onChange={(v) => setLifetime(v ?? 3600)}
      />
      <Select
        aria-label="投递用途"
        value={delivery}
        options={['da', 'managed_mandatory'].map((value) => ({ value, label: value }))}
        onChange={setDelivery}
      />
      <Button
        disabled={op.locked}
        onClick={() =>
          void op
            .run((operationId, signal) =>
              r.client.exportConfiguration(
                {
                  operationId,
                  policy: publication.id,
                  version: publication.version,
                  delivery,
                  lifetimeSeconds: lifetime,
                },
                signal,
              ),
            )
            .then(setValue)
        }
      >
        明确生成签名配置
      </Button>
      <WriteStatus
        state={op.state}
        query={() =>
          op
            .query(
              (id, signal) => r.client.exportOperation(id, signal),
              () => true,
            )
            .then(setValue)
        }
      />
      {value && (
        <details>
          <summary>签名配置</summary>
          <DetailList
            rows={[
              ['摘要', value.digest],
              ['签名密钥', value.keyId],
              ['签名', value.signature],
              ['内容', <pre>{value.payload}</pre>],
            ]}
          />
        </details>
      )}
      {publication.configuration.mac && (
        <>
          <Input
            aria-label="目标 macOS 版本"
            value={macosVersion}
            onChange={(event) => setMacosVersion(event.target.value)}
          />
          <Input
            aria-label="原生配置分发 URL（可选）"
            value={profileUrl}
            onChange={(event) => setProfileUrl(event.target.value)}
          />
        </>
      )}
      <Button
        disabled={
          !value || op.state.state !== 'idle' || (!!publication.configuration.mac && !macosVersion)
        }
        onClick={() => void templates.reload()}
      >
        读取原导出的原生模板
      </Button>
      <ReadState {...templates} />
      {templates.data && (
        <>
          <DetailList
            rows={[
              ['原操作', templates.data.operation],
              ['模板版本', templates.data.formatVersion],
              ['配置摘要', templates.data.digest],
              ['原生模板摘要', templates.data.nativeDigest],
            ]}
          />
          {templates.data.mac && (
            <details>
              <summary>macOS 配置模板</summary>
              <pre>{templates.data.mac.mobileconfig}</pre>
              {templates.data.mac.legacy && (
                <pre>{JSON.stringify(templates.data.mac.legacy, null, 2)}</pre>
              )}
              {templates.data.mac.legacyUnavailable && (
                <p>{templates.data.mac.legacyUnavailable}</p>
              )}
            </details>
          )}
          {templates.data.windows && (
            <details>
              <summary>Windows 配置模板</summary>
              <DetailList
                rows={[
                  ['安装 URI', templates.data.windows.installUri],
                  ['策略 URI', templates.data.windows.policyUri],
                  ['策略值', templates.data.windows.policyValue],
                  ['注册表值', templates.data.windows.registryValue],
                  ['ADMX', <pre>{templates.data.windows.admx}</pre>],
                  ['ADML', <pre>{templates.data.windows.adml}</pre>],
                ]}
              />
            </details>
          )}
          <details>
            <summary>状态映射</summary>
            <pre>{JSON.stringify(templates.data.statusMapping, null, 2)}</pre>
          </details>
        </>
      )}
    </section>
  )
}

const accountSources = {
  local: '本地账号',
  active_directory: 'Active Directory',
  entra: 'Microsoft Entra',
}
const loginModes = { disabled: '已停用', rss_factor: 'RSS 附加因子', whfb: 'Windows Hello 企业版' }
const fallbackModes = { local: '本机', attempt: '尝试平台认证', require: '要求平台认证' }

function PublicationDetails({ publication }: { publication: Publication }) {
  const { target } = publication
  return (
    <>
      <DetailList
        rows={[
          ['配置', publication.id],
          ['版本', publication.version],
          ['修订', publication.revision],
          ['分配目标', target.kind === 'device' ? target.device : '租户默认'],
          ['覆盖配置', publication.enabled ? '启用' : '禁用'],
          [
            '强制管理',
            publication.managedFields
              .map((field) => (field === 'windows' ? 'Windows' : 'macOS'))
              .join('、') || '无',
          ],
        ]}
      />
      <LoginConfigurationDetails config={publication.configuration} />
    </>
  )
}
export function LoginConfigurationDetails({ config }: { config: Publication['configuration'] }) {
  const mac = config.mac
  return (
    <DetailList
      rows={[
        ['RSS 登录集成', config.enabled ? '启用' : '禁用'],
        ['首次关联', config.selfEnrollment ? '允许' : '禁用'],
        [
          '账户权限',
          config.role === 'administrator'
            ? '管理员'
            : config.role === 'standard'
              ? '普通用户'
              : '保持已有权限',
        ],
        ['Windows 登录', loginModes[config.windows.kind]],
        [
          'Windows 账户来源',
          config.windows.kind === 'rss_factor'
            ? config.windows.accounts.map((account) => accountSources[account]).join('、')
            : undefined,
        ],
        [
          'macOS 认证',
          mac ? (mac.authentication === 'password' ? '密码' : 'Secure Enclave') : '未配置',
        ],
        ['密码 Provider', mac?.passwordProvider ?? undefined],
        ['本机登录', mac ? fallbackModes[mac.login] : undefined],
        ['解锁', mac ? fallbackModes[mac.unlock] : undefined],
        ['FileVault', mac ? fallbackModes[mac.filevault] : undefined],
        ['离线宽限（秒）', mac?.offlineGraceSeconds ?? undefined],
        ['注册宽限（秒）', mac?.registrationGraceSeconds ?? undefined],
        ['维护账号', mac?.maintenanceAccounts.join('、') || undefined],
      ]}
    />
  )
}
