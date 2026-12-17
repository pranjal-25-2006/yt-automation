import { readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { AnimationCheckError, checkAndCompile } from '../src/main/animation/check'
import { createTypeCheck, parseTscOutput, tscBinary } from '../src/main/animation/typecheck'

const sample = readFileSync(join(__dirname, 'fixtures', 'animation-sample.tsx'), 'utf8')

async function problemsOf(code: string): Promise<string> {
  try {
    await checkAndCompile(code)
    return ''
  } catch (err) {
    if (err instanceof AnimationCheckError) return err.message
    throw err
  }
}

const wrap = (body: string, imports = "import { AbsoluteFill } from 'remotion'") =>
  `${imports}\nexport default function A({ slots, colors }: any) {\n${body}\n}`

describe('animation code check', () => {
  it('passes a normal animation and compiles it to CommonJS', async () => {
    const { compiled } = await checkAndCompile(sample)
    expect(compiled).toContain('require("remotion")')
    expect(compiled).toContain('__h(')
    expect(compiled).not.toContain('<div')
  })

  it.each([
    ["import fs from 'fs'", 'Import from "fs" is not allowed'],
    ["import * as R from 'remotion'", 'not the whole module'],
    ["import { staticFile } from 'remotion'", 'not allowed'],
    ["import { OffthreadVideo } from 'remotion'", '"OffthreadVideo" from "remotion" is not allowed'],
    ["import { useState } from 'react'", '"useState" from "react" is not allowed']
  ])('refuses the import %s', async (imp, msg) => {
    expect(await problemsOf(wrap('return null', imp))).toContain(msg)
  })

  it.each([
    ['fetch("x"); return null', '"fetch" is not available'],
    ['const w = window; return null', '"window" is not available'],
    ['return globalThis', '"globalThis" is not available'],
    ['const f = (() => {}).constructor; return null', '"constructor" is not allowed'],
    ['const o: any = {}; return o["__proto__"]', '"__proto__" is not allowed'],
    ['const o: any = {}; return o["con" + "structor"]', 'constructor'],
    ['const o: any = {}; const k = 2; return o["a" + k]', 'not joined strings'],
    ['const __h = 1; return null', 'reserved names'],
    ['return eval("1")', '"eval" is not allowed'],
    ['setTimeout(() => 0, 1); return null', '"setTimeout" is not available'],
    ['import("x"); return null', 'import() is not allowed'],
    ['return <iframe />', '<iframe> is not allowed'],
    ['return <img src="a.png" />', '<img> is not allowed'],
    ['return <div dangerouslySetInnerHTML={{ __html: "x" }} />', 'is not allowed'],
    ['return <div onClick={() => 0} />', 'Event handlers'],
    ['return <div style={{ background: "url(x.png)" }} />', 'may not contain "url("'],
    ['return <div>{"https://x.com"}</div>', 'may not contain "://"'],
    ['const s = `/proxy?src=${1}`; return null', 'may not contain "proxy"'],
    ['return <a href="#">x</a>', '<a> is not allowed']
  ])('refuses %s', async (body, msg) => {
    expect(await problemsOf(wrap(body))).toContain(msg)
  })

  it('needs exactly one default export and reports syntax errors with a line', async () => {
    expect(await problemsOf("import { AbsoluteFill } from 'remotion'\nexport const A = 1")).toContain('exactly one export default')
    expect(await problemsOf('export default function A() {\n  return <div>\n}')).toMatch(/Near line \d+/)
  })

  it('lets style keys like top and left through', async () => {
    expect(await problemsOf(wrap('return <div style={{ top: 0, left: 10, position: "absolute" }} />'))).toBe('')
  })
})

describe('animation type check', () => {
  it('reads tsc output into problems', () => {
    expect(parseTscOutput('animation.tsx(4,10): error TS2304: Cannot find name \'foo\'.\nother')).toEqual([{ line: 4, message: "Cannot find name 'foo'." }])
  })

  const bin = tscBinary()
  it.skipIf(!bin)('passes the sample and catches a wrong call and an unknown name', async () => {
    const check = createTypeCheck(join(tmpdir(), 'yta-anim-check'))
    expect(await check(sample)).toEqual([])
    const bad = sample.replace('spring({ frame: frame - delay, fps,', 'spring({ frame: frame - delay, fpz: fps,').replace('const bar =', 'const bar = nope +')
    const problems = await check(bad)
    expect(problems.map((p) => p.message).join(' ')).toMatch(/fpz|fps/)
    expect(problems.map((p) => p.message).join(' ')).toContain("'nope'")
  }, 30_000)
})
