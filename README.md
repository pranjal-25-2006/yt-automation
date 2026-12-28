# yt automation

Local-first desktop app for running a short-form content pipeline for Indian brands:
brief → research → scripts → video → approval → scheduled posting → analytics, tracked in a built-in CRM.

Everything stays on the laptop. No GPU, no cloud server. Each user brings their own Anthropic,
posting-provider and Meta credentials, stored in the OS keychain.

Built in phases. **Version 1.0 (Phase 10, this version): Windows and macOS installers, app updates that only install when you press, and crash logs that stay on this computer. On top of Phase 9 (custom animation mode).**

## Run it

Needs Node.js 20 or newer (22 LTS recommended) and Git.

```bash
npm ci             # nothing is compiled: SQLite and the keychain ship ready-made
npm run setup      # once after each install: downloads Electron, ffmpeg and esbuild
npm run dev        # opens the app with hot reload
npm test           # unit tests (run inside Electron's Node, same as the app)
npm run bundle:templates && npm run test:render   # renders all 5 templates at 3 sizes (about 3 min)
npm run typecheck
npm run eval       # script evals; skipped unless YTA_EVALS=1 and ANTHROPIC_API_KEY are set (paid)
npm run build && npm start   # production build, then run it
npm run dist:win   # Windows installer in dist/ (run on Windows)
npm run dist:mac   # macOS dmg and zip in dist/ (run on a Mac)
```

Install scripts are off (`.npmrc`), so installing never tries to compile and packages can't run code
while installing. `npm run setup` runs the three downloads the app needs.

Use `npm ci`, not `npm install`, unless you are changing packages: on Windows, `npm install` drops
Linux-only entries from the lock file, and then the GitHub checks fail.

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
  code only, Phase 9; `claude-opus-5-5`). Each model needs a price row before it can be used.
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

## Phase 6: what works (posting)

- **Only approved content can be scheduled.** The Post section appears on a card once it is Approved.
  It schedules the approved video version, nothing else. The database checks this again on every write:
  a scheduled post must point at an approved video of the same card, and once scheduled its video,
  caption and destination cannot be changed (cancel and schedule again). No setting skips this.
- **Schedule post** opens a form with the caption and hashtags from the approved script, the
  destination and a date and time in IST (default: tomorrow 7 PM). "Review" shows exactly what goes out,
  where and when; only the button on that screen sends it. Your name is recorded as who scheduled it.
- **Destinations.** Each client connects their own account on the client's **Posting** tab (or in setup
  step 3): paste the key, the app checks it with the provider, keeps it in the OS keychain only, lists
  the channels, and you tick which ones may be used.
  - **Buffer** (GraphQL API, personal key): the video is uploaded to Buffer, then the post is created
    with Buffer's custom-scheduled mode, so Buffer posts it even if the laptop is off. At least
    5 minutes ahead.
  - **Zernio** (v2 API): upload, then a scheduled post with the IST offset. Zernio posts it, laptop on
    or off. Cancelling deletes it at Zernio too. At least 5 minutes ahead.
  - **Meta, own app** (Graph API with a token from the client's own approved Meta app): Instagram Reels
    and Facebook Page Reels. Meta has no scheduling-ahead call for these, so the app posts at the time
    itself, **only while it is open**. A post more than 6 hours late is marked missed, never posted late.
  - **Manual export**: no account needed. A folder in `exports/<client>/` with `video-vN.mp4`,
    `caption.txt` and `schedule.txt` (IST time). Post it by hand, then press "Mark as posted" and paste
    the link if you like.
- **Following posts.** Each post shows its status (Scheduled, Posted, Failed, Cancelled), when, which
  video version and who scheduled it. "Check status" asks the provider; the app also checks overdue
  Buffer and Zernio posts every 10 minutes while open. "Numbers" shows Buffer or Zernio metrics for a
  posted item. The card moves to Scheduled, then Posted, on its own; cancelling puts it back to Approved.
- A post that was being sent when the app closed is marked failed with a note to check the provider
  first, so nothing is posted twice.
- Outbound calls go only to api.buffer.com, uploads.buffer.com, api.zernio.com (plus the storage address
  Zernio returns for the upload), graph.facebook.com and rupload.facebook.com, over https.

**Not available, checked against the providers' docs in December 2026:**

- **Meta:** no documented way to schedule a Reel ahead through the publishing API. The app must be
  open at the time. Needed permissions on the client's app: `instagram_basic`,
  `instagram_content_publish`, `pages_show_list`, `pages_read_engagement`, `pages_manage_posts`. Limits:
  100 Instagram posts and 30 Page Reels per 24 hours. Post numbers: see Phase 8.
- **Buffer:** the reference does not list the fields for deleting a post or the post status values, so
  the app does not delete Buffer posts: delete it in Buffer, then confirm "Cancel" here. Keys made before
  3 Dec 2026 lack the upload scopes; make a new key. One upload is capped at 100 MB in the app. Metrics
  need a personal key and show about a day after posting.
- **Zernio:** the uploaded video gets a public link at Zernio so the networks can fetch it. The free
  plan covers 2 accounts.
- None of the three was called for real from the build machine; all are tested against fake APIs.

Database migration `0006_posting` adds `posting_connections`, links channels to a connection, and adds
platform, time zone, who scheduled it, provider status, link, export folder and error to posts. It
upgrades a Phase 5 database in place.

## Phase 7: what works (your Claude plan, a pipeline per client, client dashboard)

- **Use your Claude plan instead of an API key.** Settings (and onboarding) has a switch: "API key" or
  "My Claude plan (Claude Code)". With the plan, the app runs the official `claude` command that you
  have installed and signed in to on this laptop (`npm i -g @anthropic-ai/claude-code`, then `claude`
  once to log in). It calls `claude -p` with JSON output, no tools, and API key variables removed, so
  the call always comes from your plan. Plan runs are logged at no cost and skip the money budgets.
  When the plan's limit is used up, runs wait and carry on later instead of failing.
  Anthropic's terms let you use your own plan this way on your own laptop. They do not allow routing
  other people's requests through your plan, so the app never runs a client's brief by itself (see below).
- **Run tab per client.** One prompt ("3 reels for wedding season: trial fittings, pastel lehengas")
  makes ideas, scripts and videos for that client. A run stops at Script review and Video review: a
  person approves every script and every video. Runs pick up again after approvals and note cards they
  can't finish (for example a missing photo). Each client has its own runs, style and posting accounts.
- **Style tab: train once.** Describe what the client's videos should feel like; Claude also reads the
  client's saved references and approved scripts and writes a style (tone, hooks, formats, look,
  things to avoid, best template and length). You can edit it. Every run for that client follows it.
  The same tab sets posting days and times, the weekly prompt and where approved videos go.
- **Weekly auto run.** Switch it on per client and pick the day and hour (default Friday 10:00 IST).
  While the app is open it makes next week's videos, one per open posting slot, and stops for review.
- **This week tab: approve a week at once.** Tick the scripts and approve them together, then tick the
  videos, check each slot and press "Approve and schedule". One confirmation lists every post, where
  and when, before anything is scheduled. Each card still gets its own approval record, exactly like a
  single approval on the board. No setting skips this.
- **Client dashboard** (a small website in `dashboard/`, deployed by you on Vercel, see
  [dashboard/README.md](dashboard/README.md)). On a client's Run tab you add logins for the client; the
  app shows a temporary password once. The client logs in to see the scripts and videos waiting for
  them, approve or ask for changes (with a comment), and send a brief such as "two explainer reels, 2D
  animation, a female Hindi voice".
  - The app syncs with the dashboard every 2 minutes while it is open, or on "Sync now".
  - A client's script approval moves the card on, recorded as "Name (client)". Changes asked move it
    back with their comment.
  - A client's **video** approval is only recorded: the video shows "Client approved" on This week, and
    you still confirm the post there. A client can never schedule or post anything.
  - A client's brief lands under "Briefs from the client". It runs on your Claude plan only when you
    press "Run with my Claude"; you can also dismiss it. The client sees its status (Sent, Seen by your
    agency, Being made, Not taken up).
  - Videos: with an optional Vercel Blob token in Settings, the app uploads a preview of each video in
    review so clients can watch it. Preview links are public but unguessable. Without the token clients
    see the script, caption and slot, not the video.
  - The sync token and Blob token live in the OS keychain only. Passwords are stored as scrypt hashes;
    the app sends a hash only while a login is new or reset.

Database migration `0007_pipeline` adds pipeline runs and items, client styles, dashboard logins,
client briefs, client decisions and dashboard uploads.

## Phase 8: what works (analytics and reports)

- **Post numbers.** Once a day the app asks each published post's provider for its lifetime numbers
  (views, reach, likes, comments, saves, shares, profile visits, follows), with the client's own
  connection. Only posts from the last 90 days are checked, at most 30 per pass, and the first pass
  runs a minute after the app opens. "Refresh numbers" on the Analytics tab checks that client's posts
  again now. Each day's numbers are kept as a snapshot, so trends survive a provider forgetting old posts.
  - **Meta:** Instagram needs `instagram_manage_insights`; Facebook Page Reels need `read_insights` and
    `pages_manage_engagement` on the client's app. Meta can take up to 48 hours to show numbers; until
    then the post shows that message instead of an error.
  - **Buffer:** a personal key, numbers about a day after posting. **Zernio:** its post numbers endpoint.
  - **Typed in by hand.** Posts made by manual export, or numbers a provider doesn't give, can be typed
    in with "Enter numbers". Empty boxes keep what was saved before; a provider never wipes a typed value.
- **Analytics tab (per client).** 7, 30 or 90 days: totals with the change against the period before,
  views gained per day, top 5 posts, and every post in the range with its last check and any problem.
- **Best times to post.** From the client's own posts only, in India time, by average views per post.
  It needs at least 6 posts with numbers, and a day or hour slot counts only with 2 or more posts.
  Until then it says how many more posts it needs.
- **Monthly "What worked" summary.** Pick a month and press "Write summary with Claude" (Standard tier,
  on your Claude plan or API key, with the same budget check as scripts). Claude reads that month's
  saved numbers, each post's day and hour and its approved hook and caption, and writes a headline,
  the top 3 posts and why, the weakest posts and what to change, and 5 ideas for next month. It is told
  not to invent numbers or promise results. The summary is saved with the client, and that month's cards
  move from Published to Reported. Prompt: `prompts/monthly-report.md`.
- **Client report PDF.** "Export PDF" saves a read-only A4 report: totals with the change against last
  month, the summary if one was written, and every post's numbers. The page is built with no scripts and
  no outside links, and printed in a hidden window that cannot load anything else.

Database migration `0008_analytics` adds a source to snapshots, last check and problem to posts, and the
`monthly_reports` table. It upgrades a Phase 7 database in place.

## Phase 9: what works (custom animation mode)

- **Where.** On a card's Video tab, "New version" now offers **Custom animation** beside the templates:
  pick 9:16, 1:1 or 4:5, a length (3 to 60 seconds) and optional direction, then "Write with Claude".
  Claude (Strong tier, `claude-opus-5-5`, on your Claude plan or API key, with the usual budget warning
  at 80% and block at 100% with "Run anyway") writes a new Remotion animation in TSX from the approved
  script, the brand colours and the logo. Prompt: `prompts/custom-animation.md`.
- **Words stay editable.** Every word on screen comes from named text slots with a character limit. The
  panel shows each slot as a box; change the words and render again without asking Claude.
- **Checks before anything runs.** The code must pass three checks first:
  1. **Safety rules:** only `react`, `remotion` (drawing and timing only) and the app's `Logo` may be
     imported; only plain HTML and SVG tags; no network, files, timers, `eval`, links, images or
     outside URLs; exactly one default export. Anything else is refused with the line number.
  2. **Type check:** the bundled TypeScript compiler checks the code against the allowed types.
  3. **Lint:** the safety rules double as the lint (banned names, globals, string tricks).
- **Isolated render.** The code never runs in the app window. A separate worker process renders it
  with outside network switched off (only this computer's own loopback is allowed), inside a page with
  a strict content policy (no connections, no frames, no outside scripts) where globals like `fetch`,
  `window` and `Function` are switched off. The output must stay inside the card's render folder, and a
  render that runs past 15 minutes is stopped. Your keys and data are never passed to the worker.
- **Automatic fixes.** If the checks or the render fail, the error goes back to Claude for a fix, at most
  2 times. After that the version shows the error and the code, and you can ask for a change in your own
  words ("Ask Claude") or write it again. Every version of the code is kept.
- **Templates.** A version that rendered and has no error can be saved as a template for that client
  ("Save as template"). New versions from a template reuse the code with new words, with no Claude call
  and no cost, and are never changed automatically.
- **Same approval gate.** Custom animations go through Video review and the approval like every other
  version. Once approved, the code, the words and the video are locked.

Database migration `0009_animations` adds the `animations` table (code is frozen once saved; a change
makes a new row) and lets a video version be a custom animation. It upgrades a Phase 8 database in place.

## Phase 10: what works (installers, updates, crash logs)

### Build the installers

Run each on its own system, after `npm install` and `npm run setup`:

| System | Command | What you get in `dist/` |
| --- | --- | --- |
| Windows | `npm run dist:win` | `yt-automation-Setup-1.0.0.exe` (64-bit) |
| macOS | `npm run dist:mac` | a `.dmg` to install and a `.zip` for updates, for Intel and Apple Silicon |

- **Windows installer:** you pick the folder, it adds Start menu and desktop shortcuts, installs for
  your user only (no admin needed). Uninstalling keeps your data folder, so clients and videos survive
  a reinstall. Without a code-signing certificate, Windows SmartScreen says "Windows protected your PC":
  press **More info**, then **Run anyway**.
- **macOS dmg:** drag the app to Applications. Without an Apple Developer ID the first open is blocked:
  right-click the app, **Open**, then **Open** again (or System Settings > Privacy & Security >
  **Open Anyway**).
- Normal builds never upload anything (`--publish never`).

### App updates

- Settings > **App updates** shows your version and whether a newer one exists. **Check for updates**
  looks right away; with the box ticked, the app also looks 30 seconds after it opens and every 6 hours.
- **It never downloads or installs on its own.** A found update waits for **Download**, and a downloaded
  one waits for **Restart and install**. The sidebar shows "Version X is ready to install" until then.
  Your data folder stays where it is.
- The check reads the newest release from a public, releases-only GitHub repo
  (`pranjal-25-2006/yt-automation-releases`, set in `electron-builder.yml`). The source code stays in the
  private repo. The check sends nothing about you or your clients.
- **To publish an update:** raise `version` in `package.json`, then on each system run
  `GH_TOKEN=<a token with repo access> npm run release:win` (or `release:mac`). That uploads the
  installer and the update files as a GitHub release; installed apps find it on their next check.
- **Before updates work for real:** the releases repo has to exist and hold a release. Until then the
  check says "No app updates have been published yet." On macOS, installing an update needs the app to
  be signed with a Developer ID; unsigned Macs can still download a new dmg by hand. Windows updates
  work unsigned.
- Dev builds and unpacked folders show "updates work in the installed app only".

### Crash logs (local only)

- Crashes and unexpected errors in the app, its window and its helper processes each become one text
  file in the data folder's `logs/crashes/`. Native crashes leave a minidump in `logs/crashes/dumps/`.
- **Nothing is uploaded.** The native crash reporter runs with uploads switched off, and the crash code
  has no network code at all (a test checks this).
- Secrets (API keys, tokens, anything saved in the keychain this session) are removed before a log is
  written, and your home folder shows as `~`. The newest 50 logs are kept.
- A window that crashes reloads by itself. Settings > **Crash logs** shows the count and the newest one,
  with buttons to open the crash and app log folders, so you can send a log to someone yourself if you
  choose to.

## Data folder

| OS | Location |
| --- | --- |
| Windows | `%APPDATA%\yt-automation` |
| macOS | `~/Library/Application Support/yt-automation` |
| Linux | `~/.config/yt-automation` |

Inside: `yt-automation.sqlite`, `media/`, `renders/`, `exports/`, `logs/` (app log, and `crashes/`), `tools/` (render browser and whisper).

## Project layout

```
src/shared/    pipeline statuses, Zod schemas, AI schemas, claims check, IPC types (used by both sides)
src/main/      Electron main process: db, migrations, repos, keychain, logger, crash logs, updater, job queue, Claude service, IPC
src/preload/   the window.api bridge
src/renderer/  React screens: onboarding, pipeline board, clients and client page, calendar, tasks, settings
src/templates/ Remotion video templates and bundled Noto fonts (bundled by scripts/bundle-templates.mjs)
src/animation-runner/ the locked-down page that runs custom animation code (resources/animation-bundle)
prompts/       versioned prompt files
evals/         20 sample briefs, grader and the eval runner
tests/         Vitest unit tests
build/         app icon and macOS entitlements for electron-builder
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
- Phase 6 tests (fake Buffer, Zernio and Meta APIs): IST conversion, the host allowlist, Buffer's
  GraphQL calls, tus upload headers, asset wait, the 100 MB refusal and status/metrics; Zernio's
  idempotency keys, upload address, completion retry, IST offset and delete; Meta's Instagram and Page
  Reel flows with the right tokens and no made-up upload address; manual export files; the database gate
  (no video, another card's video, frozen once scheduled); the schedule gates (approval, confirm, name,
  lead times, renders folder, another client's account, switched-off channel); keys only in the
  keychain; Meta due-time publishing once only and missed posts; interrupted sends; cancel rules; and
  the posting IPC. 150 tests in all.
- Phase 7 tests (fake Claude Code, fake dashboard, no real calls): the Claude Code runner and plan
  limits, runs stopping at review and resuming, style learning, the weekly auto run and slots, batch
  approval and scheduling with one confirm, and the dashboard sync (logins and hashes, drafts and slots,
  decisions through the approval gate, video approvals only recorded, briefs run only on press,
  removed logins, a wrong token). The dashboard has its own tests against a real Postgres. 199 tests
  in the app.
- Phase 7 in the real app (headless Linux, real keyring) against the dashboard running locally on
  Postgres: sync token saved, a client login added, three drafts pushed; on the dashboard the client
  approved a script, asked changes on another, approved the video and sent a brief; after a sync the
  cards moved, the video showed "Client approved" on This week, and the brief waited for "Run with my
  Claude".
- Phase 8 tests (fake providers, fake Claude Code): Meta and Buffer number names mapped to one set,
  Meta's Instagram retry without views and Facebook's Page token and reaction sum, daily snapshots that
  merge and keep typed values, the refresh rules (recent posts skipped, problems recorded, forced
  refresh), totals and change, best-time thresholds, the monthly summary (only that month's posts,
  made-up post ids dropped, cards moved to Reported, no summary without numbers) and the report page's
  escaping. 212 tests pass in the app (1 skipped).
- Phase 8 in the real app (headless Linux) with 14 seeded posts for one client: the Analytics tab at 30
  days, top posts and best times, typed-in numbers clearing a Meta 48 hour message, and the November
  PDF saved and opened. The summary was not written for real (no signed-in Claude on the build machine).
- Phase 9 tests (fake Claude Code, fake render): the safety check on good and bad code (imports,
  tags, globals, string tricks, one export), the real TypeScript check, writing with the Strong model,
  two automatic fixes then the error shown, a passing fix counted, a failed render sent back and the
  version pointed at the fixed code, slot limits, templates (save rules, reuse with no Claude call,
  another client refused), frozen code, the approval gate, every new IPC channel, and the worker's
  network block and folder check. 256 tests pass in the app (1 skipped).
- Phase 9 real renders (headless Linux): the prompt's example animation with a logo, checked, type
  checked and rendered in the worker to a 6 second 1080x1920 H.264 MP4; hand-made code that skipped the
  check could not call `fetch` inside the page. In the real app with a seeded sample (the prompt's
  example, not a live Claude answer): the custom panel, "Show the code", "Render again" through the
  worker, and a new version from a saved template with new words. Claude did not write an animation
  for real here (no signed-in Claude on the build machine).
- Phase 10 tests: crash files (secrets and home folder removed, version and stack kept, the newest 50
  kept, two crashes in one second both saved and in order), the handlers for app errors, promise
  errors, window crashes (reload, but not after a kill) and helper crashes, window error reports
  (checked, flood limited), the updater never downloading or installing until asked, plain-words errors,
  every new IPC channel, and the installer config. 275 tests pass in the app (1 skipped).
- Phase 10 packaged app (headless Linux, unpacked build from the same config): it starts as 1.0.0 from
  the packed archive, a real update check against GitHub says "No app updates have been published yet.",
  and two window errors became two crash logs with the API key shown as [REDACTED]. The Windows and
  macOS installers themselves were not built (each must be built on its own system).
- Not yet run: real Meta, Buffer or Zernio numbers (needs the client's keys; tested with fake APIs).
- Not yet run: a real `claude -p` call on your plan, or a Vercel Blob upload.
- Not yet run: real Buffer, Zernio or Meta posting (needs the client's keys; tested with fake APIs).
- Not yet run: a real Ad Library search (needs your Meta token; tested with a fake API).
- Windows 11 laptop (29 December 2026): all app and dashboard tests, all 5 templates at 3 sizes, the
  installer build, the packaged app starting, the Credential Manager round trip, whisper.cpp captions on
  an English voice clip (`real captions` in `tests/video.test.ts`), and the dashboard live on Vercel with
  Neon: login, approval, brief and a sync from the app. Hindi captions are not tested yet.
- Not yet run: the paid eval against the real API.
- Not yet verified: running the Windows installer, the macOS Keychain and installer, and a
  real update from one version to the next (needs the releases repo and two published versions).

## Coming next

All the build phases in the spec are done. Open items: code-signing certificates for Windows and
macOS, creating the public releases repo and publishing the first release, and testing on your laptop.
A client's own API key for briefs that run without you pressing Run is not built yet.
