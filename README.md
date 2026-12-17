# yt automation

Local-first desktop app for running a short-form content pipeline for Indian brands:
brief → research → scripts → video → approval → scheduled posting → analytics, tracked in a built-in CRM.

Everything stays on the laptop. No GPU, no cloud server. Each user brings their own Anthropic,
posting-provider and Meta credentials, stored in the OS keychain.

Built in phases. **Phase 5 (this version): research notes from references, competitors and the Meta Ad Library, on top of Phase 4.**

## Run it

Needs Node.js 20 or newer (22 LTS recommended) and Git.

```bash
npm install        # also rebuilds native modules (SQLite) for Electron
npm run dev        # opens the app with hot reload
npm test           # unit tests (run inside Electron's Node, same as the app)
npm run bundle:templates && npm run test:render   # renders all 5 templates at 3 sizes (about 3 min)
npm run typecheck
npm run eval       # script evals; skipped unless YTA_EVALS=1 and ANTHROPIC_API_KEY are set (paid)
npm run build && npm start   # production build, then run it
npm run dist:win   # Windows installer in dist/ (run on Windows)
```

On Windows, `npm install` uses prebuilt binaries for SQLite and the keychain. If it ever tries to
compile, install "Desktop development with C++" from Visual Studio Build Tools and run it again.

## Phase 1: what works

- **App shell.** Electron + React + TypeScript (electron-vite). The window runs sandboxed with
  context isolation; the screen talks to the backend only through a typed, validated IPC bridge.
  External links open in the browser, never inside the app.
- **Database.** SQLite (`better-sqlite3`) in the app data folder, WAL mode, foreign keys on.
  Migration `0001_init.sql` creates the full CRM schema: clients, connected accounts, briefs,
  references, competitors, research notes, content items, scripts, videos, approvals, posts,
  analytics snapshots, usage log, tasks and jobs. Migrations are tracked with `PRAGMA user_version`
  and each runs in a transaction.
- **Approval gate in the database.** Triggers refuse to schedule or publish a post unless its content
  item is Approved, and refuse to mark an item Approved without an approval record. No app setting can
  turn this off.
- **Keychain.** API keys go to Windows Credential Manager, macOS Keychain or the Linux Secret Service
  through `@napi-rs/keyring` (maintained replacement for the archived `keytar`). Only named secrets are
  allowed. If the keychain is missing, the app says so; it never falls back to files or the database.
- **Logs.** Local file only (`logs/app.log`), with Anthropic keys, bearer tokens, Meta tokens and any
  saved secret value masked.
- **Onboarding steps 1 and 2.** Enter and test an Anthropic key (the test lists models, which costs
  nothing), then create the first client's brand profile. Steps 3 to 5 show as "later".
- **Clients.** List, create, edit, archive (archived clients keep their history).
- **Settings.** Replace, test or remove the API key; rupees-per-dollar rate for cost reports; default
  video size (9:16, 1:1, 4:5) and content language (English, Hindi, Hinglish); data folder location.
- **Job queue.** Persistent queue in SQLite for renders and API calls, one job at a time by default so
  CPU renders don't fight on an 8 GB laptop. Jobs left running by a crash are re-queued.

## Phase 2: what works (CRM)

- **Pipeline board.** Kanban across Idea, Scripting, Script review, Editing, Video review and Approved,
  filterable by client. Drag cards between the working stages and reorder them within a column. The
  side panel edits details, moves a card with "Move to…" (no mouse needed), lists its tasks and shows
  its review history.
- **Approval gate.** A card reaches Approved only through the Approve button on a card in Video review.
  It asks who is approving and records the name, time and comment. Dragging a card straight into
  Approved is refused. Request changes needs a note and sends the card back one stage. Moving an
  approved card back voids its approval, so it has to be approved again. The database enforces all of
  this with triggers, so no setting or bug in the screens can skip it. Scheduled, Published and Reported
  are set only by the posting step in Phase 6.
- **Client page.** Tabs for Overview (stage counts, open tasks, brand), Briefs (goal, platform, format,
  deadline, key message, CTA), References (links and files), Competitors (names, handles, Ad Library
  page, notes), Content and Tasks.
- **References.** Links must be http or https. Files picked with the system file picker are copied into
  `media/<client>/refs/`, and the screens only ever see the file name. Opening a reference sends a link to
  the browser or a stored file to its default app; anything outside the media folder is refused.
  Nothing is downloaded or scraped.
- **Tasks.** One list across clients with filters, owner, due dates and overdue count. A task can link to
  a client, a card or a brief and shows up on that page too. Deleting a card or brief keeps its tasks.
- **Calendar.** Month view, weeks starting Monday, of brief deadlines, content due dates, tasks and
  scheduled posts (posts appear from Phase 6), filterable by client.
- **Fixed from Phase 1:** saving any one setting used to reset the others to their defaults, which could
  send you back to setup. Settings now change only the fields you save.

Database migration `0002_crm` upgrades a Phase 1 database in place and keeps its data.

## Phase 3: what works (Claude core and scripts)

- **Model routing.** Three tiers, set in Settings > Models and prices: Fast (captions, metadata;
  `claude-haiku-5-5`), Standard (scripts, hooks, research; `claude-sonnet-5-5`) and Strong (animation
  code only, Phase 8; `claude-opus-5-5`). Each model needs a price row before it can be used.
- **Prompt caching.** The house voice and the client's brand profile go in the system prompt with cache
  breakpoints, so repeat calls for the same client read them from cache.
- **Structured output.** Every call asks for JSON that matches a schema, then checks it with Zod. If the
  answer is off, Claude gets one retry with the problems listed; a second bad answer saves nothing.
  Refusals and cut-off answers are reported in plain words. Sonnet and Opus calls send
  `fallbacks: "default"` (beta `server-side-fallback-2026-07-01`), so a safety refusal is retried on a
  fallback model by Anthropic.
- **Usage log and cost.** Every call, retries included, is logged with model, tokens (input, output,
  cache read and write) and cost in USD and INR, priced from the editable table and the rupee rate.
- **Budgets.** A client's monthly AI budget warns at 80% and blocks new calls at 100%. A blocked call
  can be run with "Run anyway", which is logged as an override.
- **Prompt library.** `prompts/*.md`, versioned: brand voice, script writer (full and one-section mode),
  hook variants, caption and hashtags. Each lists its input, output schema and two examples.
- **Scripts.** On a card, "Write script" opens the editor: language (English, Hindi, Hinglish), length
  (15 to 90 s) and an optional direction. A script has a hook with 3 variants, 2 to 12 beats (on-screen
  text, voiceover, visual), CTA, caption and hashtags. Pick a hook, edit any field, or rewrite one
  section with Claude. Every change saves a new version; older versions stay readable.
- **Claims check.** Lines that promise followers, views, sales multiples, "guaranteed"/"pakka" results
  or going viral are flagged in the editor before review, in English, Hindi and Hinglish.
- **Script review.** "Send for review" moves the card to Script review. Approve needs a reviewer name,
  records the approval and moves the card to Editing. Request changes needs a comment and sends it back
  to Scripting. The database refuses an approved script without an approval record and refuses edits
  to an approved script.
- **AI costs page.** Month picker, budget notices, totals in INR and USD, last 6 months, by client
  against budget, by kind of work, by video, and the last 20 calls.
- **Evals.** `evals/briefs.json` has 20 Indian SMB briefs (English, Hindi, Hinglish; Instagram and
  YouTube; 15 to 60 s). `npm run eval` writes scripts for them and grades length, script language,
  hooks, on-screen text, hashtags and claims. It calls the paid API, so it runs only with
  `YTA_EVALS=1 ANTHROPIC_API_KEY=...` set (`YTA_EVALS_LIMIT=3` for a short run). Reports go to
  `evals/results/`.

Database migration `0003_scripts_ai` adds script sources and change notes, the override flag on usage
rows, and the script approval triggers. It upgrades a Phase 2 database in place.

## Phase 4: what works (video)

- **Five templates** (Remotion, React): talking head with captions, product showcase, text explainer,
  before and after, testimonial or quote. Each renders at 9:16 (1080×1920, default), 1:1 (1080×1080)
  and 4:5 (1080×1350), with the client's brand colours, an optional logo, music and voiceover, and an
  end card.
- **Video editor.** On a card with an approved script, "Make video" opens the editor: pick a template,
  add files to the client's media library (footage, photos, music, voiceover; they are copied into the
  data folder and stay on the laptop), fill the fields, switch the size, and watch the live preview
  (the same React code the render uses). Each save is a version; approved versions are locked.
- **Fill with Claude.** Claude gets the approved script, the brand profile and the list of files, and
  returns only the template's props as JSON (`prompts/template-props.md`, Fast tier). The answer is
  checked with Zod and can only point at files in that client's library. Budgets apply as in Phase 3.
- **Render MP4.** Rendering runs in a background job: Remotion renders the frames, then ffmpeg
  (bundled, ffmpeg-static) re-encodes to H.264 High, AAC 48 kHz stereo, yuv420p, `+faststart`, adding
  a silent track if there is no sound. The app checks the result before saving it. Progress and Cancel
  show in the editor; a render cut off by closing the app is marked failed on the next start.
- **Captions from speech.** "Make captions" runs whisper.cpp on the laptop's CPU (model "base", faster,
  or "small", better for Hindi), with word timings, for English, Hindi or auto. Three caption styles:
  bold pop (word by word), clean lines and brand box. Captions can be turned off.
- **Video review.** "Send for review" moves the card to Video review. Approving the card records the
  approval against that exact video file and locks it. Request changes sends it back to Editing. The
  database refuses an approved video without an approval record, a new video stored as approved, and
  any change to an approved video's file or settings.
- **Setup check.** Onboarding step 5 and Settings > Video engine show ffmpeg, the templates, the render
  browser and whisper, and render a 1080×1920 sample to prove rendering works on that laptop.
- **Downloads on first use.** The first render downloads Remotion's render browser (about 100 MB). The
  first captions download whisper.cpp and the model (base about 150 MB, small about 480 MB). All go in
  the data folder's `tools/` and are reused after that. Nothing else leaves the laptop.

**Remotion licence.** Remotion is free for individuals, for-profit companies with up to 3 employees,
and non-profits. A company with 4 or more people that uses this app needs a Remotion Company License
(remotion.pro). Selling a product whose main purpose is to be a Remotion derivative is not allowed
under the free licence. Check the terms at remotion.dev/license before selling this app to agencies.

Database migration `0004_video` adds the media library, caption tracks, video versions with their
render state, and the video approval triggers. It upgrades a Phase 3 database in place.

## Phase 5: what works (research)

- **Research tab** on each client. Tick the reference links and files and the competitors to use, add
  an optional focus ("wedding season hooks"), and "Make a research note". Claude (Standard tier,
  `prompts/research-summary.md`) returns a structured note: summary, recurring hooks, formats, offers,
  visual style and 3 to 6 gaps the brand can use, each citing its source (R1, C2, A3). The answer is
  checked with Zod and retried once; nothing is saved if it fails. Budgets and the override work as in
  Phase 3, and the cost is logged under "research".
- **What Claude sees.** Links are sent as the link plus your tags and notes; the app never opens or
  scrapes them, Instagram included. Files in the client's media folder are sent as content: up to 8
  images (5 MB each), 3 PDFs (10 MB each) and text files (.txt, .md, .csv, .json, .srt, .vtt, 60,000
  characters in all). Video and audio files are skipped and listed under "Skipped" on the note.
- **Meta Ad Library search** with the user's own access token (Settings > Meta Ad Library; kept in the
  OS keychain, never in the database or the log). Search a competitor's Page (paste its Ad Library link
  or Page id on the competitor) or keywords, by country and active/inactive. Results are saved to the
  client; each can be included or left out of the next note, removed, or opened on Meta's public Ad
  Library page. The app asks the Graph API for ad text, dates, platforms and EU reach only, never the
  snapshot link, because that link carries the token.
- **Meta's limit.** The API only returns ordinary commercial ads that reached the EU (and political or
  social-issue ads everywhere). Ads shown only in India won't come back. For those, open the Ad Library
  website and save the ads you like as reference links or screenshots.
- **Notes feed scripts.** "Add as idea" turns a gap into an idea card with its hook. "Write script with
  Claude" now includes the client's newest research note in what it sends.
- Notes can be renamed, copied as Markdown, expanded and deleted.

Database migration `0005_research` adds title, structured data, sources and focus to research notes,
and a `library_ads` table. It upgrades a Phase 4 database in place; older plain notes still show.

## Data folder

| OS | Location |
| --- | --- |
| Windows | `%APPDATA%\yt-automation` |
| macOS | `~/Library/Application Support/yt-automation` |
| Linux | `~/.config/yt-automation` |

Inside: `yt-automation.sqlite`, `media/`, `renders/`, `exports/`, `logs/`, `tools/` (render browser and whisper).

## Project layout

```
src/shared/    pipeline statuses, Zod schemas, AI schemas, claims check, IPC types (used by both sides)
src/main/      Electron main process: db, migrations, repos, keychain, logger, job queue, Claude service, IPC
src/preload/   the window.api bridge
src/renderer/  React screens: onboarding, pipeline board, clients and client page, calendar, tasks, settings
src/templates/ Remotion video templates and bundled Noto fonts (bundled by scripts/bundle-templates.mjs)
prompts/       versioned prompt files
evals/         20 sample briefs, grader and the eval runner
tests/         Vitest unit tests
```

## Tested so far

- 73 unit tests: migrations (fresh, idempotent, rollback, newer-DB refusal, Phase 1 to 2 upgrade),
  approval-gate triggers, clients and settings repos, keychain wrapper, log redaction, key test against
  mocked Anthropic responses, IPC validation, and a check that a saved key never appears in the database
  files or the log.
- Phase 2 tests: board moves and ordering, approve only from Video review, request changes, voided
  approval after moving back, post gate, delete rules, briefs, references (link rules, file copy, refusing
  paths outside the media folder), competitors, tasks and their client links, calendar ranges and
  archived clients, client summary.
- Real app launched on Linux (headless) with a real Secret Service keyring: onboarding, a wrong key
  rejected by Anthropic, first client with Hindi text, clients list and settings all work.
- Phase 2 in the real app (headless Linux, driven by a script): a Phase 1 database upgraded in place;
  brief, link, file, competitor and task added; three ideas created; a real mouse drag from Idea to
  Scripting; a card approved through the dialog; a drag from Idea to Approved refused; changes requested
  on the approved card; calendar, tasks and client overview checked.
- Phase 3 tests (with a fake Anthropic API, no paid calls): request shape, cache breakpoints and the
  fallback header, cost maths, one retry then nothing saved, refusal and cut-off answers, missing key,
  wrong key, missing price, budget warn/block/override, section rewrites on the right model, versions,
  the script approval gate and its triggers, cost summary, prompt files, claims check, Phase 2 to 3
  upgrade and the eval grader. 90 tests in all.
- Phase 3 in the real app (headless Linux, driven by a script): a Phase 2 database upgraded in place;
  "Write script with Claude" with no key stops before any call; a script picked a new hook, had a beat
  edited, got a claims warning for "pakka viral hoga", was fixed, sent for review and approved, and the
  card moved to Editing; AI costs page and model prices checked.
- Phase 4 tests: template props for all 5 templates, Claude's props mapped and limited to the client's
  files, caption pages, whisper output clean-up, ffmpeg probe parsing and export settings, a real
  re-encode of a full-range clip to yuv420p with faststart, the local media server (token, folder
  limits, byte ranges, 416, HEAD), the video approval triggers, Phase 3 to 4 upgrade, and the full flow
  with a fake renderer: add files, fill with Claude, render, send for review, approve, request changes,
  locked versions, wrong client's files refused, failed and interrupted renders, captions with a
  stand-in whisper. 108 tests in all.
- Real renders: all 5 templates at all 3 sizes rendered with Remotion and checked as H.264, AAC,
  yuv420p, faststart and the right size (`npm run test:render`; also runs in GitHub Actions on changes
  to the templates).
- Phase 4 in the real app (headless Linux, driven by a script): a Phase 3 database upgraded in place;
  files added; a product showcase filled, previewed, rendered to MP4 (1080×1920, 11 s, 3.1 MB), played
  back, sent for review and approved from the card, which locked it; a text explainer previewed at 4:5;
  a talking head previewed from footage; the sample render in Settings passed.
- Phase 5 tests (fake Meta and Anthropic APIs, no real calls): Page id parsing, the Graph request
  (country list, Page vs keyword search, no snapshot field), ad clean-up, Meta errors in plain words
  without the token, refreshing saved ads, competitor search by Page or name, what is sent to Claude
  (links, text, an image block, a skipped video, source labels), refusing empty picks and another
  client's material, bad output saved as nothing, budget block and override, gap to idea, research in
  script requests, old notes, the prompt's examples against the schema, and the research IPC calls.
  123 tests in all.
- Not yet run: a real Ad Library search (needs your Meta token; tested with a fake API).
- Not yet run: whisper.cpp captions for real (the download is blocked in the build sandbox; tested with
  a stand-in). The first real run will be on your laptop.
- Not yet run: the paid eval against the real API.
- Not yet verified: Windows Credential Manager, macOS Keychain, and the Windows/macOS installers.

## Coming next

6 posting (manual export, Buffer, Zernio, Meta) · 7 analytics and reports ·
8 custom animation mode · 9 installers and auto-update.
