/**
 * The monorepo's examples/mode-a-* projects are made by create-vandra, with
 * the Vandra packages taken from the workspace. A test fails when they drift
 * from the templates, and `pnpm --filter create-vandra sync-examples` rewrites them.
 */
import { readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { createProject } from './create.js'
import type { StarterName } from './starters.js'

export const EXAMPLES: Readonly<Record<StarterName, string>> = {
  next: 'mode-a-next',
  astro: 'mode-a-astro',
  none: 'mode-a-content',
}

/** Scripts the workspace runs on each example, beside the starter's own. */
const WORKSPACE_SCRIPTS: Record<StarterName, Record<string, string>> = {
  next: { typecheck: 'next typegen && tsc --noEmit', test: 'vandra check' },
  astro: { typecheck: 'astro sync && tsc --noEmit', test: 'vandra check' },
  none: { typecheck: 'tsc --noEmit', test: 'vandra check' },
}

/** Left in place when an example is rewritten: installed packages and build output, which git ignores. */
export const KEEP = [
  'node_modules',
  '.next',
  '.astro',
  'dist',
  'out',
  '.vandra',
  '.turbo',
  'next-env.d.ts',
  'tsconfig.tsbuildinfo',
]

const OUTPUTS: Record<StarterName, string[]> = {
  next: ['.next/**', '!.next/cache/**', 'out/**'],
  astro: ['dist/**'],
  none: [],
}

export async function writeExample(starter: StarterName, dir: string): Promise<void> {
  await createProject({
    dir,
    starter,
    name: `@vandra/example-${EXAMPLES[starter]}`,
    vandraSpec: () => 'workspace:*',
    allowExisting: KEEP,
  })
  const file = path.join(dir, 'package.json')
  const pkg = JSON.parse(await readFile(file, 'utf8')) as { scripts: Record<string, string> }
  pkg.scripts = { ...pkg.scripts, ...WORKSPACE_SCRIPTS[starter] }
  await writeFile(file, `${JSON.stringify(pkg, null, 2)}\n`)
  // Every tracked file is an input, since content/ and schema.ts change the build as much as src/ does.
  const inputs = ['$TURBO_DEFAULT$']
  const turbo = {
    extends: ['//'],
    tasks: {
      build: { inputs, outputs: OUTPUTS[starter] },
      // Next's typegen and build both write .next, so in the Next example they never run at once.
      typecheck: starter === 'next' ? { dependsOn: ['^build', 'build'], inputs } : { inputs },
      test: { inputs },
    },
  }
  // Short arrays on one line, as the repository's formatter writes them.
  const text = JSON.stringify(turbo, null, 2).replace(
    /\[\n\s*([^\][{}]*?)\n\s*\]/g,
    (_, items: string) => `[${items.split(/,\n\s*/).join(', ')}]`,
  )
  await writeFile(path.join(dir, 'turbo.json'), `${text}\n`)
}
