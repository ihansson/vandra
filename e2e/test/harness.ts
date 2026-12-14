/**
 * Running the example project the way a person does: a copy of
 * examples/hosted in a temporary folder, with the real `vandra` CLI and the
 * real app started as child processes. Only the environment differs between
 * modes, never a file of the project.
 */
import { type ChildProcess, spawn } from 'node:child_process'
import { cp, mkdtemp, rm, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import pg from 'pg'

export const ROOT = path.resolve(fileURLToPath(new URL('../..', import.meta.url)))
export const EXAMPLE = path.join(ROOT, 'examples', 'hosted')
const CLI = path.join(ROOT, 'packages', 'vandra', 'bin', 'vandra.js')

/** What the copy leaves out: dependencies are linked, and anything a run made stays behind. */
const SKIP = new Set(['node_modules', '.vandra', 'data', '.turbo'])

/** A fresh copy of the example project, sharing its installed dependencies. */
export async function copyProject(): Promise<{ dir: string; remove(): Promise<void> }> {
  const base = await mkdtemp(path.join(tmpdir(), 'vandra-e2e-'))
  const dir = path.join(base, 'site')
  await cp(EXAMPLE, dir, {
    recursive: true,
    filter: (source) => !SKIP.has(path.basename(source)) || path.dirname(source) !== EXAMPLE,
  })
  await symlink(path.join(EXAMPLE, 'node_modules'), path.join(dir, 'node_modules'), 'dir')
  return { dir, remove: () => rm(base, { recursive: true, force: true }) }
}

/** The environment of a child: this one's, without anything a test run or a developer's shell set for Vandra. */
function childEnv(env: Record<string, string>): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = { ...process.env }
  for (const name of Object.keys(out))
    if (/^(DATABASE_URL|VANDRA_|GITHUB_|S3_|PORT$|HOST$|NODE_OPTIONS$|VITEST)/.test(name)) delete out[name]
  return { ...out, NO_COLOR: '1', ...env }
}

export interface Ran {
  code: number | null
  stdout: string
  stderr: string
}

/** Run one `vandra` command in `cwd` to its end. */
export function vandra(cwd: string, args: string[], env: Record<string, string> = {}): Promise<Ran> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [CLI, ...args], { cwd, env: childEnv(env) })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', (chunk) => (stdout += chunk))
    child.stderr.on('data', (chunk) => (stderr += chunk))
    child.on('error', reject)
    child.on('close', (code) => resolve({ code, stdout, stderr }))
  })
}

/** Run a `vandra` command and fail with its output unless it exits 0. */
export async function vandraOk(cwd: string, args: string[], env: Record<string, string> = {}): Promise<Ran> {
  const ran = await vandra(cwd, args, env)
  if (ran.code !== 0)
    throw new Error(`vandra ${args.join(' ')} exited ${ran.code}\n${ran.stdout}\n${ran.stderr}`)
  return ran
}

export interface Running {
  /** The origin the process answers at, such as http://127.0.0.1:4567. */
  readonly origin: string
  output(): string
  stop(): Promise<void>
}

/**
 * Start a long-running process and wait until it prints an address. A
 * process that exits first, or prints nothing for 90 seconds, fails the test
 * with what it printed.
 */
export function startProcess(
  cwd: string,
  args: string[],
  env: Record<string, string>,
  ready: RegExp,
): Promise<Running> {
  const child: ChildProcess = spawn(process.execPath, args, { cwd, env: childEnv(env) })
  let output = ''
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      child.kill('SIGKILL')
      reject(new Error(`Nothing listening after 90 seconds.\n${output}`))
    }, 90_000)
    const exited = new Promise<void>((done) => child.once('close', () => done()))
    const onExit = (code: number | null) => {
      clearTimeout(timer)
      reject(new Error(`The process exited (${code}) before it was ready.\n${output}`))
    }
    child.once('exit', onExit)
    const onData = (chunk: Buffer) => {
      output += chunk
      const match = ready.exec(output)
      if (!match) return
      clearTimeout(timer)
      child.off('exit', onExit)
      resolve({
        origin: new URL(match[1]!).origin,
        output: () => output,
        async stop() {
          if (child.exitCode !== null || child.signalCode !== null) return
          child.kill('SIGTERM')
          const killer = setTimeout(() => child.kill('SIGKILL'), 10_000)
          await exited
          clearTimeout(killer)
        },
      })
    }
    child.stdout!.on('data', onData)
    child.stderr!.on('data', onData)
  })
}

/** `vandra dev` or `vandra start`, waiting for "Vandra is running at <url>". */
export function startVandra(
  cwd: string,
  command: 'dev' | 'start',
  env: Record<string, string>,
): Promise<Running> {
  return startProcess(cwd, [CLI, command], env, /Vandra is running at (http:\/\/\S+)/)
}

/** The example's own app (mode D), waiting for "Site <url>". */
export function startApp(cwd: string, env: Record<string, string>): Promise<Running> {
  return startProcess(cwd, [path.join('src', 'app.ts')], env, /Site\s+(http:\/\/\S+)/)
}

/** The real Postgres server the suite may use, from VANDRA_TEST_POSTGRES_URL. */
export const POSTGRES_URL = process.env.VANDRA_TEST_POSTGRES_URL || undefined

/** A new, empty database on that server, dropped again by `drop`. */
export async function freshDatabase(serverUrl: string): Promise<{ url: string; drop(): Promise<void> }> {
  const name = `vandra_e2e_${process.pid}_${Date.now().toString(36)}_${Math.floor(Math.random() * 1e6)}`
  const admin = new pg.Client({ connectionString: serverUrl })
  await admin.connect()
  await admin.query(`CREATE DATABASE ${name}`)
  await admin.end()
  const url = new URL(serverUrl)
  url.pathname = `/${name}`
  return {
    url: url.toString(),
    async drop() {
      const client = new pg.Client({ connectionString: serverUrl })
      await client.connect()
      await client.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`)
      await client.end()
    },
  }
}
