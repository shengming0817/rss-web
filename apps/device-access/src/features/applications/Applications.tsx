import { useState, type ComponentType } from 'react'
import { Button, Descriptions, Modal } from 'antd'
import { QueryRows } from '@rss/core'
import { applicationColumns } from '@rss/device-access/client'
import type { Application } from '@rss/device-access/model'
import { useDa } from '../../context'
import { useDirectory } from '../../services/directory'
import { useRead } from '../../services/read'
import { DirectoryControls, ReadState } from '../../ui/common'

export interface ApplicationEditorProps {
  existing: Application | null
  close: () => void
  saved: () => void
}

export function Applications({
  editor: Editor,
}: {
  editor?: ComponentType<ApplicationEditorProps> | undefined
}) {
  const r = useDa(),
    [locator, setLocator] = useState<string | null>(null),
    [creating, setCreating] = useState(false)
  const writable = r.source === 'demo' && r.client.capabilities.applicationWrite.available
  function close() {
    setCreating(false)
    setLocator(null)
  }
  const directory = useDirectory(applicationColumns, 100, (query, signal) =>
    r.client.applications(query, signal),
  )
  const detail = useRead(
    (signal) => r.client.readApplication(locator!, signal),
    locator ?? '',
    !!locator,
  )
  return (
    <>
      <div className="da-toolbar">
        <h1>企业应用</h1>
        {Editor && (
          <Button
            disabled={!writable}
            onClick={() => {
              setLocator(null)
              setCreating(true)
            }}
          >
            添加企业 RP
          </Button>
        )}
      </div>
      <DirectoryControls directory={directory} />
      <ReadState {...directory} />
      <ReadState {...detail} />
      {directory.data && !directory.data.summaries && (
        <QueryRows
          items={directory.data.items}
          onOpen={(row) => {
            setCreating(false)
            setLocator(String(row['id']))
          }}
        />
      )}
      {directory.data?.summaries && (
        <div className="directory-results">
          <table>
            <thead>
              <tr>
                <th>RP ID</th>
                <th>启用</th>
                <th>Callback</th>
                <th>能力</th>
                <th>详情</th>
              </tr>
            </thead>
            <tbody>
              {directory.data.summaries.map((a) => (
                <tr key={a.id}>
                  <td>{a.id}</td>
                  <td>{a.enabled ? '是' : '否'}</td>
                  <td>{a.callback}</td>
                  <td>{a.capabilities.join(', ')}</td>
                  <td>
                    <Button
                      onClick={() => {
                        setCreating(false)
                        setLocator('rp:' + a.id)
                      }}
                    >
                      完整详情
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {Editor && (creating || detail.data) && (
        <Editor
          key={creating ? 'new' : detail.data!.id}
          existing={creating ? null : detail.data!}
          close={close}
          saved={() => void directory.reload()}
        />
      )}
      {!Editor && detail.data && (
        <Modal open title="企业 RP 完整详情（只读）" footer={null} onCancel={close}>
          <Descriptions column={1}>
            <Descriptions.Item label="RP ID">{detail.data.id}</Descriptions.Item>
            <Descriptions.Item label="版本">{detail.data.revision}</Descriptions.Item>
            <Descriptions.Item label="启用">{detail.data.enabled ? '是' : '否'}</Descriptions.Item>
            <Descriptions.Item label="Callback URL">{detail.data.callback}</Descriptions.Item>
            <Descriptions.Item label="目标指纹">{detail.data.targetFingerprint}</Descriptions.Item>
            <Descriptions.Item label="能力">
              {detail.data.capabilities.join(', ')}
            </Descriptions.Item>
          </Descriptions>
        </Modal>
      )}
    </>
  )
}
