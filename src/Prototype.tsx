import { useEffect, useState } from 'react'
import type { Connection, Links, Placed, ProtoLink } from './api'
import { ACTIONS, complete, EASINGS, EMPTY, MOVES, nameOf, PLACES, type Problem, SIDES, TRIGGERS } from './links'

type Options = readonly (readonly [string, string])[]
const Pick = ({ label, value, options, onPick }: { label: string; value: string; options: Options; onPick: (v: string) => void }) => (
  <label>{label}
    <select value={value} onChange={(e) => onPick(e.target.value)}>
      {!options.some(([k]) => k === value) && <option value={value}>{value || 'Vælg'}</option>}
      {options.map(([k, text]) => <option key={k} value={k}>{text}</option>)}
    </select>
  </label>
)
function Field({ label, value: now, placeholder, long, onSave }: { label: string; value: string; placeholder?: string; long?: boolean; onSave: (v: string) => void }) {
  const [value, setValue] = useState(now)
  useEffect(() => setValue(now), [now])
  const props = { value, placeholder, spellCheck: false, onBlur: () => { if (value.trim() !== now) onSave(value.trim()) } }
  return (
    <label>{label}
      {long ? <textarea rows={4} {...props} onChange={(e) => setValue(e.target.value)} />
        : <input {...props} onChange={(e) => setValue(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur() }} />}
    </label>
  )
}
/** Et felt, hvor den næste tast, der bliver trykket, er svaret. */
const KeyField = ({ value, onKey }: { value: string; onKey: (key: string) => void }) => (
  <label>Tast
    <input value={value === ' ' ? 'Mellemrum' : value} placeholder="Tryk på en tast" readOnly onKeyDown={(e) => { if (['Shift', 'Control', 'Alt', 'Meta', 'Tab'].includes(e.key)) return; e.preventDefault(); onKey(e.key === ' ' ? 'Mellemrum' : e.key) }} />
  </label>
)

type LinkProps = { file: string; link?: ProtoLink; screens: Placed[]; links?: Links; whole: boolean; onSet: (link: Connection | null) => void }

/** Forbindelsen fra ét element eller fra hele skærmen. */
export function LinkEditor({ file, link, screens, links, whole, onSet }: LinkProps) {
  const start = (): Connection => (link ? (Object.fromEntries(Object.keys(EMPTY).map((k) => [k, link[k as keyof Connection]])) as Connection) : EMPTY)
  const [draft, setDraft] = useState<Connection | null>(link ? start : null)
  useEffect(() => setDraft(link ? start() : null), [JSON.stringify(link)])
  if (!draft) {
    return (
      <>
        <p>Træk fra den runde prik på lærredet til en anden skærm, eller vælg her.</p>
        <button onClick={() => setDraft({ ...EMPTY, udloeser: whole ? 'pause' : 'klik' })}>Tilføj forbindelse</button>
      </>
    )
  }
  const set = (change: Partial<Connection>) => {
    const next = { ...draft, ...change }
    setDraft(next)
    if (complete(next)) onSet(next)
  }
  const goes = draft.handling === 'gaa-til' || draft.handling === 'aabn-overlay'
  const others = screens.filter((s) => s.fil !== file).map((s) => [nameOf(s.fil), nameOf(s.fil)] as const)
  const triggers = whole ? TRIGGERS.filter(([k]) => ['klik', 'tast', 'pause'].includes(k)) : TRIGGERS
  return (
    <>
      <div className="pair">
        <Pick label="Udløser" value={draft.udloeser} options={triggers} onPick={(udloeser) => set({ udloeser, tast: '', pause: '' })} />
        {draft.udloeser === 'tast' && <KeyField value={draft.tast} onKey={(tast) => set({ tast })} />}
        {draft.udloeser === 'pause' && <Field label="Millisekunder" value={draft.pause} placeholder="1000" onSave={(v) => set({ pause: v.replace(/\D/g, '') })} />}
      </div>
      <Pick label="Handling" value={draft.handling} options={ACTIONS} onPick={(handling) => set({ handling, maal: goes && (handling === 'gaa-til' || handling === 'aabn-overlay') ? draft.maal : '', plads: '' })} />
      {goes && <Pick label="Skærm" value={draft.maal} options={others} onPick={(maal) => set({ maal })} />}
      {draft.handling === 'scroll-til' && <Pick label="Element med id" value={draft.maal} options={(links?.ankre ?? []).map((a) => [`#${a.navn}`, `#${a.navn}`] as const)} onPick={(maal) => set({ maal })} />}
      {draft.handling === 'aabn-link' && <Field label="Adresse" value={draft.maal} placeholder="https://" onSave={(maal) => set({ maal })} />}
      {draft.handling === 'koer-js' && <Field label="JS. Elementet hedder this" value={draft.maal} long onSave={(maal) => set({ maal })} />}
      {draft.handling === 'aabn-overlay' && <Pick label="Hvor" value={draft.plads} options={PLACES} onPick={(plads) => set({ plads })} />}
      {(goes || draft.handling === 'tilbage') && (
        <fieldset className="pair">
          <legend>Overgang</legend>
          <Pick label="Bevægelse" value={draft.overgang === 'ingen' ? '' : draft.overgang} options={MOVES} onPick={(overgang) => set(overgang ? { overgang } : { overgang, retning: '', varighed: '', easing: '' })} />
          {/glid|skub/.test(draft.overgang) && <Pick label="Retning" value={draft.retning === 'hoejre' ? '' : draft.retning} options={SIDES} onPick={(retning) => set({ retning })} />}
          {draft.overgang && draft.overgang !== 'ingen' && <Field label="Millisekunder" value={draft.varighed} placeholder="300" onSave={(v) => set({ varighed: v.replace(/\D/g, '') })} />}
          {draft.overgang && draft.overgang !== 'ingen' && <Pick label="Tempo" value={draft.easing === 'ease-out' ? '' : draft.easing} options={EASINGS} onPick={(easing) => set({ easing })} />}
        </fieldset>
      )}
      {!complete(draft) && <p className="where">Ikke gemt endnu. {draft.udloeser === 'tast' && !draft.tast ? 'Tryk på en tast i feltet.' : 'Vælg et mål.'}</p>}
      <div className="row"><button onClick={() => { if (link) onSet(null); setDraft(null) }}>Fjern forbindelse</button></div>
    </>
  )
}

export function StartPoint({ screen, count, onChange }: { screen: Placed; count: number; onChange: (start: string | undefined, label: string) => void }) {
  return (
    <>
      <label className="check"><input type="checkbox" checked={!!screen.start} onChange={() => onChange(screen.start ? undefined : `Forløb ${count + 1}`, screen.start ? 'Fjern startpunkt' : 'Startpunkt')} /> Et forløb begynder her</label>
      {screen.start && <Field label="Forløbets navn" value={screen.start} onSave={(v) => { if (v) onChange(v, 'Navn på forløb') }} />}
    </>
  )
}

export function Check({ problems, onRun, onPick }: { problems: Problem[] | null; onRun: () => void; onPick: (p: Problem) => void }) {
  return (
    <section>
      <h2>Tjek prototype</h2>
      <button onClick={onRun}>{problems ? 'Tjek igen' : 'Find det, der mangler'}</button>
      {problems && !problems.length && <p>Alle knapper og links har et mål, og alle skærme har en vej ind og tilbage.</p>}
      {problems?.slice(0, 200).map((p, i) => (
        <button key={i} className="problem" onClick={() => onPick(p)}><span>{p.what} {p.why}</span>{p.id !== null && <small>{nameOf(p.file)}</small>}</button>
      ))}
    </section>
  )
}
