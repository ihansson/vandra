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
import { applyAll, type InsertPatch } from '@portabletext/patches'
import { applyPatchSteps, type FieldManifest, type PatchStep } from '@vandracms/core'
import {
  Button,
  cx,
  Dialog,
  Field,
  IconButton,
  type IconComponent,
  icons,
  Menu,
  RadioGroup,
  Select,
  Toolbar as ToolRow,
  VisuallyHidden,
} from '@vandracms/ui'
import {
  createElement,
  type KeyboardEvent,
  useContext,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from 'react'
import { stepPath } from '../history.js'
import { covers, expectFrom, fieldLabel, humanize, issuesWithin, prefixSteps, summarize } from '../model.js'
import { type StudioStringKey, type Translate, useT } from '../strings/index.js'
import { PendingContext } from '../ui/context.js'
import { blankValue, type FieldInputProps, FieldSet, isMac } from '../ui/fields.js'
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
const STYLE_LABELS: Record<string, StudioStringKey> = {
  normal: 'richText.style.normal',
  h1: 'richText.style.h1',
  h2: 'richText.style.h2',
  h3: 'richText.style.h3',
  h4: 'richText.style.h4',
  h5: 'richText.style.h5',
  h6: 'richText.style.h6',
  blockquote: 'richText.style.blockquote',
}
const DECORATOR_TAGS: Record<string, string> = {
  strong: 'strong',
  em: 'em',
  code: 'code',
  underline: 'u',
  'strike-through': 's',
}
const DECORATOR_LABELS: Record<string, StudioStringKey> = {
  strong: 'richText.mark.strong',
  em: 'richText.mark.em',
  code: 'richText.mark.code',
  underline: 'richText.mark.underline',
  'strike-through': 'richText.mark.strike',
}
const LIST_LABELS: Record<string, StudioStringKey> = {
  bullet: 'richText.list.bullet',
  number: 'richText.list.number',
}
/** A built-in name's message, else the name in words. */
const named = (t: Translate, labels: Record<string, StudioStringKey>, name: string) => {
  const key = labels[name]
  return key ? t(key) : humanize(name)
}

/** Letters drawn as icons, for marks the icon set has no glyph for. */
function UnderlineLetter() {
  return (
    <u className="vs-rt-letter" aria-hidden="true">
      U
    </u>
  )
}
UnderlineLetter.displayName = 'UnderlineLetter'
function StrikeLetter() {
  return (
    <s className="vs-rt-letter" aria-hidden="true">
      S
    </s>
  )
}
StrikeLetter.displayName = 'StrikeLetter'
const DECORATOR_ICONS: Record<string, IconComponent> = {
  strong: icons.Bold,
  em: icons.Italic,
  code: icons.Code,
  underline: UnderlineLetter as unknown as IconComponent,
  'strike-through': StrikeLetter as unknown as IconComponent,
}
/** The editor's own shortcuts for these marks (from `@portabletext/keyboard-shortcuts`). */
const DECORATOR_KEYS: Record<string, string> = { strong: 'B', em: 'I', underline: 'U', code: "'" }
const LIST_ICONS: Record<string, IconComponent> = { bullet: icons.ListBullet, number: icons.ListNumber }
const ANNOTATION_ICONS: Record<string, IconComponent> = { link: icons.Link }

/** Up to this many kinds of custom block get a button each on the toolbar; more go in an "Insert" menu. */
const INSERT_BUTTONS = 2

function buildNodes(
  config: RichTextConfig,
  readOnly: boolean,
  edit: (key: string) => void,
  send: () => Send,
  t: Translate,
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
                  <Button size="sm" icon={icons.Edit} onClick={() => edit(node._key)}>
                    {t('common.edit')}
                  </Button>
                  <IconButton
                    size="sm"
                    icon={icons.Trash}
                    label={t('richText.block.remove', {
                      kind: humanize(type),
                      kindLower: humanize(type).toLowerCase(),
                    })}
                    onClick={() => send()({ type: 'delete.block', at: [{ _key: node._key }] })}
                  />
                </span>
              )}
            </span>
          </div>
        ),
      }),
    ),
  ]
}

/**
 * A toolbar button that is on or off. With an icon it is an icon button
 * with its name as a tooltip; without one, the name is its text.
 */
function ToggleButton({
  label,
  icon,
  shortcut,
  active,
  onClick,
}: {
  label: string
  icon?: IconComponent | undefined
  shortcut?: string | undefined
  active: boolean
  onClick(): void
}) {
  if (icon)
    return (
      <IconButton
        size="sm"
        icon={icon}
        label={label}
        {...(shortcut ? { shortcut } : {})}
        className="vs-rt-tool"
        aria-pressed={active}
        onClick={onClick}
      />
    )
  return (
    <Button size="sm" variant="quiet" className="vs-rt-tool" aria-pressed={active} onClick={onClick}>
      {label}
    </Button>
  )
}

const shortcutOf = (t: Translate, key: string | undefined) =>
  key ? (isMac() ? `⌘${key}` : `${t('keys.ctrl')}+${key}`) : undefined

function DecoratorButton({ name, send }: { name: string; send: Send }) {
  const editor = useEditor()
  const active = useEditorSelector(editor, isActiveDecorator(name))
  const t = useT()
  return (
    <ToggleButton
      label={named(t, DECORATOR_LABELS, name)}
      icon={DECORATOR_ICONS[name]}
      shortcut={shortcutOf(t, DECORATOR_KEYS[name])}
      active={active}
      onClick={() => send({ type: 'decorator.toggle', decorator: name })}
    />
  )
}

function ListButton({ name, send }: { name: string; send: Send }) {
  const editor = useEditor()
  const active = useEditorSelector(editor, isActiveListItem(name))
  const t = useT()
  return (
    <ToggleButton
      label={named(t, LIST_LABELS, name)}
      icon={LIST_ICONS[name]}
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
  annotation,
  onApply,
  onRemove,
  onClose,
}: {
  title: string
  /** An annotation's fields: an `href` reads as "Address", and a link may go to a document instead. */
  annotation?: boolean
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
  const formId = useId()
  const t = useT()
  const link = annotation ? linkTargets(fields) : undefined
  const [target, setTarget] = useState<'address' | 'document'>(() =>
    link && initial[link.document] !== undefined && initial[link.address] === undefined
      ? 'document'
      : 'address',
  )
  // A link goes to an address or to a document, so only the chosen one's field is shown and kept.
  const hide = link ? (target === 'address' ? link.document : link.address) : undefined
  const shown = annotation
    ? Object.fromEntries(
        Object.entries(fields)
          .filter(([name]) => name !== hide)
          .map(([name, field]) => [name, name === 'href' ? addressField(field, t) : field]),
      )
    : fields
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose()
      }}
      title={title}
      actions={
        <>
          {onRemove ? (
            <Button variant="quiet" icon={icons.Trash} className="vs-dialog-aside" onClick={onRemove}>
              {t('common.remove')}
            </Button>
          ) : null}
          <Button onClick={onClose}>{t('common.cancel')}</Button>
          <Button type="submit" variant="primary" form={formId}>
            {applyLabel}
          </Button>
        </>
      }
    >
      <form
        id={formId}
        noValidate
        onSubmit={(event) => {
          event.preventDefault()
          event.stopPropagation()
          onApply(value)
        }}
      >
        {link ? (
          <Field label={t('richText.link.to')} className="vs-rt-link-to">
            <RadioGroup
              value={target}
              onChange={(next) => {
                const chosen = next === 'document' ? 'document' : 'address'
                const other = chosen === 'address' ? link.document : link.address
                setTarget(chosen)
                setValue(({ [other]: _dropped, ...rest }) => rest)
              }}
              options={[
                { value: 'address', label: t('richText.link.address') },
                { value: 'document', label: t('richText.link.document') },
              ]}
            />
          </Field>
        ) : null}
        <FieldSet
          fields={shown}
          path={[]}
          value={value}
          doc={value}
          onChange={(steps) => setValue((current) => applyPatchSteps(current, steps))}
          issues={issues ?? new Map()}
          readOnly={false}
          epoch={props.epoch}
        />
      </form>
    </Dialog>
  )
}

/**
 * A link that may go to an address or to a document: an `href` string beside
 * a reference field. The core default link has `href` alone.
 */
function linkTargets(
  fields: Record<string, FieldManifest>,
): { address: string; document: string } | undefined {
  if (fields.href?.kind !== 'string') return undefined
  const document = Object.entries(fields).find(([, field]) => field.kind === 'reference')?.[0]
  return document ? { address: 'href', document } : undefined
}

/** `href` is labelled "Address" unless the schema gives it a title of its own. */
function addressField(field: FieldManifest, t: Translate): FieldManifest {
  if (field.kind !== 'string' || typeof field.studio?.title === 'string') return field
  return { ...field, studio: { ...field.studio, title: t('richText.link.address') } }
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
  const t = useT()
  const words = { kind: label, kindLower: label.toLowerCase() }
  const fields = field.fields ?? {}
  const close = () => {
    setOpen(false)
    send({ type: 'focus' })
  }
  return (
    <>
      <ToggleButton
        label={label}
        icon={ANNOTATION_ICONS[name]}
        active={active !== undefined}
        onClick={() => setOpen(true)}
      />
      {open ? (
        <ValueDialog
          title={active ? t('richText.edit', words) : t('richText.add', words)}
          fields={fields}
          initial={active ? ownFields(active) : blankValue(fields)}
          props={props}
          annotation
          applyLabel={active ? t('richText.apply.save') : t('richText.apply.add')}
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

/** The editor's own shortcuts for undo and redo (from `@portabletext/keyboard-shortcuts`). */
const historyShortcut = (t: Translate, which: 'undo' | 'redo') =>
  isMac() ? (which === 'undo' ? '⌘Z' : '⇧⌘Z') : `${t('keys.ctrl')}+${which === 'undo' ? 'Z' : 'Y'}`

function Toolbar({
  config,
  send,
  props,
  full,
  onFull,
}: {
  config: RichTextConfig
  send: Send
  props: FieldInputProps
  full: boolean
  onFull(full: boolean): void
}) {
  const editor = useEditor()
  const style = useEditorSelector(editor, getActiveStyle)
  const t = useT()
  const insert = (name: string, field: FieldManifest) =>
    send({
      type: 'insert.block',
      block: { _type: name, ...blankValue(field.fields) },
      placement: 'auto',
    })
  const blocks = Object.entries(config.blocks)
  const marks = config.decorators.length > 0
  const lists = config.lists.length > 0
  const annotations = Object.keys(config.annotations).length > 0
  return (
    <ToolRow label={t('richText.toolbar')} className="vs-rich-toolbar">
      {config.styles.length > 1 ? (
        <Select
          aria-label={t('richText.style')}
          className="vs-rt-select"
          value={style ?? 'normal'}
          options={config.styles.map((name) => ({
            value: name,
            label: named(t, STYLE_LABELS, name),
          }))}
          onChange={(next) => {
            if (next) send({ type: 'style.toggle', style: next })
          }}
        />
      ) : null}
      {marks ? <span className="vs-rt-gap" aria-hidden="true" /> : null}
      {config.decorators.map((name) => (
        <DecoratorButton key={name} name={name} send={send} />
      ))}
      {lists ? <span className="vs-rt-gap" aria-hidden="true" /> : null}
      {config.lists.map((name) => (
        <ListButton key={name} name={name} send={send} />
      ))}
      {annotations ? <span className="vs-rt-gap" aria-hidden="true" /> : null}
      {Object.entries(config.annotations).map(([name, field]) => (
        <AnnotationButton key={name} name={name} field={field} send={send} props={props} />
      ))}
      {blocks.length ? <span className="vs-rt-gap vs-rt-push" aria-hidden="true" /> : null}
      {blocks.length > INSERT_BUTTONS ? (
        <Menu
          trigger={
            <Button size="sm" variant="quiet" icon={icons.Plus} iconEnd={icons.ChevronDown}>
              {t('richText.insert')}
            </Button>
          }
          items={blocks.map(([name, field]) => ({
            label: humanize(name),
            onSelect: () => insert(name, field),
          }))}
        />
      ) : (
        blocks.map(([name, field]) => (
          <Button
            key={name}
            size="sm"
            variant="quiet"
            icon={icons.Plus}
            aria-label={t('richText.insertBlock', {
              kind: humanize(name),
              kindLower: humanize(name).toLowerCase(),
            })}
            onClick={() => insert(name, field)}
          >
            {humanize(name)}
          </Button>
        ))
      )}
      <span className={cx('vs-rt-gap', !blocks.length && 'vs-rt-push')} aria-hidden="true" />
      <IconButton
        size="sm"
        icon={icons.Undo}
        label={t('richText.undo')}
        shortcut={historyShortcut(t, 'undo')}
        className="vs-rt-tool"
        onClick={() => send({ type: 'history.undo' })}
      />
      <IconButton
        size="sm"
        icon={icons.Redo}
        label={t('richText.redo')}
        shortcut={historyShortcut(t, 'redo')}
        className="vs-rt-tool"
        onClick={() => send({ type: 'history.redo' })}
      />
      <IconButton
        size="sm"
        icon={full ? icons.Shrink : icons.Expand}
        label={full ? t('richText.fullScreen.close') : t('richText.fullScreen')}
        {...(full ? { shortcut: t('keys.escape') } : {})}
        className="vs-rt-tool"
        aria-pressed={full}
        onClick={() => onFull(!full)}
      />
    </ToolRow>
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
  const t = useT()
  const node = useEditorSelector(editor, (snapshot) =>
    snapshot.context.value.find((block) => block._key === blockKey),
  ) as Obj | undefined
  const member = node ? config.blocks[String(node._type)] : undefined
  const opened = useRef<Obj>(undefined)
  if (!node || !member) return null
  // The saved copy may hold values the editor was never given, such as a default the server computed.
  const saved = getAt(props.doc, [...props.path, { _key: blockKey }])
  const before = {
    ...(typeof saved === 'object' && saved !== null ? ownFields(saved as Obj) : {}),
    ...ownFields(node),
  }
  // Only what is changed in the dialog is written, so a change someone else makes to the block meanwhile stays.
  opened.current ??= before
  const initial = opened.current
  return (
    <ValueDialog
      title={t('richText.edit', {
        kind: humanize(String(node._type)),
        kindLower: humanize(String(node._type)).toLowerCase(),
      })}
      fields={member.fields ?? {}}
      initial={initial}
      props={props}
      issues={issuesWithin(props.issues, [...props.path, { _key: blockKey }])}
      applyLabel={t('richText.apply.save')}
      onClose={onClose}
      onApply={(value) => {
        const at = [{ _key: blockKey }]
        const gone = Object.keys(initial).filter((key) => !(key in value))
        if (gone.length) send({ type: 'block.unset', at, props: gone })
        const changed = Object.fromEntries(
          Object.entries(value).filter(([key, entry]) => entry !== initial[key]),
        )
        if (Object.keys(changed).length) send({ type: 'block.set', at, props: changed })
        onClose()
      }}
    />
  )
}

function Editor(props: FieldInputProps) {
  const { field, path, value, onChange, readOnly } = props
  const config = useMemo(() => richTextConfig(field), [field])
  const schemaDefinition = useMemo(() => toSchemaDefinition(field), [field])
  // The editor owns the value from here. A change by someone else reaches it through `Follow`.
  const initial = useRef(Array.isArray(value) ? (value as unknown[]) : undefined).current
  const before = useRef<unknown[] | undefined>(initial)
  const [editing, setEditing] = useState<string>()
  const [broken, setBroken] = useState<string>()
  const sendRef = useRef<Send>(() => {})
  const t = useT()
  // The editor reports changes in batches, a moment after they happen. From the
  // first keystroke until its batch arrives the document counts as unsaved.
  const docRef = useRef(props.doc)
  docRef.current = props.doc
  const pending = useContext(PendingContext)
  // Typed and not reported yet. Nothing from outside goes into the editor meanwhile.
  const typing = useRef(false)
  const [reports, setReports] = useState(0)
  // The blocks the editor's undo steps may reach into.
  const undoable = useRef(new Set<string>()).current
  const holdKey = useRef({}).current
  const hintId = useId()
  const richRef = useRef<HTMLDivElement>(null)
  // Tab moves on from the editor (WCAG 2.1.2): only in a list item does it indent, and Escape then Tab always moves on.
  const leaving = useRef(false)
  // Full screen covers the window with this one field; everything else is inert until it closes.
  const [full, setFull] = useState(false)
  useEffect(() => {
    const element = richRef.current
    if (!full || !element) return
    const restore = isolate(element)
    return () => {
      restore()
      // Back in the form, the field is where the person left it.
      element.scrollIntoView({ block: 'nearest' })
    }
  }, [full])
  const label = props.label ?? fieldLabel(props.name, field)
  const onKeyDownCapture = (event: KeyboardEvent<HTMLDivElement>) => {
    if (!(event.target instanceof HTMLElement)) return
    if (
      full &&
      event.key === 'Escape' &&
      !event.defaultPrevented &&
      richRef.current?.contains(event.target)
    ) {
      event.preventDefault()
      event.stopPropagation()
      setFull(false)
      sendRef.current({ type: 'focus' })
      return
    }
    if (!event.target.matches('[data-pt-editor]')) return
    if (event.key === 'Escape') {
      leaving.current = true
      return
    }
    if (event.key !== 'Tab' || event.altKey || event.ctrlKey || event.metaKey) {
      leaving.current = false
      return
    }
    const anchor = window.getSelection()?.anchorNode
    const at = anchor instanceof Element ? anchor : anchor?.parentElement
    const inList = at?.closest('.vs-rich-li') && event.target.contains(at)
    // Kept from the editor, so the browser does its default: focus moves to the next control.
    if (!inList || leaving.current) event.stopPropagation()
    leaving.current = false
  }
  useEffect(() => () => pending.release(holdKey), [pending, holdKey])
  const nodes = useMemo(
    () => buildNodes(config, readOnly, setEditing, () => sendRef.current, t),
    [config, readOnly, t],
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
      <Follow value={value} shown={before} typing={typing} reports={reports} undoable={undoable} />
      <FocusFromPath target={richRef} />
      <EventListenerPlugin
        on={(event) => {
          if (event.type === 'patch') {
            typing.current = true
            pending.hold(holdKey)
          }
          if (event.type !== 'mutation') return
          try {
            const steps = fromEditorPatches(before.current, event.patches)
            for (const key of touchedBlocks(steps)) undoable.add(key)
            before.current = applyAll(before.current ?? [], event.patches) as unknown[] | undefined
            // The saved document may hold more than the editor was given, which a step then expects too. Where
            // someone else changed it, the step expects what the person typing saw, so it is a conflict.
            onChange(expectFrom(docRef.current, prefixSteps(path, steps), true))
          } catch (error) {
            setBroken(error instanceof Error ? error.message : String(error))
          } finally {
            typing.current = false
            setReports((count) => count + 1)
            pending.release(holdKey)
          }
        }}
      />
      <NodePlugin nodes={nodes} />
      <div
        className={cx('vs-rich', full && 'vs-rich-full')}
        data-focus-path=""
        ref={richRef}
        onKeyDownCapture={onKeyDownCapture}
        {...(full ? { role: 'dialog', 'aria-modal': true, 'aria-label': label } : {})}
      >
        {full ? <p className="vs-rich-full-title">{label}</p> : null}
        {readOnly ? null : (
          <Toolbar
            config={config}
            send={(event) => sendRef.current(event)}
            props={props}
            full={full}
            onFull={(next) => {
              setFull(next)
              sendRef.current({ type: 'focus' })
            }}
          />
        )}
        <PortableTextEditable
          className="vs-rich-editable"
          aria-label={label}
          aria-describedby={readOnly ? undefined : hintId}
        />
        {readOnly ? null : <VisuallyHidden id={hintId}>{t('richText.tabHint')}</VisuallyHidden>}
      </div>
      {broken ? (
        <p className="vs-field-note vs-text-danger" role="alert">
          {t('richText.broken', { problem: broken })}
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

/**
 * Make everything on the page but `element` inert: at each level from it up
 * to the body, its siblings. Returns a function that puts back what it
 * changed. Overlays opened later (menus, dialogs) sit outside and still work.
 */
function isolate(element: HTMLElement): () => void {
  const changed: HTMLElement[] = []
  for (let at: HTMLElement | null = element; at && at !== document.body; at = at.parentElement)
    for (const sibling of at.parentElement?.children ?? [])
      if (sibling !== at && sibling instanceof HTMLElement && !sibling.inert) {
        sibling.inert = true
        changed.push(sibling)
      }
  return () => {
    for (const sibling of changed) sibling.inert = false
  }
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

/** The top-level blocks that steps relative to the field write to. */
function touchedBlocks(steps: readonly PatchStep[]): string[] {
  return steps.flatMap((step) => {
    const [first] = stepPath(step)
    if (typeof first === 'object') return [first._key]
    const added = 'insert' in step ? (step.insert.value as Obj)._key : undefined
    return typeof added === 'string' ? [added] : []
  })
}

/** Whether both copies hold the block alike, or neither has it. */
function sameBlock(a: unknown[], b: unknown[], key: string): boolean {
  const [one, other] = [a, b].map((blocks) => blocks.find((block) => (block as Obj)._key === key))
  return covers(one, other) && covers(other, one)
}

/**
 * Start undo over, keeping the content and the caret. The editor's undo steps
 * are positions in the text as it was, so after someone else changes a block
 * one of them reaches into, undoing it would cut into their words. The editor
 * forgets its steps when a patch from elsewhere empties the field, so it is
 * emptied and filled again in one go, before anything is drawn.
 */
function forgetUndo(editor: ReturnType<typeof useEditor>): void {
  const { value, selection } = editor.getSnapshot().context
  editor.send({
    type: 'patches',
    patches: [
      { type: 'unset', path: [], origin: 'remote' },
      {
        type: 'insert',
        path: [0],
        position: 'before',
        items: value as unknown as InsertPatch['items'],
        origin: 'remote',
      },
    ],
    snapshot: value,
  })
  if (selection) editor.send({ type: 'select', at: selection })
}

/**
 * Puts what someone else changed in the field into the open editor, which
 * keeps the caret, the undo steps and an open dialog. While something typed
 * has not been reported yet it waits for the report.
 */
function Follow({
  value,
  shown,
  typing,
  reports,
  undoable,
}: {
  value: unknown
  /** What the editor holds, as last reported or given. */
  shown: { current: unknown[] | undefined }
  typing: { current: boolean }
  /** Goes up with every report, to look again after one. */
  reports: number
  /** The blocks changed here since undo last started over. */
  undoable: Set<string>
}) {
  const editor = useEditor()
  // biome-ignore lint/correctness/useExhaustiveDependencies: a report is a reason to look again
  useEffect(() => {
    if (typing.current) return
    const stored = Array.isArray(value) ? (value as unknown[]) : []
    const held = shown.current ?? []
    if (covers(stored, held) && covers(held, stored)) return
    // The editor skips a value equal to the last one it was given, whatever was typed since. So it is
    // told what it holds first, which changes nothing.
    editor.send({ type: 'update value', value: held as PortableTextBlock[] })
    editor.send({ type: 'update value', value: stored as PortableTextBlock[] })
    shown.current = stored
    if (![...undoable].some((key) => !sameBlock(held, stored, key))) return
    undoable.clear()
    forgetUndo(editor)
  }, [editor, value, shown, typing, reports, undoable])
  return null
}

/**
 * A click on a paragraph in the preview names the block and the span (spec
 * section 09): `[{_key: block}, 'children', {_key: span}, 'text']` under the
 * field. The caret goes to the start of that span, or of the block, and the
 * block scrolls into view. A path into a block object, or to a block that is
 * no longer there, is left to the form, which focuses the field.
 */
function FocusFromPath({ target }: { target: { current: HTMLElement | null } }) {
  const editor = useEditor()
  useEffect(() => {
    const element = target.current
    if (!element) return
    const onFocusPath = (event: Event) => {
      const rest = (event as CustomEvent<unknown[]>).detail
      const keyOf = (segment: unknown) =>
        typeof segment === 'object' && segment !== null && typeof (segment as Obj)._key === 'string'
          ? ((segment as Obj)._key as string)
          : undefined
      const blockKey = keyOf(rest[0])
      if (!blockKey) return
      const block = editor.getSnapshot().context.value.find((entry) => entry._key === blockKey) as
        | Obj
        | undefined
      if (!block || !Array.isArray(block.children)) return
      const children = block.children as Obj[]
      const spanKey = rest[1] === 'children' ? keyOf(rest[2]) : undefined
      const span = children.find((child) => child._key === spanKey) ?? children[0]
      if (!span || typeof span._key !== 'string') return
      event.preventDefault()
      const point = { path: [{ _key: blockKey }, 'children', { _key: span._key }], offset: 0 }
      editor.send({ type: 'focus' })
      editor.send({ type: 'select', at: { anchor: point, focus: point } })
      const path = `[_key==${JSON.stringify(blockKey)}]`
      const node = [...element.querySelectorAll('[data-pt-block]')].find(
        (candidate) => candidate.getAttribute('data-pt-path') === path,
      )
      ;(node ?? element).scrollIntoView({ block: 'center' })
    }
    element.addEventListener('vandra:focus-path', onFocusPath)
    return () => element.removeEventListener('vandra:focus-path', onFocusPath)
  }, [editor, target])
  return null
}

export function RichTextInput(props: FieldInputProps) {
  // A new epoch means the document was replaced, as after a conflict, so the editor starts again from it.
  return <Editor key={props.epoch} {...props} />
}
