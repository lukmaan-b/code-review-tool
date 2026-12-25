import { type Node, SyntaxKind as K } from 'typescript/ast'

export function nameOf(node: Node): Node | undefined {
  if (node.kind === K.Constructor) return node.getFirstToken?.() ?? undefined
  return (node as { name?: Node }).name
}

const FUNCTIONS = new Set([K.FunctionDeclaration, K.MethodDeclaration, K.GetAccessor, K.SetAccessor, K.Constructor])
const TOP_LEVEL = new Set([K.ClassDeclaration, K.InterfaceDeclaration, K.TypeAliasDeclaration, K.EnumDeclaration])

/** The named function, method or top-level declaration a node is in. */
export function enclosing(node: Node): Node | null {
  let outer: Node | null = null
  for (let n = node.parent; n; n = n.parent) {
    if (FUNCTIONS.has(n.kind) && (n.kind === K.Constructor || nameOf(n))) return n
    if (n.kind === K.VariableDeclaration) {
      const value = (n as { initializer?: Node }).initializer?.kind
      if (value === K.ArrowFunction || value === K.FunctionExpression) return n
      outer = n
    }
    if (TOP_LEVEL.has(n.kind)) return n
  }
  return outer
}

export function calledName(n: Node): Node | null {
  let target: Node | undefined
  if (n.kind === K.CallExpression || n.kind === K.NewExpression) target = (n as unknown as { expression: Node }).expression
  else if (n.kind === K.JsxOpeningElement || n.kind === K.JsxSelfClosingElement) target = (n as unknown as { tagName: Node }).tagName
  if (target?.kind === K.PropertyAccessExpression) target = (target as unknown as { name: Node }).name
  return target?.kind === K.Identifier || target?.kind === K.PrivateIdentifier ? target : null
}

export function isImportOrExport(n: Node) {
  const k = n.parent?.kind
  return k === K.ImportSpecifier || k === K.ExportSpecifier || k === K.ImportClause || k === K.NamespaceImport
}

export function isDeclarationName(n: Node) {
  const p = n.parent
  return !!p && nameOf(p) === n && (FUNCTIONS.has(p.kind) || TOP_LEVEL.has(p.kind) || p.kind === K.VariableDeclaration || p.kind === K.Parameter || p.kind === K.PropertySignature || p.kind === K.PropertyDeclaration || p.kind === K.MethodSignature)
}

/** The first lines of a type's declaration. */
export function header(node: Node) {
  const file = node.getSourceFile()
  const lines = file.text.slice(node.getStart(file), node.end).split('\n')
  return lines.length > 8 ? [...lines.slice(0, 7), '  …'].join('\n') : lines.join('\n')
}
