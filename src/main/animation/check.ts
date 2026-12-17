import { parse } from 'acorn'
import type { transform as Transform } from 'esbuild'
import {
  ALLOWED_REACT,
  ALLOWED_REMOTION,
  ALLOWED_TAGS,
  ALLOWED_YTA,
  BANNED_ATTRIBUTES,
  BANNED_IN_STRINGS,
  BANNED_WORDS,
  MAX_CODE_CHARS,
  SHADOWED_GLOBALS
} from '@shared/animation'

/**
 * The first wall around code Claude writes (custom animation mode). Before anything renders:
 * the TSX must compile, import only from an allow-list, draw only allowed tags, and never name a
 * global, property or string that could reach the network, files, or new code. The render page
 * (src/animation-runner) checks tags again and shadows the globals, and the render worker has
 * no network, so a slip here still fails closed.
 */

type Esbuild = { transform: typeof Transform }
let esbuildMod: Promise<Esbuild> | null = null
const esbuild = () => (esbuildMod ??= import('esbuild') as Promise<Esbuild>)

export const JSX = { jsxFactory: '__h', jsxFragment: '__F' } as const

export interface CheckProblem {
  line: number | null
  message: string
}

export class AnimationCheckError extends Error {
  constructor(readonly problems: CheckProblem[]) {
    super(problems.map((p) => (p.line ? `Near line ${p.line}: ${p.message}` : p.message)).join('\n'))
    this.name = 'AnimationCheckError'
  }
}

const MODULES: Record<string, Set<string>> = {
  react: new Set(ALLOWED_REACT),
  remotion: new Set(ALLOWED_REMOTION),
  yta: new Set(ALLOWED_YTA)
}
const shadowed = new Set<string>(SHADOWED_GLOBALS)
const bannedWords = new Set<string>(BANNED_WORDS)
const tags = new Set<string>(ALLOWED_TAGS)
const bannedAttrs = new Set<string>(BANNED_ATTRIBUTES)

interface Node {
  type: string
  start: number
  end: number
  loc?: { start: { line: number } }
  [k: string]: unknown
}

const isNode = (v: unknown): v is Node => !!v && typeof v === 'object' && typeof (v as Node).type === 'string'

function walk(node: Node, visit: (n: Node, parent: Node | null, key: string) => void, parent: Node | null = null, key = ''): void {
  visit(node, parent, key)
  for (const [k, v] of Object.entries(node)) {
    if (k === 'loc') continue
    if (Array.isArray(v)) v.forEach((c) => isNode(c) && walk(c, visit, node, k))
    else if (isNode(v)) walk(v, visit, node, k)
  }
}

function stringProblem(s: string): string | null {
  const low = s.toLowerCase()
  const hit = BANNED_IN_STRINGS.find((b) => low.includes(b))
  return hit ? `Text in the code may not contain "${hit}". Put words on screen through slots, and draw shapes instead of loading images.` : null
}

/** Compiles TSX to plain JavaScript in the given module format. Syntax errors come back as problems. */
export async function compileTsx(code: string, format: 'esm' | 'cjs'): Promise<string> {
  const { transform } = await esbuild()
  try {
    // verbatimModuleSyntax keeps unused imports, so the import rules see everything the code asked for.
    const r = await transform(code, {
      loader: 'tsx',
      format,
      target: 'es2022',
      jsx: 'transform',
      ...JSX,
      legalComments: 'none',
      charset: 'utf8',
      tsconfigRaw: { compilerOptions: { verbatimModuleSyntax: true } }
    })
    return r.code
  } catch (err) {
    const errors = (err as { errors?: Array<{ text: string; location?: { line: number } | null }> }).errors
    if (errors?.length) throw new AnimationCheckError(errors.slice(0, 5).map((e) => ({ line: e.location?.line ?? null, message: e.text })))
    throw err
  }
}

/** Every rule problem in the compiled (ESM) code, at most 12. Empty means it passed. */
export function ruleProblems(esm: string): CheckProblem[] {
  const problems: CheckProblem[] = []
  const add = (n: Node | null, message: string) => {
    if (problems.length < 12 && !problems.some((p) => p.message === message)) problems.push({ line: n?.loc?.start.line ?? null, message })
  }
  let ast: Node
  try {
    ast = parse(esm, { ecmaVersion: 'latest', sourceType: 'module', locations: true }) as unknown as Node
  } catch (err) {
    return [{ line: null, message: err instanceof Error ? err.message : 'The code could not be read' }]
  }
  let defaults = 0
  walk(ast, (n, parent, key) => {
    switch (n.type) {
      case 'ImportDeclaration': {
        const from = String((n.source as Node).value)
        const allowed = MODULES[from]
        if (!allowed) {
          add(n, `Import from "${from}" is not allowed. Only react, remotion and yta.`)
          break
        }
        for (const s of n.specifiers as Node[]) {
          if (s.type === 'ImportNamespaceSpecifier') add(s, `Import named items from "${from}", not the whole module`)
          else if (s.type === 'ImportDefaultSpecifier') {
            if (from !== 'react') add(s, `"${from}" has no default import`)
          } else {
            const name = String((s.imported as Node).name ?? (s.imported as Node).value)
            if (!allowed.has(name)) add(s, `"${name}" from "${from}" is not allowed. Allowed: ${[...allowed].filter((x) => x !== 'default').join(', ')}`)
          }
        }
        break
      }
      case 'ImportExpression':
        add(n, 'Loading code with import() is not allowed')
        break
      case 'MetaProperty':
        add(n, 'import.meta and new.target are not allowed')
        break
      case 'ExportAllDeclaration':
        add(n, 'export * is not allowed')
        break
      case 'ExportNamedDeclaration':
        if (n.source) add(n, 'Re-exporting from another module is not allowed')
        for (const sp of (n.specifiers as Node[]) ?? []) {
          const ex = sp.exported as Node
          if ((ex.name ?? ex.value) === 'default') defaults++
        }
        break
      case 'ExportDefaultDeclaration':
        defaults++
        break
      case 'WithStatement':
        add(n, 'with is not allowed')
        break
      case 'DebuggerStatement':
        add(n, 'debugger is not allowed')
        break
      case 'Identifier': {
        const name = String(n.name)
        const isKey =
          (parent?.type === 'MemberExpression' && key === 'property' && !parent.computed) ||
          ((parent?.type === 'Property' || parent?.type === 'MethodDefinition' || parent?.type === 'PropertyDefinition') && key === 'key' && !parent.computed)
        if (bannedWords.has(name)) add(n, `"${name}" is not allowed in animation code`)
        else if (!isKey && shadowed.has(name)) add(n, `"${name}" is not available in animation code. Use only React, Remotion and the props.`)
        break
      }
      case 'PrivateIdentifier':
        if (bannedWords.has(String(n.name))) add(n, `"${String(n.name)}" is not allowed in animation code`)
        break
      case 'Literal':
        if (typeof n.value === 'string') {
          const p = stringProblem(n.value)
          if (p) add(n, p)
          if (bannedWords.has(n.value)) add(n, `"${n.value}" is not allowed in animation code`)
        }
        if (n.regex) add(n, 'Regular expressions are not needed in animation code')
        break
      case 'TemplateElement': {
        const p = stringProblem(String((n.value as { cooked?: string; raw: string }).cooked ?? (n.value as { raw: string }).raw))
        if (p) add(n, p)
        break
      }
      case 'TaggedTemplateExpression':
        add(n, 'Tagged templates are not allowed')
        break
      case 'MemberExpression':
        if (n.computed) {
          const prop = n.property as Node
          if (prop.type === 'Literal' && typeof prop.value === 'string' && bannedWords.has(prop.value)) add(prop, `"${prop.value}" is not allowed`)
          if (prop.type === 'TemplateLiteral' || (prop.type === 'BinaryExpression' && hasString(prop))) {
            add(prop, 'Build property names from plain words, not joined strings')
          }
        }
        break
      case 'CallExpression': {
        const callee = n.callee as Node
        if (callee.type === 'Identifier' && callee.name === JSX.jsxFactory) checkElement(n, add)
        else if (callee.type === 'MemberExpression' && !callee.computed && (callee.property as Node).name === 'createElement') {
          add(n, 'Use JSX, not createElement')
        }
        break
      }
    }
  })
  if (defaults !== 1) add(null, 'The code needs exactly one export default: the animation component')
  return problems
}

function hasString(n: Node): boolean {
  let found = false
  walk(n, (c) => {
    if ((c.type === 'Literal' && typeof c.value === 'string') || c.type === 'TemplateLiteral') found = true
  })
  return found
}

function checkElement(call: Node, add: (n: Node | null, m: string) => void): void {
  const [type, props] = call.arguments as Node[]
  if (!type) return
  if (type.type === 'Literal') {
    if (typeof type.value !== 'string' || !tags.has(type.value)) add(type, `<${String(type.value)}> is not allowed. Draw with div, span, text and SVG shapes.`)
  } else if (!(type.type === 'Identifier' || (type.type === 'MemberExpression' && !type.computed))) {
    add(type, 'Elements must be a tag or a component name')
  }
  // Banned props matter on real tags; components (like Logo) take their own props.
  if (type.type === 'Literal' && props?.type === 'ObjectExpression') {
    for (const p of props.properties as Node[]) {
      if (p.type !== 'Property') continue
      const k = p.key as Node
      const name = k.type === 'Identifier' ? String(k.name) : k.type === 'Literal' ? String(k.value) : ''
      if (bannedAttrs.has(name)) add(p, `The "${name}" prop is not allowed`)
      else if (/^on[A-Z]/.test(name)) add(p, `Event handlers like "${name}" are not allowed in a video`)
    }
  }
}

/**
 * Runs every check that needs no type information and returns the compiled CommonJS code the
 * render page runs. Throws AnimationCheckError with the problems in words.
 */
export async function checkAndCompile(code: string): Promise<{ compiled: string }> {
  if (code.length > MAX_CODE_CHARS) throw new AnimationCheckError([{ line: null, message: `The code is longer than ${MAX_CODE_CHARS} characters` }])
  // __h and __F are the names the JSX compiles to; the code itself may not use them.
  if (/\b__[hF]\b/.test(code)) throw new AnimationCheckError([{ line: null, message: '"__h" and "__F" are reserved names' }])
  const esm = await compileTsx(code, 'esm')
  const problems = ruleProblems(esm)
  if (problems.length) throw new AnimationCheckError(problems)
  return { compiled: await compileTsx(code, 'cjs') }
}
