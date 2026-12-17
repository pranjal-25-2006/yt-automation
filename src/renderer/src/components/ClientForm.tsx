import { useState } from 'react'
import { LANGUAGES, clientInputSchema, type Client, type ClientInput } from '@shared/schemas'

const LANG_LABEL: Record<(typeof LANGUAGES)[number], string> = { en: 'English', hi: 'Hindi', hinglish: 'Hinglish' }

const lines = (s: string) => s.split('\n').map((l) => l.trim()).filter(Boolean)

interface Props {
  initial?: Client
  submitLabel: string
  cancelLabel?: string
  onSubmit: (input: ClientInput) => Promise<void>
  onCancel?: () => void
}

export function ClientForm({ initial, submitLabel, cancelLabel = 'Cancel', onSubmit, onCancel }: Props) {
  const [f, setF] = useState({
    name: initial?.name ?? '',
    industry: initial?.industry ?? '',
    city: initial?.city ?? '',
    language: initial?.language ?? 'en',
    colors: (initial?.brandColors ?? []).join(', '),
    fonts: (initial?.fonts ?? []).join(', '),
    voiceNotes: initial?.voiceNotes ?? '',
    dos: (initial?.dos ?? []).join('\n'),
    donts: (initial?.donts ?? []).join('\n'),
    targetAudience: initial?.targetAudience ?? '',
    offers: initial?.offers ?? '',
    budget: initial?.monthlyBudgetInr?.toString() ?? ''
  })
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value })

  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    const input: ClientInput = {
      name: f.name,
      industry: f.industry || undefined,
      city: f.city || undefined,
      language: f.language as ClientInput['language'],
      brandColors: f.colors.split(',').map((c) => c.trim()).filter(Boolean),
      fonts: f.fonts.split(',').map((c) => c.trim()).filter(Boolean),
      voiceNotes: f.voiceNotes || undefined,
      dos: lines(f.dos),
      donts: lines(f.donts),
      targetAudience: f.targetAudience || undefined,
      offers: f.offers || undefined,
      monthlyBudgetInr: f.budget ? Number(f.budget) : undefined
    }
    const check = clientInputSchema.safeParse(input)
    if (!check.success) {
      setError(check.error.issues[0]?.message ?? 'Check the form')
      return
    }
    setBusy(true)
    setError(null)
    try {
      await onSubmit(input)
    } catch (err) {
      setError((err as Error).message)
    } finally {
      setBusy(false)
    }
  }

  const swatches = f.colors.split(',').map((c) => c.trim()).filter((c) => /^#[0-9a-fA-F]{6}$/.test(c))

  return (
    <form className="client-form" onSubmit={submit}>
      <div className="grid2">
        <label className="field">
          <span>Brand name *</span>
          <input value={f.name} onChange={set('name')} placeholder="e.g. Wedding Surat" autoFocus />
        </label>
        <label className="field">
          <span>Industry</span>
          <input value={f.industry} onChange={set('industry')} placeholder="Ethnic wear, real estate, café…" />
        </label>
        <label className="field">
          <span>City</span>
          <input value={f.city} onChange={set('city')} placeholder="Surat" />
        </label>
        <label className="field">
          <span>Content language</span>
          <select value={f.language} onChange={set('language')}>
            {LANGUAGES.map((l) => (
              <option key={l} value={l}>
                {LANG_LABEL[l]}
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          <span>Brand colours (hex, comma separated)</span>
          <input value={f.colors} onChange={set('colors')} placeholder="#B8860B, #FFF8E7" />
          {swatches.length > 0 && (
            <span className="swatches">
              {swatches.map((c) => (
                <i key={c} style={{ background: c }} title={c} />
              ))}
            </span>
          )}
        </label>
        <label className="field">
          <span>Fonts</span>
          <input value={f.fonts} onChange={set('fonts')} placeholder="Playfair Display, Noto Sans" />
        </label>
      </div>
      <label className="field">
        <span>Brand voice</span>
        <textarea rows={3} value={f.voiceNotes} onChange={set('voiceNotes')} placeholder="Warm, premium, speaks to brides and their mothers. Hinglish, no slang." />
      </label>
      <div className="grid2">
        <label className="field">
          <span>Do (one per line)</span>
          <textarea rows={3} value={f.dos} onChange={set('dos')} placeholder="Show fabric close-ups" />
        </label>
        <label className="field">
          <span>Don't (one per line)</span>
          <textarea rows={3} value={f.donts} onChange={set('donts')} placeholder="No discount talk" />
        </label>
        <label className="field">
          <span>Target audience</span>
          <textarea rows={2} value={f.targetAudience} onChange={set('targetAudience')} />
        </label>
        <label className="field">
          <span>Offers</span>
          <textarea rows={2} value={f.offers} onChange={set('offers')} />
        </label>
        <label className="field">
          <span>Monthly AI budget (₹)</span>
          <input type="number" min={0} value={f.budget} onChange={set('budget')} placeholder="1000" />
        </label>
      </div>
      {error && <div className="notice err">{error}</div>}
      <div className="row">
        {onCancel && (
          <button type="button" className="btn ghost" onClick={onCancel} disabled={busy}>
            {cancelLabel}
          </button>
        )}
        <span className="grow" />
        <button type="submit" className="btn primary" disabled={busy || !f.name.trim()}>
          {busy ? 'Saving…' : submitLabel}
        </button>
      </div>
    </form>
  )
}
