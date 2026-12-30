import { useState } from 'react'
import { api, type Info, type Recent } from './api'

export function Welcome({ recent, onOpen }: { recent: Recent[]; onOpen: (info: Info) => void }) {
  const [name, setName] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const run = async (work: Promise<Info | null>) => {
    setBusy(true)
    setError('')
    try { const info = await work; if (info) return onOpen(info) } catch (e) { setError(String(e)) }
    setBusy(false)
  }
  return (
    <main className="welcome">
      <h1>{__NAVN__}</h1>
      <form onSubmit={(e) => { e.preventDefault(); if (name.trim()) void run(api.create(name)) }}>
        <label>Nyt projekt
          <span className="row"><input autoFocus value={name} placeholder="Navn" onChange={(e) => setName(e.target.value)} /><button disabled={busy || !name.trim()}>Vælg placering</button></span>
        </label>
      </form>
      <div className="row">
        <button disabled={busy} onClick={() => void run(api.open(null))}>Åbn en projektmappe</button>
        <button disabled={busy} onClick={() => void run(api.example())}>Åbn eksemplet</button>
      </div>
      {error && <p role="alert" className="note">{error}</p>}
      {recent.length > 0 && (
        <section>
          <h2>Seneste</h2>
          {recent.map((r) => <button key={r.path} disabled={busy} onClick={() => void run(api.open(r.path))}>{r.name}<small>{r.path}</small></button>)}
        </section>
      )}
    </main>
  )
}
