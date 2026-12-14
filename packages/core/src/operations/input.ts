/**
 * `s`: the small schema builder operations use for their input and output
 * (spec section 02). One definition gives three things: the TypeScript type,
 * a runtime check that reports structured errors, and a JSON Schema that the
 * MCP and HTTP surfaces publish as the tool or route definition.
 *
 * It is deliberately small. It describes JSON as it arrives over the wire and
 * nothing else. Content is described by the field builder `f`.
 */
import { type Path, VandraError } from '../errors.js'

export type JsonSchema = { [key: string]: unknown }

/** One problem found in an operation's input. The same shape validation issues use. */
export interface InputIssue {
  path: Array<string | number>
  rule: 'type' | 'required' | 'unknown_field' | 'min' | 'max' | 'enum' | 'pattern'
  message: string
  expected?: string
}

interface Check {
  issues: InputIssue[]
}

type Kind = 'string' | 'number' | 'boolean' | 'enum' | 'array' | 'object' | 'record' | 'unknown' | 'custom'

interface Def {
  kind: Kind
  optional: boolean
  description?: string
  min?: number
  max?: number
  int?: boolean
  pattern?: RegExp
  values?: readonly string[]
  item?: AnyInput
  shape?: Record<string, AnyInput>
  jsonSchema?: JsonSchema
  check?: (value: unknown) => string | undefined
}

function describe(value: unknown): string {
  if (value === null) return 'null'
  if (Array.isArray(value)) return 'an array'
  if (typeof value === 'string') return 'a string'
  if (typeof value === 'object') return 'an object'
  return `${typeof value === 'undefined' ? 'nothing' : `a ${typeof value}`}`
}

function isPlain(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * A value description. `T` is the TypeScript type and `O` records whether the
 * value may be left out, which is what makes an object key optional.
 */
export class InputSchema<T = unknown, O extends boolean = false> {
  declare readonly '~t': T
  declare readonly '~optional': O
  readonly def: Readonly<Def>

  constructor(def: Def) {
    this.def = Object.freeze({ ...def })
  }

  private with(change: Partial<Def>): any {
    return new InputSchema({ ...this.def, ...change })
  }

  /** The value may be left out. */
  optional(): InputSchema<T, true> {
    return this.with({ optional: true })
  }

  /** Help text. It becomes the parameter documentation agents read. */
  describe(text: string): this {
    return this.with({ description: text })
  }

  /** Smallest length of a string or array, or smallest number. */
  min(n: number): this {
    return this.with({ min: n })
  }

  /** Largest length of a string or array, or largest number. */
  max(n: number): this {
    return this.with({ max: n })
  }

  /** Numbers only: whole numbers. */
  int(this: InputSchema<number, O>): InputSchema<number, O> {
    return this.with({ int: true })
  }

  /** Strings only. */
  pattern(this: InputSchema<string, O>, pattern: RegExp): InputSchema<string, O> {
    return this.with({ pattern })
  }

  /**
   * Check a value and return it typed. Throws a `validation` error whose
   * `details.issues` lists every problem with its path.
   */
  parse(value: unknown, what = 'The input'): T {
    const check: Check = { issues: [] }
    this.visit(value, [], check)
    const first = check.issues[0]
    if (first) {
      const at = first.path.length ? `${first.path.join('.')}: ` : ''
      const more = check.issues.length > 1 ? ` (and ${check.issues.length - 1} more)` : ''
      throw new VandraError('validation', `${what} is not valid. ${at}${first.message}${more}`, {
        path: first.path.filter((segment) => typeof segment === 'string') as Path,
        details: { issues: check.issues },
      })
    }
    return value as T
  }

  /** The problems with a value, without throwing. */
  issues(value: unknown): InputIssue[] {
    const check: Check = { issues: [] }
    this.visit(value, [], check)
    return check.issues
  }

  private visit(value: unknown, path: Array<string | number>, check: Check): void {
    const def = this.def
    const wrong = (expected: string) =>
      check.issues.push({
        path,
        rule: 'type',
        message: `Expected ${expected}, got ${describe(value)}.`,
        expected,
      })
    if (value === undefined) {
      if (!def.optional) check.issues.push({ path, rule: 'required', message: 'This is required.' })
      return
    }
    if (value === null && def.kind !== 'custom' && def.kind !== 'unknown') {
      check.issues.push({ path, rule: 'type', message: 'null is not a value. Leave the field out instead.' })
      return
    }
    switch (def.kind) {
      case 'string': {
        if (typeof value !== 'string') return void wrong('a string')
        const length = [...value].length
        if (def.min !== undefined && length < def.min)
          check.issues.push({ path, rule: 'min', message: `Needs at least ${def.min} characters.` })
        if (def.max !== undefined && length > def.max)
          check.issues.push({ path, rule: 'max', message: `Allows at most ${def.max} characters.` })
        if (def.pattern && !def.pattern.test(value))
          check.issues.push({
            path,
            rule: 'pattern',
            message: `"${value}" does not have the expected form.`,
            expected: String(def.pattern),
          })
        return
      }
      case 'number': {
        if (typeof value !== 'number' || !Number.isFinite(value)) return void wrong('a number')
        if (def.int && !Number.isInteger(value)) return void wrong('a whole number')
        if (def.min !== undefined && value < def.min)
          check.issues.push({ path, rule: 'min', message: `Must be at least ${def.min}.` })
        if (def.max !== undefined && value > def.max)
          check.issues.push({ path, rule: 'max', message: `Must be at most ${def.max}.` })
        return
      }
      case 'boolean':
        if (typeof value !== 'boolean') wrong('true or false')
        return
      case 'enum': {
        const values = def.values ?? []
        if (typeof value !== 'string' || !values.includes(value))
          check.issues.push({
            path,
            rule: 'enum',
            message: `Expected one of: ${values.join(', ')}.`,
            expected: `one of: ${values.join(', ')}`,
          })
        return
      }
      case 'array': {
        if (!Array.isArray(value)) return void wrong('an array')
        if (def.min !== undefined && value.length < def.min)
          check.issues.push({ path, rule: 'min', message: `Needs at least ${def.min} items.` })
        if (def.max !== undefined && value.length > def.max)
          check.issues.push({ path, rule: 'max', message: `Allows at most ${def.max} items.` })
        value.forEach((item, at) => {
          ;(def.item as InputSchema).visit(item, [...path, at], check)
        })
        return
      }
      case 'object': {
        if (!isPlain(value)) return void wrong('an object')
        const shape = def.shape ?? {}
        for (const key of Object.keys(value))
          if (!Object.hasOwn(shape, key))
            check.issues.push({
              path: [...path, key],
              rule: 'unknown_field',
              message: `"${key}" is not a known field.`,
              expected: `one of: ${Object.keys(shape).join(', ')}`,
            })
        for (const [key, item] of Object.entries(shape)) {
          const own = Object.hasOwn(value, key) ? value[key] : undefined
          ;(item as InputSchema).visit(own, [...path, key], check)
        }
        return
      }
      case 'record': {
        if (!isPlain(value)) return void wrong('an object')
        for (const [key, item] of Object.entries(value))
          (def.item as InputSchema).visit(item, [...path, key], check)
        return
      }
      case 'custom': {
        const message = def.check?.(value)
        if (message !== undefined) check.issues.push({ path, rule: 'type', message })
        return
      }
      case 'unknown':
        return
    }
  }

  /** The JSON Schema for this value, for tool definitions and OpenAPI. */
  toJSONSchema(): JsonSchema {
    const def = this.def
    const out: JsonSchema = {}
    switch (def.kind) {
      case 'string':
        out.type = 'string'
        if (def.min !== undefined) out.minLength = def.min
        if (def.max !== undefined) out.maxLength = def.max
        if (def.pattern) out.pattern = def.pattern.source
        break
      case 'number':
        out.type = def.int ? 'integer' : 'number'
        if (def.min !== undefined) out.minimum = def.min
        if (def.max !== undefined) out.maximum = def.max
        break
      case 'boolean':
        out.type = 'boolean'
        break
      case 'enum':
        out.type = 'string'
        out.enum = [...(def.values ?? [])]
        break
      case 'array':
        out.type = 'array'
        out.items = (def.item as InputSchema).toJSONSchema()
        if (def.min !== undefined) out.minItems = def.min
        if (def.max !== undefined) out.maxItems = def.max
        break
      case 'object': {
        const shape = def.shape ?? {}
        out.type = 'object'
        out.properties = Object.fromEntries(
          Object.entries(shape).map(([key, item]) => [key, item.toJSONSchema()]),
        )
        const required = Object.entries(shape)
          .filter(([, item]) => !item.def.optional)
          .map(([key]) => key)
        if (required.length) out.required = required
        out.additionalProperties = false
        break
      }
      case 'record':
        out.type = 'object'
        out.additionalProperties = (def.item as InputSchema).toJSONSchema()
        break
      case 'custom':
        Object.assign(out, def.jsonSchema ?? {})
        break
      case 'unknown':
        break
    }
    if (def.description !== undefined) out.description = def.description
    return out
  }
}

export type AnyInput = InputSchema<any, boolean>

/** The TypeScript type a schema describes. */
export type Infer<S> = S extends InputSchema<infer T, any> ? T : never

type Flatten<T> = { [K in keyof T]: T[K] } & {}

type ObjectOf<Shape extends Record<string, AnyInput>> = Flatten<
  {
    [K in keyof Shape as Shape[K] extends InputSchema<any, true> ? never : K]: Infer<Shape[K]>
  } & {
    [K in keyof Shape as Shape[K] extends InputSchema<any, true> ? K : never]?: Infer<Shape[K]>
  }
>

export const s = {
  string: (): InputSchema<string> => new InputSchema({ kind: 'string', optional: false }),
  number: (): InputSchema<number> => new InputSchema({ kind: 'number', optional: false }),
  boolean: (): InputSchema<boolean> => new InputSchema({ kind: 'boolean', optional: false }),
  /** One of a fixed list of strings. */
  enum: <const V extends readonly string[]>(values: V): InputSchema<V[number]> =>
    new InputSchema({ kind: 'enum', optional: false, values }),
  array: <I extends AnyInput>(item: I): InputSchema<Array<Infer<I>>> =>
    new InputSchema({ kind: 'array', optional: false, item }),
  /** An object with exactly these keys. Unknown keys are rejected. */
  object: <Shape extends Record<string, AnyInput>>(shape: Shape): InputSchema<ObjectOf<Shape>> =>
    new InputSchema({ kind: 'object', optional: false, shape }),
  /** An object with any keys, all holding the same kind of value. */
  record: <I extends AnyInput>(item: I): InputSchema<Record<string, Infer<I>>> =>
    new InputSchema({ kind: 'record', optional: false, item }),
  /** Any JSON value. */
  unknown: (): InputSchema<unknown> => new InputSchema({ kind: 'unknown', optional: false }),
  /**
   * A value whose shape something else checks, such as a query (checked
   * against the schema) or a list of patch steps (checked when applied). `T`
   * is its type and `jsonSchema` is what tool definitions show for it. `check`
   * returns a message for a value that is plainly the wrong shape.
   */
  custom: <T>(options: { jsonSchema?: JsonSchema; check?: (value: unknown) => string | undefined } = {}) =>
    new InputSchema<T>({
      kind: 'custom',
      optional: false,
      ...(options.jsonSchema ? { jsonSchema: options.jsonSchema } : {}),
      ...(options.check ? { check: options.check } : {}),
    }),
}
