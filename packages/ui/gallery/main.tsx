/**
 * The gallery: every primitive in light and dark side by side, at the
 * density chosen in the top bar (compact or comfortable), with the default
 * theme or a sample accent theme. Every control is live, so each keyboard
 * contract can be tried here. `pnpm --filter @vandracms/ui dev`.
 */
import { StrictMode, useMemo, useState } from 'react'
import { createRoot } from 'react-dom/client'
import {
  Avatar,
  Badge,
  Banner,
  Button,
  Checkbox,
  Combobox,
  type Command,
  CommandPalette,
  checkContrast,
  DataTable,
  DateInput,
  DensitySwitch,
  Dialog,
  defineTheme,
  EmptyState,
  Field,
  FieldGroup,
  Fieldset,
  IconButton,
  Inline,
  icons,
  Kbd,
  ListRow,
  Menu,
  NumberInput,
  type Option,
  Pane,
  PaneGroup,
  Popover,
  RadioGroup,
  SchemeSwitch,
  Select,
  Skeleton,
  Stack,
  StatusDot,
  Switch,
  Tabs,
  TextArea,
  TextInput,
  type Theme,
  ThemeProvider,
  ToastRegion,
  Toolbar,
  Tooltip,
  Tree,
  useCommandShortcut,
  useDensity,
  useToast,
} from '../src/index.js'

const THEMES: Record<string, Theme> = {
  Default: defineTheme(),
  'Violet accent, small radius': defineTheme({ accent: '#7c3aed', radius: 'sm' }),
  'Square, comfortable': defineTheme({ radius: 'none', density: 'comfortable' }),
}

const PEOPLE: Option[] = [
  'Ada Lovelace',
  'Grace Hopper',
  'Margaret Hamilton',
  'Katherine Johnson',
  'Radia Perlman',
  'Barbara Liskov',
].map((name) => ({ value: name.toLowerCase().replace(/\s+/g, '-'), label: name, hint: 'Person' }))
const STATUSES: Option[] = [
  { value: 'idea', label: 'Idea' },
  { value: 'writing', label: 'Writing' },
  { value: 'done', label: 'Done' },
]

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="g-section">
      <h2>{title}</h2>
      {children}
    </section>
  )
}

/** Every primitive once. Rendered twice: in light and in dark. */
function Specimen({ scheme }: { scheme: 'light' | 'dark' }) {
  const toast = useToast()
  const [tab, setTab] = useState('edit')
  const [title, setTitle] = useState('Pricing')
  const [status, setStatus] = useState<string | null>('writing')
  const [author, setAuthor] = useState<Option | null>(PEOPLE[0] ?? null)
  const [count, setCount] = useState<number | null>(3)
  const [when, setWhen] = useState('2026-12-01T09:00')
  const [featured, setFeatured] = useState(true)
  const [live, setLive] = useState(false)
  const [layout, setLayout] = useState('wide')
  const [dialog, setDialog] = useState(false)
  const [selected, setSelected] = useState('pricing')
  const [type, setType] = useState('pages')

  return (
    <div className="g-specimen">
      <h1 className="g-scheme">{scheme === 'light' ? 'Light' : 'Dark'}</h1>

      <Section title="Buttons">
        <Inline wrap>
          <Button variant="primary">Publish</Button>
          <Button icon={icons.Eye}>Preview</Button>
          <Button variant="quiet">Discard</Button>
          <Button variant="danger" icon={icons.Trash}>
            Delete
          </Button>
          <Button disabled>Disabled</Button>
          <Button variant="primary" disabled>
            Published
          </Button>
          <Button size="sm">Small</Button>
        </Inline>
        <Inline wrap>
          <IconButton icon={icons.Plus} label="New page" shortcut="N" />
          <IconButton icon={icons.Sort} label="Sort" />
          <IconButton icon={icons.Copy} label="Duplicate" variant="default" />
          <IconButton icon={icons.Trash} label="Remove" size="sm" />
          <Menu
            trigger={<IconButton icon={icons.More} label="More actions" tooltip={false} />}
            items={[
              {
                label: 'Duplicate',
                icon: icons.Copy,
                shortcut: '⌘D',
                onSelect: () => toast({ title: 'Duplicated' }),
              },
              { label: 'History', icon: icons.History, onSelect: () => setTab('history') },
              { kind: 'separator' },
              { label: 'Unpublish', onSelect: () => toast({ title: 'Unpublished', tone: 'warn' }) },
              { label: 'Delete', icon: icons.Trash, danger: true, onSelect: () => setDialog(true) },
            ]}
          />
          <Popover trigger={<Button icon={icons.Filter}>Filter</Button>} title="Filter pages">
            <Stack gap={2}>
              <Checkbox checked={featured} onChange={setFeatured} label="Featured only" />
              <Checkbox checked={live} onChange={setLive} label="Published only" />
            </Stack>
          </Popover>
          <Tooltip content="Saved 12 seconds ago">
            <Button variant="quiet" size="sm">
              Saved
            </Button>
          </Tooltip>
        </Inline>
      </Section>

      <Section title="Document views (quiet tabs)">
        <Tabs
          label="Document views"
          value={tab}
          onChange={setTab}
          items={[
            { value: 'edit', label: 'Edit' },
            { value: 'history', label: 'History' },
            { value: 'used', label: 'Used by', count: 3 },
            { value: 'problems', label: 'Problems', count: 1 },
          ]}
        >
          {(value) => <p className="g-panel">The {value} view takes the full document width.</p>}
        </Tabs>
      </Section>

      <Section title="Form">
        <FieldGroup>
          <Field label="Title" required>
            <TextInput value={title} onChange={(e) => setTitle(e.target.value)} />
          </Field>
          <Field label="Slug" width="half" help="The last part of the address.">
            <TextInput mono defaultValue="pricing" />
          </Field>
          <Field label="Status" width="half">
            <Select value={status} onChange={setStatus} options={STATUSES} />
          </Field>
          <Field label="Author" width="half" required>
            <Combobox value={author} onChange={setAuthor} options={PEOPLE} placeholder="Search people" />
          </Field>
          <Field label="Reading time" width="half" hint="minutes">
            <NumberInput value={count} onChange={setCount} min={0} max={60} />
          </Field>
          <Field label="Published at" width="half">
            <DateInput time value={when} onChange={setWhen} />
          </Field>
          <Field
            label="Summary"
            hint="Shown in search results, up to 160 characters"
            error={title === '' ? 'A title is needed to publish.' : undefined}
          >
            <TextArea defaultValue="Simple plans for teams of every size." />
          </Field>
          <Field label="Layout" width="half">
            <RadioGroup
              value={layout}
              onChange={setLayout}
              options={[
                { value: 'wide', label: 'Wide' },
                { value: 'narrow', label: 'Narrow' },
              ]}
            />
          </Field>
          <Field label="Live updates" width="half">
            <Switch checked={live} onChange={setLive} label={live ? 'On' : 'Off'} />
          </Field>
          <Fieldset legend="SEO" help="How the page looks in search results.">
            <Field label="Description" error="Must be at least 50 characters.">
              <TextInput defaultValue="Plans" />
            </Field>
          </Fieldset>
        </FieldGroup>
      </Section>

      <Section title="Status and display">
        <Inline wrap gap={3}>
          <StatusDot state="draft" showLabel />
          <StatusDot state="changed" showLabel label="Unpublished changes" />
          <StatusDot state="published" showLabel />
        </Inline>
        <Inline wrap>
          <Badge>Page</Badge>
          <Badge tone="warn">Draft, 3 changes</Badge>
          <Badge tone="ok">Published</Badge>
          <Badge tone="danger">1 problem</Badge>
          <Badge tone="info">Singleton</Badge>
          <Kbd>⌘K</Kbd>
          <Avatar name="Ada Lovelace" />
          <Avatar name="Grace Hopper" size={28} />
        </Inline>
        <Banner
          tone="danger"
          title="Sam Rivera changed the same fields while you were editing"
          actions={
            <>
              <Button size="sm" variant="primary">
                Review changes
              </Button>
              <Button size="sm">Keep mine</Button>
            </>
          }
        >
          Your other changes are kept.
        </Banner>
        <Banner tone="warn" title="You are signed out">
          Changes are kept here until you sign in again.
        </Banner>
        <Banner tone="ok">Everything is published.</Banner>
        <Banner>Translations are edited one language at a time.</Banner>
        <Stack gap={1}>
          <Skeleton width="60%" />
          <Skeleton width="40%" />
        </Stack>
        <EmptyState
          title="No pages yet"
          icon={icons.Document}
          action={
            <Button variant="primary" icon={icons.Plus}>
              New page
            </Button>
          }
        >
          Pages are the site's top-level content.
        </EmptyState>
      </Section>

      <Section title="Lists, tree and panes">
        <div className="g-frame" style={{ height: 300 }}>
          <PaneGroup
            side={[
              {
                id: 'types',
                label: 'Types',
                size: 150,
                content: (
                  <Pane title="Content" label="Types">
                    <Tree
                      label="Types"
                      selected={type}
                      onSelect={setType}
                      nodes={[
                        { id: 'pages', label: 'Pages', trailing: 24 },
                        { id: 'posts', label: 'Posts', trailing: 138 },
                        {
                          id: 'singletons',
                          label: 'Singletons',
                          children: [
                            { id: 'settings', label: 'Site settings' },
                            { id: 'nav', label: 'Navigation' },
                          ],
                        },
                      ]}
                    />
                  </Pane>
                ),
              },
              {
                id: 'docs',
                label: 'Documents',
                size: 220,
                content: (
                  <Pane
                    title="Pages"
                    label="Pages"
                    actions={<IconButton icon={icons.Plus} label="New page" size="sm" />}
                  >
                    {[
                      ['pricing', 'Pricing', 'changed', 'Edited 12 seconds ago by Ada'],
                      ['home', 'Home', 'published', 'Published yesterday'],
                      ['security', 'Security', 'draft', 'Never published'],
                    ].map(([id, name, state, meta]) => (
                      <ListRow
                        key={id}
                        title={name}
                        meta={meta}
                        leading={<StatusDot state={state as 'draft'} />}
                        selected={selected === id}
                        onSelect={() => setSelected(id as string)}
                      />
                    ))}
                  </Pane>
                ),
              },
            ]}
          >
            <Pane
              title="Pricing"
              actions={
                <Button size="sm" variant="primary">
                  Publish
                </Button>
              }
            >
              <p className="g-panel">
                Drag or focus an edge, then use the arrow keys. Enter collapses a pane.
              </p>
            </Pane>
          </PaneGroup>
        </div>
        <Toolbar label="Formatting">
          <IconButton icon={icons.Bold} label="Bold" shortcut="⌘B" />
          <IconButton icon={icons.Italic} label="Italic" shortcut="⌘I" />
          <IconButton icon={icons.Code} label="Code" />
          <IconButton icon={icons.ListBullet} label="Bulleted list" />
          <IconButton icon={icons.ListNumber} label="Numbered list" />
          <IconButton icon={icons.Link} label="Link" shortcut="⌘K" />
        </Toolbar>
      </Section>

      <Section title="Comparison table">
        <DataTable
          caption="Fields changed by both of you"
          rowKey={(row) => row.field}
          rows={[
            { field: 'Role', theirs: 'Commodore', mine: 'Writer (mine)', chosen: 'mine' },
            { field: 'Name', theirs: 'Grace Brewster Hopper', mine: 'Grace Hopper (mine)', chosen: 'theirs' },
          ]}
          columns={[
            { key: 'field', header: 'Field', cell: (row) => row.field, rowHeader: true, width: '24%' },
            { key: 'theirs', header: 'Their version', cell: (row) => row.theirs },
            { key: 'mine', header: 'Your version', cell: (row) => row.mine },
          ]}
          highlight={(row, column) => row.chosen === column}
        />
      </Section>

      <Section title="Dialog and toast">
        <Inline wrap>
          <Button onClick={() => setDialog(true)}>Open dialog</Button>
          <Button onClick={() => toast({ title: 'Published', description: 'Pricing is live.', tone: 'ok' })}>
            Toast
          </Button>
          <Button
            onClick={() =>
              toast({ title: 'Could not publish', description: 'The server did not answer.', tone: 'danger' })
            }
          >
            Error toast
          </Button>
        </Inline>
        <Dialog
          open={dialog}
          onOpenChange={setDialog}
          title="Delete Pricing?"
          description="The draft and the published version are deleted. History keeps a copy."
          actions={
            <>
              <Button onClick={() => setDialog(false)}>Cancel</Button>
              <Button variant="danger" onClick={() => setDialog(false)}>
                Delete
              </Button>
            </>
          }
        />
      </Section>
    </div>
  )
}

function ContrastTable({ theme }: { theme: Theme }) {
  const results = useMemo(() => checkContrast(theme), [theme])
  const failures = results.filter((r) => !r.ok)
  return (
    <details className="g-contrast">
      <summary>
        Contrast: {results.length - failures.length} of {results.length} pairs pass WCAG 2.2 AA
      </summary>
      <DataTable
        rowKey={(r) => `${r.scheme}-${r.fg}-${r.bg}`}
        rows={results}
        columns={[
          { key: 'scheme', header: 'Scheme', cell: (r) => r.scheme, width: '10%' },
          { key: 'pair', header: 'Pair', cell: (r) => `--vs-${r.fg} on --vs-${r.bg}` },
          { key: 'what', header: 'Used for', cell: (r) => r.what },
          { key: 'ratio', header: 'Ratio', cell: (r) => `${r.ratio?.toFixed(2)} / ${r.min}`, width: '12%' },
          {
            key: 'ok',
            header: 'Result',
            cell: (r) => <Badge tone={r.ok ? 'ok' : 'danger'}>{r.ok ? 'Pass' : 'Fail'}</Badge>,
            width: '10%',
          },
        ]}
      />
    </details>
  )
}

function Gallery({ themeName, setThemeName }: { themeName: string; setThemeName: (name: string) => void }) {
  const theme = THEMES[themeName] ?? THEMES.Default!
  const { density } = useDensity()
  const [palette, setPalette] = useState(false)
  useCommandShortcut(() => setPalette(true))
  const commands: Command[] = [
    { id: 'pages', label: 'Pages', group: 'Go to', icon: icons.Document, run: () => {} },
    { id: 'posts', label: 'Posts', group: 'Go to', icon: icons.Document, run: () => {} },
    { id: 'pricing', label: 'Pricing', hint: 'Page', group: 'Documents', run: () => {} },
    { id: 'publish', label: 'Publish', group: 'Document', shortcut: '⌘⇧P', run: () => {} },
    { id: 'scheme', label: 'Switch colour scheme', group: 'Studio', icon: icons.Sun, run: () => {} },
    { id: 'density', label: 'Switch density', group: 'Studio', icon: icons.Density, run: () => {} },
  ]
  return (
    <div className="g-page">
      <header className="g-bar">
        <strong>@vandracms/ui</strong>
        <span className="g-muted">{density}</span>
        <span style={{ flex: 1 }} />
        <div style={{ width: 240 }}>
          <Select
            aria-label="Theme"
            value={themeName}
            onChange={(v) => v && setThemeName(v)}
            options={Object.keys(THEMES).map((name) => ({ value: name, label: name }))}
          />
        </div>
        <Button size="sm" icon={icons.Command} onClick={() => setPalette(true)}>
          Commands <Kbd>⌘K</Kbd>
        </Button>
        <DensitySwitch />
        <SchemeSwitch />
      </header>
      <ContrastTable theme={theme} />
      <div className="g-columns">
        {(['light', 'dark'] as const).map((scheme) => (
          <ThemeProvider key={scheme} theme={theme} scheme={scheme} className="g-column">
            <ToastRegion>
              <Specimen scheme={scheme} />
            </ToastRegion>
          </ThemeProvider>
        ))}
      </div>
      <CommandPalette open={palette} onOpenChange={setPalette} commands={commands} />
    </div>
  )
}

const GALLERY_CSS = `
.g-page { min-height: 100vh; }
.g-bar { position: sticky; top: 0; z-index: 10; display: flex; align-items: center; gap: var(--vs-space-2); padding: var(--vs-space-2) var(--vs-space-4); background: var(--vs-surface); border-bottom: 1px solid var(--vs-border); }
.g-muted { color: var(--vs-text-muted); }
.g-contrast { padding: var(--vs-space-2) var(--vs-space-4); border-bottom: 1px solid var(--vs-border); }
.g-contrast summary { cursor: pointer; padding: var(--vs-space-1) 0; }
.g-columns { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 560px), 1fr)); }
.g-column { padding: var(--vs-space-5) var(--vs-space-5) var(--vs-space-8); }
.g-specimen { display: flex; flex-direction: column; gap: var(--vs-space-6); }
.g-scheme { font-size: var(--vs-text-xl); }
.g-section { display: flex; flex-direction: column; gap: var(--vs-space-3); }
.g-section > h2 { font-size: var(--vs-text-sm); color: var(--vs-text-muted); font-weight: 600; text-transform: uppercase; letter-spacing: .04em; }
.g-panel { padding: var(--vs-space-3) var(--vs-pane-pad); color: var(--vs-text-muted); }
.g-frame { border: 1px solid var(--vs-border); border-radius: var(--vs-radius-lg); overflow: hidden; background: var(--vs-bg); }
`

function App() {
  const [themeName, setThemeName] = useState('Default')
  return (
    <ThemeProvider theme={THEMES[themeName]} css={GALLERY_CSS}>
      <Gallery themeName={themeName} setThemeName={setThemeName} />
    </ThemeProvider>
  )
}

createRoot(document.getElementById('root') as HTMLElement).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
