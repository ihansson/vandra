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

import type { TypeManifest } from '@vandracms/core'
import {
  Avatar,
  Button,
  ButtonLink,
  type Command,
  CommandPalette,
  Count,
  IconButton,
  icons,
  ListRow,
  Menu,
  type MenuEntry,
  Pane,
  PaneGroup,
  Tooltip,
  TooltipGroup,
  useCommandShortcut,
  useDensity,
  useScheme,
  useStrings,
  useToast,
} from '@vandracms/ui'
import {
  type ComponentType,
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
import { readCollapsed, schemaText, typeSections, typeShown, writeCollapsed } from '../conditions.js'
import { ASSET_TYPE, documentTitle, findType, humanize, typeLabel, typeValues } from '../model.js'
import { runPluginCommand, useGlobalCommands, useStudioTools } from '../plugins.js'
import { type RailItem, Slot, type StudioSlotProps } from '../slots.js'
import { useT } from '../strings/index.js'
import { CommandContext, CommandRegistry, shortcutText } from './commands.js'
import { useLoad, useStudio } from './context.js'
import { DocumentEditor, LoadingDocument } from './DocumentEditor.js'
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
/** Under this width the preview takes the documents pane's place, so the form keeps its width. */
const SHORT_OF_ROOM = '(max-width: 1199px)'

function useMedia(query: string): boolean {
  return useSyncExternalStore(
    (listener) => {
      const list = window.matchMedia(query)
      list.addEventListener('change', listener)
      return () => list.removeEventListener('change', listener)
    },
    () => window.matchMedia(query).matches,
    () => false,
  )
}

const useNarrow = () => useMedia(NARROW)

/** The trail of documents opened from inside others, kept in step with the address. */
function useTrail(route: string, titles: Map<string, string>) {
  const t = useT()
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
  const lastTitle = lastId ? titles.get(lastId) : undefined
  const label = lastId
    ? lastTitle
      ? t('shell.backTo', { title: lastTitle })
      : t('shell.backToPrevious')
    : undefined
  const back = useMemo(() => (label ? { label, onBack: () => window.history.back() } : undefined), [label])
  /** Marks a click inside the document region, such as on a reference. */
  const markFromDocument = useCallback(() => {
    fromDocument.current = Date.now()
  }, [])
  return { back, markFromDocument }
}

/** How often a save that failed is tried again for a document that was left, in milliseconds. */
const KEPT_RETRY_MS = 15_000

/** The documents left with unsaved changes: they are tried again, and can be opened or let go. */
function KeptNotice() {
  const { kept, signIn, navigate } = useStudio()
  const t = useT()
  const left = useSyncExternalStore(kept.subscribe, kept.getSnapshot)
  const { epoch, actor } = useSyncExternalStore(signIn.subscribe, signIn.getState)
  const waiting = left.length > 0
  useEffect(() => {
    if (epoch > 0) kept.retry(actor.id, true)
  }, [kept, epoch, actor.id])
  useEffect(() => {
    if (!waiting) return
    const again = () => kept.retry(actor.id)
    const warn = (event: BeforeUnloadEvent) => event.preventDefault()
    const timer = window.setInterval(again, KEPT_RETRY_MS)
    window.addEventListener('online', again)
    window.addEventListener('beforeunload', warn)
    return () => {
      window.clearInterval(timer)
      window.removeEventListener('online', again)
      window.removeEventListener('beforeunload', warn)
    }
  }, [kept, waiting, actor.id])
  // What someone else typed before this person signed in waits for them, and is not named here.
  const mine = left.filter((entry) => entry.actor === actor.id)
  if (mine.length === 0) return null
  return (
    <div className="vs-banner vs-banner-danger vs-kept" role="alert" data-testid="kept">
      {mine.map((entry) => (
        <div key={entry.key} className="vs-kept-row">
          <p>{t('kept.left', { title: entry.title || t('document.untitled') })}</p>
          <Button size="sm" onClick={() => navigate(entry.route)}>
            {t('kept.open')}
          </Button>
          <Button size="sm" variant="quiet" onClick={() => kept.discard(entry)}>
            {t('kept.discard')}
          </Button>
        </div>
      ))}
    </div>
  )
}

export function Shell({ title, route }: StudioSlotProps['Shell']) {
  const studio = useStudio()
  const t = useT()
  const { manifest, capabilities, signIn, api, navigate } = studio
  const { expired, actor } = useSyncExternalStore(signIn.subscribe, signIn.getState)
  const narrow = useNarrow()
  const parsed = parseRoute(route)
  const { roles } = studio
  // A type hidden by `studio.hidden` leaves the list and "Go to". Its documents still open from anywhere else.
  const types = useMemo(
    () => manifest.types.filter((type) => type.name !== ASSET_TYPE && typeShown(type, roles)),
    [manifest, roles],
  )
  const hasAssets = manifest.types.some((type) => type.name === ASSET_TYPE)
  const tools = useStudioTools()
  const globalCommands = useGlobalCommands()
  const toast = useToast()
  const strings = useStrings()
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
                label: documentTitle(manifest, row, t),
                hint: type ? typeLabel(type) : row._type,
                group: t('palette.group.documents'),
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
      group: t('palette.group.goTo'),
      icon: icons.Document,
      run: () => navigate(`/type/${type.name}`),
    })),
    ...(hasAssets
      ? [
          {
            id: 'go:media',
            label: t('shell.media'),
            group: t('palette.group.goTo'),
            icon: icons.Image,
            run: () => navigate('/media'),
          },
        ]
      : []),
    ...(capabilities.drafts
      ? [
          {
            id: 'go:drafts',
            label: t('shell.drafts'),
            group: t('palette.group.goTo'),
            icon: icons.Inbox,
            run: () => navigate('/drafts'),
          },
        ]
      : []),
    ...tools.map((entry) => ({
      id: `go:tool:${entry.key}`,
      label: entry.title,
      group: t('palette.group.goTo'),
      icon: ((entry.icon as RailItem['icon'] | undefined) ?? letterGlyph(entry.title)) as Command['icon'],
      run: () => navigate(`/tool/${encodeURIComponent(entry.key)}`),
    })),
  ]
  // Commands plugins add, for anywhere in the Studio.
  const pluginCommands: Command[] = globalCommands.map((entry) => ({
    id: `plugin:${entry.plugin}:${entry.key}`,
    label: entry.title,
    group: t('palette.group.commands'),
    icon: icons.Command,
    ...(entry.keywords ? { keywords: [...entry.keywords] } : {}),
    run: () =>
      runPluginCommand(
        entry,
        {
          manifest,
          capabilities,
          api,
          navigate,
          strings,
          notify: (message, tone) => toast({ title: message, ...(tone ? { tone } : {}) }),
        },
        (problem) =>
          toast({ title: t('plugin.commandFailed', { title: entry.title, problem }), tone: 'danger' }),
      ),
  }))
  const creating: Command[] = types
    .filter((type) => !type.singleton)
    .map((type) => ({
      id: `new:${type.name}`,
      label: t('shell.newDocument', typeValues(type)),
      group: t('palette.group.create'),
      icon: icons.Plus,
      run: () => navigate(newRoute(type.name, type.localized ? manifest.defaultLocale : undefined)),
    }))
  const appearance: Command[] = [
    {
      id: 'scheme:system',
      label: t('palette.scheme.system'),
      group: t('palette.group.appearance'),
      icon: icons.System,
      run: () => setScheme('system'),
    },
    {
      id: 'scheme:light',
      label: t('palette.scheme.light'),
      group: t('palette.group.appearance'),
      icon: icons.Sun,
      run: () => setScheme('light'),
    },
    {
      id: 'scheme:dark',
      label: t('palette.scheme.dark'),
      group: t('palette.group.appearance'),
      icon: icons.Moon,
      run: () => setScheme('dark'),
    },
    {
      id: 'density:compact',
      label: t('palette.density.compact'),
      group: t('palette.group.appearance'),
      icon: icons.Density,
      run: () => setDensity('compact'),
    },
    {
      id: 'density:comfortable',
      label: t('palette.density.comfortable'),
      group: t('palette.group.appearance'),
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
        group: t('palette.group.recent'),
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
    ...pluginCommands,
    ...creating,
    ...appearance,
    ...recentCommands.filter((command) => !foundIds.has(command.id.slice('recent:'.length))),
  ]

  const railItems: RailItem[] = [
    {
      name: 'content',
      label: t('shell.content'),
      href: '#/',
      icon: icons.Document,
      current: tool === 'content',
    },
    ...(hasAssets
      ? [
          {
            name: 'media',
            label: t('shell.media'),
            href: '#/media',
            icon: icons.Image,
            current: tool === 'media',
          },
        ]
      : []),
    ...tools.map((entry) => ({
      name: entry.key,
      label: entry.title,
      href: `#/tool/${encodeURIComponent(entry.key)}`,
      icon: (entry.icon as RailItem['icon'] | undefined) ?? letterGlyph(entry.title),
      current: tool === `tool:${entry.key}`,
    })),
    ...(capabilities.drafts
      ? [
          {
            name: 'drafts',
            label: drafts.data ? t('shell.drafts.count', { count: drafts.data }) : t('shell.drafts.none'),
            href: '#/drafts',
            // An inbox: drafts waiting to go out. A pencil would read as "edit".
            icon: icons.Inbox,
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
                {t('shell.skipLink')}
              </button>
              <Slot name="Rail" Default={Rail} props={{ title, items: railItems }} />
              <div className="vs-region">
                {expired ? <SignInAgain /> : null}
                <KeptNotice />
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
              placeholder={t('palette.placeholder')}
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
  const openPalette = useContext(PaletteContext)
  const t = useT()
  return (
    <nav className="vs-rail" aria-label={t('shell.tools')}>
      <Tooltip content={title} side="right">
        <a href="#/" className="vs-rail-brand">
          <span aria-hidden="true">{title.trim().charAt(0).toUpperCase() || 'V'}</span>
          <span className="vs-visually-hidden">{t('shell.home', { title })}</span>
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
          icon={icons.Search}
          label={t('ui.palette')}
          shortcut={shortcutText('K', { ctrl: t('keys.ctrl'), altName: t('keys.alt') })}
          onClick={() => openPalette()}
        />
        <AccountMenu />
      </div>
    </nav>
  )
}

/**
 * The avatar at the foot of the rail opens the account menu: who is signed
 * in and as what, the colour scheme and density, and Sign out when a login
 * says how to end its session.
 */
export function AccountMenu() {
  const { signIn, roles, logins } = useStudio()
  const { actor } = useSyncExternalStore(signIn.subscribe, signIn.getState)
  const { scheme, setScheme, locked } = useScheme()
  const { density, setDensity } = useDensity()
  const toast = useToast()
  const t = useT()
  const name = actor.name ?? actor.id
  const logouts = logins.flatMap((login) => (login.logout ? [login.logout] : []))
  const signOut = async () => {
    if (await signIn.signOut(logouts)) window.location.reload()
    else toast({ title: t('shell.signOut.failed'), tone: 'danger' })
  }
  const pick = <V extends string>(
    value: V,
    current: V,
    label: string,
    set: (value: V) => void,
  ): MenuEntry => ({
    label,
    ...(value === current ? { icon: icons.Check } : {}),
    onSelect: () => set(value),
  })
  const note =
    roles.length > 0
      ? t('shell.account.roles', { roles: roles.map(humanize).join(', '), count: roles.length })
      : logins.length === 0
        ? t('shell.account.local')
        : undefined
  const entries: MenuEntry[] = [
    { kind: 'header', label: name, ...(note ? { description: note } : {}) },
    { kind: 'separator' },
    ...(locked
      ? []
      : [
          {
            kind: 'group' as const,
            label: t('shell.account.scheme'),
            items: [
              pick('system', scheme, t('shell.account.scheme.system'), setScheme),
              pick('light', scheme, t('shell.account.scheme.light'), setScheme),
              pick('dark', scheme, t('shell.account.scheme.dark'), setScheme),
            ],
          },
        ]),
    {
      kind: 'group',
      label: t('shell.account.density'),
      items: [
        pick('compact', density, t('shell.account.density.compact'), setDensity),
        pick('comfortable', density, t('shell.account.density.comfortable'), setDensity),
      ],
    },
    ...(logouts.length > 0
      ? [{ kind: 'separator' as const }, { label: t('shell.signOut'), onSelect: () => void signOut() }]
      : []),
  ]
  return (
    <Menu
      side="right"
      align="end"
      trigger={
        <button
          type="button"
          className="vs-btn vs-btn-quiet vs-icon-btn vs-rail-avatar"
          data-testid="account"
        >
          <span aria-hidden="true">
            <Avatar name={name} />
          </span>
          <span className="vs-visually-hidden">{t('shell.account', { name })}</span>
        </button>
      }
      items={entries}
    />
  )
}

/** A rail glyph for a tool with no icon of its own: the first letter of its title in a square. */
const letterGlyphs = new Map<string, ComponentType>()
function letterGlyph(title: string): ComponentType {
  const letter = title.trim().charAt(0).toUpperCase() || '?'
  let glyph = letterGlyphs.get(letter)
  if (!glyph) {
    // biome-ignore lint/correctness/noComponentHookFactories: made once per letter and kept, so it is never redefined while drawn
    const Letter = () => (
      <span className="vs-rail-letter" aria-hidden="true">
        {letter}
      </span>
    )
    glyph = Letter
    letterGlyphs.set(letter, glyph)
  }
  return glyph
}

/** Above this many types the type list shows no counts: one count query per type is too many. */
export const TYPE_COUNT_LIMIT = 50

/**
 * How many documents each type has, counted by the server and none read. A
 * type localised per document counts its documents in the default
 * language; a singleton is not counted.
 */
function useTypeCounts(types: TypeManifest[]) {
  const { api, manifest, version } = useStudio()
  const counted = types.length <= TYPE_COUNT_LIMIT ? types.filter((type) => !type.singleton) : []
  return useLoad(async () => {
    const answers = await Promise.all(
      counted.map((type) =>
        api['documents.query']({
          from: type.name,
          perspective: 'draft',
          limit: 0,
          count: true,
          ...(type.localized && manifest.defaultLocale ? { where: { _locale: manifest.defaultLocale } } : {}),
        }).then(
          (result) => result.count,
          () => undefined,
        ),
      ),
    )
    return new Map(counted.map((type, at) => [type.name, answers[at]]))
  }, [counted.map((type) => type.name).join(','), version])
}

export function TypeList({ types, current }: StudioSlotProps['TypeList']) {
  const t = useT()
  const strings = useStrings()
  const { manifest } = useStudio()
  const counts = useTypeCounts(types).data
  const sections = typeSections(manifest, types)
  // Groups start as the schema says, then stay as the editor leaves them in this browser.
  const [closed, setClosed] = useState<Record<string, boolean>>(() =>
    Object.fromEntries(
      sections.flatMap((section) =>
        section.name ? [[section.name, readCollapsed(`types:${section.name}`, section.collapsed)]] : [],
      ),
    ),
  )
  const toggle = (name: string) => {
    const next = !closed[name]
    setClosed((was) => ({ ...was, [name]: next }))
    writeCollapsed(`types:${name}`, next)
  }
  const rows = (list: TypeManifest[], label: string) => (
    <ul className="vs-rows" aria-label={label}>
      {list.map((type) => {
        const count = counts?.get(type.name)
        return (
          <li key={type.name}>
            <ListRow
              href={`#/type/${type.name}`}
              selected={type.name === current}
              title={typeLabel(type)}
              {...(count !== undefined
                ? {
                    trailing: (
                      <>
                        <Count aria-hidden="true">{strings.number(count)}</Count>
                        <span className="vs-visually-hidden">{t('shell.types.count', { count })}</span>
                      </>
                    ),
                  }
                : {})}
            />
          </li>
        )
      })}
    </ul>
  )
  return (
    <Pane className="vs-types" label={t('shell.types')} title={t('shell.content')}>
      {sections.length <= 1 && !sections[0]?.name
        ? rows(types, t('shell.types'))
        : sections.map((section) => {
            if (!section.name) return <div key="rest">{rows(section.types, t('shell.types.other'))}</div>
            const name = section.name
            const title = schemaText(strings, `typeGroups.${name}.title`, section.title ?? humanize(name))
            const shut = closed[name] === true && !section.types.some((type) => type.name === current)
            return (
              <div key={name} className="vs-type-group">
                <h3 className="vs-type-group-head">
                  <button
                    type="button"
                    className="vs-form-section-toggle"
                    aria-expanded={!shut}
                    aria-controls={`vs-type-group-${name}`}
                    onClick={() => toggle(name)}
                  >
                    {shut ? <icons.ChevronRight /> : <icons.ChevronDown />}
                    {title}
                  </button>
                </h3>
                <div id={`vs-type-group-${name}`} hidden={shut}>
                  {rows(section.types, title)}
                </div>
              </div>
            )
          })}
      {types.length === 0 ? <p className="vs-pane-note vs-muted">{t('shell.types.none')}</p> : null}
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
  const shortOfRoom = useMedia(SHORT_OF_ROOM)
  const t = useT()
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
  // A file opened from Media keeps Media around it: a way back to all files, and the files beside it.
  const isFile = type?.name === ASSET_TYPE
  const single = type?.singleton && !type.localized ? type : undefined
  const listed = type && !single ? type : undefined

  const home = types[0]
  useEffect(() => {
    if (route.kind === 'home' && home && !narrow) navigate(`/type/${home.name}`)
  }, [route.kind, home, narrow, navigate])

  let main: ReactNode
  if (route.kind === 'type') {
    if (!type) main = <Missing text={t('shell.noType', { name: route.type })} />
    else if (type.singleton && !type.localized) main = <Singleton key={type.name} type={type} />
    else
      main = (
        <Slot
          name="EmptyState"
          Default={StudioEmptyState}
          props={{
            title: t('shell.chooseDocument', typeValues(type)),
            action: (
              <ButtonLink
                icon={icons.Plus}
                href={`#${newRoute(type.name, type.localized ? manifest.defaultLocale : undefined)}`}
              >
                {t('shell.newDocument', typeValues(type))}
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
  else if (route.kind === 'home') main = types.length === 0 ? <Missing text={t('shell.types.none')} /> : null
  else main = <Missing text={t('shell.nothingHere')} />

  const typesPane = isFile ? (
    <MediaNavigation />
  ) : (
    <Slot name="TypeList" Default={TypeList} props={{ types, ...(typeName ? { current: typeName } : {}) }} />
  )
  const splitShown = route.kind === 'doc' || route.kind === 'new' || route.kind === 'type' ? split : undefined
  // The preview and the documents list do not both fit beside a form under about 1200 px: the preview wins.
  // A singleton has no list, but keeps the pane, so its form sits where every other document's does.
  const listPane =
    splitShown && shortOfRoom ? null : listed ? (
      <Slot
        key={listed.name}
        name="DocumentList"
        Default={DocumentListPane}
        props={{ type: listed, ...(route.kind === 'doc' ? { selected: route.id } : {}) }}
      />
    ) : single ? (
      <SingletonPane type={single} />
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
                href={isFile ? '#/media' : listed ? `#/type/${listed.name}` : '#/'}
              >
                {isFile ? t('shell.media') : listed ? typeLabel(listed) : t('shell.content')}
              </ButtonLink>
            </div>
          ) : null}
          {document}
          {split ? <div className="vs-narrow-split">{split}</div> : null}
        </div>
      )
    if (listPane && listed)
      return (
        <div className="vs-narrow">
          <div className="vs-narrow-back">
            <ButtonLink size="sm" variant="quiet" icon={icons.ChevronLeft} href="#/">
              {t('shell.content')}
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
        {
          id: 'types',
          label: isFile ? t('shell.pane.media') : t('shell.pane.types'),
          // The strip a hidden pane leaves says what the pane's own header said.
          title: isFile ? t('shell.media') : t('shell.content'),
          content: typesPane,
          size: 180,
          min: 120,
          max: 360,
        },
        ...(listPane
          ? [
              {
                id: 'documents',
                // The strip's visible title is part of its name (WCAG 2.5.3): "Post" in "Show post list".
                label: isFile
                  ? t('shell.pane.files')
                  : type
                    ? t('shell.pane.list', typeValues(type))
                    : t('shell.pane.documents'),
                title: isFile ? t('shell.files') : type ? typeLabel(type) : t('shell.pane.documents'),
                content: listPane,
                size: 300,
                min: 200,
                max: 560,
              },
            ]
          : []),
      ]}
      split={splitShown}
    >
      {document}
    </PaneGroup>
  )
}

/** Beside a file opened from Media: the way back to all files. */
function MediaNavigation() {
  const t = useT()
  return (
    <Pane className="vs-types" label={t('shell.media')} title={t('shell.media')}>
      <ul className="vs-rows" aria-label={t('shell.media')}>
        <li>
          <ListRow href="#/media" leading={<icons.ChevronLeft />} title={t('media.all')} />
        </li>
      </ul>
    </Pane>
  )
}

/** Where a singleton's list would be: the one document, chosen. */
function SingletonPane({ type }: { type: TypeManifest }) {
  const t = useT()
  const label = typeLabel(type)
  return (
    <Pane className="vs-documents" label={t('list.label', typeValues(type))} title={label}>
      <ul className="vs-rows" aria-label={label}>
        <li>
          <ListRow href={`#/type/${type.name}`} selected title={label} meta={t('shell.singleton')} />
        </li>
      </ul>
    </Pane>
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
  if (found === undefined) return <LoadingDocument />
  return found ? (
    <DocumentEditor key={`doc:${type.name}`} id={type.name} />
  ) : (
    <DocumentEditor key={`single:${type.name}`} create={{ type: type.name }} />
  )
}
