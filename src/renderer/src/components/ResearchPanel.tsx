import { useCallback, useEffect, useMemo, useState } from 'react'
import { BUDGET_BLOCKED } from '@shared/ai'
import type { Competitor, Ref } from '@shared/crm'
import { EU_COUNTRIES, type LibraryAd, type ResearchNote } from '@shared/research'
import { api, unwrap } from '../lib/api'
import { shortDate, splitList } from '../lib/format'
import { ErrorNote } from './Modal'

const EU = new Set<string>(EU_COUNTRIES)

/** The Research tab: pick material, search the public Ad Library, make and read research notes. */
export function ResearchPanel({ clientId, onGoTo }: { clientId: string; onGoTo: (tab: 'References' | 'Competitors') => void }) {
  const [refs, setRefs] = useState<Ref[]>([])
  const [competitors, setCompetitors] = useState<Competitor[]>([])
  const [ads, setAds] = useState<LibraryAd[]>([])
  const [notes, setNotes] = useState<ResearchNote[]>([])
  const [hasToken, setHasToken] = useState(false)
  const [countries, setCountries] = useState('IN')

  const [pickedRefs, setPickedRefs] = useState<Set<string> | null>(null)
  const [pickedComps, setPickedComps] = useState<Set<string> | null>(null)
  const [focus, setFocus] = useState('')
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [done, setDone] = useState<string | null>(null)
  const [blocked, setBlocked] = useState<string | null>(null)

  const load = useCallback(async () => {
    const [r, c, a, n, t, s] = await Promise.all([
      unwrap(api.refs.list(clientId)),
      unwrap(api.competitors.list(clientId)),
      unwrap(api.research.ads(clientId)),
      unwrap(api.research.notes(clientId)),
      // A locked or missing keychain only hides the search form; notes and saved ads still show.
      unwrap(api.secrets.has('meta_access_token')).catch(() => false),
      unwrap(api.settings.get())
    ])
    setRefs(r)
    setCompetitors(c)
    setAds(a)
    setNotes(n)
    setHasToken(t)
    setCountries((prev) => (prev === 'IN' ? s.adLibraryCountries.join(', ') : prev))
  }, [clientId])
  useEffect(() => {
    load().catch((e: Error) => setError(e.message))
  }, [load])

  // Everything is picked until the user changes it.
  const refSet = useMemo(() => pickedRefs ?? new Set(refs.map((r) => r.id)), [pickedRefs, refs])
  const compSet = useMemo(() => pickedComps ?? new Set(competitors.map((c) => c.id)), [pickedComps, competitors])
  const includedAds = ads.filter((a) => a.included)
  const total = refSet.size + compSet.size + includedAds.length

  const toggle = (set: Set<string>, setter: (s: Set<string>) => void, id: string) => {
    const next = new Set(set)
    if (next.has(id)) next.delete(id)
    else next.add(id)
    setter(next)
  }

  async function make(override = false) {
    setBusy('Claude is reading the material. This can take a minute.')
    setError(null)
    setDone(null)
    setBlocked(null)
    try {
      const r = await unwrap(
        api.research.make({
          clientId,
          refIds: [...refSet],
          competitorIds: [...compSet],
          adIds: includedAds.map((a) => a.id),
          focus: focus.trim() || undefined,
          override
        })
      )
      setDone(
        `Saved "${r.data.title}". Cost ₹${r.meta.costInr.toFixed(2)}${r.meta.calls > 1 ? ` (${r.meta.calls} calls)` : ''}.` +
          (r.data.sources.skipped.length ? ` ${r.data.sources.skipped.length} file(s) were listed by name only.` : '') +
          (r.meta.budgetWarning ? ` ${r.meta.budgetWarning}` : '')
      )
      setFocus('')
      await load()
    } catch (e) {
      const msg = (e as Error).message
      if (msg.startsWith(BUDGET_BLOCKED)) setBlocked(msg.slice(BUDGET_BLOCKED.length).trim())
      else setError(msg)
    } finally {
      setBusy(null)
    }
  }

  return (
    <div className="stack">
      <div className="card stack">
        <h3>Make a research note</h3>
        <p className="muted tiny">
          Claude reads the picked links (as notes, never opened), files, competitor notes and saved ads, and writes the hooks,
          formats, offers and visual style that keep coming up, plus gaps this brand can use. New scripts for this client use the
          newest note.
        </p>
        <div className="grid3">
          <PickList
            title="References"
            empty="No references yet."
            onAdd={() => onGoTo('References')}
            items={refs.map((r) => ({ id: r.id, label: r.kind === 'url' ? r.url ?? '' : r.fileName ?? 'file', hint: r.kind === 'url' ? 'Link' : 'File' }))}
            picked={refSet}
            onToggle={(id) => toggle(refSet, setPickedRefs, id)}
          />
          <PickList
            title="Competitors"
            empty="No competitors yet."
            onAdd={() => onGoTo('Competitors')}
            items={competitors.map((c) => ({ id: c.id, label: c.name, hint: c.notes ? 'has notes' : 'no notes' }))}
            picked={compSet}
            onToggle={(id) => toggle(compSet, setPickedComps, id)}
          />
          <div className="stack pick-list">
            <strong>Ad Library ads</strong>
            <p className="muted">{includedAds.length} of {ads.length} saved ads will be sent. Tick them below.</p>
          </div>
        </div>
        <label className="field">
          <span>What should Claude look for? (optional)</span>
          <input value={focus} onChange={(e) => setFocus(e.target.value)} placeholder="e.g. hooks for the wedding season, offers competitors use" aria-label="Research focus" maxLength={500} />
        </label>
        <div className="row">
          <span className="muted tiny grow">{total} item(s) picked. Images and PDFs are sent too (up to 8 images and 3 PDFs). Videos and audio are listed by name only.</span>
          <button className="btn primary" disabled={!!busy || total === 0} onClick={() => void make()}>Make research note</button>
        </div>
        {blocked && (
          <div className="notice err stack">
            <span>{blocked}</span>
            <div className="row">
              <button className="btn danger" onClick={() => void make(true)}>Run anyway</button>
              <button className="btn ghost" onClick={() => setBlocked(null)}>Cancel</button>
            </div>
          </div>
        )}
        {busy && <div className="notice">{busy}</div>}
        {done && <div className="notice ok">{done}</div>}
        <ErrorNote error={error} />
      </div>

      <AdLibrary
        clientId={clientId}
        hasToken={hasToken}
        competitors={competitors}
        ads={ads}
        countries={countries}
        setCountries={setCountries}
        onChanged={() => void load()}
      />

      <h3>Research notes</h3>
      {notes.length === 0 && <p className="muted">No research notes yet.</p>}
      {notes.map((n, i) => (
        <NoteCard key={n.id} note={n} open={i === 0} onChanged={() => void load()} />
      ))}
    </div>
  )
}

function PickList(p: {
  title: string
  empty: string
  items: Array<{ id: string; label: string; hint: string }>
  picked: Set<string>
  onToggle: (id: string) => void
  onAdd: () => void
}) {
  return (
    <div className="stack pick-list">
      <div className="row">
        <strong className="grow">{p.title}</strong>
        <button className="btn ghost small" onClick={p.onAdd}>Add…</button>
      </div>
      {p.items.length === 0 && <p className="muted">{p.empty}</p>}
      {p.items.map((it) => (
        <label key={it.id} className="check-row">
          <input type="checkbox" checked={p.picked.has(it.id)} onChange={() => p.onToggle(it.id)} />
          <span className="ellipsis grow" title={it.label}>{it.label}</span>
          <span className="muted tiny">{it.hint}</span>
        </label>
      ))}
    </div>
  )
}

function AdLibrary(p: {
  clientId: string
  hasToken: boolean
  competitors: Competitor[]
  ads: LibraryAd[]
  countries: string
  setCountries: (s: string) => void
  onChanged: () => void
}) {
  const [competitorId, setCompetitorId] = useState('')
  const [query, setQuery] = useState('')
  const [status, setStatus] = useState<'ALL' | 'ACTIVE' | 'INACTIVE'>('ALL')
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<{ tone: 'ok' | 'warn'; text: string } | null>(null)
  const [error, setError] = useState<string | null>(null)

  const codes = splitList(p.countries).map((c) => c.toUpperCase())
  const hasEu = codes.some((c) => EU.has(c))

  async function search() {
    setBusy(true)
    setError(null)
    setMsg(null)
    try {
      const r = await unwrap(
        api.research.searchAds({
          clientId: p.clientId,
          competitorId: competitorId || undefined,
          query: competitorId ? undefined : query.trim(),
          countries: codes,
          activeStatus: status
        })
      )
      if (r.added + r.updated === 0) {
        setMsg({
          tone: 'warn',
          text: `No ads found for ${r.searched}.${hasEu ? '' : ' Meta only shares ordinary ads that ran in the EU, so ads that ran only in India will not show here. Save those as reference links instead.'}`
        })
      } else {
        setMsg({ tone: 'ok', text: `Found ${r.added + r.updated} ad(s) for ${r.searched}: ${r.added} new, ${r.updated} already saved.` })
      }
      p.onChanged()
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  const act = async (fn: () => Promise<unknown>) => {
    setError(null)
    try {
      await fn()
      p.onChanged()
    } catch (e) {
      setError((e as Error).message)
    }
  }

  return (
    <div className="card stack">
      <h3>Meta Ad Library</h3>
      {!p.hasToken ? (
        <p className="muted">
          Add your own Meta access token in Settings &gt; Meta Ad Library to search public ads. The app never opens or scrapes
          Instagram or Facebook pages.
        </p>
      ) : (
        <>
          <div className="row wrap">
            <select value={competitorId} onChange={(e) => setCompetitorId(e.target.value)} aria-label="Search competitor">
              <option value="">Keywords…</option>
              {p.competitors.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
            {!competitorId && (
              <input className="grow" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Brand or product words" aria-label="Ad search words" maxLength={100} />
            )}
            <input style={{ width: 160 }} value={p.countries} onChange={(e) => p.setCountries(e.target.value)} aria-label="Countries" title="Two-letter country codes, comma separated" />
            <select value={status} onChange={(e) => setStatus(e.target.value as typeof status)} aria-label="Ad status">
              <option value="ALL">Running and stopped</option>
              <option value="ACTIVE">Running now</option>
              <option value="INACTIVE">Stopped</option>
            </select>
            <button className="btn primary" disabled={busy || (!competitorId && query.trim().length < 2) || codes.length === 0} onClick={() => void search()}>
              {busy ? 'Searching…' : 'Search'}
            </button>
          </div>
          {!hasEu && (
            <div className="notice warn">
              Meta's API only returns ordinary ads that reached the EU. With no EU country picked you will mostly get political and
              issue ads. For brands selling in Europe, add countries like DE, FR or NL.
            </div>
          )}
          <p className="muted tiny">A competitor with a saved Ad Library page id is searched by its Page; otherwise by its name.</p>
        </>
      )}
      {msg && <div className={`notice ${msg.tone}`}>{msg.text}</div>}
      <ErrorNote error={error} />
      {p.ads.length > 0 && (
        <div className="stack">
          {p.ads.map((a) => (
            <div key={a.id} className="ad-row">
              <label className="check-row">
                <input type="checkbox" checked={a.included} onChange={() => void act(() => unwrap(api.research.setAdIncluded(a.id, !a.included)))} aria-label="Use in research notes" />
                <strong className="grow ellipsis">{a.pageName ?? 'Unknown page'}</strong>
                <span className="muted tiny">
                  {a.startedAt ? `from ${shortDate(a.startedAt)}` : ''}
                  {a.stoppedAt ? ` to ${shortDate(a.stoppedAt)}` : a.startedAt ? ', still running' : ''}
                  {a.euReach ? ` · EU reach about ${a.euReach.toLocaleString('en-IN')}` : ''}
                </span>
                {a.platforms.map((pl) => <span key={pl} className="tag">{pl}</span>)}
              </label>
              {a.bodies[0] && <p className="ad-text">{a.bodies[0]}</p>}
              {a.titles[0] && <p className="muted tiny">{a.titles[0]}</p>}
              <div className="row">
                <span className="grow" />
                <button className="btn ghost small" onClick={() => void act(() => unwrap(api.research.openAd(a.id)))}>Open in Ad Library</button>
                <button className="btn ghost small" onClick={() => confirm('Remove this ad from the list?') && void act(() => unwrap(api.research.removeAd(a.id)))}>Remove</button>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

function NoteCard({ note, open, onChanged }: { note: ResearchNote; open: boolean; onChanged: () => void }) {
  const [expanded, setExpanded] = useState(open)
  const [title, setTitle] = useState(note.title)
  const [renaming, setRenaming] = useState(false)
  const [msg, setMsg] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [made, setMade] = useState<Set<number>>(new Set())
  const d = note.data
  const used = note.sources.refIds.length + note.sources.competitorIds.length + note.sources.adIds.length

  const act = async (fn: () => Promise<unknown>, after?: string) => {
    setError(null)
    try {
      await fn()
      if (after) setMsg(after)
      onChanged()
    } catch (e) {
      setError((e as Error).message)
    }
  }

  return (
    <div className="card stack note-card">
      <div className="row">
        {renaming ? (
          <form className="row grow" onSubmit={(e) => {
            e.preventDefault()
            void act(() => unwrap(api.research.rename({ noteId: note.id, title })))
            setRenaming(false)
          }}>
            <input className="grow" value={title} onChange={(e) => setTitle(e.target.value)} aria-label="Note title" autoFocus maxLength={120} />
            <button className="btn small primary">Save</button>
          </form>
        ) : (
          <button className="link grow" onClick={() => setExpanded(!expanded)} aria-expanded={expanded}>
            <h3>{note.title}</h3>
          </button>
        )}
        <span className="muted tiny">{shortDate(note.createdAt.slice(0, 10))} · {used} source(s)</span>
        <button className="btn ghost small" onClick={() => void navigator.clipboard.writeText(note.body).then(() => setMsg('Copied as text.'))}>Copy</button>
        <button className="btn ghost small" onClick={() => setRenaming(!renaming)}>Rename</button>
        <button className="btn ghost small" onClick={() => confirm('Delete this research note?') && void act(() => unwrap(api.research.remove(note.id)))}>Delete</button>
      </div>
      {expanded && (
        d ? (
          <>
            <p>{d.summary}</p>
            <Section title="Hooks that keep coming up" rows={d.hooks.map((h) => ({ main: `“${h.text}”`, sub: h.why, src: h.source }))} />
            <Section title="Formats" rows={d.formats.map((f) => ({ main: f.name, sub: f.description, src: f.source }))} />
            <Section title="Offers" rows={d.offers.map((o) => ({ main: o.text, src: o.source }))} />
            <Section title="Visual style" rows={d.visualStyle.map((v) => ({ main: v.text, src: v.source }))} />
            <div className="stack">
              <strong>Gaps this brand can use</strong>
              {d.gaps.map((g, i) => (
                <div key={i} className="gap-row">
                  <div className="grow">
                    <div>{g.idea}</div>
                    <div className="muted tiny">{g.why}</div>
                    {g.hook && <div className="tiny">Hook: “{g.hook}”</div>}
                  </div>
                  <button className="btn small" disabled={made.has(i)} onClick={() => void act(async () => {
                    await unwrap(api.research.toIdea({ noteId: note.id, gapIndex: i }))
                    setMade(new Set(made).add(i))
                  }, 'Added to the board as an idea.')}>{made.has(i) ? 'On the board' : 'Add as idea'}</button>
                </div>
              ))}
            </div>
            {note.sources.skipped.length > 0 && (
              <details>
                <summary className="muted tiny">{note.sources.skipped.length} item(s) were listed by name only</summary>
                <ul className="muted tiny">{note.sources.skipped.map((s) => <li key={s}>{s}</li>)}</ul>
              </details>
            )}
          </>
        ) : (
          <p className="pre">{note.body}</p>
        )
      )}
      {msg && <div className="notice ok">{msg}</div>}
      <ErrorNote error={error} />
    </div>
  )
}

function Section({ title, rows }: { title: string; rows: Array<{ main: string; sub?: string; src?: string }> }) {
  if (!rows.length) return null
  return (
    <div className="stack tight">
      <strong>{title}</strong>
      {rows.map((r, i) => (
        <div key={i}>
          <div>{r.main}{r.src && <span className="muted tiny"> · {r.src}</span>}</div>
          {r.sub && <div className="muted tiny">{r.sub}</div>}
        </div>
      ))}
    </div>
  )
}
