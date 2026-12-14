/**
 * Everything the two databases say differently. Each expression is written
 * against the documents table under the alias `d`, and is exact about JSON
 * types: a number never equals a string, and a boolean is not a number.
 */
import { lit, raw, type Sql, sql } from './sql.js'

/** A value to test: a path inside the document's JSON, or one of the table's own text columns. */
export type Node = { readonly path: readonly string[] } | { readonly column: string }

export type Base = 'str' | 'num' | 'bool'

export interface TableNames {
  documents: string
  refs: string
  history: string
  meta: string
  search: string
}

export interface Dialect {
  readonly name: 'sqlite' | 'postgres'
  readonly TRUE: Sql
  readonly FALSE: Sql
  /** The placeholder for a JSON value passed as text. */
  readonly json: Sql
  /** Added to a row lock inside a write transaction. */
  readonly forUpdate: string
  /** The statements that create the tables, each safe to repeat. */
  ddl(names: TableNames, search: boolean): string[]
  /** A boolean expression that is never NULL. */
  truthy(expr: Sql): Sql
  /** True when the node holds any value, JSON null included. */
  exists(node: Node): Sql
  /** The value when it is of this JSON type, else NULL. Booleans come as 1 and 0. */
  typed(node: Node, base: Base): Sql
  /** 0 for a boolean, 1 for a number, 2 for a string, NULL for anything else or nothing. */
  rank(node: Node): Sql
  /** The value as a number for ordering: numbers, and booleans as 1 and 0. */
  sortNum(node: Node): Sql
  /** The value as text for ordering, compared by code point. */
  sortStr(node: Node): Sql
  /** Marks a text expression so that `<` and `>` compare by code point. */
  ordered(expr: Sql): Sql
  /** True when the node is a list that holds this value. */
  hasItem(node: Node, base: Base, value: string | number | boolean): Sql
  /** True when the node is a list that holds a reference to this id. */
  hasRef(node: Node, id: string): Sql
  contains(text: Sql, part: string): Sql
  startsWith(text: Sql, prefix: string): Sql
  /** True when the row under `d` matches every token, each as a prefix. */
  matches(names: TableNames, tokens: readonly string[]): Sql
  cast(expr: Sql, type: 'integer' | 'text'): Sql
}

const col = (name: string): Sql => raw(`d.${name}`)

// ---------------------------------------------------------------------------
// SQLite
// ---------------------------------------------------------------------------

function sqlitePath(path: readonly string[]): Sql {
  return lit(`$${path.map((key) => `."${key}"`).join('')}`)
}

export const sqlite: Dialect = {
  name: 'sqlite',
  TRUE: raw('1'),
  FALSE: raw('0'),
  json: raw('?'),
  forUpdate: '',

  ddl(t, search) {
    return [
      `CREATE TABLE IF NOT EXISTS ${t.documents} (
        rid INTEGER PRIMARY KEY,
        id TEXT NOT NULL,
        perspective TEXT NOT NULL,
        type TEXT NOT NULL,
        locale TEXT,
        translation_key TEXT,
        rev TEXT NOT NULL,
        doc TEXT NOT NULL,
        created_at TEXT,
        updated_at TEXT,
        UNIQUE (id, perspective)
      )`,
      `CREATE INDEX IF NOT EXISTS ${t.documents}_type ON ${t.documents} (type, perspective)`,
      `CREATE INDEX IF NOT EXISTS ${t.documents}_translation ON ${t.documents} (translation_key, locale)`,
      `CREATE TABLE IF NOT EXISTS ${t.refs} (
        from_id TEXT NOT NULL,
        from_perspective TEXT NOT NULL,
        path TEXT NOT NULL,
        to_id TEXT NOT NULL
      )`,
      `CREATE INDEX IF NOT EXISTS ${t.refs}_to ON ${t.refs} (to_id, from_perspective)`,
      `CREATE INDEX IF NOT EXISTS ${t.refs}_from ON ${t.refs} (from_id, from_perspective)`,
      `CREATE TABLE IF NOT EXISTS ${t.history} (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        id TEXT NOT NULL,
        perspective TEXT NOT NULL,
        rev TEXT NOT NULL,
        actor TEXT NOT NULL,
        time TEXT NOT NULL,
        operation TEXT NOT NULL,
        patch TEXT,
        doc TEXT
      )`,
      `CREATE INDEX IF NOT EXISTS ${t.history}_id ON ${t.history} (id, seq)`,
      `CREATE TABLE IF NOT EXISTS ${t.meta} (key TEXT PRIMARY KEY, value TEXT NOT NULL)`,
      ...(search
        ? [
            `CREATE VIRTUAL TABLE IF NOT EXISTS ${t.search} USING fts5(body, tokenize = 'unicode61 remove_diacritics 2')`,
          ]
        : []),
    ]
  },

  truthy: (expr) => sql`COALESCE(${expr}, 0)`,

  exists(node) {
    if ('column' in node) return sql`(${col(node.column)} IS NOT NULL)`
    return sql`(json_type(d.doc, ${sqlitePath(node.path)}) IS NOT NULL)`
  },

  typed(node, base) {
    if ('column' in node) return base === 'str' ? col(node.column) : raw('NULL')
    const path = sqlitePath(node.path)
    if (base === 'str')
      return sql`(CASE WHEN json_type(d.doc, ${path}) = 'text' THEN json_extract(d.doc, ${path}) END)`
    if (base === 'num')
      return sql`(CASE WHEN json_type(d.doc, ${path}) IN ('integer', 'real') THEN json_extract(d.doc, ${path}) END)`
    return sql`(CASE json_type(d.doc, ${path}) WHEN 'true' THEN 1 WHEN 'false' THEN 0 END)`
  },

  rank(node) {
    if ('column' in node) return sql`(CASE WHEN ${col(node.column)} IS NOT NULL THEN 2 END)`
    return sql`(CASE json_type(d.doc, ${sqlitePath(node.path)}) WHEN 'true' THEN 0 WHEN 'false' THEN 0 WHEN 'integer' THEN 1 WHEN 'real' THEN 1 WHEN 'text' THEN 2 END)`
  },

  sortNum(node) {
    if ('column' in node) return raw('NULL')
    const path = sqlitePath(node.path)
    return sql`(CASE json_type(d.doc, ${path}) WHEN 'integer' THEN json_extract(d.doc, ${path}) WHEN 'real' THEN json_extract(d.doc, ${path}) WHEN 'true' THEN 1 WHEN 'false' THEN 0 END)`
  },

  sortStr(node) {
    return this.typed(node, 'str')
  },

  // SQLite compares text byte by byte unless told otherwise, which is code point order.
  ordered: (expr) => expr,

  hasItem(node, base, value) {
    if ('column' in node) return this.FALSE
    const path = sqlitePath(node.path)
    const item =
      base === 'str'
        ? sql`je.type = 'text' AND je.value = ${value}`
        : base === 'num'
          ? sql`je.type IN ('integer', 'real') AND je.value = ${value}`
          : raw(`je.type = '${value ? 'true' : 'false'}'`)
    return sql`(COALESCE(json_type(d.doc, ${path}) = 'array', 0) AND EXISTS (SELECT 1 FROM json_each(d.doc, ${path}) je WHERE ${item}))`
  },

  hasRef(node, id) {
    if ('column' in node) return this.FALSE
    const path = sqlitePath(node.path)
    return sql`(COALESCE(json_type(d.doc, ${path}) = 'array', 0) AND EXISTS (SELECT 1 FROM json_each(d.doc, ${path}) je WHERE je.type = 'object' AND json_type(je.value, '$._ref') = 'text' AND json_extract(je.value, '$._ref') = ${id}))`
  },

  contains: (text, part) => sql`(instr(${text}, ${part}) > 0)`,
  startsWith: (text, prefix) => sql`(substr(${text}, 1, length(${prefix})) = ${prefix})`,

  matches(t, tokens) {
    const query = tokens.map((token) => `"${token.replaceAll('"', '""')}"*`).join(' ')
    return sql`(d.rid IN (SELECT rowid FROM ${raw(t.search)} WHERE ${raw(t.search)} MATCH ${query}))`
  },

  cast: (expr, type) => sql`CAST(${expr} AS ${raw(type === 'integer' ? 'INTEGER' : 'TEXT')})`,
}

// ---------------------------------------------------------------------------
// Postgres
// ---------------------------------------------------------------------------

function pgPath(path: readonly string[]): Sql {
  return lit(`{${path.map((key) => `"${key}"`).join(',')}}`)
}
const pgNode = (path: readonly string[]): Sql => sql`(d.doc #> ${pgPath(path)})`
const pgText = (path: readonly string[]): Sql => sql`(d.doc #>> ${pgPath(path)})`

/** A tsquery in which every token is a prefix. Tokens are letters and digits only. */
export function pgQuery(tokens: readonly string[]): string {
  return tokens.map((token) => `'${token.replaceAll("'", "''")}':*`).join(' & ')
}

export const postgres: Dialect = {
  name: 'postgres',
  TRUE: raw('TRUE'),
  FALSE: raw('FALSE'),
  json: raw('?::jsonb'),
  forUpdate: ' FOR UPDATE',

  ddl(t, search) {
    return [
      `CREATE TABLE IF NOT EXISTS ${t.documents} (
        id TEXT COLLATE "C" NOT NULL,
        perspective TEXT NOT NULL,
        type TEXT COLLATE "C" NOT NULL,
        locale TEXT,
        translation_key TEXT,
        rev TEXT NOT NULL,
        doc JSONB NOT NULL,
        created_at TEXT,
        updated_at TEXT,
        search TSVECTOR,
        PRIMARY KEY (id, perspective)
      )`,
      `CREATE INDEX IF NOT EXISTS ${t.documents}_type ON ${t.documents} (type, perspective)`,
      `CREATE INDEX IF NOT EXISTS ${t.documents}_translation ON ${t.documents} (translation_key, locale)`,
      ...(search
        ? [`CREATE INDEX IF NOT EXISTS ${t.documents}_search ON ${t.documents} USING GIN (search)`]
        : []),
      `CREATE TABLE IF NOT EXISTS ${t.refs} (
        from_id TEXT NOT NULL,
        from_perspective TEXT NOT NULL,
        path TEXT NOT NULL,
        to_id TEXT NOT NULL
      )`,
      `CREATE INDEX IF NOT EXISTS ${t.refs}_to ON ${t.refs} (to_id, from_perspective)`,
      `CREATE INDEX IF NOT EXISTS ${t.refs}_from ON ${t.refs} (from_id, from_perspective)`,
      `CREATE TABLE IF NOT EXISTS ${t.history} (
        seq BIGSERIAL PRIMARY KEY,
        id TEXT NOT NULL,
        perspective TEXT NOT NULL,
        rev TEXT NOT NULL,
        actor TEXT NOT NULL,
        time TEXT NOT NULL,
        operation TEXT NOT NULL,
        patch JSONB,
        doc JSONB
      )`,
      `CREATE INDEX IF NOT EXISTS ${t.history}_id ON ${t.history} (id, seq)`,
      `CREATE TABLE IF NOT EXISTS ${t.meta} (key TEXT PRIMARY KEY, value TEXT NOT NULL)`,
    ]
  },

  truthy: (expr) => sql`COALESCE(${expr}, FALSE)`,

  exists(node) {
    if ('column' in node) return sql`(${col(node.column)} IS NOT NULL)`
    return sql`(${pgNode(node.path)} IS NOT NULL)`
  },

  typed(node, base) {
    if ('column' in node)
      return base === 'str' ? col(node.column) : raw(base === 'num' ? 'NULL::numeric' : 'NULL::int')
    const value = pgNode(node.path)
    if (base === 'str')
      return sql`(CASE WHEN jsonb_typeof(${value}) = 'string' THEN ${pgText(node.path)} END)`
    if (base === 'num')
      return sql`(CASE WHEN jsonb_typeof(${value}) = 'number' THEN ${pgText(node.path)}::numeric END)`
    return sql`(CASE WHEN jsonb_typeof(${value}) = 'boolean' THEN (CASE WHEN ${pgText(node.path)} = 'true' THEN 1 ELSE 0 END) END)`
  },

  rank(node) {
    if ('column' in node) return sql`(CASE WHEN ${col(node.column)} IS NOT NULL THEN 2 END)`
    return sql`(CASE jsonb_typeof(${pgNode(node.path)}) WHEN 'boolean' THEN 0 WHEN 'number' THEN 1 WHEN 'string' THEN 2 END)`
  },

  sortNum(node) {
    if ('column' in node) return raw('NULL::numeric')
    return sql`(CASE jsonb_typeof(${pgNode(node.path)}) WHEN 'number' THEN ${pgText(node.path)}::numeric WHEN 'boolean' THEN (CASE WHEN ${pgText(node.path)} = 'true' THEN 1 ELSE 0 END)::numeric END)`
  },

  sortStr(node) {
    return this.ordered(this.typed(node, 'str'))
  },

  ordered: (expr) => sql`(${expr} COLLATE "C")`,

  hasItem(node, _base, value) {
    if ('column' in node) return this.FALSE
    const list = pgNode(node.path)
    return sql`(COALESCE(jsonb_typeof(${list}) = 'array', FALSE) AND ${list} @> ${JSON.stringify([value])}::jsonb)`
  },

  hasRef(node, id) {
    if ('column' in node) return this.FALSE
    const list = pgNode(node.path)
    return sql`(COALESCE(jsonb_typeof(${list}) = 'array', FALSE) AND ${list} @> ${JSON.stringify([{ _ref: id }])}::jsonb)`
  },

  contains: (text, part) => sql`(strpos(${text}, ${part}) > 0)`,
  startsWith: (text, prefix) => sql`(left(${text}, char_length(${prefix}::text)) = ${prefix})`,

  matches: (_t, tokens) => sql`(d.search @@ to_tsquery('simple', ${pgQuery(tokens)}))`,

  cast: (expr, type) => sql`CAST(${expr} AS ${raw(type === 'integer' ? 'BIGINT' : 'TEXT')})`,
}

export function dialectOf(name: 'sqlite' | 'postgres'): Dialect {
  return name === 'sqlite' ? sqlite : postgres
}
