import type { PathSegment } from '../errors.js'

/**
 * The two validation levels (spec section 04).
 *
 * - `structural` runs on every write, drafts included: names exist, values
 *   have the right shape, references point at existing documents of allowed
 *   types, ids and keys are well formed.
 * - `complete` runs on publish, and on every write to a store without drafts:
 *   everything structural, plus `required`, `min`, `max`, `unique`, custom
 *   validators and reference targets being published.
 */
export type ValidationLevel = 'structural' | 'complete'

/**
 * A location in a validated value. Array items with a `_key` are addressed by
 * key, as patches address them. Items without one (scalars in an array) are
 * addressed by position, which is the only place a number appears.
 */
export type IssuePath = Array<PathSegment | number>

/** What a rule checks. Stable strings, so agents and the Studio can match on them. */
export type IssueRule =
  // structural
  | 'type'
  | 'unknown_type'
  | 'unknown_field'
  | 'null'
  | 'id'
  | 'key'
  | 'duplicate_key'
  | 'enum'
  | 'locale'
  | 'system'
  | 'singleton'
  | 'id_taken'
  | 'reference_missing'
  | 'reference_type'
  | 'asset_type'
  | 'rich_text'
  // complete
  | 'required'
  | 'min'
  | 'max'
  | 'unique'
  | 'custom'
  | 'reference_unpublished'

/**
 * One failed check. Structured so that an agent can correct and retry
 * without guessing (spec section 07): where, which rule, what was expected.
 */
export interface ValidationIssue {
  path: IssuePath
  rule: IssueRule
  /** The level whose checks found it. A structural issue blocks every write. */
  level: ValidationLevel
  message: string
  /** The expected shape or value, in words, such as `a string` or `one of: idea, writing, done`. */
  expected?: string
}

/** Checks that need data outside the document and were not run. */
export type SkippedCheck = 'references' | 'unique'

export interface ValidationResult {
  /** True when there are no issues. Warnings do not count. */
  ok: boolean
  issues: ValidationIssue[]
  /**
   * Issues from `.warn()` validators, found at the complete level. They
   * never block a write or a publish, and `ok` ignores them.
   */
  warnings: ValidationIssue[]
  /**
   * Checks left out because no lookups were given. Empty when everything the
   * level asks for was checked. A write path must not treat a result with
   * skipped checks as a full pass.
   */
  skipped: SkippedCheck[]
}

/** What validation needs to know about a document a reference points at. */
export interface LookupTarget {
  _type: string
  /** Whether a published copy exists. */
  published: boolean
  /** For asset documents, so that `f.asset({ accept })` can be checked. */
  mimeType?: string
}

export interface UniqueCheck {
  type: string
  field: string
  value: unknown
  /** Field values the uniqueness is scoped to, `_locale` included on a document-localised type. */
  scope: Record<string, unknown>
  /** The document being validated, which never conflicts with itself. */
  excludeId: string
}

/**
 * Reads validation needs from outside the document. Core supplies these from
 * the configured store, see `storeLookups`. Tests can supply plain functions.
 */
export interface ValidationLookups {
  /** The documents with these ids that exist in either copy. Missing ids are left out. */
  documents(ids: readonly string[]): Promise<ReadonlyMap<string, LookupTarget>>
  /** Whether another published document of the type already holds the value. */
  isTaken?(check: UniqueCheck): Promise<boolean>
}

export interface ValidateOptions {
  level: ValidationLevel
  /** Without lookups, references and uniqueness are not checked and `skipped` says so. */
  lookups?: ValidationLookups
}
