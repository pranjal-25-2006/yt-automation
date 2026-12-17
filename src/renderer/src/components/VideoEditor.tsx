import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Player } from '@remotion/player'
import { BUDGET_BLOCKED, type ScriptVersion } from '@shared/ai'
import type { ContentItem } from '@shared/crm'
import type { Client, Settings } from '@shared/schemas'
import {
  ASPECT_LIST,
  ASPECT_SIZES,
  ASSET_SLOTS,
  CAPTION_PRESET_LABELS,
  CAPTION_PRESETS,
  COMMON_SLOTS,
  FPS,
  TEMPLATE_IDS,
  TEMPLATE_INFO,
  TEMPLATE_SCHEMAS,
  assetIdsOf,
  durationInFrames,
  type Aspect,
  type AssetKind,
  type CaptionWord,
  type MediaAsset,
  type RenderInput,
  type TemplateId,
  type VideoVersion,
  type WhisperModel
} from '@shared/templates'
import { TemplateVideo } from '../../../templates/templates'
import { loadFonts } from '../../../templates/fonts'
import { api, unwrap } from '../lib/api'
import { ErrorNote, Modal } from './Modal'
import { CustomAnimationPanel, NewCustomAnimation } from './CustomAnimation'

// The player types props as a plain record; the template takes RenderInput.
const PreviewVideo = TemplateVideo as unknown as React.ComponentType<Record<string, unknown>>

interface Props {
  item: ContentItem
  client?: Client
  settings: Settings
  onChanged: () => void
  onClose: () => void
}

type Draft = Record<string, unknown>

const STATUS: Record<VideoVersion['status'], string> = {
  draft: 'Draft',
  rendering: 'Rendering',
  ready: 'Rendered',
  failed: 'Render failed',
  approved: 'Approved',
  rejected: 'Changes requested'
}
const ASPECT_LABEL: Record<Aspect, string> = { '9:16': '9:16 Reel', '1:1': '1:1 Square', '4:5': '4:5 Feed' }

const mb = (b: number) => (b >= 1e9 ? `${(b / 1e9).toFixed(1)} GB` : `${(b / 1e6).toFixed(1)} MB`)
const num = (v: unknown, d: number) => (typeof v === 'number' && Number.isFinite(v) ? v : d)
const str = (v: unknown) => (typeof v === 'string' ? v : '')

/** First settings for a new version, taken from the approved script where there is one. */
function starter(template: TemplateId, item: ContentItem, script?: ScriptVersion): Draft {
  const b = script?.body
  const cta = b?.cta ? b.cta.split(/[.!?]/)[0].slice(0, 80) : ''
  const base: Draft = { ctaText: cta, ctaSub: '', captions: { on: template === 'talking-head', preset: 'bold-pop' } }
  switch (template) {
    case 'talking-head':
      return { ...base, title: (b?.hook ?? item.hook ?? '').slice(0, 70) }
    case 'product-showcase':
      return { ...base, images: [], productName: item.title.slice(0, 60), price: '', features: [], secondsPerImage: 2.5 }
    case 'text-explainer': {
      const lines = b ? [b.hook, ...b.beats.map((x) => x.onScreenText)].filter((t) => t.trim()) : [item.hook ?? item.title]
      return { ...base, slides: lines.slice(0, 8).map((t) => ({ text: t.slice(0, 140), sub: '', seconds: 3 })), style: 'gradient' }
    }
    case 'before-after':
      return { ...base, beforeLabel: 'Before', afterLabel: 'After', headline: (b?.hook ?? '').slice(0, 80), transition: 'wipe', holdS: 2.5 }
    case 'testimonial':
      return { ...base, quote: '', author: '', role: '', rating: 5, holdS: 6 }
  }
}

/** Picks the template, files and text for a card's video, previews it live and renders the MP4. */
export function VideoEditor({ item, client, settings, onChanged, onClose }: Props) {
  const [versions, setVersions] = useState<VideoVersion[] | null>(null)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [draft, setDraft] = useState<Draft>({})
  const [aspect, setAspect] = useState<Aspect>(settings.defaultAspect)
  const [files, setFiles] = useState<MediaAsset[]>([])
  const [urls, setUrls] = useState<Record<string, string>>({})
  const [words, setWords] = useState<Record<string, CaptionWord[]>>({})
  const [captionJobs, setCaptionJobs] = useState<Record<string, string>>({})
  const [scripts, setScripts] = useState<ScriptVersion[]>([])
  const [picking, setPicking] = useState(false)
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [note, setNote] = useState<string | null>(null)
  const [blocked, setBlocked] = useState<string | null>(null)
  const [instruction, setInstruction] = useState('')
  const [showFile, setShowFile] = useState<string | null>(null)
  const [fontsReady, setFontsReady] = useState(false)
  const lastGood = useRef<{ key: string; input: RenderInput } | null>(null)
  const [capModel, setCapModel] = useState<WhisperModel>('base')
  const [capLang, setCapLang] = useState<'auto' | 'en' | 'hi'>(client?.language === 'hi' ? 'hi' : 'auto')
  const lastLoaded = useRef<string>('')

  useEffect(() => {
    loadFonts().then(() => setFontsReady(true), () => setFontsReady(true))
  }, [])

  const current = versions?.find((v) => v.id === selectedId) ?? null
  const template = current?.template
  const custom = current?.mode === 'custom'

  const loadFiles = useCallback(async () => {
    setFiles(await unwrap(api.media.list(item.clientId)))
  }, [item.clientId])

  const load = useCallback(
    async (select?: string, keepDraft = false) => {
      const list = await unwrap(api.videos.list(item.id))
      setVersions(list)
      const pick = list.find((v) => v.id === (select ?? selectedId)) ?? list[0]
      setSelectedId(pick?.id ?? null)
      if (pick && (!keepDraft || lastLoaded.current !== pick.id)) {
        setDraft(structuredClone(pick.props))
        setAspect(pick.aspect)
        lastLoaded.current = pick.id
      }
      if (!pick) setPicking(true)
      return list
    },
    [item.id, selectedId]
  )

  useEffect(() => {
    load().catch((e: Error) => setError(e.message))
    loadFiles().catch(() => {})
    unwrap(api.scripts.list(item.id)).then(setScripts, () => {})
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [item.id])

  // Claude's animation code never runs in this window, so a custom version shows its rendered MP4.
  useEffect(() => {
    if (!current || current.mode !== 'custom' || !current.filePath || current.status === 'rendering') return
    unwrap(api.videos.fileUrl(current.id)).then(setShowFile, () => {})
  }, [current?.id, current?.mode, current?.filePath, current?.status])

  // While a render runs, poll its progress.
  const rendering = versions?.some((v) => v.status === 'rendering')
  useEffect(() => {
    if (!rendering) return
    const t = setInterval(() => {
      load(undefined, true)
        .then((list) => {
          if (!list.some((v) => v.status === 'rendering')) onChanged()
        })
        .catch(() => {})
    }, 1500)
    return () => clearInterval(t)
  }, [rendering, load, onChanged])

  // While captions are being made, poll their jobs.
  useEffect(() => {
    const pending = Object.entries(captionJobs)
    if (!pending.length) return
    const t = setInterval(async () => {
      for (const [assetId, jobId] of pending) {
        const j = await unwrap(api.jobs.get(jobId)).catch(() => null)
        if (!j || j.status === 'queued' || j.status === 'running') continue
        setCaptionJobs((c) => {
          const n = { ...c }
          delete n[assetId]
          return n
        })
        if (j.status === 'done') {
          setNote('Captions are ready.')
          setWords((w) => {
            const n = { ...w }
            delete n[assetId]
            return n
          })
          await loadFiles()
        } else if (j.status === 'failed') setError(`Captions failed: ${j.error ?? 'unknown error'}`)
      }
    }, 2000)
    return () => clearInterval(t)
  }, [captionJobs, loadFiles])

  const editable = !!current && current.status !== 'approved' && current.status !== 'rendering'
  const dirty = !!current && (JSON.stringify(draft) !== JSON.stringify(current.props) || aspect !== current.aspect)

  // ---- live preview input ----
  const parsed = useMemo(() => (template ? TEMPLATE_SCHEMAS[template].safeParse(draft) : null), [template, draft])
  const usedIds = useMemo(() => (template ? assetIdsOf(template, draft) : []), [template, draft])

  useEffect(() => {
    for (const id of usedIds) {
      if (!urls[id]) unwrap(api.media.url(id)).then((u) => setUrls((m) => ({ ...m, [id]: u })), () => {})
      const f = files.find((x) => x.id === id)
      if (f?.hasCaptions && !words[id]) {
        unwrap(api.media.captions(id)).then((c) => c && setWords((w) => ({ ...w, [id]: c.words })), () => {})
      }
    }
  }, [usedIds, urls, files, words])

  const input: RenderInput | null = useMemo(() => {
    if (!template || !parsed?.success) return null
    const assets: RenderInput['assets'] = {}
    for (const id of usedIds) {
      const f = files.find((x) => x.id === id)
      if (!f || !urls[id]) return null
      assets[id] = { url: urls[id], kind: f.kind, durationS: f.durationS, width: f.width, height: f.height }
    }
    const caps: RenderInput['captions'] = {}
    for (const id of usedIds) if (words[id]) caps[id] = words[id]
    return { template, props: parsed.data as RenderInput['props'], assets, captions: caps }
  }, [template, parsed, usedIds, files, urls, words])

  const set = (patch: Draft) => setDraft((d) => ({ ...d, ...patch }))

  // ---- actions ----
  async function act<T>(label: string, fn: () => Promise<T>): Promise<T | undefined> {
    setBusy(label)
    setError(null)
    setNote(null)
    try {
      return await fn()
    } catch (e) {
      setError((e as Error).message)
      return undefined
    } finally {
      setBusy(null)
    }
  }

  const save = async () => {
    if (!current) return current
    const v = await unwrap(api.videos.update({ videoId: current.id, aspect, props: draft }))
    lastLoaded.current = ''
    await load(v.id)
    onChanged()
    return v
  }

  const fill = (override = false) =>
    act('Claude is filling in the template…', async () => {
      setBlocked(null)
      if (dirty) await save()
      try {
        const r = await unwrap(api.videos.fill({ videoId: current!.id, instruction: instruction.trim() || undefined, overrideBudget: override }))
        lastLoaded.current = ''
        await load(r.data.id)
        setNote(`Filled in by Claude. Cost ₹${r.meta.costInr.toFixed(2)}.${r.meta.budgetWarning ? ` ${r.meta.budgetWarning}` : ''} Check the preview before rendering.`)
      } catch (e) {
        const msg = (e as Error).message
        if (msg.startsWith(BUDGET_BLOCKED)) setBlocked(msg.slice(BUDGET_BLOCKED.length).trim())
        else throw e
      }
    })

  const render = () =>
    act('Starting the render…', async () => {
      if (dirty && !custom) await save()
      await unwrap(api.videos.render(current!.id))
      setShowFile(null)
      await load(current!.id, true)
      onChanged()
    })

  const createVersion = (t: TemplateId) =>
    act('Creating the version…', async () => {
      const approved = scripts.find((s) => s.status === 'approved') ?? scripts[0]
      const v = await unwrap(api.videos.create({ contentItemId: item.id, template: t, aspect: settings.defaultAspect, props: starter(t, item, approved) }))
      setPicking(false)
      lastLoaded.current = ''
      await load(v.id)
    })

  const addFiles = () =>
    act('Copying files into the media library…', async () => {
      const r = await unwrap(api.media.addFiles(item.clientId, item.id))
      await loadFiles()
      if (r.skipped.length) setNote(`Added ${r.added.length}. Skipped: ${r.skipped.join('; ')}`)
      else if (r.added.length) setNote(`Added ${r.added.length} file${r.added.length > 1 ? 's' : ''}.`)
    })

  const makeCaptions = (assetId: string) =>
    act('Queuing captions…', async () => {
      const jobId = await unwrap(api.media.makeCaptions({ assetId, model: capModel, language: capLang }))
      setCaptionJobs((c) => ({ ...c, [assetId]: jobId }))
      setNote('Making captions on this laptop. The first time also downloads whisper.cpp and the model, so it takes a while.')
    })

  const playRendered = () =>
    act('Loading the rendered file…', async () => {
      setShowFile(await unwrap(api.videos.fileUrl(current!.id)))
    })

  // ---- pieces ----
  const filesOf = (kinds: AssetKind[]) => files.filter((f) => kinds.includes(f.kind))

  const SlotSelect = ({ k, kinds, label, required }: { k: string; kinds: AssetKind[]; label: string; required?: boolean }) => (
    <label className="field">
      <span>{label}{required ? '' : ' (optional)'}</span>
      <select disabled={!editable} value={str(draft[k])} onChange={(e) => set({ [k]: e.target.value || undefined })}>
        <option value="">{required ? 'Pick a file…' : 'None'}</option>
        {filesOf(kinds).map((f) => (
          <option key={f.id} value={f.id}>{f.name}</option>
        ))}
      </select>
    </label>
  )

  const Text = ({ k, label, max, area }: { k: string; label: string; max: number; area?: boolean }) => (
    <label className="field">
      <span>{label}</span>
      {area ? (
        <textarea rows={3} maxLength={max} disabled={!editable} value={str(draft[k])} onChange={(e) => set({ [k]: e.target.value })} />
      ) : (
        <input maxLength={max} disabled={!editable} value={str(draft[k])} onChange={(e) => set({ [k]: e.target.value })} />
      )}
    </label>
  )

  const Num = ({ k, label, min, max, step = 0.5, def }: { k: string; label: string; min: number; max: number; step?: number; def: number }) => (
    <label className="field">
      <span>{label}</span>
      <input type="number" min={min} max={max} step={step} disabled={!editable} value={num(draft[k], def)} onChange={(e) => set({ [k]: e.target.value === '' ? undefined : Number(e.target.value) })} />
    </label>
  )

  function TemplateFields() {
    if (!template) return null
    const slots = ASSET_SLOTS[template]
    switch (template) {
      case 'talking-head':
        return (
          <>
            {SlotSelect({ k: "footage", ...slots.footage })}
            {Text({ k: "title", label: "Title (first 3 seconds)", max: 70 })}
            <div className="grid2">
              {Text({ k: "name", label: "Speaker name", max: 50 })}
              {Text({ k: "role", label: "Role", max: 60 })}
            </div>
            <div className="grid2">
              {Num({ k: "trimStartS", label: "Skip at start (s)", min: 0, max: 3600, def: 0 })}
              <label className="field">
                <span>Use only (s, empty = rest of clip)</span>
                <input type="number" min={1} max={180} step={0.5} disabled={!editable} value={typeof draft.lengthS === 'number' ? draft.lengthS : ''} onChange={(e) => set({ lengthS: e.target.value === '' ? undefined : Number(e.target.value) })} />
              </label>
            </div>
          </>
        )
      case 'product-showcase': {
        const chosen = Array.isArray(draft.images) ? (draft.images as string[]) : []
        const feats = Array.isArray(draft.features) ? (draft.features as string[]) : []
        return (
          <>
            <div className="field">
              <span>Product images, in order (1 to 8)</span>
              <div className="pick-list">
                {filesOf(['image']).map((f) => {
                  const on = chosen.includes(f.id)
                  return (
                    <label key={f.id} className={on ? 'pick on' : 'pick'}>
                      <input
                        type="checkbox"
                        disabled={!editable}
                        checked={on}
                        onChange={() => set({ images: on ? chosen.filter((x) => x !== f.id) : [...chosen, f.id].slice(0, 8) })}
                      />
                      {on && <b>{chosen.indexOf(f.id) + 1}</b>} {f.name}
                    </label>
                  )
                })}
                {!filesOf(['image']).length && <span className="muted tiny">Add product photos to the media library.</span>}
              </div>
            </div>
            <div className="grid2">
              {Text({ k: "productName", label: "Product name", max: 60 })}
              {Text({ k: "price", label: "Price (as you want it shown, e.g. ₹1,499)", max: 30 })}
            </div>
            <div className="field">
              <span>Features (up to 4)</span>
              {[0, 1, 2, 3].map((i) => (
                <input
                  key={i}
                  maxLength={60}
                  disabled={!editable}
                  value={feats[i] ?? ''}
                  placeholder={`Feature ${i + 1}`}
                  onChange={(e) => {
                    const next = [...feats]
                    next[i] = e.target.value
                    set({ features: next.map((x) => x ?? '').filter((x, j) => x.trim() || j < i) })
                  }}
                />
              ))}
            </div>
            {Num({ k: "secondsPerImage", label: "Seconds per image", min: 1, max: 8, def: 2.5 })}
          </>
        )
      }
      case 'text-explainer': {
        const slides = Array.isArray(draft.slides) ? (draft.slides as Array<{ text: string; sub?: string; seconds?: number }>) : []
        const setSlide = (i: number, patch: Partial<{ text: string; sub: string; seconds: number }>) =>
          set({ slides: slides.map((s, j) => (j === i ? { ...s, ...patch } : s)) })
        return (
          <>
            <div className="field">
              <span>Slides (text, small line, seconds)</span>
              {slides.map((s, i) => (
                <div key={i} className="slide-row">
                  <input maxLength={140} disabled={!editable} value={s.text ?? ''} placeholder="Slide text" onChange={(e) => setSlide(i, { text: e.target.value })} />
                  <input maxLength={120} disabled={!editable} value={s.sub ?? ''} placeholder="Small line" onChange={(e) => setSlide(i, { sub: e.target.value })} />
                  <input type="number" min={1} max={10} step={0.5} disabled={!editable} value={num(s.seconds, 3)} onChange={(e) => setSlide(i, { seconds: Number(e.target.value) })} />
                  <button className="btn ghost small" disabled={!editable || slides.length <= 1} onClick={() => set({ slides: slides.filter((_, j) => j !== i) })} aria-label={`Remove slide ${i + 1}`}>✕</button>
                </div>
              ))}
              <div className="row">
                <button className="btn small" disabled={!editable || slides.length >= 12} onClick={() => set({ slides: [...slides, { text: '', sub: '', seconds: 3 }] })}>Add slide</button>
              </div>
            </div>
            {SlotSelect({ k: "backgroundImage", ...slots.backgroundImage })}
            <label className="field">
              <span>Background</span>
              <select disabled={!editable} value={str(draft.style) || 'gradient'} onChange={(e) => set({ style: e.target.value })}>
                <option value="gradient">Moving brand gradient</option>
                <option value="solid">Solid colour</option>
              </select>
            </label>
          </>
        )
      }
      case 'before-after':
        return (
          <>
            <div className="grid2">
              {SlotSelect({ k: "before", ...slots.before })}
              {SlotSelect({ k: "after", ...slots.after })}
            </div>
            <div className="grid2">
              {Text({ k: "beforeLabel", label: "Before label", max: 30 })}
              {Text({ k: "afterLabel", label: "After label", max: 30 })}
            </div>
            {Text({ k: "headline", label: "Headline (optional, shown first)", max: 80 })}
            <div className="grid2">
              <label className="field">
                <span>Reveal</span>
                <select disabled={!editable} value={str(draft.transition) || 'wipe'} onChange={(e) => set({ transition: e.target.value })}>
                  <option value="wipe">Wipe across</option>
                  <option value="split">Side by side</option>
                </select>
              </label>
              {Num({ k: "holdS", label: "Hold each (s)", min: 1, max: 8, def: 2.5 })}
            </div>
          </>
        )
      case 'testimonial':
        return (
          <>
            {Text({ k: "quote", label: "Quote (the customer's own words)", max: 320, area: true })}
            <div className="grid2">
              {Text({ k: "author", label: "Name", max: 60 })}
              {Text({ k: "role", label: "Role or place", max: 60 })}
            </div>
            <div className="grid2">
              {Num({ k: "rating", label: "Stars (0 hides them)", min: 0, max: 5, step: 1, def: 5 })}
              {Num({ k: "holdS", label: "Length (s)", min: 3, max: 15, def: 6 })}
            </div>
            {SlotSelect({ k: "photo", ...slots.photo })}
          </>
        )
    }
  }

  const colors = (draft.colors as Record<string, string> | undefined) ?? {}
  const captions = (draft.captions as { on?: boolean; preset?: string } | undefined) ?? {}
  const size = ASPECT_SIZES[aspect]
  // Keep the player on the last good props while a field is half typed. Unmounting it would
  // remount the player, which moves focus to its play button and away from the field.
  const previewKey = `${current?.id}:${template}`
  if (input) lastGood.current = { key: previewKey, input }
  const shown = input ?? (lastGood.current?.key === previewKey ? lastGood.current.input : null)
  const problem = parsed && !parsed.success ? parsed.error.issues[0]?.message : null
  const frames = shown ? durationInFrames(shown) : FPS

  return (
    <Modal title={`Video · ${item.title}`} onClose={onClose} wide>
      <div className="video-editor">
        {/* versions */}
        <div className="versions">
          {versions?.map((v) => (
            <button
              key={v.id}
              className={v.id === selectedId && !picking ? 'version-btn active' : 'version-btn'}
              onClick={() => {
                if (dirty && !confirm('Discard unsaved changes?')) return
                setPicking(false)
                setShowFile(null)
                lastLoaded.current = ''
                setSelectedId(v.id)
                setDraft(structuredClone(v.props))
                setAspect(v.aspect)
                lastLoaded.current = v.id
              }}
            >
              <b>v{v.version} · {v.aspect}</b>
              <span className="tiny muted">{v.template ? TEMPLATE_INFO[v.template].label : 'Custom animation'}</span>
              <span className={`tiny vst-${v.status}`}>{STATUS[v.status]}{v.reviewAt && v.status === 'ready' ? ' · in review' : ''}</span>
            </button>
          ))}
          <button className="btn small" disabled={!!busy} onClick={() => setPicking(true)}>New version</button>
          <h3 style={{ marginTop: 12 }}>Media library</h3>
          <div className="files">
            {files.map((f) => (
              <div key={f.id} className="file-row" title={f.name}>
                <span className="tag">{f.kind}</span>
                <span className="name">{f.name}</span>
              </div>
            ))}
            {!files.length && <p className="muted tiny">No files yet.</p>}
          </div>
          <button className="btn small" disabled={!!busy} onClick={addFiles}>Add files</button>
          <p className="muted tiny">Footage, photos, music and voiceover stay on this laptop.</p>
        </div>

        {/* form */}
        <div className="stack">
          {picking || !current ? (
            <>
              <h3>Pick a template</h3>
              <div className="template-grid">
                {TEMPLATE_IDS.map((t) => (
                  <button key={t} className="template-card" disabled={!!busy} onClick={() => createVersion(t)}>
                    <b>{TEMPLATE_INFO[t].label}</b>
                    <span className="muted tiny">{TEMPLATE_INFO[t].blurb}</span>
                  </button>
                ))}
              </div>
              <NewCustomAnimation
                item={item}
                busy={busy}
                act={act}
                setNote={setNote}
                defaultAspect={settings.defaultAspect}
                onCreated={async (id) => {
                  setPicking(false)
                  setShowFile(null)
                  lastLoaded.current = ''
                  await load(id)
                  onChanged()
                }}
              />
              {versions && versions.length > 0 && (
                <div className="row">
                  <button className="btn ghost small" onClick={() => setPicking(false)}>Back</button>
                </div>
              )}
            </>
          ) : custom ? (
            <CustomAnimationPanel
              item={item}
              busy={busy}
              act={act}
              setNote={setNote}
              video={current}
              onChanged={async (id) => {
                setShowFile(null)
                lastLoaded.current = ''
                await load(id ?? current.id)
                onChanged()
              }}
            />
          ) : (
            <>
              <div className="row wrap">
                <h3>v{current.version} · {template ? TEMPLATE_INFO[template].label : ''}</h3>
                <span className="grow" />
                <div className="seg" role="group" aria-label="Video size">
                  {ASPECT_LIST.map((a) => (
                    <button key={a} className={a === aspect ? 'on' : ''} disabled={!editable} onClick={() => setAspect(a)}>
                      {ASPECT_LABEL[a]}
                    </button>
                  ))}
                </div>
              </div>
              {!editable && (
                <div className="notice warn">
                  {current.status === 'approved' ? 'This version is approved and locked. Make a new version to change it.' : 'Rendering. Editing opens again when it finishes.'}
                </div>
              )}

              {editable && (
                <div className="stack">
                  <div className="row">
                    <input
                      className="grow"
                      maxLength={1000}
                      placeholder="Optional note for Claude, e.g. shorter slides, use the red kurta first"
                      value={instruction}
                      onChange={(e) => setInstruction(e.target.value)}
                    />
                    <button className="btn" disabled={!!busy} onClick={() => fill()}>Fill with Claude</button>
                  </div>
                  {blocked && (
                    <div className="notice err row">
                      <span className="grow">{blocked} Running this goes over the budget you set.</span>
                      <button className="btn danger" onClick={() => fill(true)}>Run anyway</button>
                    </div>
                  )}
                </div>
              )}

              {TemplateFields()}

              <h3>Brand and extras</h3>
              <div className="color-row">
                {(['primary', 'accent', 'background', 'text'] as const).map((k) => (
                  <label key={k}>
                    <input
                      type="color"
                      disabled={!editable}
                      value={colors[k] ?? { primary: '#E8483B', accent: '#FFC83D', background: '#101014', text: '#FFFFFF' }[k]}
                      onChange={(e) => set({ colors: { ...colors, [k]: e.target.value.toUpperCase() } })}
                    />
                    {k}
                  </label>
                ))}
              </div>
              <div className="grid3">
                {Object.entries(COMMON_SLOTS).map(([k, s]) => (
                  <Fragment key={k}>{SlotSelect({ k: k, kinds: s.kinds, label: s.label })}</Fragment>
                ))}
              </div>
              <div className="grid2">
                <label className="field">
                  <span>Captions</span>
                  <select
                    disabled={!editable}
                    value={captions.on === false ? 'off' : captions.preset ?? 'bold-pop'}
                    onChange={(e) => set({ captions: e.target.value === 'off' ? { ...captions, on: false } : { on: true, preset: e.target.value } })}
                  >
                    <option value="off">Off</option>
                    {CAPTION_PRESETS.map((p) => (
                      <option key={p} value={p}>{CAPTION_PRESET_LABELS[p]}</option>
                    ))}
                  </select>
                </label>
                {Num({ k: "musicVolume", label: "Music volume (0 to 1)", min: 0, max: 1, step: 0.05, def: 0.25 })}
              </div>
              {CaptionSource()}
              <div className="grid2">
                {Text({ k: "ctaText", label: "End card text (empty = no end card)", max: 80 })}
                {Text({ k: "ctaSub", label: "End card small line", max: 80 })}
              </div>
            </>
          )}
        </div>

        {/* preview and actions */}
        <div className="preview-col">
          {current && !picking && (
            <>
              <div className="player-box" style={{ aspectRatio: `${size.width} / ${size.height}`, maxHeight: aspect === '9:16' ? 520 : 400 }}>
                {showFile ? (
                  <video src={showFile} controls style={{ width: '100%', height: '100%' }} />
                ) : shown && fontsReady ? (
                  <Player
                    component={PreviewVideo}
                    inputProps={shown as unknown as Record<string, unknown>}
                    durationInFrames={frames}
                    compositionWidth={size.width}
                    compositionHeight={size.height}
                    fps={FPS}
                    controls
                    loop
                    style={{ width: '100%', height: '100%' }}
                  />
                ) : (
                  <div className="center-note muted tiny">
                    {custom
                      ? current.status === 'rendering'
                        ? 'Rendering in the locked worker…'
                        : 'Custom animations show here once rendered. The code only runs in the render worker, never in this window.'
                      : problem ?? 'Loading preview…'}
                  </div>
                )}
              </div>
              {problem && shown && !showFile && <div className="notice warn">{problem} The preview shows the last version that worked.</div>}
              <p className="muted tiny">
                {showFile ? 'Playing the rendered MP4.' : custom ? `${size.width}×${size.height}` : `Live preview · ${(frames / FPS).toFixed(1)} s · ${size.width}×${size.height}`}
              </p>

              {current.status === 'rendering' && (
                <div className="stack">
                  <div className="progress"><i style={{ width: `${Math.round((current.progress ?? 0) * 100)}%` }} /></div>
                  <div className="row">
                    <span className="tiny muted grow">Rendering {Math.round((current.progress ?? 0) * 100)}%</span>
                    <button className="btn small" onClick={() => act('Cancelling…', async () => { await unwrap(api.videos.cancel(current.id)); await load(current.id, true) })}>Cancel</button>
                  </div>
                </div>
              )}
              {current.status === 'failed' && current.error && <div className="notice err">{current.error}</div>}

              <div className="row wrap">
                {editable && !custom && (
                  <button className="btn" disabled={!!busy || !dirty} onClick={() => act('Saving…', save)}>
                    Save
                  </button>
                )}
                {editable && (
                  <button className="btn primary" disabled={!!busy || (!custom && !parsed?.success)} onClick={render}>
                    {current.filePath ? 'Render again' : 'Render MP4'}
                  </button>
                )}
              </div>

              {current.filePath && (current.status === 'ready' || current.status === 'approved' || current.status === 'rejected') && (
                <div className="stack">
                  <p className="tiny">
                    {current.fileName} · {current.durationS?.toFixed(1)} s{current.sizeBytes ? ` · ${mb(current.sizeBytes)}` : ''}
                  </p>
                  <div className="row wrap">
                    {!custom && <button className="btn small" onClick={showFile ? () => setShowFile(null) : playRendered}>{showFile ? 'Back to preview' : 'Play MP4'}</button>}
                    <button className="btn small" onClick={() => act('Opening…', () => unwrap(api.videos.open(current.id)))}>Open</button>
                    <button className="btn small" onClick={() => act('Opening…', () => unwrap(api.videos.showInFolder(current.id)))}>Show in folder</button>
                  </div>
                  {current.status === 'ready' && !current.reviewAt && !dirty && (
                    <button
                      className="btn primary"
                      disabled={!!busy}
                      onClick={() =>
                        act('Sending for review…', async () => {
                          await unwrap(api.videos.sendForReview(current.id))
                          await load(current.id)
                          onChanged()
                          setNote('Sent for review. Approve or request changes from the card.')
                        })
                      }
                    >
                      Send for review
                    </button>
                  )}
                  {current.reviewAt && current.status === 'ready' && <div className="notice ok">In review. Approve or request changes from the card.</div>}
                </div>
              )}
            </>
          )}
          {busy && <p className="muted tiny">{busy}</p>}
          {note && <div className="notice ok">{note}</div>}
          <ErrorNote error={error} />
        </div>
      </div>
    </Modal>
  )

  /** Which footage or voiceover the captions come from, and the button to make them. */
  function CaptionSource() {
    if (!template || captions.on === false) return null
    const sourceId = template === 'talking-head' ? str(draft.footage) || str(draft.voiceover) : str(draft.voiceover)
    if (!sourceId) return <p className="muted tiny">Captions come from speech. Pick {template === 'talking-head' ? 'footage' : 'a voiceover'} to make them.</p>
    const f = files.find((x) => x.id === sourceId)
    if (!f) return null
    if (captionJobs[f.id]) return <p className="muted tiny">Making captions for {f.name}…</p>
    return (
      <div className="row wrap">
        <span className="tiny grow">{f.hasCaptions ? `Captions ready for ${f.name}.` : `No captions yet for ${f.name}.`}</span>
        <select className="inline-select" value={capLang} onChange={(e) => setCapLang(e.target.value as 'auto' | 'en' | 'hi')} aria-label="Speech language">
          <option value="auto">Language: auto</option>
          <option value="en">English / Hinglish</option>
          <option value="hi">Hindi</option>
        </select>
        <select className="inline-select" value={capModel} onChange={(e) => setCapModel(e.target.value as WhisperModel)} aria-label="Captions model">
          <option value="base">base (faster)</option>
          <option value="small">small (more accurate)</option>
        </select>
        <button className="btn small" disabled={!!busy} onClick={() => makeCaptions(f.id)}>
          {f.hasCaptions ? 'Make again' : 'Make captions'}
        </button>
      </div>
    )
  }
}
