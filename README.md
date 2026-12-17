# yt automation

Local-first desktop app for running a short-form content pipeline for Indian brands:
brief → research → scripts → video → approval → scheduled posting → analytics, tracked in a built-in CRM.

Everything stays on the laptop. No GPU, no cloud server. Each user brings their own Anthropic,
posting-provider and Meta credentials, stored in the OS keychain.

Built in phases. **Phase 1 (this version): foundation.**

## Run it

Needs Node.js 20 or newer (22 LTS recommended) and Git.

```bash
npm install        # also rebuilds native modules (SQLite) for Electron
npm run dev        # opens the app with hot reload
npm test           # unit tests (run inside Electron's Node, same as the app)
npm run typecheck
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

## Data folder

| OS | Location |
| --- | --- |
| Windows | `%APPDATA%\yt-automation` |
| macOS | `~/Library/Application Support/yt-automation` |
| Linux | `~/.config/yt-automation` |

Inside: `yt-automation.sqlite`, `media/`, `renders/`, `exports/`, `logs/`.

## Project layout

```
src/shared/    pipeline statuses, Zod schemas, IPC types (used by both sides)
src/main/      Electron main process: db, migrations, repos, keychain, logger, job queue, IPC
src/preload/   the window.api bridge
src/renderer/  React screens: onboarding, clients, settings
tests/         Vitest unit tests
```

## Tested so far

- 43 unit tests: migrations (fresh, idempotent, rollback, newer-DB refusal), approval-gate triggers,
  clients and settings repos, keychain wrapper, log redaction, key test against mocked Anthropic
  responses, IPC validation, and a check that a saved key never appears in the database files or the log.
- Real app launched on Linux (headless) with a real Secret Service keyring: onboarding, a wrong key
  rejected by Anthropic, first client with Hindi text, clients list and settings all work.
- Not yet verified: Windows Credential Manager, macOS Keychain, and the Windows/macOS installers.

## Coming next

2 CRM screens (kanban, client page, tasks, calendar) · 3 Claude core and scripts · 4 video templates ·
5 research · 6 posting (manual export, Buffer, Zernio, Meta) · 7 analytics and reports ·
8 custom animation mode · 9 installers and auto-update.
