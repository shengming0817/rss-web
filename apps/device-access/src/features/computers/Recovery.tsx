import { useEffect, useRef, useState } from 'react'
import { Button, Form, Input, InputNumber, Modal, Select } from 'antd'
import type { CredentialOperation, CredentialPolicy, Material } from '@rss/device-access/model'
import { identityKey, useDa } from '../../context'
import { useRead } from '../../services/read'
import { useMutation } from '../../services/mutation'
import { Catalog, PurposeProof } from '../../ui/management'
import { DetailList, ReadState, WriteStatus } from '../../ui/common'
import { utc } from '../../services/status'
import { BindingDetails } from './Bindings'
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
    [selected, setSelected] = useState<{ id: string; version: number } | null>(null),
    [materialId, setMaterialId] = useState(''),
    [materialVersion, setMaterialVersion] = useState(1)
  return (
    <>
      <h2>恢复材料</h2>
      <Form
        layout="inline"
        onFinish={() => setSelected({ id: materialId.toLowerCase(), version: materialVersion })}
      >
        <Form.Item label="精确材料 UUID" htmlFor="da-material-id">
          <Input
            id="da-material-id"
            value={materialId}
            onChange={(e) => setMaterialId(e.target.value)}
          />
        </Form.Item>
        <Form.Item label="精确材料版本" htmlFor="da-material-version">
          <InputNumber
            id="da-material-version"
            min={1}
            precision={0}
            value={materialVersion}
            onChange={(v) => setMaterialVersion(v ?? 1)}
          />
        </Form.Item>
        <Button
          htmlType="submit"
          disabled={!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(materialId)}
        >
          打开精确材料披露
        </Button>
      </Form>
      <p>已知材料 UUID 和版本可直接披露；材料目录需要独立的资产读取权限。</p>
      <Catalog
        label="恢复材料目录"
        required={['id', 'version']}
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
    [metadata, setMetadata] = useState<Material>(),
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
      document.removeEventListener('visibilitychange', hidden)
      window.removeEventListener('pagehide', clear)
    }
  }, [r, identity])
  async function reveal(recover = false) {
    if (document.hidden) return
    setSecret('')
    if (!recover && !op.state.prepared) {
      op.prepare(() => {})
      return
    }
    const version = epoch.current
    const work = (id: string, signal: AbortSignal) =>
      r.security.authorized(id, signal, () =>
        r.client.reveal(device, material.id, material.version, id, signal),
      )
    const value = recover ? await op.query(work, () => true) : await op.run(work)
    if (value) await r.security.cancel().catch(() => undefined)
    if (
      value &&
      version === epoch.current &&
      identity === identityKey(r.session) &&
      Date.now() / 1000 < (op.state.proofExpiresAt ?? 0) &&
      !document.hidden
    ) {
      setMetadata(value.material)
      setSecret(value.secret)
      clearTimeout(timer.current)
      timer.current = setTimeout(
        () => setSecret(''),
        Math.max(0, Math.min(30000, (op.state.proofExpiresAt ?? 0) * 1000 - Date.now())),
      )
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
      {op.state.state === 'unknown' && (
        <>
          <Button
            disabled={!op.state.proofExpiresAt || op.state.proofExpiresAt <= Date.now() / 1000}
            onClick={() => void reveal(true)}
          >
            使用原操作与原用途证明恢复披露
          </Button>
          <p>
            仅可在原用途证明有效期间找回原明文；证明失效或取消后，原披露无法恢复。关闭面板保留原结果未知。
          </p>
        </>
      )}
      {secret && (
        <div role="status">
          <code>{secret}</code>
          <Button onClick={() => setSecret('')}>立即清除明文</Button>
        </div>
      )}
      {metadata && (
        <DetailList
          rows={[
            ['材料', metadata.id],
            ['版本', metadata.version],
            ['托管', metadata.escrowed ? '已托管' : '未托管'],
            ['有效性', materialStates[metadata.validity]],
            ['失效时间', metadata.invalidatedAt === null ? undefined : utc(metadata.invalidatedAt)],
          ]}
        />
      )}
    </Modal>
  )
}
const terminalCredentialStates = new Set(['applied', 'unchanged', 'superseded', 'retired'])
function CredentialRotation({ device }: { device: string }) {
  const r = useDa(),
    [bindingDraft, setBindingDraft] = useState(''),
    [selected, setSelected] = useState(''),
    [action, setAction] = useState<'verify' | 'rotate'>('verify'),
    [policyId, setPolicyId] = useState<string>(() => crypto.randomUUID()),
    [base, setBase] = useState<CredentialPolicy | null>(null),
    [submitted, setSubmitted] = useState<CredentialPolicy | null>(null),
    [confirmed, setConfirmed] = useState<CredentialPolicy | null>(null),
    [notBefore, setNotBefore] = useState(Math.floor(Date.now() / 1000)),
    [expiresAt, setExpiresAt] = useState(Math.floor(Date.now() / 1000) + 3600),
    [lifetime, setLifetime] = useState(300),
    [replaces, setReplaces] = useState(''),
    [result, setResult] = useState<CredentialOperation>(),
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
    run = useMutation(`${device}/credential-run/${selected}`),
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
  const expected =
    publication.state.receipt?.kind === 'credential_policy' ? publication.state.receipt : null
  const loginOperation = (value: CredentialPolicy) =>
    value.operation.kind === 'rotate_rss_login' || value.operation.kind === 'verify_rss_login'
      ? value.operation
      : null
  const eligible =
    confirmed &&
    binding.data &&
    loginOperation(confirmed)?.binding === binding.data.id &&
    loginOperation(confirmed)?.bindingGeneration === binding.data.bindingGeneration &&
    loginOperation(confirmed)?.kind ===
      (action === 'rotate' ? 'rotate_rss_login' : 'verify_rss_login')
  function selectPolicy(value: CredentialPolicy) {
    const operation = loginOperation(value)
    if (!operation) return
    setConfirmed(value)
    setBase(value)
    setSubmitted(null)
    setPolicyId(value.id)
    if (selected !== operation.binding) setReplaces('')
    setSelected(operation.binding)
    setBindingDraft(operation.binding)
    setAction(operation.kind === 'rotate_rss_login' ? 'rotate' : 'verify')
  }
  async function publish() {
    const b = binding.data
    if (!b || b.account?.platform !== 'windows') return
    const body: CredentialPolicy = {
      id: policyId,
      version: crypto.randomUUID(),
      revision: (base?.revision ?? 0) + 1,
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
    setSubmitted(body)
    const value = await publication.run((_id, signal) => {
      publication.remember({
        kind: 'credential_policy',
        object: body.id,
        version: body.version,
        revision: body.revision,
      })
      return r.client.publishCredentialPolicy(device, body, signal)
    })
    if (value) {
      setConfirmed(value)
      setBase(value)
    }
  }
  async function recoverPolicy() {
    if (!expected) return
    const value = await publication.query(
      async (_id, signal) => {
        const value = await r.client.credentialPolicy(device, expected.version, signal)
        if (value.id !== expected.object || value.revision !== expected.revision)
          throw new Error('Wrong original credential authorization')
        return value
      },
      () => true,
    )
    if (value) selectPolicy(value)
  }
  async function execute() {
    const b = binding.data
    if (!b || !confirmed || !eligible) return
    const body = {
      bindingId: b.id,
      bindingGeneration: b.bindingGeneration,
      policyVersion: confirmed.version,
      action,
      replaces: replaces || null,
    }
    const value = await run.run((operationId, signal) => {
      run.remember({
        kind: 'credential_run',
        object: b.id,
        policyVersion: confirmed.version,
        bindingGeneration: b.bindingGeneration,
        action,
      })
      return r.client.requestCredential(device, { operationId, ...body }, signal)
    }, true)
    if (value) setResult(value)
  }
  async function queryRun(next?: 'verify' | 'rotate') {
    const expected = run.state.receipt
    if (expected?.kind !== 'credential_run') return
    const value = await run.query(
      async (operationId, signal) => {
        const value = await r.client.credentialOperation(device, operationId, signal)
        if (
          value.request.bindingId !== expected.object ||
          value.request.bindingGeneration !== expected.bindingGeneration ||
          value.request.policyVersion !== expected.policyVersion ||
          value.request.action !== expected.action
        )
          throw new Error('Wrong original credential execution')
        return value
      },
      (value) =>
        terminalCredentialStates.has(value.state) ||
        (!!next && value.state === 'accepted') ||
        (next === 'verify' && value.state === 'pending_application'),
    )
    if (!value) return
    setResult(value)
    if (terminalCredentialStates.has(value.state)) setReplaces('')
    if (next && run.state.state === 'idle') {
      setReplaces(
        ['accepted', 'pending_application'].includes(value.state) ? value.request.operationId : '',
      )
      setAction(next)
      setConfirmed(null)
      setSubmitted(null)
      // A replacement gets its own authorization; publishing it must not revoke the original run's policy.
      setBase(null)
      setPolicyId(crypto.randomUUID())
    }
  }
  function editAuthorization(nextAction = action) {
    setAction(nextAction)
    setConfirmed(null)
    setSubmitted(null)
  }
  return (
    <section>
      <h2>凭据授权与轮换</h2>
      <Form layout="inline" onFinish={() => setSelected(bindingDraft.toLowerCase())}>
        <Form.Item label="当前绑定 UUID" htmlFor="da-credential-binding">
          <Input
            id="da-credential-binding"
            value={bindingDraft}
            onChange={(event) => setBindingDraft(event.target.value)}
          />
        </Form.Item>
        <Button
          htmlType="submit"
          disabled={publication.locked || run.locked || !!submitted || !!confirmed}
        >
          读取绑定
        </Button>
      </Form>
      <ReadState {...binding} />
      <BindingDetails binding={binding.data} />
      <Form
        layout="vertical"
        disabled={publication.locked || run.locked || !!submitted || !!confirmed}
      >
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
        <p>
          策略 {policyId} · 下一修订 {(base?.revision ?? 0) + 1}
        </p>
        <Form.Item label="授权开始时间（UNIX 秒）">
          <InputNumber
            precision={0}
            value={notBefore}
            onChange={(value) => setNotBefore(value ?? 0)}
          />
        </Form.Item>
        <Form.Item label="授权结束时间（UNIX 秒）">
          <InputNumber
            precision={0}
            value={expiresAt}
            onChange={(value) => setExpiresAt(value ?? 0)}
          />
        </Form.Item>
        <Form.Item label="单次运行最长秒数">
          <InputNumber
            precision={0}
            min={60}
            max={604800}
            value={lifetime}
            onChange={(value) => setLifetime(value ?? 300)}
          />
        </Form.Item>
      </Form>
      <Button
        disabled={
          publication.locked ||
          run.locked ||
          !!submitted ||
          !!confirmed ||
          binding.data?.account?.platform !== 'windows'
        }
        onClick={() => void publish()}
      >
        明确发布凭据授权版本
      </Button>
      <WriteStatus state={publication.state} locator={false} />
      {expected && (
        <>
          <p>原凭据授权版本：{expected.version}</p>
          <Button
            disabled={publication.state.state === 'busy'}
            onClick={() => void recoverPolicy()}
          >
            读取原授权版本
          </Button>
        </>
      )}
      {submitted && !confirmed && publication.state.state === 'idle' && (
        <Button onClick={() => setSubmitted(null)}>修改被拒绝的授权草稿</Button>
      )}
      {confirmed && (
        <>
          <PolicyDetails policy={confirmed} />
          <Button disabled={!eligible || run.locked} onClick={() => void execute()}>
            明确发起凭据操作
          </Button>
          <Button disabled={run.locked || publication.locked} onClick={() => editAuthorization()}>
            基于此版本编辑下一修订
          </Button>
        </>
      )}
      <Form.Item label="原运行 UUID（核验或替代时填写）" htmlFor="da-credential-replaces">
        <Input
          id="da-credential-replaces"
          disabled={run.locked}
          value={replaces}
          onChange={(event) => setReplaces(event.target.value)}
        />
      </Form.Item>
      <WriteStatus state={run.state} query={() => void queryRun()} />
      {result && <CredentialResult operation={result} />}
      {result && (
        <>
          <Button
            disabled={
              run.state.state === 'busy' ||
              !['accepted', 'pending_application', ...terminalCredentialStates].includes(
                result.state,
              )
            }
            onClick={() => void queryRun('verify')}
          >
            读取原回执并准备核验
          </Button>
          {(result.state === 'accepted' || terminalCredentialStates.has(result.state)) && (
            <Button disabled={run.state.state === 'busy'} onClick={() => void queryRun('rotate')}>
              读取原回执并准备后续轮换
            </Button>
          )}
        </>
      )}
      <Form layout="inline" onFinish={() => setReadId(original.toLowerCase())}>
        <Form.Item label="原凭据操作 UUID" htmlFor="da-credential-original">
          <Input
            id="da-credential-original"
            value={original}
            onChange={(event) => setOriginal(event.target.value)}
          />
        </Form.Item>
        <Button htmlType="submit">读取原凭据操作</Button>
      </Form>
      <ReadState {...originalRun} />
      {originalRun.data && <CredentialResult operation={originalRun.data} />}
      <Form layout="inline" onFinish={() => setPolicyRead(versionDraft.toLowerCase())}>
        <Form.Item label="已有凭据授权版本 UUID" htmlFor="da-existing-credential-version">
          <Input
            id="da-existing-credential-version"
            value={versionDraft}
            onChange={(event) => setVersionDraft(event.target.value)}
          />
        </Form.Item>
        <Button htmlType="submit">读取已有授权版本</Button>
      </Form>
      <ReadState {...readPolicy} />
      {readPolicy.data && <PolicyDetails policy={readPolicy.data} />}
      {readPolicy.data && loginOperation(readPolicy.data) && (
        <Button
          disabled={publication.locked || run.locked}
          onClick={() => selectPolicy(readPolicy.data!)}
        >
          使用已核对授权版本
        </Button>
      )}
      <p>授权、受理、应用和核对中分别呈现；后端仍会核验原运行是否可以替代。</p>
    </section>
  )
}

const materialStates = {
  unverified: '待核验',
  verified: '已核验',
  unknown: '未知',
  superseded: '已替代',
  revoked: '已撤销',
}
const credentialStates = {
  accepted: '已受理',
  pending_application: '待设备应用',
  reconciling: '核对中',
  superseded: '已替代',
  unchanged: '未发生变更',
  retired: '已退役',
  applied: '已应用',
}
const policyKinds = {
  rotate_rss_login: '轮换 RSS Login',
  verify_rss_login: '核验 RSS Login',
  collect_bitlocker: '采集 BitLocker',
  verify_bitlocker: '核验 BitLocker',
  rotate_bitlocker: '轮换 BitLocker',
  rotate_local_administrator: '轮换本地管理员凭据',
  verify_local_administrator: '核验本地管理员凭据',
}

function PolicyDetails({ policy }: { policy: CredentialPolicy }) {
  const { operation } = policy
  return (
    <DetailList
      rows={[
        ['授权', policy.id],
        ['授权版本', policy.version],
        ['修订', policy.revision],
        ['用途', policyKinds[operation.kind]],
        ['是否启用', policy.enabled ? '已启用' : '已停用'],
        ['生效时间', utc(policy.notBefore)],
        ['到期时间', utc(policy.expiresAt)],
        ['单次运行有效期（秒）', policy.runLifetimeSeconds],
        ['绑定', 'binding' in operation ? operation.binding : undefined],
        ['绑定代际', 'bindingGeneration' in operation ? operation.bindingGeneration : undefined],
      ]}
    />
  )
}

function CredentialResult({ operation }: { operation: CredentialOperation }) {
  const { request, receipt } = operation
  return (
    <DetailList
      rows={[
        ['原操作', request.operationId],
        ['操作', request.action === 'rotate' ? '轮换' : '核验'],
        ['结果', credentialStates[operation.state]],
        ['设备接收时间', utc(operation.receivedAt)],
        ['绑定', request.bindingId],
        ['绑定代际', request.bindingGeneration],
        ['授权版本', request.policyVersion],
        ['材料', receipt?.material],
        ['材料版本', receipt?.version],
      ]}
    />
  )
}
