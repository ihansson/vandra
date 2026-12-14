/**
 * A statement as text with `?` placeholders and its parameters, built so that
 * the two can never get out of step.
 */
export interface Sql {
  readonly text: string
  readonly params: readonly unknown[]
}

function isSql(value: unknown): value is Sql {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as Sql).text === 'string' &&
    Array.isArray((value as Sql).params)
  )
}

/** A tagged template. An interpolated `Sql` is spliced in, and any other value becomes a parameter. */
export function sql(strings: TemplateStringsArray, ...values: unknown[]): Sql {
  let text = strings[0] ?? ''
  const params: unknown[] = []
  for (const [at, value] of values.entries()) {
    if (isSql(value)) {
      text += value.text
      params.push(...value.params)
    } else {
      text += '?'
      params.push(value)
    }
    text += strings[at + 1] ?? ''
  }
  return { text, params }
}

/** Text that is part of the statement. Only for names and keywords this package wrote itself. */
export function raw(text: string): Sql {
  return { text, params: [] }
}

/** A string literal. Used for names that come from the schema, which have already passed its patterns. */
export function lit(value: string): Sql {
  return raw(`'${value.replaceAll("'", "''")}'`)
}

export function join(parts: readonly Sql[], separator: string): Sql {
  return {
    text: parts.map((part) => part.text).join(separator),
    params: parts.flatMap((part) => part.params),
  }
}

/** A comma-separated list of parameters. */
export function list(values: readonly unknown[]): Sql {
  return { text: values.map(() => '?').join(', '), params: [...values] }
}

/** Turn `?` placeholders into `$1`, `$2`, ... for Postgres, leaving quoted text alone. */
export function numbered(text: string): string {
  let out = ''
  let quote: string | undefined
  let count = 0
  for (const char of text) {
    if (quote) {
      if (char === quote) quote = undefined
      out += char
    } else if (char === "'" || char === '"') {
      quote = char
      out += char
    } else if (char === '?') out += `$${++count}`
    else out += char
  }
  return out
}
