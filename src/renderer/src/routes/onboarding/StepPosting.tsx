import { useEffect, useState } from 'react'
import type { Client } from '@shared/schemas'
import { PostingConnections } from '../../components/PostingConnections'
import { api, unwrap } from '../../lib/api'

/** Onboarding step 3: connect the first client's posting provider, or post by hand from export folders. */
export function StepPosting({ onBack, onNext }: { onBack: () => void; onNext: () => void }) {
  const [client, setClient] = useState<Client | null | undefined>(undefined)

  useEffect(() => {
    unwrap(api.clients.list())
      .then((list) => setClient(list.find((c) => !c.archivedAt) ?? null))
      .catch(() => setClient(null))
  }, [])

  return (
    <div className="stack">
      <h2>How should posts go out?</h2>
      <p className="muted">
        Connect the client's Buffer, Zernio or their own Meta app, or skip this and use manual export: each scheduled post becomes a
        folder with the MP4, the caption and the time, for you to post by hand. Only approved content can ever be scheduled.
      </p>
      {client === undefined ? null : client ? (
        <>
          <p className="tiny">
            For <b>{client.name}</b>. Other clients are set up on their Posting tab.
          </p>
          <PostingConnections clientId={client.id} compact />
        </>
      ) : (
        <p className="muted">Add a client first to connect a provider. You can do it later on the client's Posting tab.</p>
      )}
      <div className="row">
        <button className="btn ghost" onClick={onBack}>
          Back
        </button>
        <span className="grow" />
        <button className="btn" onClick={onNext}>
          Continue
        </button>
      </div>
    </div>
  )
}
