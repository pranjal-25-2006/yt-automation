import { ClientForm } from '../../components/ClientForm'
import { api, unwrap } from '../../lib/api'

export function StepFirstClient({ onBack, onNext }: { onBack: () => void; onNext: () => void }) {
  return (
    <div className="stack">
      <h2>Add your first client</h2>
      <p className="muted">
        The brand profile feeds every script and caption. Only the name is required now, and you can fill the rest later.
      </p>
      <ClientForm
        submitLabel="Save and continue"
        onCancel={onBack}
        cancelLabel="Back"
        onSubmit={async (input) => {
          await unwrap(api.clients.create(input))
          onNext()
        }}
      />
    </div>
  )
}
