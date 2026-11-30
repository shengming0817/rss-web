import { useState } from 'react'
import { Button, Form, Input, Modal, Select, Space, Switch } from 'antd'
import type { EnterpriseChange, EnterpriseDetail } from '@rss/device-access/model'
import { useDa } from '../../context'
import { useRead } from '../../services/read'
import { useMutation } from '../../services/mutation'
import { Catalog, Facts, PurposeProof } from '../../ui/management'
import { ReadState, WriteStatus } from '../../ui/common'
export function Applications() {
  const r = useDa(),
    [selected, setSelected] = useState<string | null>(null),
    [creating, setCreating] = useState(false),
    [refresh, setRefresh] = useState(0),
    detail = useRead(
      (signal) => r.client.enterpriseDetail(selected!, signal),
      selected ?? '',
      !!selected,
    )
  return (
    <>
      <h1>企业应用</h1>
      <Button
        onClick={() => {
          setCreating(true)
          setSelected(null)
        }}
      >
        添加企业 RP 或账户映射
      </Button>
      <Catalog
        key={refresh}
        columns={['id', 'kind', 'value']}
        load={r.client.enterprise}
        onOpen={(row) => {
          if (typeof row['id'] === 'string') {
            setSelected(row['id'])
            setCreating(false)
          }
        }}
      />
      <ReadState {...detail} />
      {(creating || detail.data) && (
        <EnterpriseEditor
          key={creating ? 'new' : selected}
          initial={creating ? null : detail.data!}
          close={() => {
            setSelected(null)
            setCreating(false)
          }}
          saved={() => setRefresh((x) => x + 1)}
        />
      )}
    </>
  )
}
interface Values {
  kind: 'relying_party' | 'subject'
  id: string
  enabled: boolean
  callback: string
  capabilities: ('native_key' | 'password')[]
  provider: string
  instance: string
  principal: string
  subject: string
  username: string
}
function EnterpriseEditor({
  initial,
  close,
  saved,
}: {
  initial: EnterpriseDetail | null
  close: () => void
  saved: () => void
}) {
  const r = useDa(),
    [known, setKnown] = useState(initial),
    [observed, setObserved] = useState<EnterpriseDetail>(),
    [pending, setPending] = useState<EnterpriseChange | null>(null),
    [form] = Form.useForm<Values>(),
    kind = Form.useWatch('kind', form),
    op = useMutation(`enterprise/${initial?.id ?? 'new'}`)
  const value =
    initial?.kind === 'relying_party'
      ? { ...initial.value, kind: initial.kind }
      : initial?.kind === 'subject'
        ? {
            ...initial.value,
            kind: initial.kind,
            instance: initial.value.person.instance,
            principal: initial.value.person.principal,
          }
        : null
  async function save(v: Values) {
    const result = await op.run((operationId, signal) => {
      const configuration =
        v.kind === 'relying_party'
          ? {
              kind: v.kind,
              id: v.id,
              enabled: v.enabled,
              callback: v.callback,
              capabilities: v.capabilities,
            }
          : {
              kind: v.kind,
              enabled: v.enabled,
              provider: v.provider,
              person: { instance: v.instance, principal: v.principal },
              subject: v.subject,
              username: v.username,
            }
      const body = {
        ...(pending ?? {
          expectedRevision: known
            ? known.kind === 'windows_key'
              ? known.value.version
              : known.value.revision
            : 0,
          configuration,
        }),
        operationId,
      }
      setPending(body)
      return r.client.changeEnterprise(body, signal)
    })
    if (result) {
      setKnown(result)
      setPending(null)
      saved()
    }
  }
  async function query() {
    if (pending?.configuration.kind !== 'relying_party') return
    const expected = pending
    await op.query(
      async (id, signal) => {
        const v = await r.client.applicationOperation(id, signal)
        if (
          expected.configuration.kind !== 'relying_party' ||
          v.applicationId !== expected.configuration.id ||
          v.revision !== expected.expectedRevision + 1
        )
          throw new Error('Wrong original application')
        return v
      },
      () => true,
    )
  }
  return (
    <Modal open title="企业配置" footer={null} onCancel={close} destroyOnHidden>
      <Facts value={known} />
      {initial?.kind !== 'windows_key' && (
        <>
          <Form
            form={form}
            layout="vertical"
            onFinish={(v) => void save(v)}
            disabled={op.locked || !!pending}
            initialValues={{ kind: 'relying_party', enabled: false, capabilities: [], ...value }}
          >
            <Form.Item name="kind" label="配置种类">
              <Select
                disabled={!!known || !!pending || op.locked}
                options={[
                  { value: 'relying_party', label: '企业 RP' },
                  { value: 'subject', label: '企业账户映射' },
                ]}
              />
            </Form.Item>
            <Form.Item name="enabled" label="启用" valuePropName="checked">
              <Switch />
            </Form.Item>
            {kind === 'relying_party' ? (
              <>
                <Form.Item name="id" label="RP ID" rules={[{ required: true }]}>
                  <Input disabled={!!known || !!pending || op.locked} />
                </Form.Item>
                <Form.Item name="callback" label="精确 HTTPS 回调地址" rules={[{ required: true }]}>
                  <Input />
                </Form.Item>
                <Form.Item name="capabilities" label="允许的认证能力">
                  <Select
                    mode="multiple"
                    options={['native_key', 'password'].map((value) => ({ value, label: value }))}
                  />
                </Form.Item>
              </>
            ) : (
              (['provider', 'instance', 'principal', 'subject', 'username'] as const).map(
                (name) => (
                  <Form.Item name={name} key={name} label={name} rules={[{ required: true }]}>
                    <Input
                      disabled={
                        !!pending ||
                        op.locked ||
                        (!!known && ['provider', 'instance', 'principal'].includes(name))
                      }
                    />
                  </Form.Item>
                ),
              )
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
              明确保存企业配置
            </Button>
            {known && (
              <Button
                disabled={op.locked}
                onClick={() =>
                  void r.client
                    .enterpriseDetail(known.id, new AbortController().signal)
                    .then(setObserved)
                }
              >
                读取当前配置以核对
              </Button>
            )}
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
              r.client.enterpriseChallenge({ ...pending!, operationId: op.state.id }, signal)
            }
          />
          <WriteStatus
            state={op.state}
            {...(pending?.configuration.kind === 'relying_party'
              ? { query: () => void query() }
              : {})}
          />
          {pending?.configuration.kind === 'subject' && op.state.state === 'unknown' && (
            <p>此宿主没有账户映射原回执查询；当前值不能证明原请求结果。</p>
          )}
          <Facts value={observed} />
        </>
      )}
    </Modal>
  )
}
