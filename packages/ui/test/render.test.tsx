import { renderToString } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import {
  Avatar,
  Badge,
  Banner,
  Button,
  Checkbox,
  Combobox,
  DataTable,
  DateInput,
  EmptyState,
  Field,
  FieldGroup,
  IconButton,
  icons,
  ListRow,
  Menu,
  matchCommand,
  NumberInput,
  Pane,
  PaneGroup,
  RadioGroup,
  Select,
  StatusDot,
  Switch,
  Tabs,
  TextInput,
  ThemeProvider,
  Tree,
} from '../src/index.js'

const html = (node: React.ReactNode, scheme?: 'light' | 'dark') =>
  renderToString(<ThemeProvider scheme={scheme}>{node}</ThemeProvider>)

describe('ThemeProvider', () => {
  it('draws .vs-root with the scheme, density and one style tag', () => {
    const out = html(<p>hi</p>, 'dark')
    expect(out).toContain('class="vs-root"')
    expect(out).toContain('data-vs-scheme="dark"')
    expect(out).toContain('data-vs-density="compact"')
    expect(out.match(/<style>/g)).toHaveLength(1)
  })

  it('leaves the scheme attribute off for system', () => {
    expect(/<div class="vs-root"[^>]*>/.exec(html(<p>hi</p>))?.[0]).not.toContain('data-vs-scheme')
  })

  it('a nested provider with the same theme adds no styles', () => {
    const out = html(
      <ThemeProvider scheme="light">
        <p>inner</p>
      </ThemeProvider>,
      'dark',
    )
    expect(out.match(/<style>/g)).toHaveLength(1)
    expect(out).toContain('data-vs-scheme="light"')
  })
})

describe('Field', () => {
  it('wires the label, help and error to the control', () => {
    const out = html(
      <Field label="Title" help="Shown in lists" error="Needed to publish" required>
        <TextInput defaultValue="" />
      </Field>,
    )
    const id = /<input[^>]*\sid="([^"]+)"/.exec(out)?.[1]
    expect(id).toBeTruthy()
    expect(out).toContain(`for="${id}"`)
    expect(out).toContain(`aria-describedby="${id}-help ${id}-error"`)
    expect(out).toContain('aria-invalid="true"')
    expect(out).toMatch(/<input[^>]*required/)
  })
})

describe('every primitive renders on the server', () => {
  const noop = () => {}
  const cases: [string, React.ReactNode][] = [
    [
      'Button',
      <Button key="b" variant="primary" icon={icons.Plus}>
        New
      </Button>,
    ],
    ['IconButton', <IconButton key="i" icon={icons.Trash} label="Remove" />],
    [
      'Badge',
      <Badge key="g" tone="warn">
        Draft
      </Badge>,
    ],
    ['StatusDot', <StatusDot key="s" state="changed" />],
    ['Avatar', <Avatar key="a" name="Ada Lovelace" />],
    [
      'Banner',
      <Banner key="n" tone="danger" title="Conflict">
        Text
      </Banner>,
    ],
    ['EmptyState', <EmptyState key="e" title="Nothing" />],
    ['ListRow', <ListRow key="l" title="Pricing" meta="Edited now" href="#/doc/pricing" selected />],
    [
      'Pane',
      <Pane key="p" title="Pages">
        x
      </Pane>,
    ],
    [
      'PaneGroup',
      <PaneGroup key="pg" side={[{ id: 'a', label: 'Types', content: 'a' }]} split="preview">
        main
      </PaneGroup>,
    ],
    [
      'Tabs',
      <Tabs
        key="t"
        label="Views"
        value="edit"
        onChange={noop}
        items={[
          { value: 'edit', label: 'Edit' },
          { value: 'used', label: 'Used by', count: 2 },
        ]}
      />,
    ],
    [
      'Tree',
      <Tree key="tr" label="Types" nodes={[{ id: 'a', label: 'A', children: [{ id: 'b', label: 'B' }] }]} />,
    ],
    ['Select', <Select key="se" value="a" onChange={noop} options={[{ value: 'a', label: 'A' }]} />],
    ['Combobox', <Combobox key="c" value={null} onChange={noop} options={[{ value: 'a', label: 'A' }]} />],
    ['NumberInput', <NumberInput key="ni" value={2} onChange={noop} />],
    ['Checkbox', <Checkbox key="cb" checked onChange={noop} label="Featured" />],
    ['Switch', <Switch key="sw" checked={false} onChange={noop} label="Live" />],
    [
      'RadioGroup',
      <RadioGroup
        key="r"
        value="a"
        onChange={noop}
        options={[
          { value: 'a', label: 'A' },
          { value: 'b', label: 'B' },
        ]}
        aria-label="Pick"
      />,
    ],
    ['DateInput', <DateInput key="d" time value="2026-12-01T09:00" onChange={noop} />],
    [
      'FieldGroup',
      <FieldGroup key="fg">
        <Field label="A" width="half">
          <TextInput />
        </Field>
      </FieldGroup>,
    ],
    [
      'Menu',
      <Menu
        key="m"
        trigger={<Button>More</Button>}
        items={[{ label: 'Delete', onSelect: noop, danger: true }]}
      />,
    ],
    [
      'DataTable',
      <DataTable
        key="dt"
        rows={[{ id: '1' }]}
        rowKey={(r) => r.id}
        columns={[{ key: 'id', header: 'Id', cell: (r) => r.id }]}
        highlight={() => true}
      />,
    ],
  ]
  it.each(cases)('%s', (_name, node) => {
    expect(() => html(node)).not.toThrow()
  })

  it('an icon button is named by its label', () => {
    expect(html(<IconButton icon={icons.Trash} label="Remove" />)).toContain('aria-label="Remove"')
  })

  it('a document state is not told by colour alone', () => {
    const out = html(<StatusDot state="draft" />)
    expect(out).toContain('aria-label="Draft"')
    expect(out).toContain('vs-status-draft')
  })
})

describe('command matching', () => {
  const command = { id: 'x', label: 'Switch colour scheme', group: 'Studio', run: () => {} }
  it('matches word starts in any order', () => {
    expect(matchCommand(command, 'sch sw')).toBe(true)
    expect(matchCommand(command, 'studio')).toBe(true)
    expect(matchCommand(command, 'olour')).toBe(false)
  })
})
