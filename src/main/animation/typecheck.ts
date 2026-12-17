import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { ALLOWED_TAGS } from '@shared/animation'
import type { CheckProblem } from './check'

/**
 * Type-checks animation code with the TypeScript compiler (a native binary, run as a separate
 * process on a scratch folder). The code sees only the small set of types below, so a call to
 * anything outside the allow-list is a type error too.
 */

const tagLines = ALLOWED_TAGS.map((t) => `      ${t}: P`).join('\n')

export const ANIMATION_TYPES = `
declare namespace JSX {
  type P = { [prop: string]: any; children?: any }
  interface Element {}
  interface ElementChildrenAttribute { children: {} }
  interface IntrinsicAttributes { key?: string | number }
  interface IntrinsicElements {
${tagLines}
  }
}
declare module 'react' {
  namespace React {
    type CSSProperties = { [k: string]: string | number | undefined }
    type ReactNode = any
    type FC<P = {}> = (props: P & { children?: any }) => any
    function useMemo<T>(fn: () => T, deps: readonly unknown[]): T
    const Fragment: any
  }
  export default React
  export const useMemo: typeof React.useMemo
  export const Fragment: any
  export type FC<P = {}> = React.FC<P>
  export type CSSProperties = React.CSSProperties
  export type ReactNode = any
}
declare module 'yta' {
  export const Logo: (props: { src: string | null; size?: number; style?: { [k: string]: string | number | undefined } }) => any
}
declare module 'remotion' {
  type Style = { [k: string]: string | number | undefined }
  type ExtrapolateType = 'extend' | 'identity' | 'clamp' | 'wrap'
  export type EasingFunction = (t: number) => number
  export const AbsoluteFill: (props: { style?: Style; className?: string; children?: any }) => any
  export const Sequence: (props: { from?: number; durationInFrames?: number; name?: string; layout?: 'absolute-fill' | 'none'; style?: Style; children?: any }) => any
  export const Series: ((props: { children?: any }) => any) & {
    Sequence: (props: { durationInFrames: number; offset?: number; layout?: 'absolute-fill' | 'none'; style?: Style; children?: any }) => any
  }
  export const Loop: (props: { durationInFrames: number; times?: number; layout?: 'absolute-fill' | 'none'; children?: any }) => any
  export const Freeze: (props: { frame: number; active?: boolean; children?: any }) => any
  export function useCurrentFrame(): number
  export function useVideoConfig(): { width: number; height: number; fps: number; durationInFrames: number; id: string }
  export function interpolate(
    input: number,
    inputRange: readonly number[],
    outputRange: readonly number[],
    options?: { easing?: EasingFunction; extrapolateLeft?: ExtrapolateType; extrapolateRight?: ExtrapolateType }
  ): number
  export function interpolateColors(input: number, inputRange: readonly number[], outputRange: readonly string[]): string
  export function spring(options: {
    frame: number
    fps: number
    from?: number
    to?: number
    delay?: number
    durationInFrames?: number
    durationRestThreshold?: number
    reverse?: boolean
    config?: { damping?: number; mass?: number; stiffness?: number; overshootClamping?: boolean }
  }): number
  export function measureSpring(options: { fps: number; threshold?: number; config?: { damping?: number; mass?: number; stiffness?: number; overshootClamping?: boolean } }): number
  export const Easing: {
    linear: EasingFunction; ease: EasingFunction; quad: EasingFunction; cubic: EasingFunction; sin: EasingFunction; circle: EasingFunction; exp: EasingFunction
    poly(n: number): EasingFunction
    elastic(bounciness?: number): EasingFunction
    back(s?: number): EasingFunction
    bounce: EasingFunction
    bezier(x1: number, y1: number, x2: number, y2: number): EasingFunction
    in(e: EasingFunction): EasingFunction
    out(e: EasingFunction): EasingFunction
    inOut(e: EasingFunction): EasingFunction
  }
  export function random(seed: number | string | null): number
}
/** What the animation component receives. */
interface AnimationProps {
  slots: { [key: string]: string }
  colors: { primary: string; accent: string; background: string; text: string }
  logo: string | null
}
`

const TSCONFIG = {
  compilerOptions: {
    target: 'ES2022',
    module: 'ESNext',
    moduleResolution: 'bundler',
    jsx: 'preserve',
    strict: false,
    noImplicitAny: false,
    noEmit: true,
    skipLibCheck: true,
    types: [],
    lib: ['ES2022']
  },
  files: ['animation-types.d.ts', 'animation.tsx']
}

/** Path of the TypeScript compiler binary for this laptop, or null when it isn't installed. */
export function tscBinary(): string | null {
  try {
    const req = createRequire(__filename)
    const pkg = req.resolve(`@typescript/typescript-${process.platform}-${process.arch}/package.json`)
    const bin = join(dirname(pkg), 'lib', process.platform === 'win32' ? 'tsc.exe' : 'tsc').replace('app.asar', 'app.asar.unpacked')
    return existsSync(bin) ? bin : null
  } catch {
    return null
  }
}

export type TypeCheck = (code: string) => Promise<CheckProblem[]>

/** Runs tsc on the code. Returns at most 8 problems; empty means it passed. */
export function createTypeCheck(scratchDir: string, bin: string | null = tscBinary()): TypeCheck {
  return async (code) => {
    if (!bin) throw new Error('The TypeScript checker is missing from this install. Reinstall the app.')
    mkdirSync(scratchDir, { recursive: true })
    const dir = mkdtempSync(join(scratchDir, 'check-'))
    try {
      writeFileSync(join(dir, 'animation-types.d.ts'), ANIMATION_TYPES)
      writeFileSync(join(dir, 'animation.tsx'), code)
      writeFileSync(join(dir, 'tsconfig.json'), JSON.stringify(TSCONFIG))
      const out = await new Promise<{ code: number | null; text: string }>((resolve, reject) => {
        const p = spawn(bin, ['--noEmit', '-p', join(dir, 'tsconfig.json'), '--pretty', 'false'], { cwd: dir, windowsHide: true })
        let text = ''
        p.stdout.on('data', (b) => (text += b))
        p.stderr.on('data', (b) => (text += b))
        const timer = setTimeout(() => p.kill(), 60_000)
        p.on('error', reject)
        p.on('close', (c) => {
          clearTimeout(timer)
          resolve({ code: c, text })
        })
      })
      if (out.code === 0) return []
      return parseTscOutput(out.text)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  }
}

/** Turns tsc's plain output into problems for the animation file. */
export function parseTscOutput(text: string): CheckProblem[] {
  const problems: CheckProblem[] = []
  for (const line of text.split(/\r?\n/)) {
    const m = /animation\.tsx\((\d+),\d+\): error TS\d+: (.*)$/.exec(line)
    if (m) problems.push({ line: Number(m[1]), message: m[2]! })
    if (problems.length >= 8) break
  }
  if (!problems.length && text.trim()) problems.push({ line: null, message: text.trim().split(/\r?\n/)[0]!.slice(0, 300) })
  return problems
}
