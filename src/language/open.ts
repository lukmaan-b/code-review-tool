import { type Checker, SymbolFlags, type Symbol as TsSymbol, type Type, TypeFlags, type UnionType } from 'typescript/sync'
import type { Opened } from '../core/contracts.ts'

const MAX_MEMBERS = 40
const UNNAMED = /^__(type|object|function|class)?$/

/** A type's text, split where a named type could be opened in place. */
type Part = string | Slot
interface Slot {
  type: Type
  name: string
  inside?: Part[]
}

/**
 * Writes a type with `count` of the types it mentions opened in place, nearest first.
 * Null when it doesn't mention that many. A type's own declaration starts with its keyword and name;
 * `shown` says its members are already on screen, so opening them doesn't count.
 */
export function openTypes(checker: Checker, type: Type, count: number, declared?: { start: string; shown: boolean }): Opened | null {
  const root: Part[] = declared ? [declared.start, { type, name: '' }] : parts(checker, type)
  if (declared?.shown) count++
  const seen = new Set<number>()
  const queue = root.filter(isSlot)
  let latest: Slot | undefined
  for (let i = 0; i < queue.length && count; i++) {
    const slot = queue[i]
    // Opening a type once is enough, and a type that mentions itself would never end.
    if (seen.has(slot.type.id)) continue
    seen.add(slot.type.id)
    const inside = members(checker, slot.type)
    if (!inside) continue
    slot.inside = inside
    queue.push(...inside.filter(isSlot))
    latest = slot
    count--
  }
  if (count || !latest) return null

  let text = ''
  let start = 0
  let end = 0
  const write = (list: Part[], indent: string) => {
    for (const part of list) {
      if (typeof part === 'string') text += part.replaceAll('\n', `\n${indent}`)
      else if (!part.inside) text += part.name
      else {
        const from = text.length
        const line = text.slice(text.lastIndexOf('\n') + 1)
        write(part.inside, /^ */.exec(line)![0])
        if (part === latest) [start, end] = [from, text.length]
      }
    }
  }
  write(root, '')
  return { text, start, end }
}

const isSlot = (p: Part): p is Slot => typeof p !== 'string'

/** A type as it's mentioned: its name if it has one, otherwise what it's made of. */
function parts(checker: Checker, type: Type, { optional = false, depth = 0 } = {}): Part[] {
  const name = checker.typeToString(type)
  if (depth > 8) return [name]
  const inner = (t: Type) => parts(checker, t, { depth: depth + 1 })
  /** For places where `a | b` or a function would read wrongly without brackets. */
  const bracketed = (t: Type): Part[] => {
    const compound = !t.getAliasSymbol() && (t.isUnionType() || t.isIntersectionType() || isFunction(t))
    const list = inner(t)
    return compound && !(list.length === 1 && isSlot(list[0])) && name !== 'boolean' ? ['(', ...list, ')'] : list
  }

  if (type.getAliasSymbol()) return [{ type, name }]
  if (type.isUnionType()) {
    if (type.flags & TypeFlags.Boolean) return [name]
    if (isEnum(type)) return [{ type, name }]
    const all = union(type)
    const kept = optional ? all.filter(t => !(t.flags & TypeFlags.Undefined)) : all
    if (kept.length === all.length && !kept.some(mentions)) return [name]
    if (kept.length === 1) return inner(kept[0])
    const out: Part[][] = []
    for (const t of kept) {
      // `boolean` is kept as `false | true`.
      const text = checker.typeToString(t)
      if (text === 'true' && out.some(p => p[0] === 'false')) out[out.findIndex(p => p[0] === 'false')] = ['boolean']
      else if (text === 'false' && out.some(p => p[0] === 'true')) out[out.findIndex(p => p[0] === 'true')] = ['boolean']
      else out.push(isFunction(t) ? ['(', ...inner(t), ')'] : inner(t))
    }
    return join(out, ' | ')
  }
  if (type.isIntersectionType()) return join(type.getTypes().map(bracketed), ' & ')
  if (!type.isObjectType()) return [name]
  if (checker.isArrayType(type)) {
    const [element] = checker.getTypeArguments(type as never)
    return element ? [name.startsWith('readonly ') ? 'readonly ' : '', ...bracketed(element), '[]'] : [name]
  }
  if (type.isTupleType()) {
    const { elementFlags, labeledElementDeclarations, readonly } = type.getTarget()
    if (labeledElementDeclarations?.some(d => d) || elementFlags.some(f => f !== 1)) return [name]
    return [readonly ? 'readonly [' : '[', ...join(checker.getTypeArguments(type).map(inner), ', '), ']']
  }
  if (isFunction(type)) return signature(checker, type.getCallSignatures()[0], name, depth)
  const symbol = type.getSymbol()
  if (symbol && !UNNAMED.test(symbol.name) && builtIn(symbol)) {
    // `Promise` or `Map` isn't worth opening, but what it holds is.
    const holds = type.isTypeReference() ? checker.getTypeArguments(type) : []
    return holds.length && name.endsWith('>') && name.startsWith(`${symbol.name}<`) ? [`${symbol.name}<`, ...join(holds.map(inner), ', '), '>'] : [name]
  }
  return [{ type, name }]
}

/** What's inside a named type, or null when there's nothing to show. */
function members(checker: Checker, type: Type): Part[] | null {
  if (isEnum(type)) {
    const names = (type as UnionType).getTypes().map(t => `${t.getSymbol()?.name}${t.isLiteralType() ? ` = ${JSON.stringify(t.value)}` : ''}`)
    return [`{\n  ${names.join('\n  ')}\n}`]
  }
  const named = type.getAliasSymbol()
  if (type.isUnionType() || type.isIntersectionType()) {
    if (!named) return null
    const each = (type.isUnionType() ? union(type) : type.getTypes()).map(t => parts(checker, t, { depth: 1 }))
    if (type.isUnionType()) return join(each, ' | ')
  } else if (named && isFunction(type)) return signature(checker, type.getCallSignatures()[0], '', 0)
  else if (named && (!type.isObjectType() || checker.isArrayType(type) || checker.isTupleType(type))) return null
  const lines: Part[][] = []
  for (const s of type.getCallSignatures()) lines.push([checker.signatureToString(s)])
  for (const info of type.getIndexInfos()) lines.push([`[key: ${checker.typeToString(info.keyType)}]: `, ...parts(checker, info.valueType, { depth: 1 })])
  const all = checker.getPropertiesOfType(type).filter(p => !/^(#|__#)/.test(p.name))
  // What a type gets from extending `Function` or `HTMLElement` would bury its own members.
  const own = all.filter(p => !builtIn(p))
  const properties = own.length ? own : all
  for (const p of properties.slice(0, MAX_MEMBERS)) {
    const optional = !!(p.flags & SymbolFlags.Optional)
    lines.push([`${key(p.name)}${optional ? '?' : ''}: `, ...parts(checker, checker.getTypeOfSymbol(p), { optional, depth: 1 })])
  }
  if (properties.length > MAX_MEMBERS) lines.push([`… ${properties.length - MAX_MEMBERS} more`])
  return lines.length ? ['{\n  ', ...join(lines, '\n  '), '\n}'] : null
}

function signature(checker: Checker, s: ReturnType<Type['getCallSignatures']>[number], name: string, depth: number): Part[] {
  const text = name || checker.signatureToString(s)
  const parameters = s.getParameters()
  const list = parameters.map((p, i): Part[] => {
    const rest = s.hasRestParameter && i === parameters.length - 1
    const node = p.valueDeclaration?.resolve() as { questionToken?: unknown; initializer?: unknown; name?: { getText?: () => string } } | undefined
    const optional = !rest && !!(node?.questionToken || node?.initializer)
    const label = p.name.startsWith('__') ? (node?.name?.getText?.() ?? `arg${i}`) : p.name
    return [`${rest ? '...' : ''}${label}${optional ? '?' : ''}: `, ...parts(checker, checker.getTypeOfSymbol(p), { optional, depth: depth + 1 })]
  })
  const own = s.getThisParameter()
  if (own) list.unshift(['this: ', ...parts(checker, checker.getTypeOfSymbol(own), { depth: depth + 1 })])
  const generics = s.getTypeParameters().map(t => {
    const limit = t.getConstraint()
    const usual = t.getDefault()
    return `${checker.typeToString(t)}${limit ? ` extends ${checker.typeToString(limit)}` : ''}${usual ? ` = ${checker.typeToString(usual)}` : ''}`
  })
  const claim = checker.getTypePredicateOfSignature(s)
  const result = claim ? [checker.typePredicateToString(claim)] : parts(checker, s.getReturnType(), { depth: depth + 1 })
  const out = [generics.length ? `<${generics.join(', ')}>(` : '(', ...join(list, ', '), ') => ', ...result]
  return out.some(isSlot) ? out : [text]
}

const isFunction = (t: Type) => t.isObjectType() && t.getCallSignatures().length === 1 && !t.getProperties().length && !t.getConstructSignatures().length

/** The members as written, where known, with `null` and `undefined` last. */
function union(type: UnionType): Type[] {
  const origin = type.getOrigin()
  const all = origin?.isUnionType() ? origin.getTypes() : type.getTypes()
  const empty = (t: Type) => (t.flags & (TypeFlags.Undefined | TypeFlags.Null) ? 1 : 0)
  return [...all].sort((a, b) => empty(a) - empty(b))
}

const isEnum = (t: Type) => t.isUnionType() && !!((t.getSymbol()?.flags ?? 0) & SymbolFlags.Enum)

const mentions = (t: Type): boolean => !!t.getAliasSymbol() || t.isObjectType() || (t.isUnionType() && union(t).some(mentions)) || t.isIntersectionType()

const builtIn = (s: TsSymbol) => s.declarations.length > 0 && s.declarations.every(d => d.path.startsWith('bundled:'))

/** Names made from a symbol look like `__@iterator@123` inside the compiler. */
function key(name: string) {
  const symbol = /^__@(.*)@\d+$/.exec(name)
  if (symbol) return `[${symbol[1]}]`
  return /^[\p{L}$_][\p{L}\p{N}$_]*$/u.test(name) ? name : JSON.stringify(name)
}

function join(lists: Part[][], between: string): Part[] {
  return lists.flatMap((l, i) => (i ? [between, ...l] : l))
}
