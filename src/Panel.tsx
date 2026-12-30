import { useEffect, useState } from 'react'
import type { Selected } from './App'
import { api, type Changed, type Property, type RuleInfo } from './api'
import { ask, checkWinner, type FoundText, type Winner } from './ask'
import type { Frames } from './measure'

type Run = (work: Promise<Changed | null>) => Promise<void>
type Props = {
  selected: Selected | null
  window?: Window
  change: Changed | null
  run: Run
  js: boolean
  onJs: () => void
  zoom: number
  onAll: () => void
  onMeasure: () => void
  frames: Frames | null
  folder: string
}

export function Panel({ selected, window: target, change, run, js, onJs, zoom, onAll, onMeasure, frames, folder }: Props) {
  const [line, setLine] = useState<[number, string] | null>(null)
  const id = selected?.found.id ?? null
  useEffect(() => {
    setLine(null)
    if (selected && id !== null) api.line(selected.file, id).then(setLine, () => {})
  }, [selected, id])

  return (
    <aside className="panel">
      <header>
        <strong>{__NAVN__}</strong>
        <button onClick={onAll} title="Shift+1">{Math.round(zoom * 100)} %</button>
        <button onClick={() => void run(api.step(true))}>Fortryd</button>
        <button onClick={() => void run(api.step(false))}>Gentag</button>
      </header>
      {selected ? (
        <section>
          <h2>&lt;{selected.found.tag}&gt; {selected.found.classes && <small>.{selected.found.classes.trim().split(/\s+/).slice(0, 3).join('.')}</small>}</h2>
          <p className="where">{selected.file}{line && `, linje ${line[0]}`}</p>
          {line && <pre>{line[1].slice(0, 300)}</pre>}
          <label className="check"><input type="checkbox" checked={js} onChange={onJs} /> Kør skærmens JS</label>
          {selected.found.origin === 'fil' ? (
            <>
              {selected.found.texts.map((t, i) => t.js ? <p key={i} className="note">Teksten “{t.text.trim().slice(0, 60)}” skrives af JS. Ret den i scriptet.</p> : <TextField key={`${selected.file}${id}-${i}-${t.text}`} file={selected.file} text={t} run={run} />)}
              <Colour key={`c${selected.file}${id}${selected.found.color}`} label="Tekstfarve" property="color" shown={selected.found.color} selected={selected} target={target} run={run} />
              <Colour key={`b${selected.file}${id}${selected.found.background}`} label="Baggrund" property="background-color" shown={selected.found.background} selected={selected} target={target} run={run} />
            </>
          ) : (
            <p className="note">
              {selected.found.origin === 'js' && 'Laves af JS. Elementet findes ikke i HTML-filen og kan ikke rettes her.'}
              {selected.found.origin === 'flere' && 'Den samme kode er på siden flere gange, så det er uklart, hvilken der skal rettes.'}
              {selected.found.origin === 'usynlig' && 'Browseren har selv tilføjet elementet. Det står ikke i filen.'}
            </p>
          )}
        </section>
      ) : (
        <section>
          <p>Klik på noget på en skærm for at rette det, eller indsæt HTML fra en AI med Cmd/Ctrl+V.</p>
          <p>Zoom med Cmd/Ctrl og rul eller med trackpad. Hold mellemrum nede for at flytte.</p>
        </section>
      )}
      {change && (
        <section>
          <h2>Seneste ændring</h2>
          <p className="where">{change.file}, linje {change.line}</p>
          <pre className="old">{change.before.slice(0, 600)}</pre>
          <pre className="new">{change.after.slice(0, 600)}</pre>
          <p>Skiftet ud: <code>{change.old || 'intet'}</code> til <code>{change.new || 'intet'}</code></p>
        </section>
      )}
      <section>
        <button onClick={onMeasure}>Mål zoom i 6 sekunder</button>
        {frames && <p>{frames.average} billeder i sekundet. Langsomste billede: {frames.slowest} ms. Billeder over 34 ms: {frames.slow} af {frames.frames}.</p>}
        <p className="where">{folder}</p>
      </section>
    </aside>
  )
}

function TextField({ file, text, run }: { file: string; text: FoundText; run: Run }) {
  const [value, setValue] = useState(text.text)
  const save = () => { if (value !== text.text) void run(api.text(file, text.after, text.ordinal, text.text, value)) }
  return (
    <label>Tekst
      <textarea value={value} rows={Math.min(6, value.split('\n').length + 1)} onChange={(e) => setValue(e.target.value)} onBlur={save} />
    </label>
  )
}

type Source = { property: string; winner: Winner; info: RuleInfo | null }

function Colour({ label, property, shown, selected, target, run }: { label: string; property: Property; shown: string; selected: Selected; target?: Window; run: Run }) {
  const [sources, setSources] = useState<Source[]>([])
  const [value, setValue] = useState('')
  const { file, found: { id } } = selected

  useEffect(() => {
    let gone = false
    const find = async () => {
      const list: Source[] = []
      let next: string = property
      // Følger var(--x) til det sted, variablen er sat.
      for (let i = 0; i < 4 && id !== null; i++) {
        const winner = checkWinner(await ask(target, 'winner', { id, property: next }))
        const info = winner.from === 'regel' ? await api.ruleInfo(file, winner.mark, next).catch(() => null) : null
        list.push({ property: next, winner, info })
        const variable: string | undefined = info?.value.match(/^var\(\s*(--[\w-]+)/)?.[1]
        if (!variable) break
        next = variable
      }
      if (!gone) setSources(list)
    }
    find().catch(() => {})
    return () => { gone = true }
  }, [file, id, property, target])

  const ready = value.trim() !== ''
  return (
    <div className="colour">
      <label>{label}
        <span className="row"><i style={{ background: shown }} /><input value={value} placeholder={shown} onChange={(e) => setValue(e.target.value)} /></span>
      </label>
      {sources.map((s) => s.info && (
        <button key={s.property} disabled={!ready} onClick={() => void run(api.rule(file, s.winner.mark, s.property, value))}>
          {s.property.startsWith('--') ? `Variablen ${s.property}` : `Alle med ${s.info.selector}`}
          <small>{s.property.startsWith('--') ? `rammer alt, der bruger den` : `rammer ${s.winner.count}`} · {s.info.file.replace('skaerme/', '')}:{s.info.line} · nu {s.info.value}</small>
        </button>
      ))}
      <button disabled={!ready || id === null} onClick={() => void run(api.element(file, id!, property, value, sources[0]?.winner.important === true && !sources[0].winner.inherited))}>
        Kun denne<small>skrives i elementets style</small>
      </button>
    </div>
  )
}
