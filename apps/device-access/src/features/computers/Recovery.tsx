import { useEffect, useRef, useState } from 'react'
import { Button, Form, Input, InputNumber, Modal, Select } from 'antd'
import type { CredentialOperation, CredentialPolicy } from '@rss/device-access/model'
import { identityKey, useDa } from '../../context'
import { useRead } from '../../services/read'
import { useMutation } from '../../services/mutation'
import { Catalog, Facts, PurposeProof } from '../../ui/management'
import { ReadState, WriteStatus } from '../../ui/common'
const columns = [
  'id',
  'version',
  'current',
  'validity',
  'escrowed',
  'operation',
  'createdAt',
  'invalidatedAt',
  'binding',
]
export function RecoveryPanel({ device }: { device: string }) {
  const r = useDa(),
    [selected, setSelected] = useState<{ id: string; version: number } | null>(null)
  return (
    <>
      <h2>恢复材料</h2>
      <Catalog
        scope={device}
        columns={columns}
        load={(query, signal) => r.client.materials(device, query, signal)}
        onOpen={(row) => {
          if (typeof row['id'] === 'string' && typeof row['version'] === 'number')
            setSelected({ id: row['id'], version: row['version'] })
        }}
      />
      {selected && (
        <Disclosure
          key={`${device}/${selected.id}/${selected.version}`}
          device={device}
          material={selected}
          close={() => setSelected(null)}
        />
      )}
      <CredentialRotation device={device} />
    </>
  )
}
function Disclosure({
  device,
  material,
  close,
}: {
  device: string
  material: { id: string; version: number }
  close: () => void
}) {
  const r = useDa(),
    [secret, setSecret] = useState(''),
    [metadata, setMetadata] = useState<unknown>(),
    op = useMutation(`${device}/disclosure/${material.id}/${material.version}`),
    timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined),
    epoch = useRef(0),
    identity = identityKey(r.session)
  useEffect(() => {
    const clear = () => {
      epoch.current++
      setSecret('')
      clearTimeout(timer.current)
      op.cancel()
      void r.security.cancel().catch(() => undefined)
    }
    const hidden = () => {
      if (document.hidden) {
        clear()
        close()
      }
    }
    document.addEventListener('visibilitychange', hidden)
    window.addEventListener('pagehide', clear)
    return () => {
      epoch.current++
      clearTimeout(timer.current)
      op.cancel()
      void r.security.cancel().catch(() => undefined)
      document.removeEventListener('visibilitychange', hidden)
      window.removeEventListener('pagehide', clear)
    }
  }, [r, identity])
  async function reveal() {
    if (document.hidden) return
    setSecret('')
    const version = epoch.current
    const value = await op.run((id, signal) =>
      r.client.reveal(device, material.id, material.version, id, signal),
    )
    if (
      value &&
      version === epoch.current &&
      identity === identityKey(r.session) &&
      !document.hidden
    ) {
      setMetadata(value.material)
      setSecret(value.secret)
      clearTimeout(timer.current)
      timer.current = setTimeout(() => setSecret(''), 30000)
    }
  }
  return (
    <Modal
      open
      title={`恢复材料 ${material.id} · v${material.version}`}
      onCancel={close}
      footer={null}
      destroyOnHidden
    >
      <p>用途验证绑定当前设备、材料版本与原披露操作。恢复明文最多显示 30 秒。</p>
      <PurposeProof
        mutation={op}
        begin={(signal) =>
          r.client.materialChallenge(device, material.id, material.version, op.state.id, signal)
        }
      />
      <Button disabled={op.locked} onClick={() => void reveal()}>
        明确披露 RSS Login 材料
      </Button>
      <WriteStatus state={op.state} />
      {secret && (
        <div role="status">
          <code>{secret}</code>
          <Button onClick={() => setSecret('')}>立即清除明文</Button>
        </div>
      )}
      <Facts value={metadata} />
    </Modal>
  )
}
function CredentialRotation({ device }: { device: string }) {
  const r = useDa(),
    [bindingId, setBindingId] = useState(''),
    [selected, setSelected] = useState(''),
    [action, setAction] = useState<'verify' | 'rotate'>('verify'),
    [policyId] = useState(crypto.randomUUID),
    [revision, setRevision] = useState(1),
    [notBefore, setNotBefore] = useState(Math.floor(Date.now() / 1000)),
    [expiresAt, setExpiresAt] = useState(Math.floor(Date.now() / 1000) + 3600),
    [lifetime, setLifetime] = useState(300),
    [policy, setPolicy] = useState<CredentialPolicy | null>(null),
    [policyReady, setPolicyReady] = useState(false),
    [result, setResult] = useState<CredentialOperation>(),
    [replaces, setReplaces] = useState(''),
    [original, setOriginal] = useState(''),
    [readId, setReadId] = useState(''),
    [versionDraft, setVersionDraft] = useState(''),
    [policyRead, setPolicyRead] = useState('')
  const binding = useRead(
      (signal) => r.client.binding(device, selected, signal),
      `${device}/${selected}`,
      !!selected,
    ),
    publication = useMutation(`${device}/credential-policy`),
    run = useMutation(`${device}/credential-run`),
    originalRun = useRead(
      (signal) => r.client.credentialOperation(device, readId, signal),
      `${device}/${readId}`,
      !!readId,
    ),
    readPolicy = useRead(
      (signal) => r.client.credentialPolicy(device, policyRead, signal),
      `${device}/${policyRead}`,
      !!policyRead,
    )
  async function publish() {
    const b = binding.data
    if (!b || b.account?.platform !== 'windows') return
    const body: CredentialPolicy = policy ?? {
      id: policyId,
      version: crypto.randomUUID(),
      revision,
      device,
      operation: {
        kind: action === 'rotate' ? 'rotate_rss_login' : 'verify_rss_login',
        binding: b.id,
        bindingGeneration: b.bindingGeneration,
        sid: b.account.sid,
      },
      enabled: true,
      notBefore,
      expiresAt,
      runLifetimeSeconds: lifetime,
    }
    setPolicy(body)
    const value = await publication.run((_id, signal) =>
      r.client.publishCredentialPolicy(device, body, signal),
    )
    if (value) {
      setPolicy(value)
      setPolicyReady(true)
    }
  }
  async function execute() {
    const b = binding.data
    if (!b || !policy) return
    const value = await run.run(
      (operationId, signal) =>
        r.client.requestCredential(
          device,
          {
            operationId,
            bindingId: b.id,
            bindingGeneration: b.bindingGeneration,
            policyVersion: policy.version,
            action,
            replaces: replaces || null,
          },
          signal,
        ),
      true,
    )
    if (value) setResult(value)
  }
  return (
    <section>
      <h2>凭据授权与轮换</h2>
      <Form layout="inline" onFinish={() => setSelected(bindingId)}>
        <Form.Item label="当前绑定 UUID">
          <Input value={bindingId} onChange={(e) => setBindingId(e.target.value)} />
        </Form.Item>
        <Button htmlType="submit" disabled={publication.locked || run.locked || !!policy}>
          读取绑定
        </Button>
      </Form>
      <ReadState {...binding} />
      <Facts value={binding.data} />
      <Form layout="vertical" disabled={publication.locked || run.locked || !!policy}>
        <Form.Item label="动作">
          <Select
            value={action}
            onChange={setAction}
            options={[
              { value: 'verify', label: '核验原恢复材料' },
              { value: 'rotate', label: '轮换 RSS Login 恢复材料' },
            ]}
          />
        </Form.Item>
        <Form.Item label="策略下一修订">
          <InputNumber min={1} value={revision} onChange={(v) => setRevision(v ?? 1)} />
        </Form.Item>
        <Form.Item label="授权开始时间（UNIX 秒）">
          <InputNumber value={notBefore} onChange={(v) => setNotBefore(v ?? 0)} />
        </Form.Item>
        <Form.Item label="授权结束时间（UNIX 秒）">
          <InputNumber value={expiresAt} onChange={(v) => setExpiresAt(v ?? 0)} />
        </Form.Item>
        <Form.Item label="单次运行最长秒数">
          <InputNumber min={1} value={lifetime} onChange={(v) => setLifetime(v ?? 300)} />
        </Form.Item>
        <Form.Item label="原运行 UUID（核验或替代时填写）">
          <Input value={replaces} onChange={(e) => setReplaces(e.target.value)} />
        </Form.Item>
      </Form>
      <Button
        disabled={publication.locked || !!policy || binding.data?.account?.platform !== 'windows'}
        onClick={() => void publish()}
      >
        明确发布凭据授权版本
      </Button>
      <WriteStatus state={publication.state} locator={false} />
      {policy && (
        <>
          <p>原凭据授权版本：{policy.version}</p>
          <Button
            onClick={() =>
              void publication
                .query(
                  (_id, signal) => r.client.credentialPolicy(device, policy.version, signal),
                  () => true,
                )
                .then((value) => {
                  if (value) {
                    setPolicy(value)
                    setPolicyReady(true)
                  }
                })
            }
          >
            读取原授权版本
          </Button>
          <Facts value={policy} />
          <Button
            disabled={!policyReady || run.locked || !binding.data}
            onClick={() => void execute()}
          >
            明确发起凭据操作
          </Button>
        </>
      )}
      <WriteStatus
        state={run.state}
        query={() =>
          run
            .query((id, signal) => r.client.credentialOperation(device, id, signal))
            .then(setResult)
        }
      />
      <Facts value={result} />
      <Form layout="inline" onFinish={() => setReadId(original)}>
        <Form.Item label="原凭据操作 UUID">
          <Input value={original} onChange={(e) => setOriginal(e.target.value)} />
        </Form.Item>
        <Button htmlType="submit">读取原凭据操作</Button>
      </Form>
      <ReadState {...originalRun} />
      <Facts value={originalRun.data} />
      <Form layout="inline" onFinish={() => setPolicyRead(versionDraft)}>
        <Form.Item label="已有凭据授权版本 UUID">
          <Input value={versionDraft} onChange={(e) => setVersionDraft(e.target.value)} />
        </Form.Item>
        <Button htmlType="submit">读取已有授权版本</Button>
      </Form>
      <ReadState {...readPolicy} />
      <Facts value={readPolicy.data} />
      <p>受理、投递、应用、核对中及已替代分别呈现；恢复材料轮换不改变磁盘恢复材料。</p>
    </section>
  )
}
