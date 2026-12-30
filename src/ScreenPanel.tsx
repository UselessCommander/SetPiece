import { useEffect, useState } from 'react'
import type { Placed } from './api'
import { shortName } from './Layers'

const SIZES = [['Mobil', 390, 844], ['Tablet', 834, 1194], ['Computer', 1440, 900]] as const

type Props = {
  screen: Placed
  js: boolean
  trusted: boolean
  onChange: (change: Partial<Placed>, label: string) => void
  onRename: (name: string) => void
  onFullHeight: () => void
  onCopy: () => void
  onRemove: () => void
}

export function ScreenPanel({ screen: s, js, trusted, onChange, onRename, onFullHeight, onCopy, onRemove }: Props) {
  const side = (which: 'bredde' | 'hoejde') => (value: string) => {
    const n = Math.round(Number(value.replace('px', '').trim()))
    if (Number.isFinite(n) && n >= 40 && n <= 20000 && n !== s[which]) onChange({ [which]: n }, 'Ny størrelse')
  }
  return (
    <section>
      <h2>Skærm</h2>
      <Line label="Navn" value={shortName(s.fil)} onSave={(v) => { if (v.trim() && v !== shortName(s.fil)) onRename(v) }} />
      <Line label="Lavet af" value={s.kilde ?? ''} placeholder="fx Gemini, ChatGPT eller Claude" onSave={(v) => { if (v.trim() !== (s.kilde ?? '')) onChange({ kilde: v.trim() || undefined }, 'Navn på AI') }} />
      <div className="row">{SIZES.map(([name, bredde, hoejde]) => <button key={name} aria-pressed={s.bredde === bredde && s.hoejde === hoejde} onClick={() => onChange({ bredde, hoejde }, 'Ny størrelse')}>{name}</button>)}</div>
      <div className="pair">
        <Line label="Bredde" value={String(s.bredde)} onSave={side('bredde')} />
        <Line label="Højde" value={String(s.hoejde)} onSave={side('hoejde')} />
      </div>
      <button onClick={onFullHeight}>Vis hele siden<small>gør skærmen så høj som indholdet</small></button>
      <label className="check"><input type="checkbox" checked={js} disabled={!trusted} onChange={() => onChange({ js: js ? false : undefined }, js ? 'Slå JS fra' : 'Slå JS til')} /> Kør skærmens JS</label>
      <div className="row"><button onClick={onCopy}>Duplikér</button><button onClick={onRemove}>Slet</button></div>
    </section>
  )
}

function Line({ label, value: now, placeholder, onSave }: { label: string; value: string; placeholder?: string; onSave: (value: string) => void }) {
  const [value, setValue] = useState(now)
  useEffect(() => setValue(now), [now])
  return (
    <label>{label}
      <input value={value} placeholder={placeholder} onChange={(e) => setValue(e.target.value)} onBlur={() => onSave(value)} onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); if (e.key === 'Escape') setValue(now) }} />
    </label>
  )
}
