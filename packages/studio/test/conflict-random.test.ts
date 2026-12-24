/**
 * Two people change one document at random, and the conflicts that follow are
 * settled at random. Nothing typed may be lost unless "theirs" was chosen for
 * the very item it is in. Every run is made from its number, so a failure
 * names the run and what was done in it. `RUNS=<n>` does more of them.
 */
import type { PatchStep, Path, StoredDocument } from '@vandracms/core'
import { expect, it } from 'vitest'
import { createDemo } from '../app/demo.js'
import { overlaps } from '../src/history.js'
import { createApi, createCoreAdapter, DocumentSession } from '../src/index.js'
import { expectFrom } from '../src/model.js'

const RUNS = Number(process.env.RUNS ?? 400)
const id = 'hello-world'

const paragraph = (key: string, text: string) => ({
  _key: key,
  _type: 'block',
  style: 'normal',
  markDefs: [],
  children: [{ _key: `${key}s`, _type: 'span', text, marks: [] }],
})
type Paragraph = ReturnType<typeof paragraph>
const textAt = (key: string): Path => ['body', { _key: key }, 'children', { _key: `${key}s` }, 'text']
const body = (doc: StoredDocument) => (doc.body ?? []) as Paragraph[]
const textOf = (item: Paragraph) => item.children[0]?.text ?? ''
/** Everything Ada types is a number in brackets, so it can be found again. */
const marks = (text: string): string[] => text.match(/<\d+>/g) ?? []
const typed = (doc: StoredDocument) => marks([doc.title, ...body(doc).map(textOf)].join(' '))

async function run(seed: number, mixed: boolean): Promise<string | undefined> {
  let state = seed * 7919
  // A small linear congruential generator, so that a run is the same each time.
  const random = () => {
    state = (state * 1103515245 + 12345) % 2147483648
    return state / 2147483648
  }
  const pick = <T>(from: readonly T[]) => from[Math.floor(random() * from.length)] as T
  const { core } = await createDemo({})
  const api = createApi(createCoreAdapter(core))
  const patch = (steps: PatchStep[]) => api['documents.patch']({ id, patch: steps })
  await patch([{ set: { path: ['body'], value: ['a', 'b', 'c', 'd'].map((key) => paragraph(key, key)) } }])
  const session = new DocumentSession({ api, id, drafts: true, debounceMs: 1e6 })
  await session.load()
  const mine = () => session.getState().doc as StoredDocument
  const stored = async () =>
    (await api['documents.get']({ id, perspective: 'draft' })).document as StoredDocument
  const change = (step: PatchStep) => session.change(expectFrom(mine(), [step], true))
  const log: string[] = []
  const removed: Array<{ item: Paragraph; after: string | undefined }> = []
  let count = 0

  const ada = () => {
    const items = body(mine())
    // An empty list has nothing to change or to add beside.
    const what = items.length ? pick(['text', 'text', 'insert', 'title', 'remove']) : 'title'
    const at = pick(items)
    const mark = `<${++count}>`
    log.push(`Ada ${what} ${at?._key} ${mark}`)
    if (what === 'title') change({ set: { path: ['title'], value: `${mine().title}${mark}` } })
    else if (what === 'text') change({ set: { path: textAt(at._key), value: textOf(at) + mark } })
    else if (what === 'insert') {
      change({ insert: { path: ['body'], after: at._key, value: paragraph(`n${count}`, '') } })
      change({ set: { path: textAt(`n${count}`), value: mark } })
    } else if (items.length > 2) change({ remove: { path: ['body'], key: at._key } })
  }
  const ben = async () => {
    const what = pick(['text', 'remove', 'put back', 'title'])
    const items = body(await stored())
    const at = pick(items)
    log.push(`Ben ${what} ${at?._key}`)
    if (what === 'title') await patch([{ set: { path: ['title'], value: `Title ${++count}` } }])
    else if (what === 'put back') {
      const back = removed.pop()
      if (!back || items.some((item) => item._key === back.item._key)) return
      const beside = items.some((item) => item._key === back.after) ? { after: back.after as string } : {}
      await patch([{ insert: { path: ['body'], value: back.item, ...beside } }])
    } else if (what === 'text' && at)
      await patch([{ set: { path: textAt(at._key), value: `ben${++count} ${textOf(at)}` } }])
    else if (at && items.length > 1) {
      removed.push({ item: at, after: items[items.indexOf(at) - 1]?._key })
      await patch([{ remove: { path: ['body'], key: at._key } }])
    }
  }

  for (let round = 0; round < 3; round++) {
    const from = count
    const steps: Array<() => void | Promise<void>> = Array.from(
      { length: 1 + Math.floor(random() * 3) },
      () => ada,
    )
    if (random() < 0.8) steps.splice(Math.floor(random() * 3), 0, ben)
    for (const step of steps) await step()
    const wanted = new Set(typed(mine()).filter((mark) => Number(mark.slice(1, -1)) > from))
    await session.flush()
    for (let turn = 0; session.conflict; turn++) {
      const { conflict } = session
      // Ben may go on while Ada chooses, but not for ever.
      if (turn < 5 && random() < 0.4) await ben()
      const theirs = conflict.paths.filter(() => mixed && random() < 0.5)
      for (const [field, item] of theirs) {
        const gone =
          field === 'title'
            ? String(conflict.mine.title)
            : body(conflict.mine)
                .filter((one) => one._key === (item as { _key: string })._key)
                .map(textOf)
                .join(' ')
        for (const mark of marks(gone)) wanted.delete(mark)
      }
      log.push(`choose ${JSON.stringify(conflict.paths)}, theirs for ${JSON.stringify(theirs)}`)
      await session.resolveConflict((path) =>
        theirs.some((other) => overlaps(path, other)) ? 'theirs' : 'mine',
      )
    }
    const now = await stored()
    const kept = typed(now)
    const lost = [...wanted].filter((mark) => !kept.includes(mark))
    if (session.getState().save !== 'saved') return `run ${seed} is not saved: ${log.join('; ')}`
    if (lost.length) return `run ${seed} lost ${lost}: ${log.join('; ')}`
    await session.refresh()
    if (JSON.stringify(body(mine())) !== JSON.stringify(body(now)))
      return `run ${seed} shows something else than is stored: ${log.join('; ')}`
  }
  return undefined
}

it.each([
  ['"mine" is kept everywhere', false],
  ['"mine" and "theirs" are mixed', true],
])('loses nothing at random when %s', { timeout: 30_000 + RUNS * 50 }, async (_, mixed) => {
  const failures: string[] = []
  for (let seed = 1; seed <= RUNS; seed++) {
    const failure = await run(seed, mixed)
    if (failure) failures.push(failure)
  }
  // The shortest is the easiest to follow.
  expect(failures.sort((a, b) => a.length - b.length)[0]).toBeUndefined()
})
