import { describe, expect, it } from 'vitest'
import { createSettingsRepo } from '../src/main/db/repos/settings'
import { memDb } from './helpers'
import { DEFAULT_MODELS, DEFAULT_PRICES } from '../src/shared/ai'

describe('settings repo', () => {
  it('returns defaults on a fresh database', () => {
    expect(createSettingsRepo(memDb()).get()).toEqual({
      inrPerUsd: 85,
      aiBackend: 'api',
      approverName: '',
      defaultAspect: '9:16',
      defaultLanguage: 'en',
      onboardingStep: 0,
      onboardingDone: false,
      aiModels: DEFAULT_MODELS,
      aiPrices: DEFAULT_PRICES,
      metaGraphVersion: 'v26.0',
      adLibraryCountries: ['IN'],
      dashboardUrl: '',
      autoCheckUpdates: true
    })
  })

  it('saves model and price changes and rejects bad model names', () => {
    const db = memDb()
    const repo = createSettingsRepo(db)
    repo.update({ aiModels: { ...DEFAULT_MODELS, fast: 'claude-sonnet-5-5' } })
    expect(repo.get().aiModels.fast).toBe('claude-sonnet-5-5')
    expect(() => repo.update({ aiModels: { ...DEFAULT_MODELS, fast: 'Bad Model!' } })).toThrow()
    // Defaults are copies, so changing one result never changes the next.
    const a = repo.get()
    a.aiPrices['claude-haiku-5-5']!.input = 999
    expect(repo.get().aiPrices['claude-haiku-5-5']!.input).toBe(DEFAULT_PRICES['claude-haiku-5-5']!.input)
  })

  it('persists partial updates', () => {
    const db = memDb()
    const repo = createSettingsRepo(db)
    repo.update({ inrPerUsd: 86.5, onboardingStep: 1 })
    expect(createSettingsRepo(db).get()).toMatchObject({ inrPerUsd: 86.5, onboardingStep: 1, defaultAspect: '9:16' })
  })

  it('leaves settings the patch does not mention alone', () => {
    const db = memDb()
    const repo = createSettingsRepo(db)
    repo.update({ onboardingDone: true, onboardingStep: 2, inrPerUsd: 84 })
    repo.update({ approverName: 'Pranjal' })
    repo.update({ defaultAspect: '4:5' })
    expect(createSettingsRepo(db).get()).toMatchObject({
      onboardingDone: true, onboardingStep: 2, inrPerUsd: 84, approverName: 'Pranjal', defaultAspect: '4:5'
    })
    expect(db.prepare('SELECT COUNT(*) AS n FROM settings').get()).toEqual({ n: 5 })
  })

  it('rejects unknown keys and bad values', () => {
    const repo = createSettingsRepo(memDb())
    expect(() => repo.update({ anthropic_api_key: 'sk-ant-x' } as never)).toThrow()
    expect(() => repo.update({ inrPerUsd: -1 })).toThrow()
    expect(() => repo.update({ defaultAspect: '16:9' as never })).toThrow()
  })

  it('falls back to defaults for corrupt stored values', () => {
    const db = memDb()
    db.prepare(`INSERT INTO settings VALUES ('inrPerUsd', '"lots"', 'x'), ('defaultAspect', '{bad json', 'x'), ('onboardingDone', 'true', 'x')`).run()
    expect(createSettingsRepo(db).get()).toMatchObject({ inrPerUsd: 85, defaultAspect: '9:16', onboardingDone: true })
  })
})
