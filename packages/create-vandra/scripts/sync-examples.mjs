// Rewrite examples/mode-a-* from the templates. Run after `pnpm build`.
import { readdir, rm } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { EXAMPLES, KEEP as KEEP_LIST, writeExample } from '../dist/examples.js'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../examples')
const KEEP = new Set(KEEP_LIST)

for (const [starter, name] of Object.entries(EXAMPLES)) {
  const dir = path.join(root, name)
  let entries = []
  try {
    entries = await readdir(dir)
  } catch {}
  for (const entry of entries)
    if (!KEEP.has(entry)) await rm(path.join(dir, entry), { recursive: true, force: true })
  await writeExample(starter, dir)
  console.log(`Wrote examples/${name}`)
}
