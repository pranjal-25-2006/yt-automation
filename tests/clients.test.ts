import { describe, expect, it } from 'vitest'
import { createClientsRepo } from '../src/main/db/repos/clients'
import { memDb } from './helpers'

describe('clients repo', () => {
  it('creates and reads back a full brand profile', () => {
    const repo = createClientsRepo(memDb())
    const c = repo.create({
      name: 'Wedding Surat',
      industry: 'Ethnic wear',
      city: 'Surat',
      language: 'hinglish',
      brandColors: ['#B8860B', '#FFF8E7'],
      fonts: ['Playfair Display'],
      voiceNotes: 'शादी का जोड़ा, premium tone',
      dos: ['Fabric close-ups'],
      donts: ['No discounts'],
      monthlyBudgetInr: 1500
    })
    expect(c.id).toMatch(/[0-9a-f-]{36}/)
    expect(repo.get(c.id)).toMatchObject({
      name: 'Wedding Surat',
      language: 'hinglish',
      brandColors: ['#B8860B', '#FFF8E7'],
      voiceNotes: 'शादी का जोड़ा, premium tone',
      monthlyBudgetInr: 1500,
      archivedAt: null
    })
  })

  it('applies defaults when only a name is given', () => {
    const repo = createClientsRepo(memDb())
    const c = repo.create({ name: 'Café Bhopal' })
    expect(c.language).toBe('en')
    expect(c.brandColors).toEqual([])
    expect(c.industry).toBeUndefined()
  })

  it('rejects invalid input', () => {
    const repo = createClientsRepo(memDb())
    expect(() => repo.create({ name: '  ' })).toThrow()
    expect(() => repo.create({ name: 'X', brandColors: ['red'] })).toThrow()
    expect(() => repo.create({ name: 'X', language: 'fr' as never })).toThrow()
  })

  it('updates, lists sorted, and archives', () => {
    const repo = createClientsRepo(memDb())
    const b = repo.create({ name: 'beta' })
    repo.create({ name: 'Alpha' })
    expect(repo.list().map((c) => c.name)).toEqual(['Alpha', 'beta'])
    const u = repo.update(b.id, { name: 'Beta Builders', city: 'Indore' })
    expect(u.city).toBe('Indore')
    expect(u.updatedAt >= u.createdAt).toBe(true)
    repo.archive(b.id)
    expect(repo.list().map((c) => c.name)).toEqual(['Alpha'])
    expect(repo.list(true)).toHaveLength(2)
    expect(repo.count()).toBe(1)
    expect(() => repo.archive(b.id)).toThrow()
    expect(() => repo.update('00000000-0000-0000-0000-000000000000', { name: 'x' })).toThrow('Client not found')
  })
})
