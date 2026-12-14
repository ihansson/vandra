import {
  defineAnnotation,
  defineBlockObject,
  defineDecorator,
  defineTextBlock,
  EditorProvider,
  type PortableTextBlock,
  PortableTextEditable,
  useEditor,
  useEditorSelector,
} from '@portabletext/editor'
import { EventListenerPlugin, NodePlugin } from '@portabletext/editor/plugins'
import { getActiveStyle, isActiveDecorator, isActiveListItem } from '@portabletext/editor/selectors'
import { applyAll } from '@portabletext/patches'
import type { PatchStep, PortableText } from '@vandra/core'
import { applyPatchSteps } from '@vandra/core'
import { StrictMode, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import {
  article,
  body,
  fromEditorPatches,
  readMarkdown,
  toSchemaDefinition,
  writeMarkdown,
} from '../src/index.js'

const schemaDefinition = toSchemaDefinition(body)

const nodes = [
  defineTextBlock({
    type: 'block',
    render: ({ attributes, children, node }) => {
      if (node.listItem)
        return (
          <div {...attributes} className={`li ${node.listItem}`}>
            {children}
          </div>
        )
      switch (node.style) {
        case 'h2':
          return <h2 {...attributes}>{children}</h2>
        case 'h3':
          return <h3 {...attributes}>{children}</h3>
        case 'blockquote':
          return <blockquote {...attributes}>{children}</blockquote>
        default:
          return <p {...attributes}>{children}</p>
      }
    },
  }),
  defineDecorator({ type: 'strong', render: ({ children }) => <strong>{children}</strong> }),
  defineDecorator({ type: 'em', render: ({ children }) => <em>{children}</em> }),
  defineDecorator({ type: 'code', render: ({ children }) => <code>{children}</code> }),
  defineAnnotation({
    type: 'link',
    render: ({ annotation, children }) => (
      <a href={String(annotation.href)} title={String(annotation.href)}>
        {children}
      </a>
    ),
  }),
  defineBlockObject({
    type: 'callToAction',
    render: ({ attributes, children, node, selected }) => (
      <div {...attributes} className={`cta${selected ? ' selected' : ''}`}>
        {children}
        <strong>Call to action:</strong> {String(node.label)} →{' '}
        <code>{String((node.page as { _ref?: string })?._ref)}</code>
      </div>
    ),
  }),
]

function Toolbar() {
  const editor = useEditor()
  const style = useEditorSelector(editor, getActiveStyle)
  const send = (event: Parameters<typeof editor.send>[0]) => {
    editor.send(event)
    editor.send({ type: 'focus' })
  }
  return (
    <div className="toolbar" role="toolbar">
      {schemaDefinition.styles?.map((s) => (
        <button
          key={s.name}
          type="button"
          aria-pressed={style === s.name}
          onClick={() => send({ type: 'style.toggle', style: s.name })}
        >
          {s.name}
        </button>
      ))}
      {schemaDefinition.decorators?.map((d) => (
        <DecoratorButton
          key={d.name}
          name={d.name}
          onClick={() => send({ type: 'decorator.toggle', decorator: d.name })}
        />
      ))}
      {schemaDefinition.lists?.map((l) => (
        <ListButton
          key={l.name}
          name={l.name}
          onClick={() => send({ type: 'list item.toggle', listItem: l.name })}
        />
      ))}
      <button
        type="button"
        onClick={() =>
          send({ type: 'annotation.toggle', annotation: { name: 'link', value: { href: '/docs' } } })
        }
      >
        link /docs
      </button>
      <button
        type="button"
        onClick={() =>
          send({
            type: 'insert.block',
            block: { _type: 'callToAction', label: 'Try it', page: { _ref: 'signup' } },
            placement: 'auto',
          })
        }
      >
        + call to action
      </button>
    </div>
  )
}

function DecoratorButton({ name, onClick }: { name: string; onClick: () => void }) {
  const editor = useEditor()
  const active = useEditorSelector(editor, isActiveDecorator(name))
  return (
    <button type="button" aria-pressed={active} onClick={onClick}>
      {name}
    </button>
  )
}

function ListButton({ name, onClick }: { name: string; onClick: () => void }) {
  const editor = useEditor()
  const active = useEditorSelector(editor, isActiveListItem(name))
  return (
    <button type="button" aria-pressed={active} onClick={onClick}>
      {name}
    </button>
  )
}

/** Pushes a value written through the Markdown path into the running editor. */
function MarkdownPanel({
  stored,
  onWrite,
}: {
  stored: PortableText
  onWrite: (v: PortableText, steps: PatchStep[], problems: string[], keyMatching?: string) => void
}) {
  const editor = useEditor()
  const [draft, setDraft] = useState(() => readMarkdown(body, stored))
  return (
    <>
      <div className="toolbar">
        <button type="button" onClick={() => setDraft(readMarkdown(body, stored))}>
          read Markdown from the document
        </button>
        <button
          type="button"
          onClick={() => {
            const w = writeMarkdown(body, ['body'], stored, draft)
            onWrite(w.value, w.patch, w.problems, w.keyMatching)
            if (w.problems.length === 0)
              editor.send({ type: 'update value', value: w.value as PortableTextBlock[] })
          }}
        >
          write Markdown back (agent path)
        </button>
      </div>
      <textarea aria-label="Markdown" value={draft} onChange={(e) => setDraft(e.target.value)} />
    </>
  )
}

type LogEntry = { source: 'editor' | 'markdown'; steps: PatchStep[]; problems?: string[] }

function App() {
  // `store` stands in for the Vandra store: it only ever changes by
  // applying translated Vandra patch steps, never by copying the editor value.
  const store = useRef<{ body: PortableText }>({ body: article })
  const [, rerender] = useState(0)
  const [editorValue, setEditorValue] = useState<PortableText>(article)
  const [log, setLog] = useState<LogEntry[]>([])
  const [mismatches, setMismatches] = useState(0)
  const [events, setEvents] = useState(0)

  const record = (entry: LogEntry) => setLog((l) => [entry, ...l].slice(0, 30))
  const inSync = sameJson(store.current.body, editorValue)

  return (
    <EditorProvider initialConfig={{ schemaDefinition, initialValue: article as PortableTextBlock[] }}>
      <EventListenerPlugin
        on={(event) => {
          if (event.type !== 'mutation') return
          const before = store.current.body
          // Kept on window so a browser session can be replayed in a test.
          const w = window as unknown as { __mutations?: unknown[] }
          w.__mutations = [
            ...(w.__mutations ?? []),
            structuredClone({ before, patches: event.patches, value: event.value }),
          ]
          const steps = fromEditorPatches(before, event.patches).map((s) => prefix(s))
          store.current = applyPatchSteps(store.current, steps)
          const value = (event.value ?? []) as PortableText
          setEditorValue(value)
          setEvents((n) => n + 1)
          // `event.value` is the editor's value when the batch is emitted, which
          // can already hold later keystrokes. Compare each batch with the
          // library's own reading of the same patches instead.
          if (!sameJson(store.current.body, applyAll(before, event.patches))) setMismatches((n) => n + 1)
          record({ source: 'editor', steps })
        }}
      />
      <NodePlugin nodes={nodes} />
      <h1>Vandra rich text prototype: Portable Text editor + Markdown, behind Vandra patches</h1>
      <main>
        <section>
          <h2 className="panel">Editor</h2>
          <Toolbar />
          <PortableTextEditable className="editable" data-testid="editable" />
          <p className="status" data-testid="sync">
            <span className={inSync && mismatches === 0 ? 'ok' : 'bad'}>
              {inSync ? 'Store matches the editor' : 'Store differs from the editor'}
            </span>{' '}
            after {events} mutation events, {mismatches} mismatches.
          </p>
          <h2 className="panel">Markdown (agent view)</h2>
          <MarkdownPanel
            stored={store.current.body}
            onWrite={(value, steps, problems, keyMatching) => {
              record({ source: `markdown (key matching ${keyMatching})` as 'markdown', steps, problems })
              if (problems.length === 0) {
                store.current = applyPatchSteps(store.current, steps)
                // `update value` replaces the editor's value without a
                // mutation event, so record what the editor now holds.
                setEditorValue(value)
                rerender((n) => n + 1)
              }
            }}
          />
        </section>
        <section>
          <h2 className="panel">Vandra patch steps, newest first</h2>
          <pre data-testid="log">
            {log
              .map(
                (e) =>
                  `${e.source}: ${e.problems?.length ? `REFUSED: ${e.problems.join('; ')}` : JSON.stringify(e.steps)}`,
              )
              .join('\n')}
          </pre>
          <h2 className="panel" style={{ marginTop: 12 }}>
            Stored value
          </h2>
          <pre data-testid="stored">{JSON.stringify(store.current.body, null, 2)}</pre>
        </section>
      </main>
    </EditorProvider>
  )
}

/** Deep equality that ignores the order of object keys. */
function sameJson(a: unknown, b: unknown): boolean {
  const norm = (v: unknown): unknown =>
    Array.isArray(v)
      ? v.map(norm)
      : v && typeof v === 'object'
        ? Object.fromEntries(
            Object.entries(v)
              .sort(([x], [y]) => x.localeCompare(y))
              .map(([k, x]) => [k, norm(x)]),
          )
        : v
  return JSON.stringify(norm(a)) === JSON.stringify(norm(b))
}

/** Steps from the editor are relative to the field. Put them under `body`. */
function prefix(step: PatchStep): PatchStep {
  const [op, args] = Object.entries(step)[0] as [string, { path: (string | { _key: string })[] }]
  return { [op]: { ...args, path: ['body', ...args.path] } } as PatchStep
}

createRoot(document.getElementById('root') as HTMLElement).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
