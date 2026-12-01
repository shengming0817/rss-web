import { canonicalBinding } from '@rss/device-access/model'
import { useState } from 'react'
import { Button, Form, Input, Modal, Select, Space } from 'antd'
import type { Binding, BindingInput } from '@rss/device-access/model'
import { useDa, type DaRuntime } from '../../context'
import { useRead } from '../../services/read'
import { useMutation } from '../../services/mutation'
import { Catalog, PurposeProof } from '../../ui/management'
import { DetailList, ReadState, WriteStatus } from '../../ui/common'
const canonicalUuid = (value: string) => value.trim().toLowerCase()
const validUuid = (value: string) =>
  /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(canonicalUuid(value)) &&
  canonicalUuid(value) !== '00000000-0000-0000-0000-000000000000'
const columns = [
  'id',
  'revision',
  'serverState',
  'principal',
  'policy',
  'bindingGeneration',
  'operationId',
  'device',
  'instance',
  'factorGeneration',
  'accountDisposition',
  'account',
  'accountIntent',
  'createdByRss',
  'policyVersion',
  'desired',
  'receivedRevision',
  'appliedRevision',
  'effect',
]
export function BindingPanel({ device }: { device: string }) {
  const r = useDa(),
    [selected, setSelected] = useState<string | null>(null),
    [isNew, setIsNew] = useState(false),
    [refresh, setRefresh] = useState(0)
  const detail = useRead(
    (signal) => r.client.binding(device, selected!, signal),
    `${device}/${selected}`,
    !!selected && !isNew,
  )
  return (
    <>
      <h2>账号与绑定</h2>
      <Button
        onClick={() => {
          setSelected(crypto.randomUUID())
          setIsNew(true)
        }}
      >
        新建账户绑定
      </Button>
      <Catalog
        label="设备绑定目录"
        key={refresh}
        columns={columns}
        scope={device}
        load={(query, signal) => r.client.bindings(device, query, signal)}
        onOpen={(row) => {
          if (typeof row['id'] === 'string') {
            setIsNew(false)
            setSelected(row['id'])
          }
        }}
      />
      <ReadState {...detail} />
      {selected && (isNew || detail.data) && (
        <BindingEditor
          key={selected}
          device={device}
          id={selected}
          initial={isNew ? null : detail.data!}
          close={() => setSelected(null)}
          saved={() => setRefresh((x) => x + 1)}
        />
      )}
      <OriginalBindingOperation device={device} />
    </>
  )
}
interface Values {
  kind: 'put' | 'reset_factors' | 'unbind'
  instance: string
  principal: string
  policy: string
  account:
    | 'create_windows'
    | 'create_macos'
    | 'windows_local'
    | 'windows_ad'
    | 'windows_entra'
    | 'macos'
  name: string
  sid: string
  generatedUid: string
  domainSid: string
  tenantId: string
  objectId: string
  disposition: 'keep' | 'disable' | 'standard'
}
function BindingEditor({
  device,
  id,
  initial,
  close,
  saved,
}: {
  device: string
  id: string
  initial: Binding | null
  close: () => void
  saved: () => void
}) {
  const r = useDa(),
    [known, setKnown] = useState(initial),
    [pending, setPending] = useState<BindingInput | null>(null),
    [observed, setObserved] = useState<Binding>(),
    [form] = Form.useForm<Values>(),
    op = useMutation(`${device}/binding/${id}`, { cas: true }),
    kind = Form.useWatch('kind', form),
    account = Form.useWatch('account', form)
  function action(v: Values): BindingInput['action'] {
    if (v.kind === 'reset_factors') return { kind: v.kind }
    if (v.kind === 'unbind') return { kind: v.kind, disposition: v.disposition }
    return {
      kind: 'put',
      instance: v.instance,
      principal: v.principal,
      policy: v.policy,
      account: v.account.startsWith('create_')
        ? {
            kind: 'create',
            platform: v.account === 'create_windows' ? 'windows' : 'macos',
            name: v.name,
          }
        : {
            kind: 'existing',
            account:
              v.account === 'macos'
                ? { platform: 'macos', generatedUid: v.generatedUid }
                : {
                    platform: 'windows',
                    sid: v.sid,
                    authority:
                      v.account === 'windows_local'
                        ? { kind: 'local' }
                        : v.account === 'windows_ad'
                          ? { kind: 'active_directory', domainSid: v.domainSid }
                          : { kind: 'entra', tenantId: v.tenantId, objectId: v.objectId },
                  },
          },
    }
  }
  const reviewId = id,
    latest = useRead((signal) => r.client.binding(device, reviewId, signal), reviewId, false)
  function draft(v: Values, operationId: string) {
    const body = canonicalBinding({
      ...(pending ?? { expectedRevision: known?.revision ?? 0, action: action(v) }),
      operationId,
    })
    op.remember({
      kind: 'binding',
      object: id,
      revision: body.expectedRevision + 1,
      ...(body.action.kind === 'put'
        ? {
            instance: body.action.instance,
            principal: body.action.principal,
            policy: body.action.policy,
          }
        : {}),
    })
    setPending(body)
    return body
  }
  async function save(v: Values) {
    if (!pending) {
      op.prepare((id) => {
        draft(v, id)
      })
      return
    }
    const value = await op.run((operationId, signal) => {
      const body = draft(v, operationId)
      return r.security.authorized(operationId, signal, () =>
        r.client.changeBinding(device, id, body, signal),
      )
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
    if (expected?.kind !== 'binding') return
    const value = await op.query(
      async (operationId, signal) => {
        const value = await r.client.bindingOperation(device, operationId, signal)
        if (
          value.id !== expected.object ||
          value.revision !== expected.revision ||
          (expected.instance !== undefined && value.instance !== expected.instance) ||
          (expected.principal !== undefined && value.principal !== expected.principal) ||
          (expected.policy !== undefined && value.policy !== expected.policy)
        )
          throw new Error('Wrong original binding')
        return value
      },
      () => true,
    )
    if (value) {
      setKnown(value)
      setPending(null)
      saved()
    }
  }
  const native = initial?.account,
    intent = initial?.accountIntent,
    authority = native?.platform === 'windows' ? native.authority : null
  return (
    <Modal open title={`账户绑定 ${id}`} onCancel={close} footer={null} destroyOnHidden>
      <Form
        form={form}
        layout="vertical"
        onFinish={(v) => void save(v)}
        disabled={op.locked || !!pending}
        initialValues={{
          kind: 'put',
          instance: initial?.instance ?? '',
          principal: initial?.principal ?? '',
          policy: initial?.policy ?? '',
          account:
            intent?.kind === 'create'
              ? intent.platform === 'windows'
                ? 'create_windows'
                : 'create_macos'
              : native?.platform === 'macos'
                ? 'macos'
                : authority?.kind === 'active_directory'
                  ? 'windows_ad'
                  : authority?.kind === 'entra'
                    ? 'windows_entra'
                    : 'windows_local',
          name: intent?.kind === 'create' ? intent.name : '',
          sid: native?.platform === 'windows' ? native.sid : '',
          generatedUid: native?.platform === 'macos' ? native.generatedUid : '',
          domainSid: authority?.kind === 'active_directory' ? authority.domainSid : '',
          tenantId: authority?.kind === 'entra' ? authority.tenantId : '',
          objectId: authority?.kind === 'entra' ? authority.objectId : '',
          disposition: 'keep',
        }}
      >
        <Form.Item name="kind" label="操作">
          <Select
            options={['put', ...(initial ? ['reset_factors', 'unbind'] : [])].map((value) => ({
              value,
              label: value,
            }))}
          />
        </Form.Item>
        {kind === 'put' && (
          <>
            {(['instance', 'principal', 'policy'] as const).map((name) => (
              <Form.Item name={name} key={name} label={`${name} UUID`} rules={[{ required: true }]}>
                <Input />
              </Form.Item>
            ))}
            <Form.Item name="account" label="本地账户">
              <Select
                options={[
                  'create_windows',
                  'create_macos',
                  'windows_local',
                  'windows_ad',
                  'windows_entra',
                  'macos',
                ].map((value) => ({ value, label: value }))}
              />
            </Form.Item>
            {account?.startsWith('create_') ? (
              <Form.Item name="name" label="新账户短名称" rules={[{ required: true }]}>
                <Input />
              </Form.Item>
            ) : account === 'macos' ? (
              <Form.Item
                name="generatedUid"
                label="macOS GeneratedUID"
                rules={[{ required: true }]}
              >
                <Input />
              </Form.Item>
            ) : (
              <>
                <Form.Item name="sid" label="Windows SID" rules={[{ required: true }]}>
                  <Input />
                </Form.Item>
                {account === 'windows_ad' && (
                  <Form.Item name="domainSid" label="AD 域 SID" rules={[{ required: true }]}>
                    <Input />
                  </Form.Item>
                )}
                {account === 'windows_entra' &&
                  (['tenantId', 'objectId'] as const).map((name) => (
                    <Form.Item name={name} key={name} label={name} rules={[{ required: true }]}>
                      <Input />
                    </Form.Item>
                  ))}
              </>
            )}
          </>
        )}
        {kind === 'unbind' && (
          <Form.Item name="disposition" label="OS 账户处置">
            <Select
              options={['keep', 'disable', 'standard'].map((value) => ({ value, label: value }))}
            />
          </Form.Item>
        )}
      </Form>
      <Space>
        <Button
          disabled={op.locked || op.state.review}
          onClick={() => {
            if (pending) void save(form.getFieldsValue())
            else form.submit()
          }}
        >
          明确提交绑定变更
        </Button>
        <Button
          disabled={op.locked}
          onClick={() =>
            void latest.reload().then((value) => {
              if (value) setObserved(value)
            })
          }
        >
          读取最新绑定以核对
        </Button>
        {observed && (
          <Button
            onClick={() => {
              setKnown(observed)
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
            返回编辑草稿
          </Button>
        )}
      <ReadState {...latest} />
      <PurposeProof
        mutation={op}
        begin={(signal) =>
          r.client.bindingChallenge(device, id, { ...pending!, operationId: op.state.id }, signal)
        }
      />
      <WriteStatus state={op.state} query={() => void query()} />
      <BindingDetails binding={observed ?? known} />
    </Modal>
  )
}
function OriginalBindingOperation({ device }: { device: string }) {
  const r = useDa(),
    [draft, setDraft] = useState(''),
    [id, setId] = useState('')
  const original = useRead(
      (signal) => r.client.bindingOperation(device, id, signal),
      `${device}/${id}`,
      !!id,
    ),
    execution = useRead(
      (signal) => r.client.execution(device, id, signal),
      `${device}/${id}`,
      !!id,
    ),
    offboarding = useRead(
      (signal) => r.client.offboarding(device, id, signal),
      `${device}/${id}`,
      !!id,
    )
  return (
    <section>
      <h2>原操作与执行</h2>
      <Form layout="inline" onFinish={() => setId(canonicalUuid(draft))}>
        <Form.Item label="原操作 UUID" htmlFor="da-original-binding-operation">
          <Input
            id="da-original-binding-operation"
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
          />
        </Form.Item>
        <Button htmlType="submit" disabled={!validUuid(draft)}>
          读取原操作
        </Button>
      </Form>
      <ReadState {...original} />
      <BindingDetails binding={original.data} />
      <ReadState {...execution} />
      {execution.data && (
        <DetailList
          rows={[
            ['任务编号', execution.data.taskId],
            ['设备接收', execution.data.received ? '已接收' : '尚未确认'],
            ['任务执行', executionStates[execution.data.execution]],
            ...effectRows(execution.data.effect),
            ['取消', cancellationStates[execution.data.cancellation]],
            ['仍待清理', execution.data.cleanupPending ? '是' : '否'],
          ]}
        />
      )}
      <ReadState {...offboarding} />
      {offboarding.data && (
        <>
          <p>离职处置：{offboarding.data.complete ? '已完成' : '尚未完成'}</p>
          <p>Identity 会话：{offboardingStates[offboarding.data.operation.identity]}</p>
          <ul>
            {offboarding.data.devices.map((target) => (
              <li key={target.bindingId}>
                设备 {target.device} · 绑定 {target.bindingId} · 修订 {target.revision} ·{' '}
                {offboardingStates[target.phase]}
              </li>
            ))}
            {offboarding.data.operation.idp.map((target) => (
              <li key={target.id}>
                IdP 目标 {target.id} · 账户停用 {offboardingStates[target.account]} · 会话撤销{' '}
                {offboardingStates[target.sessions]}
              </li>
            ))}
          </ul>
        </>
      )}
      {original.data?.serverState === 'revoked' && (
        <OffboardingActions key={`${device}/${id}`} device={device} operation={id} />
      )}
    </section>
  )
}
function OffboardingActions({ device, operation }: { device: string; operation: string }) {
  const [target, setTarget] = useState(''),
    [selected, setSelected] = useState('')
  return (
    <section>
      <h3>离职处置</h3>
      <IdentityDisposition device={device} operation={operation} />
      <Form layout="inline" onFinish={() => setSelected(canonicalUuid(target))}>
        <Form.Item label="IdP 目标 UUID" htmlFor="da-offboarding-idp-target">
          <Input
            id="da-offboarding-idp-target"
            value={target}
            onChange={(event) => setTarget(event.target.value)}
          />
        </Form.Item>
        <Button htmlType="submit" disabled={!validUuid(target)}>
          选择 IdP 目标
        </Button>
      </Form>
      {selected && (
        <IdpDisposition key={selected} device={device} operation={operation} target={selected} />
      )}
    </section>
  )
}
type IdentityProgress = Awaited<ReturnType<DaRuntime['client']['offboardingIdentity']>>
type IdpProgress = Awaited<ReturnType<DaRuntime['client']['offboardingIdp']>>
const unresolvedPhase = (phase: string) => ['executing', 'unknown'].includes(phase)
function IdentityDisposition({ device, operation }: { device: string; operation: string }) {
  const r = useDa(),
    [result, setResult] = useState<IdentityProgress>(),
    mutation = useMutation(`${device}/offboarding/${operation}/identity`),
    current = useRead(
      (signal) => r.client.offboarding(device, operation, signal),
      `${device}/${operation}`,
    )
  const phase = (result ?? current.data)?.operation.identity
  const settled = (value: IdentityProgress) => !unresolvedPhase(value.operation.identity)
  async function execute() {
    const value = await mutation.run(
      (_id, signal) => r.client.offboardingIdentity(device, operation, { kind: 'execute' }, signal),
      (value) => !settled(value),
    )
    if (value) setResult(value)
  }
  async function reconcile() {
    const work = (signal: AbortSignal) =>
      r.client.offboardingIdentity(device, operation, { kind: 'reconcile' }, signal)
    const value = mutation.state.id
      ? await mutation.query((_id, signal) => work(signal), settled)
      : await mutation.run(
          (_id, signal) => work(signal),
          (value) => !settled(value),
        )
    if (value) setResult(value)
  }
  return (
    <section aria-label="Identity 离职处置">
      <Button
        danger
        disabled={
          mutation.locked ||
          current.busy ||
          !phase ||
          phase === 'confirmed' ||
          unresolvedPhase(phase)
        }
        onClick={() => void execute()}
      >
        执行 Identity 处置
      </Button>
      <Button
        disabled={mutation.locked && mutation.state.state === 'busy'}
        onClick={() => void reconcile()}
      >
        核对 Identity 原处置
      </Button>
      <WriteStatus state={mutation.state} locator={false} />
      <ReadState {...current} />
      {phase && <p>Identity 会话：{offboardingStates[phase]}</p>}
    </section>
  )
}
function IdpDisposition({
  device,
  operation,
  target,
}: {
  device: string
  operation: string
  target: string
}) {
  const r = useDa(),
    [result, setResult] = useState<IdpProgress>(),
    mutation = useMutation(`${device}/offboarding/${operation}/idp/${target}`),
    current = useRead(
      (signal) => r.client.offboarding(device, operation, signal),
      `${device}/${operation}/${target}`,
    )
  const selected = (result ?? current.data)?.operation.idp.find((value) => value.id === target)
  const settled = (value: IdpProgress) => {
    const selected = value.operation.idp.find((value) => value.id === target)
    return !!selected && !unresolvedPhase(selected.account) && !unresolvedPhase(selected.sessions)
  }
  async function execute(action: 'disable_account' | 'revoke_sessions') {
    const value = await mutation.run(
      (_id, signal) =>
        r.client.offboardingIdp(device, operation, { kind: 'execute', target, action }, signal),
      (value) => !settled(value),
    )
    if (value) setResult(value)
  }
  async function reconcile() {
    const work = (signal: AbortSignal) =>
      r.client.offboardingIdp(device, operation, { kind: 'reconcile', target }, signal)
    const value = mutation.state.id
      ? await mutation.query((_id, signal) => work(signal), settled)
      : await mutation.run(
          (_id, signal) => work(signal),
          (value) => !settled(value),
        )
    if (value) setResult(value)
  }
  return (
    <section aria-label={`IdP 处置 ${target}`}>
      <ReadState {...current} />
      {selected && <p>账户停用：{offboardingStates[selected.account]}</p>}
      <Button
        danger
        disabled={
          mutation.locked ||
          current.busy ||
          !selected ||
          selected.account === 'confirmed' ||
          unresolvedPhase(selected.account)
        }
        onClick={() => void execute('disable_account')}
      >
        disable_account
      </Button>
      {selected && <p>会话撤销：{offboardingStates[selected.sessions]}</p>}
      <Button
        danger
        disabled={
          mutation.locked ||
          current.busy ||
          selected?.account !== 'confirmed' ||
          selected.sessions === 'confirmed' ||
          unresolvedPhase(selected.sessions)
        }
        onClick={() => void execute('revoke_sessions')}
      >
        revoke_sessions
      </Button>
      <Button disabled={mutation.state.state === 'busy'} onClick={() => void reconcile()}>
        核对 IdP 目标处置
      </Button>
      <WriteStatus state={mutation.state} locator={false} />
    </section>
  )
}

const accountRoles = { standard: '普通用户', administrator: '管理员' }
const dispositions = { keep: '保留', disable: '停用', standard: '降为普通用户' }
const serverStates = { pending: '待处理', active: '有效', revoked: '已撤销' }
const accountSources = {
  local: '本地账号',
  active_directory: 'Active Directory',
  entra: 'Microsoft Entra',
}
const effectStates = {
  applied: '已应用',
  failed: '失败',
  unknown: '未知',
  unbound: '已解绑',
  whfb_retired: 'Windows Hello 已退役',
  mac_account_created: 'macOS 账号已创建',
}
const executionStates = {
  not_started: '尚未开始',
  running: '执行中',
  succeeded: '执行完成',
  failed: '失败',
  waiting_reboot: '等待重启',
  unknown: '未知',
}
const cancellationStates = { none: '无', requested: '已请求', confirmed: '已确认' }
const offboardingStates = {
  pending: '待处理',
  executing: '执行中',
  confirmed: '已确认',
  requires_authentication: '需要认证',
  failed: '失败',
  unknown: '未知',
}
const nativeStates = {
  present: '已观察具备',
  absent: '已观察不具备',
  needs_administrator: '需要本机管理员',
  unknown: '未知',
}

export function BindingDetails({ binding }: { binding: Binding | null | undefined }) {
  if (!binding) return null
  const { account, accountIntent } = binding
  return (
    <DetailList
      rows={[
        ['绑定', binding.id],
        ['原操作', binding.operationId],
        ['主体', binding.principal],
        ['实例', binding.instance],
        ['策略', binding.policy],
        ['策略版本', binding.policyVersion],
        ['服务端状态', serverStates[binding.serverState]],
        ['目标修订', binding.revision],
        ['设备接收修订', binding.receivedRevision],
        ['设备应用修订', binding.appliedRevision],
        ['绑定代际', binding.bindingGeneration],
        ['因子代际', binding.factorGeneration],
        ['新建账号', accountIntent.kind === 'create' ? accountIntent.name : undefined],
        [
          '账户来源',
          account?.platform === 'windows'
            ? accountSources[account.authority.kind]
            : account?.platform === 'macos'
              ? 'macOS'
              : null,
        ],
        [
          '目标账户权限',
          binding.desired.role ? accountRoles[binding.desired.role] : '保持已有权限',
        ],
        ['计划账户处置', dispositions[binding.accountDisposition]],
        [
          '账户标识',
          account?.platform === 'windows' ? account.sid : (account?.generatedUid ?? null),
        ],
        [
          '目录域 SID',
          account?.platform === 'windows' && account.authority.kind === 'active_directory'
            ? account.authority.domainSid
            : undefined,
        ],
        [
          'Entra 租户',
          account?.platform === 'windows' && account.authority.kind === 'entra'
            ? account.authority.tenantId
            : undefined,
        ],
        [
          'Entra 对象',
          account?.platform === 'windows' && account.authority.kind === 'entra'
            ? account.authority.objectId
            : undefined,
        ],
        ...effectRows(binding.effect),
      ]}
    />
  )
}

type ExecutionEffect = NonNullable<Awaited<ReturnType<DaRuntime['client']['execution']>>>['effect']

function effectRows(effect: ExecutionEffect) {
  const created = effect?.state === 'mac_account_created' ? effect : null
  const applied = effect?.state === 'applied' ? effect : null
  const mac = created ?? applied?.mac
  const sso = applied?.mac?.platformSso
  const windows = applied?.windows
  const recovery = windows?.kind === 'rss_factor' ? windows.recovery : undefined
  const hello =
    effect?.state === 'whfb_retired' ? effect.facts : windows?.kind === 'whfb' ? windows : null
  const role = (created ?? applied)?.role
  return [
    ['设备实际效果', effect && effectStates[effect.state]],
    ['设备失败原因', effect?.state === 'failed' ? effect.reason : undefined],
    ['已创建账户 UUID', created?.generatedUid],
    ['实际账户权限', role ? accountRoles[role] : undefined],
    [
      '实际账户处置',
      effect?.state === 'unbound' || effect?.state === 'whfb_retired'
        ? dispositions[effect.disposition]
        : undefined,
    ],
    ['Secure Token', mac ? nativeStates[mac.secureToken] : undefined],
    ['Volume Owner', mac ? nativeStates[mac.volumeOwner] : undefined],
    ['FileVault 解锁', mac ? nativeStates[mac.filevaultUnlock] : undefined],
    ['本机 PSSO 配置匹配', sso ? nativeStates[sso.configuration] : undefined],
    ['本机 PSSO 设备注册', sso ? nativeStates[sso.deviceRegistered] : undefined],
    ['本机 PSSO 用户注册', sso ? nativeStates[sso.userRegistered] : undefined],
    ['PSSO 用户来源', sso?.userSourceId],
    ['PSSO 用户来源代际', sso?.userSourceVersion],
    ['Windows Hello 策略', hello ? nativeStates[hello.policy] : undefined],
    ['Windows Hello 注册', hello ? nativeStates[hello.registration] : undefined],
    ['Windows Hello 硬件密钥', hello ? nativeStates[hello.hardwareKey] : undefined],
    ['设备恢复材料 UUID', recovery?.material],
    ['设备恢复材料版本', recovery?.version],
  ] as const
}
