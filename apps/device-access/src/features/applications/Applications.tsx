import { canonicalEnterprise } from '@rss/device-access/model'
import { useState } from 'react'
import { Button, Form, Input, Modal, Select, Space, Switch } from 'antd'
import type { EnterpriseChange, EnterpriseDetail } from '@rss/device-access/model'
import { useDa, type DaRuntime } from '../../context'
import { useRead } from '../../services/read'
import { useMutation } from '../../services/mutation'
import { Catalog, PurposeProof, UnresolvedOperations } from '../../ui/management'
import { DetailList, ReadState, WriteStatus } from '../../ui/common'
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
      <UnresolvedOperations prefix="enterprise/" />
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
    [recovered, setRecovered] =
      useState<Awaited<ReturnType<DaRuntime['client']['applicationOperation']>>>(),
    [pending, setPending] = useState<EnterpriseChange | null>(null),
    [form] = Form.useForm<Values>(),
    kind = Form.useWatch('kind', form),
    [draftId] = useState(() => crypto.randomUUID()),
    op = useMutation(`enterprise/${initial?.id ?? `new/${draftId}`}`, { cas: true })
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
  const reviewId =
      known?.id ??
      (pending?.configuration.kind === 'relying_party'
        ? `rp:${pending.configuration.id}`
        : pending?.configuration.kind === 'subject'
          ? `subject:${pending.configuration.provider}:${pending.configuration.person.principal}`
          : ''),
    latest = useRead((signal) => r.client.enterpriseDetail(reviewId, signal), reviewId, false)
  function draft(v: Values, operationId: string) {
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
    const body = canonicalEnterprise({
      ...(pending ?? {
        expectedRevision: known
          ? known.kind === 'windows_key'
            ? known.value.version
            : known.value.revision
          : 0,
        configuration,
      }),
      operationId,
    })
    if (body.configuration.kind === 'relying_party')
      op.remember(
        {
          kind: 'application',
          object: body.configuration.id,
          revision: body.expectedRevision + 1,
        },
        `enterprise/rp:${body.configuration.id}`,
      )
    else if (body.configuration.kind === 'subject')
      op.remember(
        {
          kind: 'enterprise',
          object: `subject:${body.configuration.provider}:${body.configuration.person.principal}`,
          revision: body.expectedRevision + 1,
        },
        `enterprise/subject:${body.configuration.provider}:${body.configuration.person.principal}`,
      )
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
        r.client.changeEnterprise(body, signal),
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
    if (expected?.kind !== 'application') return
    const value = await op.query(
      (id, signal) => r.client.applicationOperation(id, expected, signal),
      () => true,
    )
    if (value) {
      setRecovered(value)
      setPending(null)
      saved()
    }
  }
  return (
    <Modal open title="企业配置" footer={null} onCancel={close} destroyOnHidden>
      {known && <EnterpriseDetails detail={known} />}
      {initial?.kind !== 'windows_key' && (
        <>
          <Form
            form={form}
            layout="vertical"
            onFinish={(v) => void save(v)}
            disabled={op.locked || !!pending || !!recovered}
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
              disabled={op.locked || op.state.review || !!recovered}
              onClick={() => {
                if (pending) void save(form.getFieldsValue())
                else form.submit()
              }}
            >
              明确保存企业配置
            </Button>
            {reviewId && (
              <Button
                disabled={op.locked}
                onClick={() =>
                  void latest.reload().then((value) => {
                    if (value) setObserved(value)
                  })
                }
              >
                读取当前配置以核对
              </Button>
            )}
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
              r.client.enterpriseChallenge({ ...pending!, operationId: op.state.id }, signal)
            }
          />
          {recovered && (
            <>
              <DetailList
                rows={[
                  ['应用', recovered.applicationId],
                  ['已受理修订', recovered.revision],
                  ['接入', recovered.enabled ? '已启用' : '已停用'],
                ]}
              />
              <Button onClick={close}>原操作已确认，返回目录</Button>
            </>
          )}
          <WriteStatus
            state={op.state}
            {...(op.state.receipt?.kind === 'application' ? { query: () => void query() } : {})}
          />
          {pending?.configuration.kind === 'subject' && op.state.state === 'unknown' && (
            <p>此宿主没有账户映射原回执查询；当前值不能证明原请求结果。</p>
          )}
          {observed && <EnterpriseDetails detail={observed} />}
        </>
      )}
    </Modal>
  )
}

function EnterpriseDetails({ detail }: { detail: EnterpriseDetail }) {
  if (detail.kind === 'relying_party') {
    const rp = detail.value
    return (
      <DetailList
        rows={[
          ['应用', rp.id],
          ['修订', rp.revision],
          ['接入', rp.enabled ? '已启用' : '已停用'],
          ['回调地址', rp.callback],
          [
            '证明类型',
            rp.capabilities
              .map((kind) => (kind === 'native_key' ? '平台密钥' : '密码'))
              .join('、') || null,
          ],
          ['接入目标指纹', rp.targetFingerprint],
        ]}
      />
    )
  }
  if (detail.kind === 'subject') {
    const mapping = detail.value
    return (
      <DetailList
        rows={[
          ['修订', mapping.revision],
          ['映射', mapping.enabled ? '已启用' : '已停用'],
          ['身份提供方', mapping.provider],
          ['上游主体', mapping.subject],
          ['账号', mapping.username],
          ['实例', mapping.person.instance],
          ['主体', mapping.person.principal],
        ]}
      />
    )
  }
  const key = detail.value
  return (
    <DetailList
      rows={[
        ['密钥标识', key.id],
        ['版本', key.version],
        ['绑定', key.bindingId],
        ['绑定修订', key.bindingRevision],
        ['绑定代际', key.bindingGeneration],
        ['因子代际', key.factorGeneration],
        ['主体', key.person.principal],
        ['实例', key.person.instance],
        ['更新操作', key.renewedBy],
      ]}
    />
  )
}
