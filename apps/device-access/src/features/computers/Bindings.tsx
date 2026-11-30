import { useState } from 'react'
import { Button, Form, Input, Modal, Select, Space } from 'antd'
import type { Binding, BindingInput } from '@rss/device-access/model'
import { useDa } from '../../context'
import { useRead } from '../../services/read'
import { useMutation } from '../../services/mutation'
import { Catalog, Facts, PurposeProof } from '../../ui/management'
import { ReadState, WriteStatus } from '../../ui/common'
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
    op = useMutation(`${device}/binding/${id}`),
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
  async function save(v: Values) {
    const value = await op.run((operationId, signal) => {
      const body = {
        ...(pending ?? { expectedRevision: known?.revision ?? 0, action: action(v) }),
        operationId,
      }
      setPending(body)
      return r.client.changeBinding(device, id, body, signal)
    })
    if (value) {
      setKnown(value)
      setPending(null)
      saved()
    }
  }
  async function query() {
    const value = await op.query(
      async (operationId, signal) => {
        const value = await r.client.bindingOperation(device, operationId, signal)
        if (value.id !== id || (pending && value.revision !== pending.expectedRevision + 1))
          throw new Error('Wrong original binding')
        if (
          pending?.action.kind === 'put' &&
          (value.instance !== pending.action.instance ||
            value.principal !== pending.action.principal ||
            value.policy !== pending.action.policy)
        )
          throw new Error('Wrong original subject')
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
            void r.client.binding(device, id, new AbortController().signal).then(setObserved)
          }
        >
          读取最新绑定以核对
        </Button>
        {observed && (
          <Button
            onClick={() => {
              setKnown(observed)
              setObserved(undefined)
              setPending(null)
              op.acceptRevision()
            }}
          >
            采用已核对版本，保留草稿
          </Button>
        )}
      </Space>
      {pending && op.state.state === 'idle' && !op.state.proof && !op.state.review && (
        <Button onClick={() => setPending(null)}>返回编辑草稿</Button>
      )}
      <PurposeProof
        mutation={op}
        begin={(signal) =>
          r.client.bindingChallenge(device, id, { ...pending!, operationId: op.state.id }, signal)
        }
      />
      <WriteStatus state={op.state} query={() => void query()} />
      <Facts value={observed ?? known} />
    </Modal>
  )
}
function OriginalBindingOperation({ device }: { device: string }) {
  const r = useDa(),
    [draft, setDraft] = useState(''),
    [id, setId] = useState(''),
    [target, setTarget] = useState(''),
    [outcome, setOutcome] = useState<unknown>(),
    identity = useMutation(`${device}/offboarding/identity/${id}`),
    idp = useMutation(`${device}/offboarding/idp/${id}`)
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
      <Form layout="inline" onFinish={() => setId(draft)}>
        <Form.Item label="原操作 UUID">
          <Input value={draft} onChange={(e) => setDraft(e.target.value)} />
        </Form.Item>
        <Button htmlType="submit">读取原操作</Button>
      </Form>
      <ReadState {...original} />
      <Facts value={original.data} />
      <ReadState {...execution} />
      <Facts value={execution.data} />
      <ReadState {...offboarding} />
      <Facts value={offboarding.data} />
      {original.data?.serverState === 'revoked' && (
        <>
          <h3>离职处置</h3>
          <Space>
            <Button
              danger
              disabled={identity.locked}
              onClick={() =>
                void identity
                  .run(
                    (_operationId, signal) =>
                      r.client.offboardingIdentity(device, id, { kind: 'execute' }, signal),
                    true,
                  )
                  .then(setOutcome)
              }
            >
              执行 Identity 处置
            </Button>
            <Button
              onClick={() =>
                void r.client
                  .offboardingIdentity(
                    device,
                    id,
                    { kind: 'reconcile' },
                    new AbortController().signal,
                  )
                  .then(setOutcome)
              }
            >
              核对 Identity 原处置
            </Button>
          </Space>
          <WriteStatus state={identity.state} locator={false} />
          <Input
            aria-label="IdP 目标 UUID"
            value={target}
            onChange={(e) => setTarget(e.target.value)}
          />
          <Space>
            {(['disable_account', 'revoke_sessions'] as const).map((action) => (
              <Button
                danger
                key={action}
                disabled={!target || idp.locked}
                onClick={() =>
                  void idp
                    .run(
                      (_operationId, signal) =>
                        r.client.offboardingIdp(
                          device,
                          id,
                          { kind: 'execute', target, action },
                          signal,
                        ),
                      true,
                    )
                    .then(setOutcome)
                }
              >
                {action}
              </Button>
            ))}
            <Button
              disabled={!target}
              onClick={() =>
                void r.client
                  .offboardingIdp(
                    device,
                    id,
                    { kind: 'reconcile', target },
                    new AbortController().signal,
                  )
                  .then(setOutcome)
              }
            >
              核对 IdP 原处置
            </Button>
          </Space>
          <WriteStatus state={idp.state} locator={false} />
          <Facts value={outcome} />
        </>
      )}
    </section>
  )
}
