import { useEffect, useState } from 'react'
import type { Settings } from '@shared/schemas'
import { api, unwrap } from './lib/api'
import { Onboarding } from './routes/onboarding/Onboarding'
import { Clients } from './routes/Clients'
import { SettingsPage } from './routes/Settings'

type Page = 'clients' | 'settings'

export function App() {
  const [settings, setSettings] = useState<Settings | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [page, setPage] = useState<Page>('clients')

  useEffect(() => {
    unwrap(api.settings.get()).then(setSettings, (e: Error) => setError(e.message))
  }, [])

  if (error) return <div className="center error-box">Could not start: {error}</div>
  if (!settings) return <div className="center muted">Loading…</div>

  if (!settings.onboardingDone) {
    return <Onboarding settings={settings} onDone={(s) => setSettings(s)} />
  }

  return (
    <div className="shell">
      <aside className="sidebar">
        <div className="brand">
          <span className="logo">▶</span> yt automation
        </div>
        <nav>
          <button className={page === 'clients' ? 'nav active' : 'nav'} onClick={() => setPage('clients')}>
            Clients
          </button>
          <button className={page === 'settings' ? 'nav active' : 'nav'} onClick={() => setPage('settings')}>
            Settings
          </button>
        </nav>
        <div className="sidebar-foot muted">Phase 1 · local only</div>
      </aside>
      <main className="content">
        {page === 'clients' && <Clients />}
        {page === 'settings' && <SettingsPage settings={settings} onChange={setSettings} />}
      </main>
    </div>
  )
}
