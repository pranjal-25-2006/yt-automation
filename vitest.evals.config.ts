import { resolve } from 'node:path'
import { defineConfig } from 'vitest/config'

/** Separate config so evals never run with the normal test suite. */
export default defineConfig({
  resolve: { alias: { '@shared': resolve('src/shared') } },
  test: { include: ['evals/**/*.eval.ts'], environment: 'node', pool: 'forks', fileParallelism: false, testTimeout: 180_000 }
})
