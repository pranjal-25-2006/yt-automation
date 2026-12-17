import React from 'react'
import * as Remotion from 'remotion'
import { ALLOWED_REACT, ALLOWED_REMOTION, ALLOWED_TAGS, BANNED_ATTRIBUTES, SHADOWED_GLOBALS } from '../shared/animation'
import { Logo } from './Logo'

/**
 * Turns the compiled animation code into a React component, inside the locked-down render page.
 * The code was already checked in the main process; this is the second wall: it can only reach
 * the names handed to it, every global it might use is shadowed, and every tag it draws is
 * checked again.
 */

// Without these, any function could reach the Function constructor and build new code.
for (const f of [function () {}, async function () {}, function* () {}, async function* () {}]) {
  try {
    Object.defineProperty(Object.getPrototypeOf(f), 'constructor', { value: undefined, writable: false, configurable: false })
  } catch {
    /* already locked */
  }
}

const tags = new Set<string>(ALLOWED_TAGS)
const bannedProps = new Set<string>(BANNED_ATTRIBUTES)

function pick<T extends object>(mod: T, names: readonly string[]): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const n of names) out[n] = (mod as Record<string, unknown>)[n]
  return Object.freeze(out)
}

/** createElement with the tag and prop rules checked again at run time. */
export function safeCreateElement(type: unknown, props: Record<string, unknown> | null, ...children: unknown[]): React.ReactElement {
  if (typeof type === 'string' && !tags.has(type)) throw new Error(`The animation used <${type}>, which is not allowed`)
  if (typeof type !== 'string' && typeof type !== 'function' && type !== React.Fragment && !(type && typeof type === 'object')) {
    throw new Error('The animation drew something that is not a tag or a component')
  }
  let clean = props
  if (props && typeof type === 'string') {
    clean = {}
    for (const [k, v] of Object.entries(props)) {
      if (bannedProps.has(k) || /^on[A-Z]/.test(k)) throw new Error(`The animation set "${k}", which is not allowed`)
      clean[k] = v
    }
  }
  return React.createElement(type as React.ElementType, clean, ...(children as React.ReactNode[]))
}

const reactApi = Object.freeze({ ...pick(React, ALLOWED_REACT.filter((n) => n !== 'default')), createElement: safeCreateElement })
const modules: Record<string, unknown> = Object.freeze({
  react: Object.freeze({ __esModule: true, default: reactApi, ...reactApi }),
  remotion: Object.freeze({ __esModule: true, ...pick(Remotion, ALLOWED_REMOTION) }),
  yta: Object.freeze({ __esModule: true, Logo })
})

function safeRequire(name: string): unknown {
  if (!Object.prototype.hasOwnProperty.call(modules, name)) throw new Error(`The animation tried to load "${name}"`)
  return modules[name]
}

const cache = new Map<string, React.ComponentType<Record<string, unknown>>>()

export function loadAnimation(compiled: string): React.ComponentType<Record<string, unknown>> {
  const hit = cache.get(compiled)
  if (hit) return hit
  // The one place code is built from text. 'unsafe-eval' is allowed in this page for this alone.
  const factory = new Function('require', 'exports', 'module', '__h', '__F', ...SHADOWED_GLOBALS, `"use strict";\n${compiled}`)
  const mod: { exports: Record<string, unknown> } = { exports: {} }
  factory(safeRequire, mod.exports, mod, safeCreateElement, React.Fragment, ...SHADOWED_GLOBALS.map(() => undefined))
  const comp = (mod.exports.default ?? mod.exports) as unknown
  if (typeof comp !== 'function') throw new Error('The animation has no default export component')
  cache.set(compiled, comp as React.ComponentType<Record<string, unknown>>)
  return comp as React.ComponentType<Record<string, unknown>>
}
