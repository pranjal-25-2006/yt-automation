import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { App } from './App'
import './styles.css'

// Errors in the window go to the local crash logs folder. Nothing is sent anywhere else.
const report = (message: string, stack?: string, source?: string) => {
  void window.api?.app.reportError({ message: message.slice(0, 2000), stack: stack?.slice(0, 10_000), source: source?.slice(0, 300) }).catch(() => undefined)
}
window.addEventListener('error', (e) => report(e.message || 'Window error', e.error instanceof Error ? e.error.stack : undefined, e.filename ? `${e.filename}:${e.lineno}` : undefined))
window.addEventListener('unhandledrejection', (e) => {
  const r = e.reason
  report(r instanceof Error ? r.message : String(r), r instanceof Error ? r.stack : undefined, 'unhandled promise')
})

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>
)
