import { randomBytes } from 'node:crypto'
import { lstat, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import process from 'node:process'
import { checkDaCandidate } from '../../scripts/contract-source.mjs'
import { executeBounded } from '../identity/process.mjs'

const web = fileURLToPath(new URL('../../', import.meta.url))
const fixture = fileURLToPath(new URL('fixture.py', import.meta.url))
let active
let interrupted = false
let cleaning = false
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    interrupted = true
    process.exitCode = 1
    if (!cleaning) active?.()
  })
}

async function run(command, args, timeoutMs, env) {
  if (interrupted && !cleaning) throw new Error('interrupted')
  const result = await executeBounded(command, args, {
    cwd: web,
    env,
    timeoutMs,
    graceMs: 10000,
    stdio: ['ignore', 'inherit', 'inherit'],
    onChild: (_child, terminate) => {
      active = terminate
      if (interrupted && !cleaning) terminate()
    },
    onRelease: () => {
      active = undefined
    },
  })
  if (result.status !== 0 || result.timedOut || (interrupted && !cleaning))
    throw new Error(`${command} failed or was interrupted`)
}

async function cleanup(directory) {
  const name = basename(directory)
  if (
    dirname(directory) !== resolve(tmpdir()) ||
    !/^rss-web-da-[a-f0-9]{16}$/.test(name) ||
    !(await lstat(directory)).isDirectory() ||
    (await readFile(join(directory, 'owner'), 'utf8')) !== name
  )
    throw new Error('invalid DA recovery directory')
  cleaning = true
  await run('python3', ['-B', fixture, 'cleanup', directory], 150000)
  await rm(directory, { recursive: true, force: true })
}

try {
  const args = process.argv.slice(2)
  if (args[0] === '--cleanup' && args.length === 2) {
    await cleanup(resolve(args[1]))
  } else {
    const candidate = process.env.DEVICE_ACCESS_CANDIDATE
    if (args.length || !candidate)
      throw new Error('Set DEVICE_ACCESS_CANDIDATE to the DA release directory')
    const selected = resolve(candidate)
    const pin = await checkDaCandidate(join(selected, 'http-contract.json'))
    const directory = join(tmpdir(), 'rss-web-da-' + randomBytes(8).toString('hex'))
    await mkdir(directory, { mode: 0o700 })
    try {
      await writeFile(join(directory, 'owner'), basename(directory), { mode: 0o600 })
      await run('pnpm', ['build:device-access'], 600000, {
        ...process.env,
        RSS_DA_BUILD_DIR: join(directory, 'dist'),
      })
    } catch (error) {
      await rm(directory, { recursive: true, force: true })
      throw error
    }
    let failure
    try {
      await run('python3', ['-B', fixture, 'run', directory, selected, pin.sha256], 1200000)
    } catch (error) {
      failure = error
    }
    try {
      await cleanup(directory)
    } catch {
      throw new Error('cleanup-unconfirmed. Recovery directory ' + directory, { cause: failure })
    }
    if (failure) throw failure
    if (interrupted) throw new Error('interrupted')
    console.log(JSON.stringify({ candidate: pin.revision, contract: pin.sha256 }))
  }
} catch (error) {
  console.error(
    JSON.stringify({ journey: 'standalone-da', outcome: 'failed', classification: error.message }),
  )
  process.exitCode = 1
}
