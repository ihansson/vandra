/**
 * `npm create vandra`: ask for a name and a starter, write the project,
 * install, and print the two commands to run.
 */
import { spawn } from 'node:child_process'
import path from 'node:path'
import { createInterface } from 'node:readline/promises'
import { parseArgs } from 'node:util'
import { CreateError, createProject, packageName, VERSION } from './create.js'
import { isStarterName, STARTERS, type StarterName, starters, type VandraPackage } from './starters.js'

export interface CliIo {
  out(text: string): void
  err(text: string): void
  /** Ask a question and return the answer. Absent when stdin is not a terminal. */
  ask?: (question: string) => Promise<string>
  env: Record<string, string | undefined>
  cwd: string
  /** Run the install. Tests replace it. */
  install?: (pm: PackageManager, dir: string) => Promise<boolean>
}

export type PackageManager = 'npm' | 'pnpm' | 'yarn' | 'bun'

const HELP = `Usage: npm create vandra [folder] [options]

Options:
  --starter <name>   next, astro or none (asked when left out)
  --no-install       write the files but do not install dependencies
  --pm <name>        npm, pnpm, yarn or bun (default: the one running this)
  --link <path>      use the Vandra packages of a local checkout, for contributors
  -h, --help         show this help
  -v, --version      show the version
`

/** The package manager that ran `create`, from the user agent it sets. */
export function detectPackageManager(env: Record<string, string | undefined>): PackageManager {
  const agent = env.npm_config_user_agent ?? ''
  for (const pm of ['pnpm', 'yarn', 'bun'] as const) if (agent.startsWith(`${pm}/`)) return pm
  return 'npm'
}

export function runCommand(pm: PackageManager, script: string): string {
  return pm === 'npm' ? `npm run ${script}` : `${pm} ${script}`
}

const defaultInstall = (pm: PackageManager, dir: string): Promise<boolean> =>
  new Promise((resolve) => {
    const child = spawn(pm, ['install'], { cwd: dir, stdio: 'inherit', shell: process.platform === 'win32' })
    child.on('error', () => resolve(false))
    child.on('exit', (code) => resolve(code === 0))
  })

async function choose(io: CliIo, question: string, choices: { value: string; label: string }[]) {
  const ask = io.ask!
  const lines = choices.map((choice, i) => `  ${i + 1}. ${choice.label}`).join('\n')
  for (;;) {
    const answer = (await ask(`${question}\n${lines}\nChoose 1-${choices.length} (1): `)).trim()
    if (answer === '') return choices[0]!.value
    const byNumber = choices[Number(answer) - 1]
    if (byNumber) return byNumber.value
    const byValue = choices.find((choice) => choice.value === answer.toLowerCase())
    if (byValue) return byValue.value
    io.err(`Type a number from 1 to ${choices.length}.`)
  }
}

export async function main(argv: string[], io: CliIo): Promise<number> {
  let parsed: ReturnType<typeof parse>
  try {
    parsed = parse(argv)
  } catch (error) {
    io.err(`${(error as Error).message}\n\n${HELP}`)
    return 2
  }
  const { values, positionals } = parsed
  if (values.help) {
    io.out(HELP)
    return 0
  }
  if (values.version) {
    io.out(VERSION)
    return 0
  }
  if (positionals.length > 1) {
    io.err(`Give one folder, not ${positionals.length}.\n\n${HELP}`)
    return 2
  }
  if (values.starter !== undefined && !isStarterName(values.starter)) {
    io.err(`--starter must be one of ${STARTERS.join(', ')}.`)
    return 2
  }
  const pmFlag = values.pm
  if (pmFlag !== undefined && !['npm', 'pnpm', 'yarn', 'bun'].includes(pmFlag)) {
    io.err('--pm must be npm, pnpm, yarn or bun.')
    return 2
  }

  let folder = positionals[0]
  if (folder === undefined) {
    if (io.ask) folder = (await io.ask('Project name (my-site): ')).trim() || 'my-site'
    else folder = 'my-site'
  }
  let starter = values.starter as StarterName | undefined
  if (starter === undefined) {
    starter = io.ask
      ? ((await choose(
          io,
          'Frontend starter:',
          STARTERS.map((name) => ({ value: name, label: starters[name].label })),
        )) as StarterName)
      : 'next'
  }

  const dir = path.resolve(io.cwd, folder)
  const pm = (pmFlag as PackageManager | undefined) ?? detectPackageManager(io.env)
  // npm and Bun link a local folder with file:, pnpm and Yarn with link:.
  const protocol = pm === 'npm' || pm === 'bun' ? 'file:' : 'link:'
  const link = values.link ? path.resolve(io.cwd, values.link) : undefined
  const vandraSpec = link
    ? (name: VandraPackage) => `${protocol}${path.join(link, 'packages', name.replace('@vandracms/', ''))}`
    : undefined

  let result: Awaited<ReturnType<typeof createProject>>
  try {
    result = await createProject({
      dir,
      starter,
      name: packageName(path.basename(dir)),
      ...(vandraSpec ? { vandraSpec } : {}),
      ...(link ? { linkedCheckout: link } : {}),
    })
  } catch (error) {
    if (error instanceof CreateError) {
      io.err(error.message)
      return 1
    }
    throw error
  }

  // A folder outside this one is shown by its full path, not as a climb of ../ steps.
  const fromHere = path.relative(io.cwd, dir) || '.'
  const relative =
    fromHere.startsWith('..') && fromHere.split(path.sep).filter((part) => part === '..').length > 1
      ? dir
      : fromHere
  io.out(`Created ${result.name} in ${relative} with the ${starters[starter].label} starter.`)

  let installed = false
  if (values.install) {
    io.out(`Installing dependencies with ${pm}...`)
    installed = await (io.install ?? defaultInstall)(pm, dir)
    if (!installed) io.err(`The install did not finish. Run "${pm} install" in ${relative} to try again.`)
  }

  const cd = relative === '.' ? [] : [`cd ${relative.includes(' ') ? `"${relative}"` : relative}`]
  const steps = [...cd, ...(installed ? [] : [`${pm} install`])]
  const site = starters[starter].devScript
  const lines = ['', 'Next:']
  for (const step of steps) lines.push(`  ${step}`)
  lines.push(`  ${runCommand(pm, 'studio')}   # the Studio and API on http://127.0.0.1:4321`)
  if (site)
    lines.push(`  ${runCommand(pm, site)}      # the site on http://localhost:3000, in a second terminal`)
  lines.push('', 'An agent can edit content through .mcp.json, which runs "vandra mcp".')
  io.out(lines.join('\n'))
  return 0
}

function parse(argv: string[]) {
  return parseArgs({
    args: argv,
    allowPositionals: true,
    allowNegative: true,
    options: {
      starter: { type: 'string', short: 't' },
      install: { type: 'boolean', default: true },
      pm: { type: 'string' },
      link: { type: 'string' },
      help: { type: 'boolean', short: 'h' },
      version: { type: 'boolean', short: 'v' },
    },
  })
}

/** The real terminal. */
export function processIo(): CliIo {
  const io: CliIo = {
    out: (text) => process.stdout.write(`${text}\n`),
    err: (text) => process.stderr.write(`${text}\n`),
    env: process.env,
    cwd: process.cwd(),
  }
  if (process.stdin.isTTY) {
    io.ask = async (question) => {
      const rl = createInterface({ input: process.stdin, output: process.stdout })
      try {
        return await rl.question(question)
      } finally {
        rl.close()
      }
    }
  }
  return io
}
