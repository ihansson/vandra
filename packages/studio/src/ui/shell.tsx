/**
 * The Studio's shell (spec section 14): a rail of tools, then three fixed
 * regions left to right for content (types, documents, the document). The
 * two side panes resize and collapse and remember their sizes; under 640 px
 * one region shows at a time with a back control. One document is open at
 * a time: a reference opens in place, with a back control and the browser's
 * own back button returning to where the editor came from. Every action is
 * a command in the palette (Cmd or Ctrl + K), which also lists recently
 * opened documents.
 */
import type { TypeManifest } from '@vandra/core'
import {
  Avatar,
  ButtonLink,
  type Command,
  CommandPalette,
  DensitySwitch,
  IconButton,
  icons,
  ListRow,
  Pane,
  PaneGroup,
  SchemeSwitch,
  Tooltip,
  TooltipGroup,
  useCommandShortcut,
  useDensity,
  useScheme,
} from '@vandra/ui'
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react'
import { ASSET_TYPE, documentTitle, findType, typeLabel } from '../model.js'
import { useStudioTools } from '../plugins.js'
import { type RailItem, Slot, type StudioSlotProps } from '../slots.js'
import { CommandContext, CommandRegistry } from './commands.js'
import { useStudio } from './context.js'
import { DocumentEditor } from './DocumentEditor.js'
import { focusTargetIn, useFocusKeeper } from './focus.js'
import { DocumentListItem, DocumentListPane, type Row } from './list.js'
import { SignInAgain } from './login.js'
import {
  addRecent,
  clearRecents,
  docRoute,
  EMPTY_TRAIL,
  newRoute,
  nextTrail,
  parseRoute,
  type Recent,
  type Route,
  readRecents,
  routeDocument,
  writeRecents,
} from './navigation.js'
import { StudioEmptyState } from './parts.js'
import { ToolScreen } from './plugin-screens.js'
import { DraftsScreen, MediaScreen, useDraftCount } from './screens.js'
import { type OpenedDocument, ShellContext, type ShellValue, useShell } from './shell-context.js'

export { DocumentListItem, useShell }

const noop = () => {}

const NARROW = '(max-width: 639px)'

function useNarrow(): boolean {
  return useSyncExternalStore(
    (listener) => {
      const query = window.matchMedia(NARROW)
      query.addEventListener('change', listener)
      return () => query.removeEventListener('change', listener)
    },
    () => window.matchMedia(NARROW).matches,
    () => false,
  )
}

/** The trail of documents opened from inside others, kept in step with the address. */
function useTrail(route: string, titles: Map<string, string>) {
  const [trail, setTrail] = useState(EMPTY_TRAIL)
  const previous = useRef(route)
  // When the last click inside the document region was. A move within a second of it came from there.
  const fromDocument = useRef(0)
  useEffect(() => {
    const from = previous.current
    previous.current = route
    const inDocument = Date.now() - fromDocument.current < 1000
    setTrail((current) => nextTrail(current, from, route, inDocument))
    fromDocument.current = 0
  }, [route])
  const last = trail.steps.at(-1)
  const lastId = last ? routeDocument(last) : undefined
  const label = lastId ? `Back to ${titles.get(lastId) ?? 'the previous document'}` : undefined
  const back = useMemo(() => (label ? { label, onBack: () => window.history.back() } : undefined), [label])
  /** Marks a click inside the document region, such as on a reference. */
  const markFromDocument = useCallback(() => {
    fromDocument.current = Date.now()
  }, [])
  return { back, markFromDocument }
}

export function Shell({ title, route }: StudioSlotProps['Shell']) {
  const studio = useStudio()
  const { manifest, capabilities, signIn, api, navigate } = studio
  const { expired, actor } = useSyncExternalStore(signIn.subscribe, signIn.getState)
  const narrow = useNarrow()
  const parsed = parseRoute(route)
  const types = useMemo(() => manifest.types.filter((type) => type.name !== ASSET_TYPE), [manifest])
  const hasAssets = manifest.types.some((type) => type.name === ASSET_TYPE)
  const tools = useStudioTools()
  const drafts = useDraftCount()
  const registry = useMemo(() => new CommandRegistry(), [])
  const shellRef = useRef<HTMLDivElement>(null)
  useFocusKeeper(useCallback(() => shellRef.current, []))

  // What the editor has open, so the list beside it is the open document's type.
  const [current, setCurrent] = useState<OpenedDocument>()
  const titles = useRef(new Map<string, string>()).current
  const [recents, setRecents] = useState<Recent[]>(() => readRecents(actor.id))
  // Recent documents belong to one person. They go when the sign-in runs out or someone else signs in.
  const recentsOf = useRef(actor.id)
  useEffect(() => {
    if (!expired && recentsOf.current === actor.id) return
    recentsOf.current = actor.id
    clearRecents()
    setRecents([])
  }, [expired, actor.id])
  const opened = useCallback(
    (doc: OpenedDocument) => {
      titles.set(doc.id, doc.title)
      setCurrent((was) =>
        was?.id === doc.id && was.type === doc.type && was.title === doc.title ? was : doc,
      )
      setRecents((was) => {
        if (was[0]?.id === doc.id && was[0].title === doc.title) return was
        const next = addRecent(was, doc)
        writeRecents(actor.id, next)
        return next
      })
    },
    [titles, actor.id],
  )
  const { back, markFromDocument } = useTrail(route, titles)
  const [split, setSplitState] = useState<ReactNode>()
  const setSplit = useCallback((node: ReactNode | undefined) => setSplitState(node), [])
  const shell = useMemo<ShellValue>(
    () => ({ opened, narrow, setSplit, ...(back ? { back } : {}) }),
    [opened, narrow, setSplit, back],
  )

  const openDoc = parsed.kind === 'doc' && current?.id === parsed.id ? current : undefined
  const tool =
    parsed.kind === 'media' || openDoc?.type === ASSET_TYPE
      ? 'media'
      : parsed.kind === 'drafts'
        ? 'drafts'
        : parsed.kind === 'tool'
          ? `tool:${parsed.tool}`
          : 'content'

  // The palette.
  const [paletteOpen, setPaletteOpen] = useState(false)
  const showPalette = useCallback(() => setPaletteOpen(true), [])
  useCommandShortcut(showPalette)
  const { setScheme } = useScheme()
  const { setDensity } = useDensity()
  const documentCommands = useSyncExternalStore(registry.subscribe, registry.getSnapshot)
  const [found, setFound] = useState<Command[]>([])
  const search = useRef(0)
  const onQueryChange = (query: string) => {
    const ask = ++search.current
    const text = query.trim()
    if (text.length < 2) return setFound([])
    window.setTimeout(() => {
      if (ask !== search.current) return
      void api['documents.query']({
        from: manifest.types.map((type) => type.name),
        perspective: 'draft',
        raw: true,
        search: text,
        limit: 8,
      }).then(
        (result) => {
          if (ask !== search.current) return
          setFound(
            (result.items as Row[]).map((row) => {
              const type = findType(manifest, row._type)
              return {
                id: `doc:${row._id}`,
                label: documentTitle(manifest, row),
                hint: type ? typeLabel(type) : row._type,
                group: 'Documents',
                keywords: [text],
                icon: icons.Document,
                run: () => navigate(docRoute(row._id)),
              }
            }),
          )
        },
        () => ask === search.current && setFound([]),
      )
    }, 150)
  }
  const navigation: Command[] = [
    ...types.map((type) => ({
      id: `go:${type.name}`,
      label: typeLabel(type),
      group: 'Go to',
      icon: icons.Document,
      run: () => navigate(`/type/${type.name}`),
    })),
    ...(hasAssets
      ? [{ id: 'go:media', label: 'Media', group: 'Go to', icon: icons.Image, run: () => navigate('/media') }]
      : []),
    ...(capabilities.drafts
      ? [
          {
            id: 'go:drafts',
            label: 'Unpublished changes',
            group: 'Go to',
            icon: icons.Edit,
            run: () => navigate('/drafts'),
          },
        ]
      : []),
    ...tools.map((entry) => ({
      id: `go:tool:${entry.key}`,
      label: entry.title,
      group: 'Go to',
      run: () => navigate(`/tool/${encodeURIComponent(entry.key)}`),
    })),
  ]
  const creating: Command[] = types
    .filter((type) => !type.singleton)
    .map((type) => ({
      id: `new:${type.name}`,
      label: `New ${typeLabel(type).toLowerCase()}`,
      group: 'Create',
      icon: icons.Plus,
      run: () => navigate(newRoute(type.name, type.localized ? manifest.defaultLocale : undefined)),
    }))
  const appearance: Command[] = [
    {
      id: 'scheme:system',
      label: 'Colour scheme: system',
      group: 'Appearance',
      icon: icons.System,
      run: () => setScheme('system'),
    },
    {
      id: 'scheme:light',
      label: 'Colour scheme: light',
      group: 'Appearance',
      icon: icons.Sun,
      run: () => setScheme('light'),
    },
    {
      id: 'scheme:dark',
      label: 'Colour scheme: dark',
      group: 'Appearance',
      icon: icons.Moon,
      run: () => setScheme('dark'),
    },
    {
      id: 'density:compact',
      label: 'Density: compact',
      group: 'Appearance',
      icon: icons.Density,
      run: () => setDensity('compact'),
    },
    {
      id: 'density:comfortable',
      label: 'Density: comfortable',
      group: 'Appearance',
      icon: icons.Density,
      run: () => setDensity('comfortable'),
    },
  ]
  const recentCommands: Command[] = recents
    .filter((recent) => recent.id !== openDoc?.id && findType(manifest, recent.type))
    .map((recent) => {
      const type = findType(manifest, recent.type)
      return {
        id: `recent:${recent.id}`,
        label: recent.title,
        hint: type ? typeLabel(type) : recent.type,
        group: 'Recent',
        icon: icons.History,
        run: () => navigate(docRoute(recent.id)),
      }
    })
  // A document the search found is not listed again as a recent one.
  const foundIds = new Set(found.map((command) => command.id.slice('doc:'.length)))
  const commands = [
    ...documentCommands,
    ...found,
    ...navigation,
    ...creating,
    ...appearance,
    ...recentCommands.filter((command) => !foundIds.has(command.id.slice('recent:'.length))),
  ]

  const railItems: RailItem[] = [
    { name: 'content', label: 'Content', href: '#/', icon: icons.Document, current: tool === 'content' },
    ...(hasAssets
      ? [{ name: 'media', label: 'Media', href: '#/media', icon: icons.Image, current: tool === 'media' }]
      : []),
    ...tools.map((entry) => ({
      name: entry.key,
      label: entry.title,
      href: `#/tool/${encodeURIComponent(entry.key)}`,
      icon: (entry.icon as RailItem['icon'] | undefined) ?? icons.Command,
      current: tool === `tool:${entry.key}`,
    })),
    ...(capabilities.drafts
      ? [
          {
            name: 'drafts',
            label:
              (drafts.data ?? 0) === 0
                ? 'Everything is published'
                : `${drafts.data} unpublished ${drafts.data === 1 ? 'draft' : 'drafts'}`,
            href: '#/drafts',
            icon: icons.Edit,
            ...(drafts.data ? { count: drafts.data } : {}),
            current: tool === 'drafts',
          },
        ]
      : []),
  ]

  let region: ReactNode
  if (parsed.kind === 'media')
    region = (
      <main className="vs-main vs-screen">
        <MediaScreen />
      </main>
    )
  else if (parsed.kind === 'drafts')
    region = (
      <main className="vs-main vs-screen">
        <DraftsScreen />
      </main>
    )
  else if (parsed.kind === 'tool') {
    region = (
      <main className="vs-main vs-screen">
        <ToolScreen key={parsed.tool} toolKey={parsed.tool} rest={parsed.rest} />
      </main>
    )
  } else
    region = (
      <Content
        route={parsed}
        types={types}
        current={openDoc}
        split={split}
        onDocumentClick={markFromDocument}
      />
    )

  return (
    <CommandContext.Provider value={registry}>
      <PaletteContext.Provider value={showPalette}>
        <ShellContext.Provider value={shell}>
          <TooltipGroup>
            <div className="vs-shell" data-narrow={narrow || undefined} ref={shellRef}>
              {/* A button, not a link: the hash is the route, so this moves focus itself. */}
              <button
                type="button"
                className="vs-skip-link"
                onClick={() => focusTargetIn(shellRef.current?.querySelector('main') ?? null)?.focus()}
              >
                Skip to the main content
              </button>
              <Slot name="Rail" Default={Rail} props={{ title, items: railItems }} />
              <div className="vs-region">
                {expired ? <SignInAgain /> : null}
                {region}
              </div>
              <span className="vs-visually-hidden" data-testid="actor-name">
                {actor.name ?? actor.id}
              </span>
            </div>
            <CommandPalette
              open={paletteOpen}
              onOpenChange={(open) => {
                setPaletteOpen(open)
                if (!open) setFound([])
              }}
              commands={commands}
              initial={[...recentCommands, ...documentCommands, ...navigation]}
              onQueryChange={onQueryChange}
              placeholder="Go to, search documents or run a command"
            />
          </TooltipGroup>
        </ShellContext.Provider>
      </PaletteContext.Provider>
    </CommandContext.Provider>
  )
}

/** Opens the command palette, for the rail's button. */
export const PaletteContext = createContext<() => void>(noop)

export function Rail({ title, items }: StudioSlotProps['Rail']) {
  const { signIn } = useStudio()
  const { actor } = useSyncExternalStore(signIn.subscribe, signIn.getState)
  const name = actor.name ?? actor.id
  const openPalette = useContext(PaletteContext)
  const mac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform)
  return (
    <nav className="vs-rail" aria-label="Tools">
      <Tooltip content={title} side="right">
        <a href="#/" className="vs-rail-brand">
          <span aria-hidden="true">{title.trim().charAt(0).toUpperCase() || 'V'}</span>
          <span className="vs-visually-hidden">{title}, home</span>
        </a>
      </Tooltip>
      <ul className="vs-rail-items">
        {items.map((item) => {
          const Glyph = item.icon
          return (
            <li key={item.name}>
              <Tooltip content={item.label} side="right">
                <a
                  href={item.href}
                  className="vs-btn vs-btn-quiet vs-icon-btn vs-rail-item"
                  aria-label={item.label}
                  aria-current={item.current ? 'page' : undefined}
                  data-testid={item.name === 'drafts' ? 'draft-count' : undefined}
                >
                  <Glyph />
                  {item.count ? (
                    <span className="vs-rail-count" aria-hidden="true">
                      {item.count > 99 ? '99+' : item.count}
                    </span>
                  ) : null}
                </a>
              </Tooltip>
            </li>
          )
        })}
      </ul>
      <div className="vs-rail-foot">
        <IconButton
          icon={icons.Command}
          label="Command palette"
          shortcut={mac ? '⌘K' : 'Ctrl K'}
          onClick={() => openPalette()}
        />
        <SchemeSwitch />
        <DensitySwitch />
        <Tooltip content={`Signed in as ${name}`} side="right">
          <span className="vs-rail-avatar" tabIndex={-1}>
            <Avatar name={name} />
          </span>
        </Tooltip>
      </div>
    </nav>
  )
}

export function TypeList({ types, current }: StudioSlotProps['TypeList']) {
  return (
    <Pane className="vs-types" label="Types" title="Content">
      <ul className="vs-rows" aria-label="Types">
        {types.map((type) => (
          <li key={type.name}>
            <ListRow
              href={`#/type/${type.name}`}
              selected={type.name === current}
              title={typeLabel(type)}
              trailing={type.singleton ? <span className="vs-muted">single</span> : undefined}
            />
          </li>
        ))}
      </ul>
      {types.length === 0 ? (
        <p className="vs-pane-note vs-muted">The schema has no document types yet.</p>
      ) : null}
    </Pane>
  )
}

/** Types, documents and the document. */
function Content({
  route,
  types,
  current,
  split,
  onDocumentClick,
}: {
  route: Route
  types: TypeManifest[]
  current: OpenedDocument | undefined
  split: ReactNode
  onDocumentClick(): void
}) {
  const { manifest, navigate } = useStudio()
  const { narrow } = useShell()
  // A document created in this editor keeps its editor when the address changes to its id.
  const created = useRef(new Map<string, string>())
  // The list stays on the last type while the next document says which type it is.
  const lastType = useRef<string>(undefined)
  const typeName =
    route.kind === 'type' || route.kind === 'new'
      ? route.type
      : route.kind === 'doc'
        ? (current?.type ?? lastType.current)
        : undefined
  lastType.current = typeName
  const type = typeName ? findType(manifest, typeName) : undefined
  const listed = type && type.name !== ASSET_TYPE && !(type.singleton && !type.localized) ? type : undefined

  const home = types[0]
  useEffect(() => {
    if (route.kind === 'home' && home && !narrow) navigate(`/type/${home.name}`)
  }, [route.kind, home, narrow, navigate])

  let main: ReactNode
  if (route.kind === 'type') {
    if (!type) main = <Missing text={`The schema has no type named “${route.type}”.`} />
    else if (type.singleton && !type.localized) main = <Singleton key={type.name} type={type} />
    else
      main = (
        <Slot
          name="EmptyState"
          Default={StudioEmptyState}
          props={{
            title: `Choose a ${typeLabel(type).toLowerCase()} document, or start a new one`,
            action: (
              <ButtonLink
                size="sm"
                href={`#${newRoute(type.name, type.localized ? manifest.defaultLocale : undefined)}`}
              >
                New {typeLabel(type).toLowerCase()}
              </ButtonLink>
            ),
          }}
        />
      )
  } else if (route.kind === 'new')
    main = (
      <DocumentEditor
        key={route.key}
        create={{ type: route.type, ...(route.locale ? { locale: route.locale } : {}) }}
        onCreated={(id) => {
          created.current.set(id, route.key)
          window.history.replaceState(null, '', `#${docRoute(id)}`)
          window.dispatchEvent(new HashChangeEvent('hashchange'))
        }}
      />
    )
  else if (route.kind === 'doc')
    main = (
      <DocumentEditor
        key={created.current.get(route.id) ?? `doc:${route.id}`}
        id={route.id}
        view={route.view === 'plugin' ? `view/${route.plugin}` : route.view}
        {...(route.field ? { field: route.field } : {})}
      />
    )
  else if (route.kind === 'home')
    main = types.length === 0 ? <Missing text="The schema has no document types yet." /> : null
  else main = <Missing text="There is nothing at this address." />

  const typesPane = (
    <Slot name="TypeList" Default={TypeList} props={{ types, ...(typeName ? { current: typeName } : {}) }} />
  )
  const listPane = listed ? (
    <Slot
      key={listed.name}
      name="DocumentList"
      Default={DocumentListPane}
      props={{ type: listed, ...(route.kind === 'doc' ? { selected: route.id } : {}) }}
    />
  ) : null
  const document = (
    // Only listens, to tell a reference link from other moves. Links answer Enter with a click, heard here too.
    <main className="vs-main vs-document-region" onClickCapture={onDocumentClick}>
      {main}
    </main>
  )

  if (narrow) {
    // One region at a time: the document, else the list, else the types.
    if (route.kind === 'doc' || route.kind === 'new' || (route.kind === 'type' && !listed))
      return (
        <div className="vs-narrow">
          {listed || type ? (
            <div className="vs-narrow-back">
              <ButtonLink
                size="sm"
                variant="quiet"
                icon={icons.ChevronLeft}
                href={listed ? `#/type/${listed.name}` : '#/'}
              >
                {listed ? typeLabel(listed) : 'Content'}
              </ButtonLink>
            </div>
          ) : null}
          {document}
          {split ? <div className="vs-narrow-split">{split}</div> : null}
        </div>
      )
    if (listPane)
      return (
        <div className="vs-narrow">
          <div className="vs-narrow-back">
            <ButtonLink size="sm" variant="quiet" icon={icons.ChevronLeft} href="#/">
              Content
            </ButtonLink>
          </div>
          {listPane}
        </div>
      )
    return <div className="vs-narrow">{typesPane}</div>
  }

  return (
    <PaneGroup
      storageKey="vandra.studio.panes"
      side={[
        { id: 'types', label: 'types', content: typesPane, size: 180, min: 120, max: 360 },
        ...(listPane
          ? [{ id: 'documents', label: 'documents', content: listPane, size: 300, min: 200, max: 560 }]
          : []),
      ]}
      split={route.kind === 'doc' || route.kind === 'new' || route.kind === 'type' ? split : undefined}
    >
      {document}
    </PaneGroup>
  )
}

function Missing({ text }: { text: string }) {
  return <p className="vs-empty vs-region-note">{text}</p>
}

/** A type with exactly one document, whose id is the type name: open it, or start it. */
function Singleton({ type }: { type: TypeManifest }) {
  const { api } = useStudio()
  const [found, setFound] = useState<boolean>()
  const [problem, setProblem] = useState<string>()
  // Looked up once. Saving creates the document, and the editor must not be swapped under the person typing.
  useEffect(() => {
    let live = true
    api['documents.get']({ id: type.name, perspective: 'draft' }).then(
      (result) => live && setFound(result.document !== null),
      (error: Error) => live && setProblem(error.message),
    )
    return () => {
      live = false
    }
  }, [api, type.name])
  if (problem) return <p className="vs-issues vs-region-note">{problem}</p>
  if (found === undefined) return <p className="vs-empty vs-region-note">Loading…</p>
  return found ? (
    <DocumentEditor key={`doc:${type.name}`} id={type.name} />
  ) : (
    <DocumentEditor key={`single:${type.name}`} create={{ type: type.name }} />
  )
}
