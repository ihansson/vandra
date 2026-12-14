/**
 * The rich text input: the Portable Text editor, configured by what the field
 * allows, with its changes translated into Vandra patch steps. The editor
 * library is used only in this folder, so it can be replaced or upgraded
 * without touching the rest of the Studio.
 */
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
import {
  getActiveAnnotations,
  getActiveStyle,
  getFocusTextBlock,
  isActiveDecorator,
  isActiveListItem,
} from '@portabletext/editor/selectors'
import { applyAll } from '@portabletext/patches'
import { applyPatchSteps, type FieldManifest } from '@vandra/core'
import { createElement, type ReactNode, useContext, useEffect, useId, useMemo, useRef, useState } from 'react'
import { expectFrom, humanize, issuesWithin, prefixSteps, summarize } from '../model.js'
import { PendingContext } from '../ui/context.js'
import { blankValue, type FieldInputProps, FieldSet } from '../ui/fields.js'
import { Modal } from '../ui/pickers.js'
import { fromEditorPatches, getAt } from './patches.js'
import { type RichTextConfig, richTextConfig, toSchemaDefinition } from './schema.js'

type Obj = Record<string, unknown>
type Send = (event: Obj) => void

const STYLE_TAGS: Record<string, string> = {
  h1: 'h1',
  h2: 'h2',
  h3: 'h3',
  h4: 'h4',
  h5: 'h5',
  h6: 'h6',
  blockquote: 'blockquote',
}
const STYLE_LABELS: Record<string, string> = {
  normal: 'Paragraph',
  h1: 'Heading 1',
  h2: 'Heading 2',
  h3: 'Heading 3',
  h4: 'Heading 4',
  h5: 'Heading 5',
  h6: 'Heading 6',
  blockquote: 'Quote',
}
const DECORATOR_TAGS: Record<string, string> = {
  strong: 'strong',
  em: 'em',
  code: 'code',
  underline: 'u',
  'strike-through': 's',
}
const DECORATOR_LABELS: Record<string, string> = {
  strong: 'Bold',
  em: 'Italic',
  code: 'Code',
  underline: 'Underline',
  'strike-through': 'Strikethrough',
}
const LIST_LABELS: Record<string, string> = { bullet: 'Bulleted list', number: 'Numbered list' }

function buildNodes(
  config: RichTextConfig,
  readOnly: boolean,
  edit: (key: string) => void,
  send: () => Send,
) {
  return [
    defineTextBlock({
      type: 'block',
      render: ({ attributes, children, node }) => {
        if (node.listItem)
          return (
            <div
              {...attributes}
              className={`vs-rich-li vs-rich-li-${node.listItem}`}
              style={{ marginInlineStart: `${(Number(node.level) || 1) * 1.5}em` }}
            >
              {children}
            </div>
          )
        return createElement(STYLE_TAGS[String(node.style)] ?? 'p', attributes, children)
      },
    }),
    ...config.decorators.map((type) =>
      defineDecorator({
        type,
        render: ({ children }) =>
          createElement(DECORATOR_TAGS[type] ?? 'span', { 'data-mark': type }, children),
      }),
    ),
    ...Object.keys(config.annotations).map((type) =>
      defineAnnotation({
        type,
        render: ({ annotation, children }) => (
          <span className="vs-rich-annotation" title={`${humanize(type)}: ${summarize(annotation)}`}>
            {children}
          </span>
        ),
      }),
    ),
    ...Object.keys(config.blocks).map((type) =>
      defineBlockObject({
        type,
        render: ({ attributes, children, node, selected }) => (
          <div {...attributes} className={`vs-rich-block${selected ? ' vs-rich-block-selected' : ''}`}>
            {children}
            <span contentEditable={false} className="vs-rich-block-inner">
              <strong>{humanize(type)}</strong>
              <span className="vs-item-summary">{summarize(node)}</span>
              {readOnly ? null : (
                <span className="vs-item-actions">
                  <button type="button" className="vs-button" onClick={() => edit(node._key)}>
                    Edit
                  </button>
                  <button
                    type="button"
                    className="vs-icon"
                    aria-label={`Remove ${humanize(type).toLowerCase()}`}
                    title="Remove"
                    onClick={() => send()({ type: 'delete.block', at: [{ _key: node._key }] })}
                  >
                    ✕
                  </button>
                </span>
              )}
            </span>
          </div>
        ),
      }),
    ),
  ]
}

function ToggleButton({
  label,
  active,
  onClick,
  children,
}: {
  label: string
  active: boolean
  onClick(): void
  children?: ReactNode
}) {
  return (
    <button
      type="button"
      className="vs-tool"
      aria-pressed={active}
      aria-label={label}
      title={label}
      onClick={onClick}
    >
      {children ?? label}
    </button>
  )
}

function DecoratorButton({ name, send }: { name: string; send: Send }) {
  const editor = useEditor()
  const active = useEditorSelector(editor, isActiveDecorator(name))
  const short: Record<string, ReactNode> = {
    strong: <strong>B</strong>,
    em: <em>I</em>,
    underline: <u>U</u>,
    'strike-through': <s>S</s>,
    code: <code>{'<>'}</code>,
  }
  return (
    <ToggleButton
      label={DECORATOR_LABELS[name] ?? humanize(name)}
      active={active}
      onClick={() => send({ type: 'decorator.toggle', decorator: name })}
    >
      {short[name]}
    </ToggleButton>
  )
}

function ListButton({ name, send }: { name: string; send: Send }) {
  const editor = useEditor()
  const active = useEditorSelector(editor, isActiveListItem(name))
  return (
    <ToggleButton
      label={LIST_LABELS[name] ?? humanize(name)}
      active={active}
      onClick={() => send({ type: 'list item.toggle', listItem: name })}
    />
  )
}

/** A small form for the fields of an annotation or a custom block, kept local until applied. */
function ValueDialog({
  title,
  fields,
  initial,
  props,
  issues,
  applyLabel,
  onApply,
  onRemove,
  onClose,
}: {
  title: string
  fields: Record<string, FieldManifest>
  initial: Obj
  props: FieldInputProps
  issues?: FieldInputProps['issues']
  applyLabel: string
  onApply(value: Obj): void
  onRemove?: () => void
  onClose(): void
}) {
  const [value, setValue] = useState<Obj>(initial)
  return (
    <Modal title={title} onClose={onClose}>
      <form
        onSubmit={(event) => {
          event.preventDefault()
          event.stopPropagation()
          onApply(value)
        }}
      >
        <FieldSet
          fields={fields}
          path={[]}
          value={value}
          doc={value}
          onChange={(steps) => setValue((current) => applyPatchSteps(current, steps))}
          issues={issues ?? new Map()}
          readOnly={false}
          epoch={props.epoch}
        />
        <div className="vs-dialog-actions">
          <button type="submit" className="vs-button vs-button-primary">
            {applyLabel}
          </button>
          {onRemove ? (
            <button type="button" className="vs-button" onClick={onRemove}>
              Remove
            </button>
          ) : null}
          <button type="button" className="vs-button vs-button-quiet" onClick={onClose}>
            Cancel
          </button>
        </div>
      </form>
    </Modal>
  )
}

/** The user fields of a stored value: everything but `_key` and `_type`. */
function ownFields(value: Obj): Obj {
  const out: Obj = {}
  for (const [name, entry] of Object.entries(value)) if (!name.startsWith('_')) out[name] = entry
  return out
}

function AnnotationButton({
  name,
  field,
  send,
  props,
}: {
  name: string
  field: FieldManifest
  send: Send
  props: FieldInputProps
}) {
  const editor = useEditor()
  const active = useEditorSelector(editor, getActiveAnnotations).find((entry) => entry._type === name)
  const block = useEditorSelector(editor, getFocusTextBlock)
  const [open, setOpen] = useState(false)
  const label = humanize(name)
  const fields = field.fields ?? {}
  const close = () => {
    setOpen(false)
    send({ type: 'focus' })
  }
  return (
    <>
      <ToggleButton label={label} active={active !== undefined} onClick={() => setOpen(true)} />
      {open ? (
        <ValueDialog
          title={active ? `Edit ${label.toLowerCase()}` : `Add ${label.toLowerCase()}`}
          fields={fields}
          initial={active ? ownFields(active) : blankValue(fields)}
          props={props}
          applyLabel={active ? 'Save' : 'Add'}
          onClose={close}
          {...(active
            ? {
                onRemove: () => {
                  send({ type: 'annotation.remove', annotation: { name } })
                  close()
                },
              }
            : {})}
          onApply={(value) => {
            if (active && block) {
              const cleared = Object.keys(ownFields(active)).filter((key) => !(key in value))
              send({
                type: 'annotation.set',
                at: [...block.path, 'markDefs', { _key: active._key }],
                props: { ...value, ...Object.fromEntries(cleared.map((key) => [key, undefined])) },
              })
            } else send({ type: 'annotation.add', annotation: { name, value } })
            close()
          }}
        />
      ) : null}
    </>
  )
}

function Toolbar({ config, send, props }: { config: RichTextConfig; send: Send; props: FieldInputProps }) {
  const editor = useEditor()
  const style = useEditorSelector(editor, getActiveStyle)
  const styleId = useId()
  return (
    <div className="vs-toolbar" role="toolbar" aria-label="Formatting">
      {config.styles.length > 1 ? (
        <>
          <label className="vs-visually-hidden" htmlFor={styleId}>
            Text style
          </label>
          <select
            id={styleId}
            className="vs-tool-select"
            value={style ?? 'normal'}
            onChange={(event) => send({ type: 'style.toggle', style: event.target.value })}
          >
            {config.styles.map((name) => (
              <option key={name} value={name}>
                {STYLE_LABELS[name] ?? humanize(name)}
              </option>
            ))}
          </select>
        </>
      ) : null}
      {config.decorators.map((name) => (
        <DecoratorButton key={name} name={name} send={send} />
      ))}
      {config.lists.map((name) => (
        <ListButton key={name} name={name} send={send} />
      ))}
      {Object.entries(config.annotations).map(([name, field]) => (
        <AnnotationButton key={name} name={name} field={field} send={send} props={props} />
      ))}
      {Object.entries(config.blocks).map(([name, field]) => (
        <button
          key={name}
          type="button"
          className="vs-tool"
          onClick={() =>
            send({
              type: 'insert.block',
              block: { _type: name, ...blankValue(field.fields) },
              placement: 'auto',
            })
          }
        >
          + {humanize(name)}
        </button>
      ))}
    </div>
  )
}

/** Edits one custom block in a dialog and writes the result back through the editor. */
function BlockDialog({
  blockKey,
  config,
  send,
  props,
  onClose,
}: {
  blockKey: string
  config: RichTextConfig
  send: Send
  props: FieldInputProps
  onClose(): void
}) {
  const editor = useEditor()
  const node = useEditorSelector(editor, (snapshot) =>
    snapshot.context.value.find((block) => block._key === blockKey),
  ) as Obj | undefined
  const member = node ? config.blocks[String(node._type)] : undefined
  if (!node || !member) return null
  // The saved copy may hold values the editor was never given, such as a default the server computed.
  const saved = getAt(props.doc, [...props.path, { _key: blockKey }])
  const before = {
    ...(typeof saved === 'object' && saved !== null ? ownFields(saved as Obj) : {}),
    ...ownFields(node),
  }
  return (
    <ValueDialog
      title={`Edit ${humanize(String(node._type)).toLowerCase()}`}
      fields={member.fields ?? {}}
      initial={before}
      props={props}
      issues={issuesWithin(props.issues, [...props.path, { _key: blockKey }])}
      applyLabel="Save"
      onClose={onClose}
      onApply={(value) => {
        const at = [{ _key: blockKey }]
        const gone = Object.keys(before).filter((key) => !(key in value))
        if (gone.length) send({ type: 'block.unset', at, props: gone })
        if (Object.keys(value).length) send({ type: 'block.set', at, props: value })
        onClose()
      }}
    />
  )
}

function Editor(props: FieldInputProps) {
  const { field, path, value, onChange, readOnly } = props
  const config = useMemo(() => richTextConfig(field), [field])
  const schemaDefinition = useMemo(() => toSchemaDefinition(field), [field])
  // The editor owns the value from here. It is given the stored one once.
  const initial = useRef(Array.isArray(value) ? (value as unknown[]) : undefined).current
  const before = useRef<unknown[] | undefined>(initial)
  const [editing, setEditing] = useState<string>()
  const [broken, setBroken] = useState<string>()
  const sendRef = useRef<Send>(() => {})
  // The editor reports changes in batches, a moment after they happen. From the
  // first keystroke until its batch arrives the document counts as unsaved.
  const docRef = useRef(props.doc)
  docRef.current = props.doc
  const pending = useContext(PendingContext)
  const holdKey = useRef({}).current
  useEffect(() => () => pending.release(holdKey), [pending, holdKey])
  const nodes = useMemo(
    () => buildNodes(config, readOnly, setEditing, () => sendRef.current),
    [config, readOnly],
  )

  return (
    <EditorProvider
      initialConfig={{
        schemaDefinition,
        readOnly,
        ...(initial ? { initialValue: initial as PortableTextBlock[] } : {}),
      }}
    >
      <Bind sendRef={sendRef} />
      <EventListenerPlugin
        on={(event) => {
          if (event.type === 'patch') pending.hold(holdKey)
          if (event.type !== 'mutation') return
          try {
            const steps = fromEditorPatches(before.current, event.patches)
            before.current = applyAll(before.current ?? [], event.patches) as unknown[] | undefined
            // What each step expects comes from the saved document, which may hold more than the editor was given.
            onChange(expectFrom(docRef.current, prefixSteps(path, steps)))
          } catch (error) {
            setBroken(error instanceof Error ? error.message : String(error))
          } finally {
            pending.release(holdKey)
          }
        }}
      />
      <NodePlugin nodes={nodes} />
      <div className="vs-rich">
        {readOnly ? null : <Toolbar config={config} send={(event) => sendRef.current(event)} props={props} />}
        <PortableTextEditable className="vs-rich-editable" aria-label={props.label ?? humanize(props.name)} />
      </div>
      {broken ? (
        <p className="vs-issues">
          A change in this field could not be saved ({broken}). Reload the page to carry on from the last
          saved version.
        </p>
      ) : null}
      {editing ? (
        <BlockDialog
          blockKey={editing}
          config={config}
          send={(event) => sendRef.current(event)}
          props={props}
          onClose={() => setEditing(undefined)}
        />
      ) : null}
    </EditorProvider>
  )
}

/** Makes the editor's `send` reachable from the block renderers, which are built outside its context. */
function Bind({ sendRef }: { sendRef: { current: Send } }) {
  const editor = useEditor()
  sendRef.current = (event) => {
    editor.send(event as Parameters<typeof editor.send>[0])
    if (event.type !== 'focus') editor.send({ type: 'focus' })
  }
  return null
}

export function RichTextInput(props: FieldInputProps) {
  // A new epoch means the document was replaced from outside, so the editor starts again from it.
  return <Editor key={props.epoch} {...props} />
}
