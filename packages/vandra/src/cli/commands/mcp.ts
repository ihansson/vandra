/**
 * `vandra mcp` (spec sections 07 and 10): the MCP server over stdio for a
 * coding agent working in the project. Stdout carries the protocol, so this
 * command writes nothing else to it.
 *
 * A coding agent edits `schema.ts` and expects `schema_get` and the tool
 * descriptions to follow. So the command watches the project's code files
 * and, at the first request after a change, loads the config again and
 * swaps in a new host. If the config no longer loads, every request says so
 * until it is fixed, rather than answering from the old schema.
 */
import { type FSWatcher, watch } from 'node:fs'
import path from 'node:path'
import { type Actor, createHost, type Host, VandraError } from '@vandracms/core'
import { serveStdio } from '@vandracms/mcp'
import { describeError } from '../io.js'
import { configFrom, importConfigModule, type ModuleImporter, type Project } from '../project.js'

/** Files whose change may change the schema. Content is JSON, so JSON is left out. */
const CODE = /\.(?:[cm]?[jt]s|[jt]sx)$/
/** Folders that hold no schema code, or change all the time. */
const SKIPPED = new Set([
  'node_modules',
  '.git',
  '.vandra',
  'dist',
  'build',
  '.next',
  '.astro',
  '.svelte-kit',
])
/**
 * How long a replaced host stays open for calls that were already running
 * on it. Calls are short, and the old host is only a store kept open.
 */
const RETIRE_AFTER_MS = 30_000

export interface McpOptions {
  actor: Actor
  importModule?: ModuleImporter
  /** Watch the project for changes. Default true. Tests turn it off and call `changed()`. */
  watch?: boolean
  /** For tests. Default the process's own. */
  stdin?: NodeJS.ReadableStream
  stdout?: NodeJS.WritableStream
}

export interface McpSession {
  /** Resolves when the agent closes the connection or stdin ends. */
  closed: Promise<void>
  /** Mark the config as changed, as the watcher does. */
  changed(): void
  /** The host requests are answered from now. */
  current(): Promise<Host>
  /** Stop watching and close every host. */
  close(): Promise<void>
}

/** Whether a changed path, relative to the project, can hold schema code. */
export function isSchemaCode(relative: string): boolean {
  if (!CODE.test(relative)) return false
  return !relative.split(/[\\/]/).some((segment) => SKIPPED.has(segment))
}

/** Serve until the agent closes the connection or stdin ends. */
export async function mcp(project: Project, host: Host, options: McpOptions): Promise<McpSession> {
  const importModule = options.importModule ?? importConfigModule
  const name = path.basename(project.configFile)
  let live = host
  let dirty = false
  let failure: VandraError | undefined
  let reloading: Promise<Host> | undefined
  const retired = new Map<Host, NodeJS.Timeout>()
  let onReload: (() => void) | undefined

  function retire(old: Host): void {
    const timer = setTimeout(() => {
      retired.delete(old)
      void old.close().catch(() => {})
    }, RETIRE_AFTER_MS)
    timer.unref()
    retired.set(old, timer)
  }

  async function reload(): Promise<Host> {
    dirty = false
    try {
      const config = configFrom(await importModule(project.configFile), project.configFile)
      const next = createHost(config, { mode: 'local', localActor: options.actor })
      failure = undefined
      retire(live)
      live = next
      onReload?.()
      return next
    } catch (error) {
      failure = new VandraError(
        'invalid_schema',
        `${name} no longer loads, so the MCP server cannot answer from the current schema: ${describeError(error)}. Fix the file and call again; the server picks up the change without a restart.`,
      )
      throw failure
    }
  }

  async function current(): Promise<Host> {
    if (reloading) return reloading
    if (dirty) {
      reloading = reload().finally(() => {
        reloading = undefined
      })
      return reloading
    }
    if (failure) throw failure
    return live
  }

  let watcher: FSWatcher | undefined
  if (options.watch ?? true) {
    try {
      watcher = watch(project.dir, { recursive: true }, (_event, file) => {
        if (file && isSchemaCode(file.toString())) dirty = true
      })
      watcher.on('error', () => {})
      watcher.unref()
    } catch {
      // Without recursive watching, at least notice the config file itself.
      watcher = watch(project.configFile, () => {
        dirty = true
      })
      watcher.unref()
    }
  }

  const server = await serveStdio(current, {
    root: project.dir,
    ...(options.stdin ? { stdin: options.stdin } : {}),
    ...(options.stdout ? { stdout: options.stdout } : {}),
  })
  onReload = () => {
    void server.toolsChanged().catch(() => {})
  }

  const closed = new Promise<void>((resolve) => {
    const previous = server.server.onclose
    server.server.onclose = () => {
      previous?.()
      resolve()
    }
    // The SDK's stdio transport does not notice stdin ending. Once it has
    // ended and every call in flight has answered, nothing is left for the
    // event loop to do, which is when Node emits beforeExit.
    process.once('beforeExit', () => resolve())
  })

  let closing: Promise<void> | undefined
  const close = () => {
    closing ??= (async () => {
      watcher?.close()
      await server.close().catch(() => {})
      for (const [old, timer] of retired) {
        clearTimeout(timer)
        await old.close().catch(() => {})
      }
      retired.clear()
      await live.close()
    })()
    return closing
  }

  return {
    closed: closed.then(close),
    changed: () => {
      dirty = true
    },
    current,
    close,
  }
}
