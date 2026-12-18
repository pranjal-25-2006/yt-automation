import { useEffect, useState } from 'react'
import type { Settings } from '@shared/schemas'
import { api, unwrap } from './lib/api'
import { Onboarding } from './routes/onboarding/Onboarding'
import { Calendar } from './routes/Calendar'
import { Costs } from './routes/Costs'
import { ClientPage } from './routes/ClientPage'
import { Clients } from './routes/Clients'
import { Pipeline } from './routes/Pipeline'
import { useUpdateState } from './components/AppUpdates'
import { SettingsPage } from './routes/Settings'
import { Tasks } from './routes/Tasks'

type Route =
  | { page: 'pipeline'; clientId?: string }
  | { page: 'clients' }
  | { page: 'client'; clientId: string }
  | { page: 'calendar' }
  | { page: 'tasks' }
  | { page: 'costs' }
  | { page: 'settings' }

const NAV: { page: Route['page']; label: string }[] = [
  { page: 'pipeline', label: 'Pipeline' },
  { page: 'clients', label: 'Clients' },
  { page: 'calendar', label: 'Calendar' },
  { page: 'tasks', label: 'Tasks' },
  { page: 'costs', label: 'AI costs' },
  { page: 'settings', label: 'Settings' }
]

export function App() {
  const [settings, setSettings] = useState<Settings | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [route, setRoute] = useState<Route>({ page: 'pipeline' })
  const update = useUpdateState()

  useEffect(() => {
    unwrap(api.settings.get()).then(setSettings, (e: Error) => setError(e.message))
  }, [])

  if (error) return <div className="center error-box">Could not start: {error}</div>
  if (!settings) return <div className="center muted">Loading…</div>

  if (!settings.onboardingDone) {
    return <Onboarding settings={settings} onDone={(s) => setSettings(s)} />
  }

  const active = route.page === 'client' ? 'clients' : route.page
  const openClient = (clientId: string) => setRoute({ page: 'client', clientId })
  const openBoard = (clientId?: string) => setRoute({ page: 'pipeline', clientId })

  return (
    <div className="shell">
      <aside className="sidebar">
        <div className="brand">
          <span className="logo">▶</span> yt automation
        </div>
        <nav>
          {NAV.map((n) => (
            <button key={n.page} className={active === n.page ? 'nav active' : 'nav'} onClick={() => setRoute({ page: n.page } as Route)}>
              {n.label}
            </button>
          ))}
        </nav>
        {update?.status === 'ready' && (
          <button className="btn small sidebar-update" onClick={() => setRoute({ page: 'settings' })}>
            Version {update.version} is ready to install
          </button>
        )}
        <div className="sidebar-foot muted">v1.0 · local first</div>
      </aside>
      <main className="content">
        {route.page === 'pipeline' && (
          <Pipeline settings={settings} onSettings={setSettings} clientId={route.clientId} onClientFilter={openBoard} />
        )}
        {route.page === 'clients' && <Clients onOpen={openClient} />}
        {route.page === 'client' && (
          <ClientPage key={route.clientId} clientId={route.clientId} onBack={() => setRoute({ page: 'clients' })} onOpenBoard={openBoard} />
        )}
        {route.page === 'calendar' && <Calendar onOpenClient={openClient} />}
        {route.page === 'tasks' && <Tasks />}
        {route.page === 'costs' && <Costs />}
        {route.page === 'settings' && <SettingsPage settings={settings} onChange={setSettings} />}
      </main>
    </div>
  )
}
