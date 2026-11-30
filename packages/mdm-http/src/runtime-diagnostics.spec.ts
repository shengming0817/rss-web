import { expect, it, vi } from 'vitest'
import type { HttpTransport, RequestOptions } from '@rss/api/mdm'
import { createRuntimeDiagnosticsAdapter } from './runtime-diagnostics'
it('reads current owner observations through the injected executor and preserves absent observations', async () => {
  const value = {
    alive: true,
    ready: false,
    channels: [],
    components: [
      {
        name: 'scope',
        mounted: false,
        health: 'unknown',
        readiness: 'not_applicable',
        reasons: [],
      },
    ],
    firstUse: { access: 'forbidden' },
  }
  const request = vi.fn(async (input: RequestOptions<unknown>) => input.decode(value)),
    adapter = createRuntimeDiagnosticsAdapter(
      { request } as unknown as HttpTransport,
      '11111111-1111-4111-8111-111111111111',
    )
  const controller = new AbortController(),
    snapshot = await adapter.snapshot(controller.signal)
  expect(snapshot.components[0]).toMatchObject({
    mounted: false,
    queues: [],
    progress: null,
    runner: null,
    dispatch: null,
  })
  expect(snapshot.firstUse).toEqual({ access: 'forbidden' })
  expect(request).toHaveBeenCalledWith(
    expect.objectContaining({
      path: '/api/v1/tenants/{tenant}/runtime/diagnostics',
      signal: controller.signal,
    }),
  )
})

it.each(['commit_unknown', 'rollback_failed'])(
  'preserves the exact relay reason %s independently of recovery and readiness',
  async (reason) => {
    const phases = [
      { name: 'recovery', state: 'healthy' },
      { name: 'relay', state: 'failed', reason },
    ]
    const request = vi.fn(async (input: RequestOptions<unknown>) =>
      input.decode({
        alive: true,
        ready: false,
        channels: [],
        components: [
          {
            name: 'device_control',
            mounted: true,
            health: 'degraded',
            readiness: 'not_ready',
            reasons: [reason],
            phases,
          },
        ],
      }),
    )
    const adapter = createRuntimeDiagnosticsAdapter(
      { request } as unknown as HttpTransport,
      '11111111-1111-4111-8111-111111111111',
    )
    const snapshot = await adapter.snapshot()
    expect(snapshot.ready).toBe(false)
    expect(snapshot.components[0]).toMatchObject({
      health: 'degraded',
      readiness: 'not_ready',
      reasons: [reason],
      phases,
    })
  },
)
