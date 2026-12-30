import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { api, type Changed, type Placed } from './api'
import { ask, checkFound, type Found } from './ask'
import { type Frames, measureZoom } from './measure'
import { Panel } from './Panel'
import { Screen } from './Screen'
import { canvas, fit, sharpFactor, type View, zoomAt } from './view'

export type Selected = { file: string; found: Found }

export function App({ first, recovered, folder }: { first: Placed[]; recovered: boolean; folder: string }) {
  const [screens, setScreens] = useState(first)
  /** Skærme, hvor JS er slået fra. Frøs appen sidst, er det dem alle. */
  const [off, setOff] = useState<ReadonlySet<string>>(() => new Set(recovered ? first.map((s) => s.fil) : []))
  const [revisions, setRevisions] = useState<Record<string, number>>({})
  const [selected, setSelected] = useState<Selected | null>(null)
  const [change, setChange] = useState<Changed | null>(null)
  const [message, setMessage] = useState(recovered ? 'En skærm frøs, så appen er åbnet igen med JS slået fra. Alt er gemt.' : '')
  const [zoom, setZoom] = useState(1)
  const [frames, setFrames] = useState<Frames | null>(null)

  const app = useRef<HTMLDivElement>(null)
  const area = useRef<HTMLDivElement>(null)
  const world = useRef<HTMLDivElement>(null)
  const names = useRef<HTMLDivElement>(null)
  const mark = useRef<HTMLDivElement>(null)
  const view = useRef<View>({ x: 0, y: 0, z: 1 })
  const windows = useRef(new Map<string, Window>())
  const replacing = useRef(false)
  const latest = useRef({ screens, selected })
  latest.current = { screens, selected }

  // ---------- Lærredet flyttes uden om React, så det kan følge med musen ----------

  const drawMark = useCallback(() => {
    const el = mark.current
    const { selected, screens } = latest.current
    const screen = screens.find((s) => s.fil === selected?.file)
    if (!el) return
    el.hidden = !selected || !screen
    if (!selected || !screen) return
    const { x, y, z } = view.current
    const r = selected.found.rect
    Object.assign(el.style, { left: `${x + (screen.x + r.x) * z}px`, top: `${y + (screen.y + r.y) * z}px`, width: `${r.w * z}px`, height: `${r.h * z}px` })
  }, [])
  const settled = useRef(0)
  const move = useCallback((next: View) => {
    view.current = next
    if (world.current) world.current.style.transform = `translate(${next.x}px, ${next.y}px) scale(${next.z})`
    // Navnene har fast størrelse og flyttes hver for sig. Så skal de ikke tegnes om.
    latest.current.screens.forEach((s, i) => {
      const el = names.current?.children[i] as HTMLElement | undefined
      if (el) el.style.transform = `translate(${next.x + s.x * next.z}px, ${next.y + s.y * next.z}px)`
    })
    if (canvas.cull && world.current) {
      const r = area.current!
      const shown = world.current.querySelectorAll<HTMLElement>('.screen')
      latest.current.screens.forEach((s, i) => {
        const [left, top] = [next.x + s.x * next.z, next.y + s.y * next.z]
        const inside = left < r.clientWidth && top < r.clientHeight && left + s.bredde * next.z > 0 && top + s.hoejde * next.z > 0
        const visibility = inside ? '' : 'hidden'
        if (shown[i] && shown[i].style.visibility !== visibility) shown[i].style.visibility = visibility
      })
    }
    drawMark()
    clearTimeout(settled.current)
    settled.current = window.setTimeout(() => {
      if (sharpFactor(next.z) !== (visualViewport?.scale ?? 1)) void api.sharpen(sharpFactor(next.z))
      setZoom(next.z)
    }, 120)
  }, [drawMark])
  canvas.move = move
  const size = () => ({ width: area.current!.clientWidth, height: area.current!.clientHeight })
  /** Musens sted på lærredet. Er siden forstørret for skarphedens skyld, regnes det med. */
  const point = (e: { clientX: number; clientY: number }) => {
    const r = area.current!.getBoundingClientRect()
    const k = area.current!.clientWidth / r.width
    return { x: (e.clientX - r.left) * k, y: (e.clientY - r.top) * k }
  }
  useEffect(() => {
    const seen = window.visualViewport
    const undo = () => { if (app.current) app.current.style.transform = seen && seen.scale > 1 ? `scale(${1 / seen.scale})` : '' }
    seen?.addEventListener('resize', undo)
    return () => seen?.removeEventListener('resize', undo)
  }, [])
  const showAll = useCallback(() => move(fit(latest.current.screens, size().width, size().height)), [move])
  useEffect(showAll, [showAll])
  useEffect(drawMark, [selected, screens, drawMark])
  // Elementet kan flytte sig, efter at det er målt, fx når siden glider ind. Kun rammen følger med, så felter ikke nulstilles.
  const [heldFile, heldId] = [selected?.file, selected?.found.id]
  useEffect(() => {
    if (!heldFile || heldId === null || heldId === undefined) return
    let asking = false
    const timer = setInterval(() => {
      if (asking) return
      asking = true
      ask(windows.current.get(heldFile), 'describe', { id: heldId }).then((v) => {
        const found = checkFound(v)
        const now = latest.current.selected
        if (!found || now?.file !== heldFile || now.found.id !== heldId) return
        const [a, b] = [now.found.rect, found.rect]
        if (a.x === b.x && a.y === b.y && a.w === b.w && a.h === b.h) return
        setSelected((s) => (s?.file === heldFile && s.found.id === heldId ? { file: s.file, found: { ...s.found, rect: b } } : s))
      }, () => {}).finally(() => { asking = false })
    }, 150)
    return () => clearInterval(timer)
  }, [heldFile, heldId])
  useEffect(() => move(view.current), [screens, move])

  useEffect(() => {
    const el = area.current!
    const wheel = (e: WheelEvent) => {
      e.preventDefault()
      const at = point(e)
      const unit = e.deltaMode === 1 ? 16 : 1
      if (e.ctrlKey || e.metaKey) move(zoomAt(view.current, at.x, at.y, Math.exp(-Math.max(-24, Math.min(24, e.deltaY * unit)) * 0.01)))
      else move({ ...view.current, x: view.current.x - (e.shiftKey && !e.deltaX ? e.deltaY : e.deltaX) * unit, y: view.current.y - (e.shiftKey && !e.deltaX ? 0 : e.deltaY) * unit })
    }
    // Safaris motor sender knib på trackpad som egne hændelser.
    let begun = 1
    const gesture = (event: Event) => {
      const e = event as Event & { scale: number; clientX: number; clientY: number }
      e.preventDefault()
      if (e.type === 'gesturestart') begun = view.current.z
      else {
        const at = point(e)
        move(zoomAt(view.current, at.x, at.y, (begun * e.scale) / view.current.z))
      }
    }
    el.addEventListener('wheel', wheel, { passive: false })
    for (const name of ['gesturestart', 'gesturechange', 'gestureend']) el.addEventListener(name, gesture, { passive: false })
    return () => {
      el.removeEventListener('wheel', wheel)
      for (const name of ['gesturestart', 'gesturechange', 'gestureend']) el.removeEventListener(name, gesture)
    }
  }, [move])

  // ---------- Markering ----------

  const pick = useCallback(async (at: { x: number; y: number }) => {
    const [px, py] = [(at.x - view.current.x) / view.current.z, (at.y - view.current.y) / view.current.z]
    const screen = [...latest.current.screens].reverse().find((s) => px >= s.x && py >= s.y && px < s.x + s.bredde && py < s.y + s.hoejde)
    if (!screen) return setSelected(null)
    try {
      const found = checkFound(await ask(windows.current.get(screen.fil), 'hit', { x: px - screen.x, y: py - screen.y }))
      setSelected(found && { file: screen.fil, found })
    } catch (e) { setMessage(String(e)) }
  }, [])

  const space = useRef(false)
  const down = (e: React.PointerEvent) => {
    if (e.button !== 0 && e.button !== 1) return
    e.preventDefault()
    ;(document.activeElement as HTMLElement | null)?.blur?.()
    if (e.button === 0 && !space.current) return void pick(point(e))
    const [from, begun] = [view.current, point(e)]
    const drag = (m: PointerEvent) => move({ ...from, x: from.x + point(m).x - begun.x, y: from.y + point(m).y - begun.y })
    const up = () => { removeEventListener('pointermove', drag); removeEventListener('pointerup', up) }
    addEventListener('pointermove', drag)
    addEventListener('pointerup', up)
  }

  // ---------- Rettelser ----------

  const applied = useCallback((done: Changed | null) => {
    if (!done) return
    setChange(done)
    setMessage('')
    // En fælles CSS-fil kan bruges af alle skærme.
    const files = done.file.endsWith('.css') ? latest.current.screens.map((s) => s.fil) : [done.file]
    setRevisions((old) => ({ ...old, ...Object.fromEntries(files.map((f) => [f, (old[f] ?? 0) + 1])) }))
  }, [])
  const run = useCallback(async (work: Promise<Changed | null>) => {
    try { applied(await work) } catch (e) { setMessage(String(e)) }
  }, [applied])

  const onWindow = useCallback((file: string, w: Window | null) => { if (w) windows.current.set(file, w) }, [])
  const onLoaded = useCallback((file: string) => {
    const now = latest.current.selected
    if (now?.file !== file || now.found.id === null) return
    ask(windows.current.get(file), 'describe', { id: now.found.id }).then((v) => {
      const found = checkFound(v)
      setSelected((s) => (s?.file === file && s.found.id === now.found.id ? found && { file, found } : s))
    }, () => {})
  }, [])
  const onStuck = useCallback((file: string) => {
    setOff((old) => new Set([...old, file]))
    setMessage(`${file} svarede ikke, så JS er slået fra på den.`)
    // Deler skærmen proces med en løkke, kommer den ikke igen af sig selv. Så skal vinduet skiftes ud.
    setTimeout(() => {
      const frame = [...document.querySelectorAll<HTMLElement>('.screen')].find((el) => el.dataset.file === file)?.querySelector<HTMLIFrameElement>('iframe:last-of-type')
      ask(frame?.contentWindow, 'ping', {}, 4000).catch(() => { if (!replacing.current) { replacing.current = true; void api.replaceWindow() } })
    }, 4000)
  }, [])

  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      const typing = (e.target as HTMLElement).closest?.('input, textarea')
      if (e.key === ' ' && !typing) { space.current = e.type === 'keydown'; e.preventDefault() }
      if (e.type !== 'keydown') return
      const command = e.metaKey || e.ctrlKey
      if (command && e.key.toLowerCase() === 'z' && !typing) { e.preventDefault(); void run(api.step(!e.shiftKey)) }
      if (typing) return
      if (e.shiftKey && e.code === 'Digit1') showAll()
      if (e.key === 'Escape') setSelected(null)
    }
    const paste = async (e: ClipboardEvent) => {
      if ((e.target as HTMLElement).closest?.('input, textarea')) return
      const text = e.clipboardData?.getData('text/plain')
      if (!text) return
      e.preventDefault()
      try {
        const fil = await api.paste(text)
        const old = latest.current.screens
        const placed = { fil, x: Math.max(0, ...old.map((s) => s.x + s.bredde)) + 120, y: 0, bredde: 1440, hoejde: 900 }
        const next = [...old, placed]
        setScreens(next)
        void api.save(next)
        move(fit([placed], size().width, size().height))
        setMessage(`Indsat som ${fil}.`)
      } catch (error) { setMessage(String(error)) }
    }
    addEventListener('keydown', key)
    addEventListener('keyup', key)
    document.addEventListener('paste', paste)
    return () => {
      removeEventListener('keydown', key)
      removeEventListener('keyup', key)
      document.removeEventListener('paste', paste)
    }
  }, [run, showAll, move])

  const measure = async () => {
    setMessage('Måler. Rør ikke musen.')
    const r = size()
    setFrames(await measureZoom(move, fit(screens, r.width, r.height), r.width, r.height))
    setMessage('')
  }

  const list = useMemo(() => screens.map((s) => (
    <Screen key={s.fil} placed={s} js={!off.has(s.fil)} revision={revisions[s.fil] ?? 0} onWindow={onWindow} onLoaded={onLoaded} onStuck={onStuck} />
  )), [screens, off, revisions, onWindow, onLoaded, onStuck])
  const toggle = (file: string) => setOff((old) => { const next = new Set(old); if (!next.delete(file)) next.add(file); return next })

  return (
    <div className="app" ref={app}>
      <div className="area" ref={area} onPointerDown={down}>
        <div className="world" ref={world}>
          {list}
        </div>
        <div className="names" ref={names}>
          {screens.map((s) => <div key={s.fil} className="name"><span>{s.fil.replace('skaerme/', '')} · {s.bredde} × {s.hoejde}{off.has(s.fil) && ' · JS fra'}</span></div>)}
        </div>
        <div className="mark" ref={mark} hidden data-js={selected?.found.origin !== 'fil'}>{selected && <b>{selected.found.origin === 'js' ? 'Laves af JS' : selected.found.tag}</b>}</div>
        {message && <div className="message" role="status">{message}<button onClick={() => setMessage('')}>Luk</button></div>}
      </div>
      <Panel
        selected={selected} window={selected ? windows.current.get(selected.file) : undefined} change={change} run={run}
        js={selected ? !off.has(selected.file) : true} onJs={() => selected && toggle(selected.file)}
        zoom={zoom} onAll={showAll} onMeasure={() => void measure()} frames={frames} folder={folder}
      />
    </div>
  )
}
