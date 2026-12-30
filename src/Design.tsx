import { useEffect, useRef, useState } from 'react'
import { type After, api, type RuleInfo } from './api'
import { ask, checkHome, checkWinner, type Found, type FoundText, type Home, type Winner } from './ask'
import { kind } from './tree'

type Run = (work: Promise<After | null>) => Promise<void>
type Source = { property: string; winner: Winner; info: RuleInfo | null }
type Scope = 'denne' | 'alle'

const PADDING = ['padding-top', 'padding-right', 'padding-bottom', 'padding-left']
const MARGIN = ['margin-top', 'margin-right', 'margin-bottom', 'margin-left']
const SIZE = [['width', 'Bredde'], ['height', 'Højde']] as const
const FONT = [['font-size', 'Størrelse'], ['font-weight', 'Tykkelse'], ['line-height', 'Linjehøjde']] as const
const ALL = ['color', 'background-color', 'width', 'height', ...PADDING, ...MARGIN, 'gap', 'font-size', 'font-weight', 'line-height', 'text-align', 'border-radius']
const SIDES = ['oppe', 'højre', 'nede', 'venstre']

/** Hvor hver værdi er bestemt. Følger var(--x) til det sted, variablen er sat. */
async function findSources(file: string, key: string, target: Window | undefined): Promise<Record<string, Source[]>> {
  const one = async (first: string): Promise<[string, Source[]]> => {
    const list: Source[] = []
    let next: string | undefined = first
    for (let i = 0; i < 4 && next; i++) {
      const property: string = next
      const winner = checkWinner(await ask(target, 'winner', { key, property }))
      const info = winner.from === 'regel' ? await api.ruleInfo(file, winner.mark, property).catch(() => null) : null
      list.push({ property, winner, info })
      next = info?.value?.match(/^var\(\s*(--[\w-]+)/)?.[1]
    }
    return [first, list]
  }
  return Object.fromEntries(await Promise.all(ALL.map(one)))
}

export function Design({ file, found, target, version, run }: { file: string; found: Found; target?: Window; version: number; run: Run }) {
  const [sources, setSources] = useState<Record<string, Source[]>>({})
  const [home, setHome] = useState<Home | null>(null)
  const [scope, setScope] = useState<Scope>('denne')
  const { key, id, styles } = found

  useEffect(() => {
    let gone = false
    setSources({})
    setHome(null)
    if (found.origin !== 'fil') return
    findSources(file, key, target).then((s) => { if (!gone) setSources(s) }, () => {})
    ask(target, 'home', { key }).then((v) => { if (!gone) setHome(checkHome(v)) }, () => {})
    return () => { gone = true }
  }, [file, key, target, version, found.origin])

  if (found.origin !== 'fil' || id === null) {
    return (
      <p className="note">
        {found.origin === 'js' && 'Laves af JS. Elementet findes ikke i HTML-filen og kan ikke rettes her. Se i kode-fanen, hvor scriptet laver det.'}
        {found.origin === 'flere' && 'Den samme kode er på siden flere gange, så det er uklart, hvilken der skal rettes.'}
        {found.origin === 'usynlig' && 'Browseren har selv tilføjet elementet. Det står ikke i filen.'}
      </p>
    )
  }

  /** Reglen, en ny værdi skal skrives i. `null` er elementets egen style. */
  const ruleFor = (property: string): { mark: string; selector: string; count: number } | null => {
    const source = sources[property]?.[0]
    const own = source?.info && !source.winner.inherited ? { mark: source.winner.mark, selector: source.info.selector, count: source.winner.count } : null
    if (scope === 'alle') return own ?? home
    // Rammer reglen kun det ene element, er det pænere at rette dér end at skrive i elementet.
    return own && own.count === 1 && source!.info!.file === file ? own : null
  }
  const save = (property: string, value: string) => {
    const rule = ruleFor(property)
    const winner = sources[property]?.[0]?.winner
    void run(rule ? api.rule(file, rule.mark, property, value) : api.element(file, id, property, value, !!winner?.important && !winner.inherited))
  }
  const saveVariable = (source: Source, value: string) => void run(api.rule(file, source.winner.mark, source.property, value))
  const ready = Object.keys(sources).length > 0
  const field = (property: string, label: string) => (
    <Value key={property} label={label} property={property} shown={styles[property] ?? ''} sources={sources[property] ?? []} ready={ready} onSave={save} onVariable={saveVariable} />
  )
  const shared = home ?? undefined

  return (
    <>
      {found.texts.map((t, i) => t.js
        ? <p key={i} className="note">Teksten “{t.text.trim().slice(0, 60)}” skrives af JS. Ret den i scriptet.</p>
        : <TextField key={`${key}-${i}-${t.text}`} text={t} onSave={(wanted) => run(api.text(file, t.after, t.ordinal, t.text, wanted))} />)}

      <div className="scope" role="radiogroup" aria-label="Hvad skal ændres">
        <button role="radio" aria-checked={scope === 'denne'} onClick={() => setScope('denne')}>Kun denne</button>
        <button role="radio" aria-checked={scope === 'alle'} disabled={!shared} onClick={() => setScope('alle')}>
          {shared ? `Alle med ${shared.selector}` : 'Ingen fælles klasse'}{shared && <small>{shared.count} på skærmen</small>}
        </button>
      </div>

      <fieldset><legend>Farver</legend>{field('color', 'Tekst')}{field('background-color', 'Baggrund')}</fieldset>
      <fieldset className="pair">
        <legend>Størrelse</legend>
        {SIZE.map(([p, label]) => field(p, label))}
        {styles.display === 'inline' && <p className="where">{kind(found.tag)} følger teksten, så bredde og højde har ingen virkning.</p>}
      </fieldset>
      <fieldset className="sides"><legend>Luft indeni</legend>{PADDING.map((p, i) => field(p, SIDES[i]))}</fieldset>
      <fieldset className="sides"><legend>Luft udenom</legend>{MARGIN.map((p, i) => field(p, SIDES[i]))}</fieldset>
      {/flex|grid/.test(styles.display ?? '') && <fieldset><legend>Afstand mellem elementer</legend>{field('gap', 'Afstand')}</fieldset>}
      <fieldset className="pair">
        <legend>Skrift</legend>
        {FONT.map(([p, label]) => field(p, label))}
        <label>Justering
          <select value={{ start: 'left', end: 'right' }[styles['text-align']] ?? styles['text-align']} disabled={!ready} onChange={(e) => save('text-align', e.target.value)}>
            <option value="left">Venstre</option><option value="center">Midt</option><option value="right">Højre</option><option value="justify">Lige kanter</option>
          </select>
        </label>
      </fieldset>
      <fieldset><legend>Hjørner</legend>{field('border-radius', 'Runding')}</fieldset>
    </>
  )
}

function TextField({ text, onSave }: { text: FoundText; onSave: (wanted: string) => void }) {
  const [value, setValue] = useState(text.text)
  const save = () => { if (value !== text.text) onSave(value) }
  return (
    <label>Tekst
      <textarea value={value} rows={Math.min(6, value.split('\n').length + 1)} onChange={(e) => setValue(e.target.value)} onBlur={save} onKeyDown={(e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) e.currentTarget.blur() }} />
    </label>
  )
}

const isColour = (property: string) => property === 'color' || property === 'background-color'
/** `rgb(1, 2, 3)` som `#010203`, når farven ikke er gennemsigtig. */
export function hex(colour: string) {
  const parts = colour.match(/^rgba?\((\d+), (\d+), (\d+)(?:, ([\d.]+))?\)$/)
  if (!parts || (parts[4] !== undefined && parts[4] !== '1')) return null
  return `#${parts.slice(1, 4).map((n) => Number(n).toString(16).padStart(2, '0')).join('')}`
}
/** Et bart tal betyder px, undtagen hvor CSS selv bruger bare tal. */
const withUnit = (property: string, value: string) => (/^-?[\d.]+$/.test(value) && Number(value) !== 0 && !isColour(property) && !['font-weight', 'line-height'].includes(property) ? `${value}px` : value)
const tidy = (property: string, value: string) => (isColour(property) ? hex(value) ?? (value === 'rgba(0, 0, 0, 0)' ? 'ingen' : value) : value.replace(/(\.\d\d)\d+/g, '$1').replace(/^normal$/, 'normal'))

type ValueProps = {
  label: string; property: string; shown: string; /** De markerede har ikke samme værdi. */ mixed?: boolean; sources: Source[]; ready: boolean
  onSave: (property: string, value: string) => void
  onVariable: (source: Source, value: string) => void
}

export function Value({ label, property, shown, mixed, sources, ready, onSave, onVariable }: ValueProps) {
  const now = tidy(property, shown)
  const [value, setValue] = useState(now)
  const [viaVariable, setViaVariable] = useState(false)
  const picker = useRef<HTMLInputElement>(null)
  useEffect(() => setValue(now), [now])

  const variable = sources.slice(1).reverse().find((s) => s.info?.value)
  const save = (wanted: string) => {
    const next = withUnit(property, wanted.trim())
    if (!next || next === now || next === shown) return setValue(now)
    if (viaVariable && variable) onVariable(variable, next)
    else onSave(property, next)
  }
  // Farvevælgeren melder hver bevægelse. Kun den, man lander på, skal gemmes.
  const latest = useRef(save)
  latest.current = save
  useEffect(() => {
    const el = picker.current
    const done = () => latest.current(el!.value)
    el?.addEventListener('change', done)
    return () => el?.removeEventListener('change', done)
  }, [])

  const key = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') return save(value)
    if (e.key === 'Escape') { setValue(now); e.currentTarget.blur(); return }
    const number = value.match(/^(-?[\d.]+)([a-z%]*)$/)
    if ((e.key === 'ArrowUp' || e.key === 'ArrowDown') && number && !isColour(property)) {
      e.preventDefault()
      const step = (property === 'font-weight' ? 100 : property === 'line-height' && !number[2] ? 0.1 : 1) * (e.shiftKey ? 10 : 1)
      setValue(`${Math.round((Number(number[1]) + (e.key === 'ArrowUp' ? step : -step)) * 100) / 100}${number[2]}`)
    }
  }
  const first = sources[0]
  const from = !first ? ''
    : first.info ? `${first.winner.inherited ? 'arvet fra ' : ''}${first.info.selector}, linje ${first.info.line}${first.info.file.endsWith('.css') ? ` i ${first.info.file}` : ''}`
    : first.winner.from === 'element' ? (first.winner.inherited ? 'arvet' : 'sat på elementet')
    : first.winner.from === 'js' || first.winner.from === 'js-css' ? 'sat af et script eller Tailwind'
    : first.winner.from === 'ukendt' ? 'måske sat i CSS fra nettet' : ''
  return (
    <div className="value">
      <label title={from}>{label}
        <span className="row">
          {isColour(property) && <input ref={picker} type="color" aria-label={`Vælg ${label.toLowerCase()}farve`} value={hex(value.startsWith('#') ? shown : shown) ?? '#ffffff'} onChange={() => {}} disabled={!ready} />}
          <input value={value} placeholder={mixed ? 'Blandet' : undefined} disabled={!ready} spellCheck={false} onChange={(e) => setValue(e.target.value)} onKeyDown={key} onBlur={() => save(value)} />
        </span>
      </label>
      {isColour(property) && from && <small className="where">{from}</small>}
      {variable && (
        <label className="check" title={`Ret variablen ${variable.property} for alle, der bruger den`}><input type="checkbox" checked={viaVariable} onChange={(e) => setViaVariable(e.target.checked)} /><span>Ret variablen {variable.property} for alle, der bruger den</span></label>
      )}
    </div>
  )
}
