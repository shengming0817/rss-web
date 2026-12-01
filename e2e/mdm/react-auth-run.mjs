// Build this checkout, then consume a disposable real backend through HTTPS Chromium.
import { executeBounded } from '../identity/process.mjs'
import { resolve, dirname, basename } from 'node:path'
import { fileURLToPath } from 'node:url'
import process from 'node:process'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import assert from 'node:assert/strict'
const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..'),
  backend = process.env.MDM_REACT_BACKEND
assert.ok(backend, 'MDM_REACT_BACKEND must point to an rss-mdm checkout')
process.env.MDM_REACT_BACKEND = resolve(backend)
let active,
  pairedDirectory,
  interrupted = false,
  backendStarted = false,
  phase = 'build'
for (const signal of ['SIGINT', 'SIGTERM'])
  process.on(signal, () => {
    interrupted = true
    if (phase !== 'cleanup') active?.()
  })
async function run(command, args, cwd, timeoutMs) {
  if (interrupted && phase !== 'cleanup') throw new Error('interrupted')
  const result = await executeBounded(command, args, {
    cwd,
    env: process.env,
    timeoutMs,
    // Let build_run finish its own five-second process-group cancellation first.
    graceMs: phase === 'cleanup' ? 5000 : 10000,
    stdio: ['ignore', 'inherit', 'inherit'],
    onChild: (_child, terminate) => {
      active = terminate
      if (interrupted && phase !== 'cleanup') terminate()
    },
    onRelease: () => {
      active = undefined
    },
  })
  if (interrupted && phase !== 'cleanup') throw new Error('interrupted')
  if (result.timedOut) throw new Error('timeout')
  if (result.status !== 0) throw new Error('exit')
}
try {
  await run('pnpm', ['build:mdm'], root, 600000)
  phase = 'backend'
  backendStarted = true
  await run(
    'python3',
    ['hack/build_run.py', '--', 'python3', resolve(root, 'e2e/mdm/react-auth-fixture.py'), root],
    resolve(backend),
    3600000,
  )
  phase = 'platform-sso'
  pairedDirectory = mkdtempSync('/tmp/rss-psso-')
  await run(
    'python3',
    [
      'hack/build_run.py',
      '--',
      'python3',
      resolve(root, 'e2e/mdm/platform-sso-fixture.py'),
      pairedDirectory,
    ],
    resolve(backend),
    3000000,
  )
} catch (error) {
  console.error(JSON.stringify({ phase, result: 'failed', classification: error.message }))
  process.exitCode = 1
} finally {
  if (backendStarted) {
    // The old build runner has closed before a fresh lease owns reset. Its 5-second
    // cancellation window cannot kill this separately bounded cleanup invocation.
    phase = 'cleanup'
    const groups = ['react-auth-browser']
    if (pairedDirectory && existsSync(resolve(pairedDirectory, 'host.sock'))) {
      const prefix = 'browser-' + basename(pairedDirectory).toLowerCase()
      for (const group of [prefix + '-installed', prefix])
        if (existsSync(resolve(backend, 'artifacts/dev-environment', group))) groups.push(group)
    }
    for (const group of groups) {
      try {
        await run(
          'python3',
          [
            'hack/build_run.py',
            '--',
            'python3',
            'hack/dev_environment.py',
            'reset',
            '--group',
            group,
          ],
          resolve(backend),
          180000,
        )
        console.log(JSON.stringify({ phase, group, result: 'passed' }))
      } catch (error) {
        console.error(
          JSON.stringify({
            phase,
            group,
            result: 'failed',
            classification: error.message,
            recoveryDirectory: resolve(backend, 'artifacts/dev-environment', group),
          }),
        )
        process.exitCode = 1
      }
    }
    if (pairedDirectory) rmSync(pairedDirectory, { force: true, recursive: true })
  }
}
