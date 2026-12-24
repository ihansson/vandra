// Tells npm to trust the Release workflow with every package here, so that it
// publishes without a stored token (npm calls this trusted publishing).
//
//   node scripts/npm-trust.mjs                  every package in packages/
//   node scripts/npm-trust.mjs @vandracms/core  only the named ones
//   node scripts/npm-trust.mjs --dry-run        changes nothing on npm
//
// Run it by hand, as an owner of the packages with two-factor sign-in on. At the
// first package npm opens the browser: choose to skip two-factor for five
// minutes there, and the rest go through without asking again.
//
// Two rules of npm's: a package must be on npm before it can be set up, so a new
// one is published by hand once. And a new setup lapses unless the workflow
// publishes the package within two days.
import { spawnSync } from 'node:child_process'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'

const packages = join(import.meta.dirname, '..', 'packages')
const args = process.argv.slice(2)
const dryRun = args.includes('--dry-run')
const all = readdirSync(packages, { withFileTypes: true })
  .filter((entry) => entry.isDirectory())
  .map((dir) => JSON.parse(readFileSync(join(packages, dir.name, 'package.json'), 'utf8')).name)
const named = args.filter((arg) => arg !== '--dry-run')
const unknown = named.filter((name) => !all.includes(name))
if (unknown.length > 0) {
  console.error(`Not a package here: ${unknown.join(', ')}`)
  process.exit(1)
}

const npm = (...rest) => spawnSync('npm', rest, { stdio: 'inherit' }).status === 0

if (!dryRun && !npm('whoami') && !npm('login')) process.exit(1)

const names = named.length > 0 ? named : all
const failed = []
for (const [index, name] of names.entries()) {
  // npm asks for a pause between calls.
  if (index > 0 && !dryRun) await wait(2000)
  console.log(`\n${index + 1}/${names.length} ${name}`)
  const trust = ['trust', 'github', name, '--file', 'release.yml', '--repo', 'ihansson/vandra']
  if (!npm(...trust, '--allow-publish', '--yes', ...(dryRun ? ['--dry-run'] : []))) failed.push(name)
}

console.log(`\n${names.length - failed.length} of ${names.length} set up.`)
if (failed.length > 0) {
  console.log(`To try the rest again:\n  node scripts/npm-trust.mjs ${failed.join(' ')}`)
  process.exit(1)
}
