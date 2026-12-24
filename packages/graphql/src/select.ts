/**
 * Turning a GraphQL selection into the `select` of the JSON query form, so
 * that one query to the engine answers a whole root field: references,
 * unions and reverse lookups included. Fragments, aliases, `@skip` and
 * `@include` are honoured.
 */
import type { FieldManifest, SelectForm } from '@vandracms/core'
import {
  type FieldNode,
  type FragmentDefinitionNode,
  GraphQLIncludeDirective,
  type GraphQLNamedType,
  type GraphQLObjectType,
  type GraphQLOutputType,
  type GraphQLResolveInfo,
  GraphQLSkipDirective,
  getArgumentValues,
  getDirectiveValues,
  getNamedType,
  isAbstractType,
  isObjectType,
  Kind,
  type SelectionSetNode,
} from 'graphql'
import { fieldMeta, typeMeta } from './schema.js'
import { toOrderBy, toWhere } from './where.js'

type Select = SelectForm | true
type SelectValue = SelectForm[string]

interface Walk {
  info: GraphQLResolveInfo
}

function included(
  walk: Walk,
  node: { readonly directives?: readonly import('graphql').DirectiveNode[] | undefined },
): boolean {
  if (!node.directives?.length) return true
  const skip = getDirectiveValues(GraphQLSkipDirective, node, walk.info.variableValues)
  if (skip?.if === true) return false
  const include = getDirectiveValues(GraphQLIncludeDirective, node, walk.info.variableValues)
  return include?.if !== false
}

function applies(walk: Walk, condition: string | undefined, type: GraphQLObjectType): boolean {
  if (condition === undefined || condition === type.name) return true
  const named = walk.info.schema.getType(condition)
  return named !== undefined && isAbstractType(named) && walk.info.schema.isSubType(named, type)
}

/** The fields selected on `type` below these nodes, by response key. */
export function collect(
  walk: Walk,
  type: GraphQLObjectType,
  sets: ReadonlyArray<SelectionSetNode | undefined>,
): Map<string, FieldNode[]> {
  const out = new Map<string, FieldNode[]>()
  const fragments = walk.info.fragments as Record<string, FragmentDefinitionNode>
  const visit = (set: SelectionSetNode | undefined) => {
    for (const selection of set?.selections ?? []) {
      if (!included(walk, selection)) continue
      if (selection.kind === Kind.FIELD) {
        const key = selection.alias?.value ?? selection.name.value
        const list = out.get(key)
        if (list) list.push(selection)
        else out.set(key, [selection])
      } else if (selection.kind === Kind.INLINE_FRAGMENT) {
        if (applies(walk, selection.typeCondition?.name.value, type)) visit(selection.selectionSet)
      } else if (selection.kind === Kind.FRAGMENT_SPREAD) {
        const fragment = fragments[selection.name.value]
        if (fragment && applies(walk, fragment.typeCondition.name.value, type)) visit(fragment.selectionSet)
      }
    }
  }
  for (const set of sets) visit(set)
  return out
}

function merge(a: SelectValue | undefined, b: SelectValue): SelectValue {
  if (a === undefined || a === true) return b
  if (b === true) return a
  const out: Record<string, SelectValue> = { ...(a as Record<string, SelectValue>) }
  for (const [key, value] of Object.entries(b as Record<string, SelectValue>))
    out[key] = merge(out[key], value)
  return out as SelectValue
}

/** The selection of an object type: a document, an object field or a union member. */
export function selectObject(walk: Walk, type: GraphQLObjectType, nodes: readonly FieldNode[]): SelectForm {
  const out: Record<string, SelectValue> = {}
  const fields = type.getFields()
  for (const [key, list] of collect(
    walk,
    type,
    nodes.map((node) => node.selectionSet),
  )) {
    const name = list[0]!.name.value
    const def = fields[name]
    const meta = def && fieldMeta(def)
    if (!def || !meta) continue
    switch (meta.kind) {
      case 'system':
        out[name] = true
        break
      case 'given':
        break
      case 'field':
        out[name] = merge(out[name], selectField(walk, def.type, meta.field, list))
        break
      case 'referencedBy': {
        const args = getArgumentValues(def, list[0]!, walk.info.variableValues)
        const form: Record<string, unknown> = { type: meta.type, field: meta.field }
        const where = toWhere(args.where)
        if (where) form.where = where
        if (meta.count) form.count = true
        else {
          const orderBy = toOrderBy(args.orderBy)
          if (orderBy) form.orderBy = orderBy
          if (typeof args.limit === 'number') form.limit = args.limit
          const item = getNamedType(def.type)
          form.select = isObjectType(item) ? selectDocument(walk, item, list) : { _id: true }
        }
        out[`${meta.key}${key}`] = { $referencedBy: form } as SelectValue
        break
      }
    }
  }
  return out as SelectForm
}

/** A document's selection. `_type` is always read, so unions and interfaces can tell types apart. */
export function selectDocument(walk: Walk, type: GraphQLObjectType, nodes: readonly FieldNode[]): SelectForm {
  return { _type: true, ...selectObject(walk, type, nodes) }
}

function selectField(
  walk: Walk,
  type: GraphQLOutputType,
  field: FieldManifest,
  nodes: readonly FieldNode[],
): Select {
  const kind = field.kind === 'array' ? field.of?.kind : field.kind
  const named: GraphQLNamedType = getNamedType(type)
  switch (kind) {
    case 'object':
      return isObjectType(named) ? selectObject(walk, named, nodes) : true
    case 'union': {
      if (!isAbstractType(named)) return true
      const out: Record<string, SelectValue> = {}
      for (const member of walk.info.schema.getPossibleTypes(named)) {
        const meta = typeMeta(member)
        if (meta?.kind === 'member') out[meta.tag] = selectObject(walk, member, nodes)
      }
      return out as SelectForm
    }
    case 'reference': {
      if (isObjectType(named)) return selectDocument(walk, named, nodes)
      if (!isAbstractType(named)) return true
      // A reference to several types is selected by type name. Every type is
      // listed, so a document of a type the query has no fragment for still
      // comes back, with at least its `_type`.
      const out: Record<string, SelectValue> = {}
      for (const target of walk.info.schema.getPossibleTypes(named)) {
        const meta = typeMeta(target)
        if (meta?.kind === 'document') out[meta.type] = selectDocument(walk, target, nodes)
      }
      return out as SelectForm
    }
    default:
      return true
  }
}

/** The selection for every document type a field can return, keyed by type name. */
export function selectByType(
  walk: Walk,
  types: readonly GraphQLObjectType[],
  nodes: readonly FieldNode[],
): SelectForm {
  const out: Record<string, SelectValue> = {}
  for (const type of types) {
    const meta = typeMeta(type)
    if (meta?.kind === 'document') out[meta.type] = selectDocument(walk, type, nodes)
  }
  return out as SelectForm
}
