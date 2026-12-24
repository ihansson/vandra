/**
 * The `vandra` command line (spec section 11). Each command is a thin layer
 * over the operations and the store: it loads `vandra.config.ts`, opens a
 * local host and prints what happened.
 */
import { parseArgs } from 'node:util'
import { createHost } from '@vandracms/core'
import { build } from './commands/build.js'
import { check } from './commands/check.js'
import { startDev } from './commands/dev.js'
import { exportCommand } from './commands/export.js'
import { importCommand } from './commands/import.js'
import { mcp } from './commands/mcp.js'
import { migrate } from './commands/migrate.js'
import { publish } from './commands/publish.js'
import { startHosted } from './commands/start.js'
import { token } from './commands/token.js'
import { typegen } from './commands/typegen.js'
import { describeError, Failed, type Io, processIo, UsageError } from './io.js'
import { loadProject, localActor, type ModuleImporter } from './project.js'
import type { StudioBuildLoader, StudioLoader } from './studio.js'

export { type ArchiveManifest, MANIFEST_FILE } from './archive.js'
export { type BuildOptions, build as runBuild, DEFAULT_STUDIO_OUT } from './commands/build.js'
export { type CheckReport, type Problem, printReport, runCheck } from './commands/check.js'
export { countDrafts, type DevServer, startDev } from './commands/dev.js'
export { runExport } from './commands/export.js'
export { runImport } from './commands/import.js'
export {
  diffLines,
  loadMigrations,
  MIGRATIONS_DIR,
  migrationFiles,
  printMigrateReport,
  runMigrateCommand,
} from './commands/migrate.js'
export { type PublishResult, runPublish } from './commands/publish.js'
export {
  DEFAULT_HOSTED_HOSTNAME,
  DEFAULT_HOSTED_PORT,
  type StartOptions,
  startHosted,
} from './commands/start.js'
export { DEFAULT_TYPES_FILE, generateTypes, typeIdentifier } from './commands/typegen.js'
export { Failed, type Io, UsageError } from './io.js'
export {
  CONFIG_FILES,
  findConfig,
  importConfigModule,
  loadProject,
  localActor,
  type Project,
} from './project.js'
export type { StudioBuildModule, StudioModule, StudioMount, StudioServeOptions } from './studio.js'

export const HELP = `vandra <command> [options]

Commands
  dev                  Start the API, MCP and the Studio when installed, on localhost
  start                Start the hosted server: API, MCP at /mcp and the Studio,
                       behind the config's auth plugins
  check                Validate the schema and every document. Exits 1 on errors
  publish <id...>      Publish the named drafts
  publish --all        Publish every draft that passes validation
  token create         Make an API token and print it once. Needs --name
  token list           List the API tokens, revoked ones included
  token revoke <id>    Stop a token working
  mcp                  Start the MCP server over stdio, for a coding agent
  export <dir>         Write every document and asset to a portable archive
  import <dir>         Load an archive into the configured store
  migrate              Run the content migrations in migrations/ that have not run
  typegen              Write vandra.types.d.ts from the schema, for a frontend
                       that cannot import the schema
  build                Build the Studio to static files, with the Studio
                       plugins in vandra.studio.ts

Options
  --config <file>      The config file. Default: vandra.config.ts in this folder
  --port <n>           dev: the port. Default 4321, or the next free one
                       start: the port. Default $PORT, else 4321
  --host <name>        start: the address to bind. Default $HOST, else 0.0.0.0
  --url <address>      start: the public address behind a proxy, such as
                       https://cms.example.com. Default $VANDRA_PUBLIC_URL
  --json               check, migrate, token: print the report as JSON
  --name <text>        token create: what the token is for
  --scope <scope>      token create: read, draft or write. Default draft
  --types <a,b>        token create: limit the token to these document types
  --expires <days>     token create: days until it stops working. Default never
  --fix                check: make public the files of published assets
                       that are still in staging
  --dry-run            publish: say what would be published, change nothing
                       migrate: print the changes, write nothing
  --status             migrate: list which migrations have run
  --out <file>         typegen: the file to write, or - to print it.
                       Default vandra.types.d.ts
                       build: the folder to write. Default dist/studio
  --api <address>      build: the server the Studio talks to, such as
                       https://cms.example.com. Default its own origin
  --check              typegen: write nothing, exit 1 if the file is out of date
  --force              publish: publish over a published copy that changed
                       export: replace an earlier export in that folder
  --comments           export: keep comment threads, which are left out
  --deliveries         export: keep webhook deliveries, which are left out
  --overwrite          import: replace documents that already exist
  -h, --help           Show this help
  -v, --version        Show the version
`

export interface MainOptions {
  io?: Io
  cwd?: string
  importModule?: ModuleImporter
  loadStudio?: StudioLoader
  loadStudioBuild?: StudioBuildLoader
  /**
   * Resolves when a long-running command (`dev`, `mcp`) should stop.
   * Defaults to SIGINT or SIGTERM for `dev` and `start`, and stdin closing for `mcp`.
   */
  until?: Promise<unknown>
}

const OPTIONS = {
  config: { type: 'string' },
  port: { type: 'string' },
  host: { type: 'string' },
  url: { type: 'string' },
  api: { type: 'string' },
  json: { type: 'boolean' },
  fix: { type: 'boolean' },
  all: { type: 'boolean' },
  'dry-run': { type: 'boolean' },
  force: { type: 'boolean' },
  overwrite: { type: 'boolean' },
  status: { type: 'boolean' },
  out: { type: 'string' },
  name: { type: 'string' },
  scope: { type: 'string' },
  types: { type: 'string' },
  expires: { type: 'string' },
  check: { type: 'boolean' },
  comments: { type: 'boolean' },
  deliveries: { type: 'boolean' },
  help: { type: 'boolean', short: 'h' },
  version: { type: 'boolean', short: 'v' },
} as const

/** Which options each command takes, besides --config and --help. */
const ALLOWED: Record<string, readonly string[]> = {
  dev: ['port'],
  start: ['port', 'host', 'url'],
  check: ['json', 'fix'],
  publish: ['all', 'dry-run', 'force'],
  token: ['name', 'scope', 'types', 'expires', 'json'],
  mcp: [],
  export: ['force', 'comments', 'deliveries'],
  import: ['overwrite'],
  migrate: ['dry-run', 'status', 'json'],
  typegen: ['out', 'check'],
  build: ['out', 'api'],
}

function signal(): Promise<void> {
  return new Promise((resolve) => {
    const stop = () => {
      process.off('SIGINT', stop)
      process.off('SIGTERM', stop)
      resolve()
    }
    process.on('SIGINT', stop)
    process.on('SIGTERM', stop)
  })
}

async function version(): Promise<string> {
  const { readFile } = await import('node:fs/promises')
  const file = new URL('../../package.json', import.meta.url)
  return (JSON.parse(await readFile(file, 'utf8')) as { version: string }).version
}

/** Run the CLI and return the exit code: 0 done, 1 problems found or a failure, 2 a usage mistake. */
export async function main(argv: readonly string[], options: MainOptions = {}): Promise<number> {
  const io = options.io ?? processIo
  try {
    const { values, positionals } = parseArgs({
      args: [...argv],
      options: OPTIONS,
      allowPositionals: true,
      strict: true,
    })
    if (values.version) {
      io.out(await version())
      return 0
    }
    const [command, ...rest] = positionals
    if (!command || values.help || command === 'help') {
      io.out(HELP)
      return 0
    }
    const allowed = ALLOWED[command]
    if (!allowed) throw new UsageError(`Unknown command "${command}". Run \`vandra --help\` for the list.`)
    for (const name of Object.keys(values))
      if (name !== 'config' && !allowed.includes(name))
        throw new UsageError(`\`vandra ${command}\` does not take --${name}.`)
    if (
      command !== 'publish' &&
      command !== 'token' &&
      rest.length > (command === 'export' || command === 'import' ? 1 : 0)
    )
      throw new UsageError(`Unexpected argument "${rest.at(-1)}". Run \`vandra --help\` for usage.`)

    let port: number | undefined
    if (values.port !== undefined) {
      port = Number(values.port)
      if (!Number.isInteger(port) || port < 0 || port > 65535)
        throw new UsageError(`--port must be a port number, not "${values.port}".`)
    }

    const project = await loadProject({
      ...(options.cwd ? { cwd: options.cwd } : {}),
      config: values.config,
      ...(options.importModule ? { importModule: options.importModule } : {}),
    })

    // These read and write the store directly and need no host.
    if (command === 'check') {
      try {
        await check(project, io, { json: values.json ?? false, fix: values.fix ?? false })
      } finally {
        await project.config.store.close?.()
      }
      return 0
    }
    if (command === 'migrate') {
      try {
        await migrate(project, io, {
          dryRun: values['dry-run'] ?? false,
          status: values.status ?? false,
          json: values.json ?? false,
          ...(options.importModule ? { importModule: options.importModule } : {}),
        })
      } finally {
        await project.config.store.close?.()
      }
      return 0
    }
    if (command === 'typegen') {
      try {
        await typegen(project, io, { out: values.out, check: values.check ?? false })
      } finally {
        await project.config.store.close?.()
      }
      return 0
    }
    if (command === 'build') {
      try {
        await build(project, io, {
          out: values.out,
          api: values.api,
          ...(options.loadStudioBuild ? { loadStudioBuild: options.loadStudioBuild } : {}),
        })
      } finally {
        await project.config.store.close?.()
      }
      return 0
    }
    if (command === 'export' || command === 'import') {
      try {
        if (command === 'export')
          await exportCommand(project.config, io, rest[0], {
            force: values.force ?? false,
            comments: values.comments ?? false,
            deliveries: values.deliveries ?? false,
          })
        else await importCommand(project.config, io, rest[0], { overwrite: values.overwrite ?? false })
      } finally {
        await project.config.store.close?.()
      }
      return 0
    }

    if (command === 'start') {
      const server = await startHosted(project, io, {
        ...(port !== undefined ? { port } : {}),
        ...(values.host !== undefined ? { hostname: values.host } : {}),
        ...(values.url !== undefined ? { publicUrl: values.url } : {}),
        ...(options.loadStudio ? { loadStudio: options.loadStudio } : {}),
      })
      await (options.until ?? signal())
      io.err('Stopping.')
      await server.close()
      return 0
    }

    const actor = await localActor(project.dir, io.env)
    const host = createHost(project.config, { mode: 'local', localActor: actor })

    if (command === 'publish') {
      try {
        await publish(host, actor, io, {
          ids: rest,
          all: values.all ?? false,
          dryRun: values['dry-run'] ?? false,
          force: values.force ?? false,
        })
      } finally {
        await host.close()
      }
      return 0
    }

    if (command === 'token') {
      try {
        await token(host, actor, io, {
          args: rest,
          name: values.name,
          scope: values.scope,
          types: values.types,
          expires: values.expires,
          json: values.json ?? false,
        })
      } finally {
        await host.close()
      }
      return 0
    }

    if (command === 'mcp') {
      const session = await mcp(project, host, {
        actor,
        ...(options.importModule ? { importModule: options.importModule } : {}),
      })
      io.err(
        `Vandra MCP server for ${project.dir} is ready on stdio. Schema changes are picked up without a restart.`,
      )
      await Promise.race([session.closed, ...(options.until ? [options.until] : [])])
      await session.close()
      return 0
    }

    // dev
    const server = await startDev(project, host, actor, io, {
      ...(port !== undefined ? { port } : {}),
      ...(options.loadStudio ? { loadStudio: options.loadStudio } : {}),
    })
    await (options.until ?? signal())
    io.err('Stopping.')
    await server.close()
    return 0
  } catch (error) {
    if (error instanceof Failed) return 1
    if (error instanceof UsageError || (error as { code?: string }).code?.startsWith('ERR_PARSE_ARGS')) {
      io.err(`vandra: ${(error as Error).message}`)
      return 2
    }
    io.err(`vandra: ${describeError(error)}`)
    if (io.env.VANDRA_DEBUG && error instanceof Error && error.stack) io.err(error.stack)
    return 1
  }
}
