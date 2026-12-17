import { useCallback, useEffect, useState } from 'react'
import type { Brief, ClientSummary, Competitor, ContentItem, Ref, Task } from '@shared/crm'
import { PIPELINE, PIPELINE_LABELS } from '@shared/pipeline'
import type { Client } from '@shared/schemas'
import { ClientForm } from '../components/ClientForm'
import { ErrorNote } from '../components/Modal'
import { TaskQuickAdd } from '../components/TaskQuickAdd'
import { ResearchPanel } from '../components/ResearchPanel'
import { PostingConnections } from '../components/PostingConnections'
import { RunPanel } from '../components/RunPanel'
import { StylePanel } from '../components/StylePanel'
import { WeekPanel } from '../components/WeekPanel'
import { ClientDashboardPanel } from '../components/ClientDashboardPanel'
import { AnalyticsPanel } from '../components/AnalyticsPanel'
import { api, unwrap } from '../lib/api'
import { blank, dueTone, shortDate, splitList } from '../lib/format'

const TABS = ['Run', 'This week', 'Analytics', 'Style', 'Overview', 'Briefs', 'References', 'Competitors', 'Research', 'Content', 'Posting', 'Tasks'] as const
type Tab = (typeof TABS)[number]
const LANG: Record<string, string> = { en: 'English', hi: 'Hindi', hinglish: 'Hinglish' }

export function ClientPage({ clientId, onBack, onOpenBoard }: { clientId: string; onBack: () => void; onOpenBoard: (id: string) => void }) {
  const [client, setClient] = useState<Client | null>(null)
  const [tab, setTab] = useState<Tab>('Run')
  const [error, setError] = useState<string | null>(null)
  const [runKey, setRunKey] = useState(0)

  const load = useCallback(() => {
    unwrap(api.clients.get(clientId)).then(setClient, (e: Error) => setError(e.message))
  }, [clientId])
  useEffect(load, [load])

  if (error) return <div className="page"><div className="notice err">{error}</div></div>
  if (!client) return <div className="page muted">Loading…</div>

  return (
    <div className="page">
      <div className="row">
        <button className="btn ghost small" onClick={onBack}>← Clients</button>
      </div>
      <div className="row">
        <span className="swatches">{client.brandColors.slice(0, 5).map((c) => <i key={c} style={{ background: c }} />)}</span>
        <h1>{client.name}</h1>
        <span className="muted">{[client.industry, client.city, LANG[client.language]].filter(Boolean).join(' · ')}</span>
        <span className="grow" />
        <button className="btn" onClick={() => onOpenBoard(client.id)}>Open board</button>
      </div>
      <div className="tabs" role="tablist">
        {TABS.map((t) => (
          <button key={t} role="tab" aria-selected={tab === t} className={tab === t ? 'tab active' : 'tab'} onClick={() => setTab(t)}>{t}</button>
        ))}
      </div>
      {tab === 'Run' && (
        <>
          <RunPanel key={runKey} clientId={client.id} onOpenBoard={() => onOpenBoard(client.id)} />
          <ClientDashboardPanel clientId={client.id} onStarted={() => setRunKey((k) => k + 1)} />
        </>
      )}
      {tab === 'This week' && <WeekPanel clientId={client.id} onOpenBoard={() => onOpenBoard(client.id)} />}
      {tab === 'Analytics' && <AnalyticsPanel clientId={client.id} />}
      {tab === 'Style' && <StylePanel clientId={client.id} />}
      {tab === 'Overview' && <Overview client={client} onSaved={load} />}
      {tab === 'Briefs' && <Briefs clientId={client.id} />}
      {tab === 'References' && <References clientId={client.id} />}
      {tab === 'Competitors' && <Competitors clientId={client.id} />}
      {tab === 'Research' && <ResearchPanel clientId={client.id} onGoTo={setTab} />}
      {tab === 'Content' && <ContentList clientId={client.id} onOpenBoard={() => onOpenBoard(client.id)} />}
      {tab === 'Posting' && <PostingConnections clientId={client.id} />}
      {tab === 'Tasks' && <ClientTasks clientId={client.id} />}
    </div>
  )
}

function Overview({ client, onSaved }: { client: Client; onSaved: () => void }) {
  const [summary, setSummary] = useState<ClientSummary | null>(null)
  const [editing, setEditing] = useState(false)
  useEffect(() => {
    unwrap(api.clients.summary(client.id)).then(setSummary, () => {})
  }, [client])

  if (editing) {
    return (
      <div className="card">
        <ClientForm
          initial={client}
          submitLabel="Save changes"
          onCancel={() => setEditing(false)}
          onSubmit={async (input) => {
            await unwrap(api.clients.update(client.id, input))
            setEditing(false)
            onSaved()
          }}
        />
      </div>
    )
  }
  return (
    <div className="stack">
      <div className="stat-row">
        {PIPELINE.filter((s) => s !== 'reported').map((s) => (
          <div key={s} className="stat">
            <div className="stat-n">{summary?.stageCounts[s] ?? 0}</div>
            <div className="muted tiny">{PIPELINE_LABELS[s]}</div>
          </div>
        ))}
        <div className="stat">
          <div className="stat-n">{summary?.openTasks ?? 0}</div>
          <div className="muted tiny">Open tasks</div>
        </div>
      </div>
      <div className="card stack">
        <div className="row">
          <h3>Brand</h3>
          <span className="grow" />
          <button className="btn small" onClick={() => setEditing(true)}>Edit brand</button>
        </div>
        <dl className="facts">
          {client.voiceNotes && <><dt>Voice</dt><dd className="pre">{client.voiceNotes}</dd></>}
          {client.targetAudience && <><dt>Audience</dt><dd>{client.targetAudience}</dd></>}
          {client.offers && <><dt>Offers</dt><dd>{client.offers}</dd></>}
          {client.dos.length > 0 && <><dt>Do</dt><dd>{client.dos.join(' · ')}</dd></>}
          {client.donts.length > 0 && <><dt>Don't</dt><dd>{client.donts.join(' · ')}</dd></>}
          {client.fonts.length > 0 && <><dt>Fonts</dt><dd>{client.fonts.join(', ')}</dd></>}
          {client.monthlyBudgetInr !== undefined && <><dt>AI budget</dt><dd>₹{client.monthlyBudgetInr.toLocaleString('en-IN')} a month</dd></>}
        </dl>
        <p className="muted tiny">Analytics and monthly reports for this client arrive in Phase 7.</p>
      </div>
    </div>
  )
}

function Briefs({ clientId }: { clientId: string }) {
  const [list, setList] = useState<Brief[]>([])
  const [editing, setEditing] = useState<Brief | 'new' | null>(null)
  const load = useCallback(() => void unwrap(api.briefs.list(clientId)).then(setList), [clientId])
  useEffect(load, [load])
  return (
    <div className="stack">
      <div className="row">
        <span className="grow" />
        {!editing && <button className="btn primary" onClick={() => setEditing('new')}>New brief</button>}
      </div>
      {editing && (
        <BriefForm
          clientId={clientId}
          initial={editing === 'new' ? undefined : editing}
          onDone={() => {
            setEditing(null)
            load()
          }}
        />
      )}
      {list.length === 0 && !editing && <p className="muted">No briefs yet.</p>}
      {list.map((b) => (
        <div key={b.id} className="card list-card">
          <div className="row">
            <h3>{b.goal}</h3>
            <span className="tag">{b.platform}</span>
            {b.format && <span className="tag">{b.format}</span>}
            <span className="grow" />
            {b.deadline && <span className={`due ${dueTone(b.deadline)}`}>Due {shortDate(b.deadline)}</span>}
            <button className="btn ghost small" onClick={() => setEditing(b)}>Edit</button>
            <button className="btn ghost small" onClick={async () => {
              if (!confirm('Delete this brief? Cards made from it stay.')) return
              await unwrap(api.briefs.remove(b.id))
              load()
            }}>Delete</button>
          </div>
          {b.keyMessage && <p><span className="muted">Message: </span>{b.keyMessage}</p>}
          {b.cta && <p><span className="muted">CTA: </span>{b.cta}</p>}
        </div>
      ))}
    </div>
  )
}

function BriefForm({ clientId, initial, onDone }: { clientId: string; initial?: Brief; onDone: () => void }) {
  const [f, setF] = useState({
    goal: initial?.goal ?? '', platform: initial?.platform ?? 'instagram', format: initial?.format ?? '',
    deadline: initial?.deadline ?? '', keyMessage: initial?.keyMessage ?? '', cta: initial?.cta ?? ''
  })
  const [error, setError] = useState<string | null>(null)
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value })
  return (
    <form className="card stack" onSubmit={async (e) => {
      e.preventDefault()
      const input = {
        clientId, goal: f.goal, platform: f.platform as Brief['platform'], format: blank(f.format),
        deadline: blank(f.deadline), keyMessage: blank(f.keyMessage), cta: blank(f.cta)
      }
      try {
        if (initial) await unwrap(api.briefs.update(initial.id, input))
        else await unwrap(api.briefs.create(input))
        onDone()
      } catch (err) {
        setError((err as Error).message)
      }
    }}>
      <label className="field"><span>Goal</span><input value={f.goal} onChange={set('goal')} aria-label="Brief goal" placeholder="Get wedding-season enquiries" autoFocus /></label>
      <div className="grid3">
        <label className="field"><span>Platform</span>
          <select value={f.platform} onChange={set('platform')} aria-label="Platform">
            {['instagram', 'youtube', 'facebook', 'linkedin', 'other'].map((p) => <option key={p}>{p}</option>)}
          </select>
        </label>
        <label className="field"><span>Format</span><input value={f.format} onChange={set('format')} aria-label="Brief format" placeholder="Reels" /></label>
        <label className="field"><span>Deadline</span><input type="date" value={f.deadline} onChange={set('deadline')} aria-label="Deadline" /></label>
      </div>
      <label className="field"><span>Key message</span><textarea rows={2} value={f.keyMessage} onChange={set('keyMessage')} aria-label="Key message" /></label>
      <label className="field"><span>Call to action</span><input value={f.cta} onChange={set('cta')} aria-label="CTA" placeholder="DM to book a trial" /></label>
      <ErrorNote error={error} />
      <div className="row"><span className="grow" />
        <button type="button" className="btn ghost" onClick={onDone}>Cancel</button>
        <button className="btn primary" disabled={!f.goal.trim()}>{initial ? 'Save brief' : 'Add brief'}</button>
      </div>
    </form>
  )
}

function References({ clientId }: { clientId: string }) {
  const [list, setList] = useState<Ref[]>([])
  const [url, setUrl] = useState('')
  const [tags, setTags] = useState('')
  const [notes, setNotes] = useState('')
  const [error, setError] = useState<string | null>(null)
  const load = useCallback(() => void unwrap(api.refs.list(clientId)).then(setList), [clientId])
  useEffect(load, [load])
  const run = async (fn: () => Promise<unknown>) => {
    setError(null)
    try {
      await fn()
      load()
    } catch (err) {
      setError((err as Error).message)
    }
  }
  return (
    <div className="stack">
      <form className="card stack" onSubmit={(e) => {
        e.preventDefault()
        void run(async () => {
          await unwrap(api.refs.addUrl({ clientId, url, tags: splitList(tags), notes: blank(notes) }))
          setUrl(''); setTags(''); setNotes('')
        })
      }}>
        <div className="row">
          <input className="grow" value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://… link the client sent" aria-label="Reference link" />
          <button className="btn primary" disabled={!url.trim()}>Add link</button>
          <button type="button" className="btn" onClick={() => void run(() => unwrap(api.refs.addFiles(clientId)))}>Add files…</button>
        </div>
        <div className="grid2">
          <input value={tags} onChange={(e) => setTags(e.target.value)} placeholder="Tags, comma separated" aria-label="Reference tags" />
          <input value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="What you like about it" aria-label="Reference notes" />
        </div>
        <p className="muted tiny">Links are saved as notes. The app does not download or scrape them. Files are copied into the app's own folder.</p>
        <ErrorNote error={error} />
      </form>
      {list.length === 0 && <p className="muted">No references yet.</p>}
      {list.map((r) => (
        <div key={r.id} className="card list-card">
          <div className="row">
            <span className="tag">{r.kind === 'url' ? 'Link' : 'File'}</span>
            <span className="grow ellipsis">{r.kind === 'url' ? r.url : r.fileName}</span>
            {r.tags.map((t) => <span key={t} className="tag">{t}</span>)}
            <button className="btn ghost small" onClick={() => void run(() => unwrap(api.refs.open(r.id)))}>Open</button>
            <button className="btn ghost small" onClick={() => confirm('Delete this reference?') && void run(() => unwrap(api.refs.remove(r.id)))}>Delete</button>
          </div>
          {r.notes && <p className="muted">{r.notes}</p>}
        </div>
      ))}
    </div>
  )
}

function Competitors({ clientId }: { clientId: string }) {
  const [list, setList] = useState<Competitor[]>([])
  const [editing, setEditing] = useState<Competitor | 'new' | null>(null)
  const load = useCallback(() => void unwrap(api.competitors.list(clientId)).then(setList), [clientId])
  useEffect(load, [load])
  return (
    <div className="stack">
      <div className="row">
        <p className="muted tiny grow">Write down who they compete with. Save their Meta Ad Library Page link or id to search their public ads on the Research tab; nothing is scraped.</p>
        {!editing && <button className="btn primary" onClick={() => setEditing('new')}>Add competitor</button>}
      </div>
      {editing && <CompetitorForm clientId={clientId} initial={editing === 'new' ? undefined : editing} onDone={() => { setEditing(null); load() }} />}
      {list.length === 0 && !editing && <p className="muted">No competitors yet.</p>}
      {list.map((c) => (
        <div key={c.id} className="card list-card">
          <div className="row">
            <h3>{c.name}</h3>
            {c.handles.map((h) => <span key={h} className="tag">@{h}</span>)}
            <span className="grow" />
            <button className="btn ghost small" onClick={() => setEditing(c)}>Edit</button>
            <button className="btn ghost small" onClick={async () => {
              if (!confirm(`Delete ${c.name}?`)) return
              await unwrap(api.competitors.remove(c.id))
              load()
            }}>Delete</button>
          </div>
          {c.adLibrary && <p className="muted tiny">Ad Library: {c.adLibrary}</p>}
          {c.notes && <p className="pre">{c.notes}</p>}
        </div>
      ))}
    </div>
  )
}

function CompetitorForm({ clientId, initial, onDone }: { clientId: string; initial?: Competitor; onDone: () => void }) {
  const [name, setName] = useState(initial?.name ?? '')
  const [handles, setHandles] = useState(initial?.handles.join(', ') ?? '')
  const [adLibrary, setAdLibrary] = useState(initial?.adLibrary ?? '')
  const [notes, setNotes] = useState(initial?.notes ?? '')
  const [error, setError] = useState<string | null>(null)
  return (
    <form className="card stack" onSubmit={async (e) => {
      e.preventDefault()
      const input = { clientId, name, handles: splitList(handles), adLibrary: blank(adLibrary), notes: blank(notes) }
      try {
        if (initial) await unwrap(api.competitors.update(initial.id, input))
        else await unwrap(api.competitors.create(input))
        onDone()
      } catch (err) {
        setError((err as Error).message)
      }
    }}>
      <div className="grid2">
        <label className="field"><span>Name</span><input value={name} onChange={(e) => setName(e.target.value)} aria-label="Competitor name" autoFocus /></label>
        <label className="field"><span>Handles</span><input value={handles} onChange={(e) => setHandles(e.target.value)} aria-label="Handles" placeholder="@brand, @brand.store" /></label>
      </div>
      <label className="field"><span>Meta Ad Library Page link or Page id</span><input value={adLibrary} onChange={(e) => setAdLibrary(e.target.value)} aria-label="Ad Library" placeholder="https://www.facebook.com/ads/library/?…view_all_page_id=123… or 123456789" /></label>
      <label className="field"><span>Notes</span><textarea rows={3} value={notes} onChange={(e) => setNotes(e.target.value)} aria-label="Competitor notes" /></label>
      <ErrorNote error={error} />
      <div className="row"><span className="grow" />
        <button type="button" className="btn ghost" onClick={onDone}>Cancel</button>
        <button className="btn primary" disabled={!name.trim()}>{initial ? 'Save' : 'Add'}</button>
      </div>
    </form>
  )
}

function ContentList({ clientId, onOpenBoard }: { clientId: string; onOpenBoard: () => void }) {
  const [list, setList] = useState<ContentItem[]>([])
  useEffect(() => void unwrap(api.content.list({ clientId })).then(setList), [clientId])
  const order = (s: string) => PIPELINE.indexOf(s as (typeof PIPELINE)[number])
  return (
    <div className="stack">
      <div className="row"><span className="grow" /><button className="btn" onClick={onOpenBoard}>Open on board</button></div>
      {list.length === 0 && <p className="muted">No content yet. Add ideas from the board.</p>}
      {[...list].sort((a, b) => order(a.status) - order(b.status)).map((i) => (
        <div key={i.id} className="card list-card row">
          <span className={`stage-pill s-${i.status}`}>{PIPELINE_LABELS[i.status]}</span>
          <span className="grow">{i.title}</span>
          {i.dueDate && <span className={`due ${dueTone(i.dueDate)}`}>{shortDate(i.dueDate)}</span>}
        </div>
      ))}
    </div>
  )
}

function ClientTasks({ clientId }: { clientId: string }) {
  const [list, setList] = useState<Task[]>([])
  const load = useCallback(() => void unwrap(api.tasks.list({ clientId })).then(setList), [clientId])
  useEffect(load, [load])
  return (
    <div className="stack">
      <div className="card"><TaskQuickAdd linkedType="client" linkedId={clientId} onAdded={load} /></div>
      {list.length === 0 && <p className="muted">No tasks for this client.</p>}
      <TaskRows tasks={list} onChanged={load} />
    </div>
  )
}

export function TaskRows({ tasks, onChanged, showClient }: { tasks: Task[]; onChanged: () => void; showClient?: boolean }) {
  return (
    <div className="task-list">
      {tasks.map((t) => (
        <div key={t.id} className="task-row">
          <input type="checkbox" checked={t.status === 'done'} aria-label={`Done: ${t.title}`}
            onChange={async () => { await unwrap(api.tasks.setStatus(t.id, t.status === 'done' ? 'todo' : 'done')); onChanged() }} />
          <span className={t.status === 'done' ? 'done-text grow' : 'grow'}>
            {t.title}
            {t.linkedTitle && t.linkedType !== 'client' && <span className="muted tiny"> · {t.linkedTitle}</span>}
          </span>
          {showClient && t.clientName && <span className="tag">{t.clientName}</span>}
          {t.owner && <span className="muted tiny">{t.owner}</span>}
          {t.dueDate && <span className={`due tiny ${t.status === 'done' ? '' : dueTone(t.dueDate)}`}>{shortDate(t.dueDate)}</span>}
          <button className="btn ghost small" aria-label={`Delete ${t.title}`} onClick={async () => {
            if (!confirm(`Delete "${t.title}"?`)) return
            await unwrap(api.tasks.remove(t.id)); onChanged()
          }}>✕</button>
        </div>
      ))}
    </div>
  )
}
