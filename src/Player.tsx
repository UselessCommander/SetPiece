import { emit, listen } from '@tauri-apps/api/event'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { api, type Info, type Links, type Placed, type ProtoLink } from './api'
import { ask } from './ask'
import { flows, nameOf } from './links'
import { Screen } from './Screen'

type Shown = { key: number; file: string; /** Sat, når skærmen ligger oven på en anden. */ over?: { plads: string } }
type Way = Pick<ProtoLink, 'overgang' | 'retning' | 'varighed' | 'easing'>
const NONE: Way = { overgang: '', retning: '', varighed: '', easing: '' }
const OPPOSITE: Record<string, string> = { '': 'venstre', hoejre: 'venstre', venstre: 'hoejre', op: 'ned', ned: 'op' }
const FROM: Record<string, [number, number]> = { '': [1, 0], hoejre: [1, 0], venstre: [-1, 0], op: [0, 1], ned: [0, -1] }
const FRAMES = [['', 'Uden ramme'], ['telefon', 'Telefon'], ['computer', 'Computer']] as const
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))

/** Bevæger det nye ind og det gamle ud. */
async function animate(next: HTMLElement | null, old: HTMLElement | null, way: Way) {
  const duration = Math.min(10000, Number(way.varighed) || 300)
  const easing = ['ease-in', 'ease-in-out', 'linear', 'ease'].includes(way.easing) ? way.easing : 'ease-out'
  const [x, y] = FROM[way.retning] ?? FROM['']
  const off = `translate(${x * 100}%, ${y * 100}%)`
  const run = (el: HTMLElement | null, frames: Keyframe[]) => el?.animate(frames, { duration, easing, fill: 'both' })
  const all = way.overgang === 'oploes' ? [run(next, [{ opacity: 0 }, { opacity: 1 }])]
    : way.overgang === 'glid' ? [run(next, [{ transform: off }, { transform: 'none' }])]
    : way.overgang === 'skub' ? [run(next, [{ transform: off }, { transform: 'none' }]), run(old, [{ transform: 'none' }, { transform: `translate(${-x * 100}%, ${-y * 100}%)` }])]
    : []
  // Er vinduet skjult, bliver en bevægelse aldrig færdig af sig selv.
  await Promise.race([Promise.all(all.map((a) => a?.finished)), wait(duration + 300)])
  all.forEach((a) => a?.cancel())
}

export function Player({ project, file, onClose }: { project: Info; file: string | null; onClose?: () => void }) {
  const [info, setInfo] = useState(project)
  const [links, setLinks] = useState<Record<string, Links>>({})
  const [revisions, setRevisions] = useState<Record<string, number>>({})
  const [stopped, setStopped] = useState<ReadonlySet<string>>(new Set())
  const all = useMemo(() => flows(info.screens), [info.screens])
  const [begin, setBegin] = useState(file ?? all[0]?.file ?? '')
  const count = useRef(1)
  /** Nederst er skærmen, og ovenpå ligger overlays. Under en overgang er der to skærme. */
  const [shown, setShown] = useState<Shown[]>(() => (begin ? [{ key: 0, file: begin }] : []))
  const [incoming, setIncoming] = useState<number | null>(null)
  const [frame, setFrame] = useState<string>(() => ((info.screens.find((s) => s.fil === begin)?.bredde ?? 999) <= 500 ? 'telefon' : ''))
  const [areas, setAreas] = useState(false)
  const [full, setFull] = useState(false)
  const [note, setNote] = useState('')
  const [room, setRoom] = useState({ w: 0, h: 0 })
  const past = useRef<{ file: string; top: number }[]>([])
  const [steps, setSteps] = useState(0)
  const stage = useRef<HTMLDivElement>(null)
  const boxes = useRef(new Map<number, HTMLElement>())
  const windows = useRef(new Map<number, Window>())
  const arrived = useRef(new Map<number, () => void>())
  const busy = useRef(false)
  /** En side, der selv kører væk med det samme, må ikke blive hentet igen og igen. */
  const landing = useRef(0)
  const latest = useRef({ info, links, shown, areas, begin })
  latest.current = { info, links, shown, areas, begin }

  useLayoutEffect(() => {
    const look = new ResizeObserver(([e]) => setRoom({ w: e.contentRect.width, h: e.contentRect.height }))
    look.observe(stage.current!)
    return () => look.disconnect()
  }, [])
  useEffect(() => {
    if (!note) return
    const timer = setTimeout(() => setNote(''), 4000)
    return () => clearTimeout(timer)
  }, [note])

  // ---------- Ændringer i projektet, mens der bliver afspillet ----------

  const refresh = useCallback(async (files: string[]) => {
    const [now, next] = await Promise.all([api.playing(), api.prototype()])
    setInfo(now.project)
    setLinks(next)
    if (!files.length) return
    const known = now.project.screens.map((s) => s.fil)
    const shared = files.some((f) => f !== 'projekt.json' && !f.endsWith('.html'))
    setRevisions((old) => ({ ...old, ...Object.fromEntries((shared ? [...new Set([...files, ...known])] : files).map((f) => [f, (old[f] ?? 0) + 1])) }))
  }, [])
  useEffect(() => {
    void refresh([]).catch((e) => setNote(String(e)))
    const stop = [
      listen<string[]>('aendret', ({ payload }) => void refresh(payload).catch(() => {})),
      listen<string>('afspil', ({ payload }) => { setBegin(payload); restart(payload) }),
    ]
    return () => stop.forEach((s) => void s.then((f) => f()))
  }, [refresh])

  /** Fortæller siden, hvor der kan klikkes. */
  const teach = useCallback((s: Shown) => {
    const list = (latest.current.links[s.file]?.links ?? []).map(({ id, udloeser, handling, tast, fra }) => ({ id, udloeser, handling, tast, fra }))
    void ask(windows.current.get(s.key), 'play', { list, show: latest.current.areas }).catch(() => {})
  }, [])
  useEffect(() => { shown.forEach(teach) }, [links, areas, teach])
  useEffect(() => { for (const key of windows.current.keys()) if (!shown.some((s) => s.key === key)) windows.current.delete(key) }, [shown])

  // ---------- Skift skærm ----------

  const restart = useCallback((to = latest.current.begin) => {
    past.current = []
    setSteps(0)
    busy.current = false
    setIncoming(null)
    setShown([{ key: count.current++, file: to }])
  }, [])
  const goTo = useCallback(async (to: string, way: Way, top = 0) => {
    if (busy.current) return
    busy.current = true
    try {
      const old = latest.current.shown.find((s) => !s.over)
      const next: Shown = { key: count.current++, file: to }
      const ready = new Promise<void>((done) => arrived.current.set(next.key, done))
      setIncoming(next.key)
      setShown((all) => [...all.filter((s) => !s.over), next])
      await Promise.race([ready, wait(5000)])
      if (!latest.current.shown.some((s) => s.key === next.key)) return
      if (top) await ask(windows.current.get(next.key), 'scroll', { to: top }).catch(() => {})
      const el = boxes.current.get(next.key) ?? null
      if (el) el.style.visibility = ''
      await animate(el, old ? boxes.current.get(old.key) ?? null : null, way)
      setIncoming(null)
      setShown((all) => (all.some((s) => s.key === next.key) ? all.filter((s) => s.key === next.key || s.over) : all))
      windows.current.get(next.key)?.focus()
    } finally { busy.current = false }
  }, [])
  const back = useCallback((way: Way = NONE) => {
    if (busy.current) return
    if (latest.current.shown.some((s) => s.over)) return void setShown((all) => all.slice(0, -1))
    const last = past.current.pop()
    setSteps(past.current.length)
    if (last) void goTo(last.file, { ...way, retning: OPPOSITE[way.retning] ?? '' }, last.top)
  }, [goTo])
  const follow = useCallback(async (from: Shown, l: Pick<ProtoLink, 'handling' | 'maal' | 'fil' | 'id' | 'plads'> & Way) => {
    if (busy.current) return
    const w = windows.current.get(from.key)
    if (l.handling === 'gaa-til') {
      if (!l.fil) return setNote(l.maal ? `Skærmen ${l.maal} findes ikke.` : 'Forbindelsen mangler et mål.')
      const base = latest.current.shown.find((s) => !s.over)
      if (base) {
        const top = await ask(windows.current.get(base.key), 'scroll', {}, 400).catch(() => 0)
        past.current.push({ file: base.file, top: typeof top === 'number' ? top : 0 })
        setSteps(past.current.length)
      }
      return goTo(l.fil, l)
    }
    if (l.handling === 'tilbage') return back(l)
    if (l.handling === 'aabn-overlay') {
      if (!l.fil) return setNote(`Skærmen ${l.maal} findes ikke.`)
      const next: Shown = { key: count.current++, file: l.fil, over: { plads: l.plads } }
      const ready = new Promise<void>((done) => arrived.current.set(next.key, done))
      setIncoming(next.key)
      setShown((all) => [...all, next])
      await Promise.race([ready, wait(5000)])
      setIncoming(null)
      const el = boxes.current.get(next.key) ?? null
      if (el) el.style.visibility = ''
      await animate(el, null, l)
      return windows.current.get(next.key)?.focus()
    }
    if (l.handling === 'luk-overlay') return setShown((all) => (all.at(-1)?.over ? all.slice(0, -1) : all))
    if (l.handling === 'scroll-til') return void ask(w, 'slide', { to: l.maal }).catch(() => {})
    if (l.handling === 'koer-js') return void ask(w, 'code', { id: l.id, js: l.maal }).then((v) => { const e = (v as { error?: string } | null)?.error; if (e) setNote(`Koden på elementet fejlede: ${String(e).slice(0, 200)}`) }, () => {})
    // En side må kun åbne browseren, når der lige er blevet klikket.
    if (l.handling === 'aabn-link' && navigator.userActivation?.isActive !== false) return void api.openLink(l.maal).catch((e) => setNote(String(e)))
  }, [goTo, back])

  useEffect(() => {
    const told = (e: MessageEvent) => {
      if (e.data?.sp !== 'proto') return
      // Kun den øverste skærm bestemmer, og den kan kun pege på sine egne forbindelser.
      const from = latest.current.shown.at(-1)
      if (!from || busy.current || e.source !== windows.current.get(from.key)) return
      const { id, href, key, left } = e.data
      if (key === 'escape') return escape()
      if (key === 'r') return restart()
      if (typeof href === 'string') {
        // Links, som sidens JS har lavet, står ikke i filen, men skal også kunne bruges.
        const name = decode(href.split(/[?#]/)[0]).replace(/^(\.\/|\.\.\/skaerme\/|skaerme\/)/, '').replace(/\.html?$/i, '')
        // Siden er allerede kørt væk med sin egen JS. Går det ikke videre til en skærm, bliver den hentet igen.
        const stay = () => { if (left && performance.now() - landing.current > 2000) setRevisions((old) => ({ ...old, [from.file]: (old[from.file] ?? 0) + 1 })) }
        const fil = latest.current.info.screens.find((s) => nameOf(s.fil).toLowerCase() === name.toLowerCase())?.fil
        if (fil) return void follow(from, { ...NONE, id: 0, handling: 'gaa-til', maal: name, fil, plads: '' })
        if (/^(https?:|mailto:|tel:)/i.test(href)) return void follow(from, { ...NONE, id: 0, handling: 'aabn-link', maal: href, fil: null, plads: '' })
        stay()
        return setNote(`Linket peger på ${href.slice(0, 80)}, som ikke er en skærm i projektet.`)
      }
      const link = latest.current.links[from.file]?.links.find((l) => l.id === id)
      if (link) void follow(from, link)
    }
    addEventListener('message', told)
    return () => removeEventListener('message', told)
  }, [follow, restart])

  const top = shown.at(-1)
  const [landed, setLanded] = useState(0)
  // Fortæller hovedvinduet, hvilken skærm der ses.
  useEffect(() => { if (landed && incoming === null) void emit('afspiller', top?.file).catch(() => {}) }, [landed, incoming, top?.file])

  // Efter en pause. Uret begynder, når skærmen er fremme.
  useEffect(() => {
    if (!top || incoming !== null || !windows.current.has(top.key)) return
    const timers = (links[top.file]?.links ?? []).filter((l) => l.udloeser === 'pause').map((l) => setTimeout(() => void follow(top, l), Number(l.pause) || 1000))
    return () => timers.forEach(clearTimeout)
  }, [top?.key, incoming, links, landed, follow])

  const fullscreen = (on: boolean) => { setFull(on); void api.playFull(on).catch((e) => setNote(String(e))) }
  const escape = () => {
    if (latest.current.shown.at(-1)?.over) setShown((all) => all.slice(0, -1))
    else setFull((on) => { if (on) void api.playFull(false); return false })
  }
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement).closest?.('select, input') || e.metaKey || e.ctrlKey || e.altKey) return
      const name = e.key === ' ' ? 'mellemrum' : e.key.toLowerCase()
      const from = latest.current.shown.at(-1)
      const link = from && latest.current.links[from.file]?.links.find((l) => l.udloeser === 'tast' && l.tast.toLowerCase() === name)
      if (link) { e.preventDefault(); void follow(from, link) }
      else if (name === 'escape') escape()
      else if (name === 'r') restart()
    }
    addEventListener('keydown', key)
    return () => removeEventListener('keydown', key)
  }, [follow, restart])

  const placed = (file: string): Placed | undefined => info.screens.find((s) => s.fil === file)
  const base = shown.filter((s) => !s.over)
  const now = placed(base.at(-1)?.file ?? '')
  const size = now ?? { bredde: 390, hoejde: 844 }
  const edge = frame === 'telefon' ? { x: 24, y: 24 } : frame === 'computer' ? { x: 28, y: 56 } : { x: 0, y: 0 }
  const scale = Math.max(0.05, Math.min(1, (room.w - (full && !frame ? 0 : 32)) / (size.bredde + edge.x), (room.h - (full && !frame ? 0 : 32)) / (size.hoejde + edge.y)))
  const one = (s: Shown) => {
    const p = placed(s.file)
    if (!p) return <p key={s.key} className="note">Skærmen {nameOf(s.file)} findes ikke længere.</p>
    const [w, h] = s.over ? [Math.min(p.bredde, size.bredde), Math.min(p.hoejde, size.hoejde)] : [p.bredde, p.hoejde]
    return (
      <div key={s.key} className="sheet" data-over={!!s.over} data-plads={s.over?.plads} ref={(el) => { if (el) boxes.current.set(s.key, el); else boxes.current.delete(s.key) }} style={{ width: w, height: h, visibility: s.key === incoming ? 'hidden' : undefined }}>
        <Screen file={s.file} x={0} y={0} width={w} height={h} js={info.trusted && p.js !== false && !stopped.has(s.file)} revision={revisions[s.file] ?? 0}
          onStuck={(f) => { setStopped((old) => new Set([...old, f])); setNote(`${nameOf(f)} svarede ikke, så JS er slået fra på den.`) }}
          onLoaded={(_, w) => { windows.current.set(s.key, w); landing.current = performance.now(); teach(s); arrived.current.get(s.key)?.(); arrived.current.delete(s.key); if (s.key === shown.at(-1)?.key) { w.focus(); setLanded((n) => n + 1) } }} />
      </div>
    )
  }
  const overs = shown.filter((s) => s.over)
  return (
    <div className="player" data-full={full}>
      <header className="top">
        {onClose && <button onClick={onClose}>Luk</button>}
        {all.length > 1 || !all.some((f) => f.file === begin) ? (
          <select aria-label="Forløb" value={begin} onChange={(e) => { setBegin(e.target.value); restart(e.target.value) }}>
            {!all.some((f) => f.file === begin) && <option value={begin}>Fra {nameOf(begin)}</option>}
            {all.map((f) => <option key={f.file} value={f.file}>{f.name}</option>)}
          </select>
        ) : null}
        <button onClick={() => restart()} title="R">Genstart</button>
        <button onClick={() => back()} disabled={!steps && !overs.length}>Tilbage</button>
        <strong>{nameOf((shown.at(-1) ?? { file: '' }).file)}</strong>
        <span className="space" />
        <button aria-pressed={areas} onClick={() => setAreas(!areas)}>Vis klikbare områder</button>
        <select aria-label="Ramme" value={frame} onChange={(e) => setFrame(e.target.value)}>{FRAMES.map(([k, text]) => <option key={k} value={k}>{text}</option>)}</select>
        <button onClick={() => fullscreen(!full)}>{full ? 'Luk fuld skærm (Esc)' : 'Fuld skærm'}</button>
      </header>
      <div className="stage" ref={stage}>
        {room.w > 0 && (
          <div className="room" style={{ width: (size.bredde + edge.x) * scale, height: (size.hoejde + edge.y) * scale }}>
            <div className="device" data-frame={frame} style={{ transform: `scale(${scale})` }}>
              <div className="glass" style={{ width: size.bredde, height: size.hoejde }}>
                {base.map(one)}
                {overs.length > 0 && <div className="dim" onPointerDown={() => { if (!busy.current) setShown((s) => (s.at(-1)?.over ? s.slice(0, -1) : s)) }} />}
                {overs.map(one)}
              </div>
            </div>
          </div>
        )}
        {!info.trusted && <p className="hint">JS er slået fra, fordi projektet kommer udefra.</p>}
        {note && <div className="message" role="status">{note}<button onClick={() => setNote('')}>Luk</button></div>}
      </div>
    </div>
  )
}

const decode = (text: string) => { try { return decodeURIComponent(text) } catch { return text } }

/** Afspilleren i sit eget vindue. */
export function PlayerWindow() {
  const [first, setFirst] = useState<{ project: Info; file: string | null } | null>(null)
  const [wrong, setWrong] = useState('')
  useEffect(() => { api.playing().then(setFirst, (e) => setWrong(String(e))) }, [])
  return first ? <Player project={first.project} file={first.file} /> : <p className="note">{wrong}</p>
}
