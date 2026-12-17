# yt automation: client dashboard

A small website where your clients log in, approve or ask changes on scripts and videos, and send
briefs. The desktop app is the source of truth: it pushes drafts and logins here and pulls decisions
and briefs back every 2 minutes while it is open. Nothing here can schedule or post a video, and a
brief only runs when you press "Run with my Claude" in the app.

Plain HTML/JS pages in `public/`, one Vercel Function in `api/index.ts`, Postgres for storage.
Tables are created on the first request.

## Deploy on Vercel (once, about 10 minutes)

1. In Vercel, **Add New → Project** and import this repository.
2. Set **Root Directory** to `dashboard`. Framework preset: **Other**. Leave the build command empty.
3. Open the project's **Storage** tab and add a **Neon Postgres** database. Vercel adds `DATABASE_URL`
   (or `POSTGRES_URL`) to the project for you.
4. In **Settings → Environment Variables** add `SYNC_TOKEN`: a random string of 32 characters or more.
   Make one with `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`.
5. Deploy. Open `https://<your-project>.vercel.app/api/health`; it should say `"ok":true` and
   `"syncConfigured":true`.
6. In the desktop app: **Settings → Client dashboard**, paste the address (`https://<your-project>.vercel.app`)
   and the same `SYNC_TOKEN`, then **Save and sync**.
7. Optional, so clients can watch videos: in Vercel **Storage**, add a **Blob** store, copy its
   read-write token (`BLOB_READ_WRITE_TOKEN`) and paste it in the same Settings card. The app uploads
   one preview per video in review. Preview links are public but unguessable.
8. Add logins: open a client in the app, **Run** tab, **Client logins → Add login**. Send the client the
   address, their email and the temporary password shown once. They change it under **Account**.

Use a custom domain in Vercel if you want the dashboard on your agency's name.

## Security

- Passwords are scrypt hashes. Sessions are HttpOnly, SameSite=Lax, Secure cookies.
- 8 failed logins in 15 minutes locks that email for a while.
- A client only sees its own drafts and briefs.
- The sync API needs `Authorization: Bearer <SYNC_TOKEN>`. Keep the token secret; the app stores it in
  the OS keychain.
- Strict Content Security Policy: no inline scripts, no third-party scripts.

## Run it locally

Needs Node 20+ and a Postgres database.

```
cd dashboard
npm install
DATABASE_URL=postgres://user:pass@localhost/dash SYNC_TOKEN=<32+ chars> npm run dev
```

Open http://localhost:3300. To fill it with a demo client (login `demo@example.com` /
`demo-password-1`):

```
SYNC_TOKEN=<same token> npx vite-node scripts/seed-demo.ts
```

To point the desktop app at it, use `http://localhost:3300` as the address in Settings.

## Tests

```
npm run typecheck
TEST_DATABASE_URL=postgres://user:pass@localhost/dashtest npm test
```

The tests run against a real Postgres database and wipe its tables, so use a throwaway one.
