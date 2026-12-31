import { emit, listen } from '@tauri-apps/api/event'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { type After, api, type Changed, type Connection, type Info, type Links, type Pick, type Placed, type Put } from './api'
import { ask, checkChain, checkFound, checkKeys, checkNudges, checkRects, checkSpot, checkTree, checkWrite, checkWritten, type Box, type Found, type Layer, type Target } from './ask'
import { Code } from './Code'
import { Compare } from './Compare'
import { Design } from './Design'
import { Layers, shortName } from './Layers'
import { choose, kind, pathTo } from './tree'
import { type Frames, measureZoom } from './measure'
import { convertPrompt, mockupPrompt } from './prompts'
import { Arrows, type ArrowsHandle, curve } from './Arrows'
import { Check, LinkEditor, StartPoint } from './Prototype'
import { check, EMPTY, flows, nameOf, type Problem } from './links'
import { Screen } from './Screen'
import { ScreenPanel } from './ScreenPanel'
import { inOrder, pickOf, type Sel, whyNot, wishes } from './selection'
import { Several } from './Several'
import { canvas, fit, sharpFactor, type View, zoomAt } from './view'

type Tool = 'markér' | 'skærm' | 'hånd'
type Note = { text: string; action?: { label: string; run: () => void } }
type At = { x: number; y: number }
const PHONE = { bredde: 390, hoejde: 844 }
const COMPUTER = { bredde: 1440, hoejde: 900 }

export function Workspace({ first, recovered, onClose }: { first: Info; recovered: boolean; onClose: () => void }) {
  const [info, setInfo] = useState(first)
  /** Placeringer, mens der trækkes. Gemmes først, når man slipper. */
  const [moving, setMoving] = useState<Placed[] | null>(null)
  /** Hvor høje siderne er. Det måles, mens de vises, og bliver ikke gemt. */
  const [heights, setHeights] = useState<Record<string, number>>({})
  const placed = moving ?? info.screens
  /** Skærmene, som de ses: så høje som hele siden. */
  const screens = useMemo(() => placed.map((s) => (s.fuld === false ? s : { ...s, hoejde: Math.max(s.hoejde, heights[s.fil] ?? 0) })), [placed, heights])
  /** Skærme, hvor JS er slået fra lige nu, fordi de frøs. Frøs hele appen, er det dem alle. */
  const [stopped, setStopped] = useState<ReadonlySet<string>>(() => new Set(recovered ? first.screens.map((s) => s.fil) : []))
  const [revisions, setRevisions] = useState<Record<string, number>>({})
  const [loads, setLoads] = useState<Record<string, number>>({})
  const [trees, setTrees] = useState<Record<string, Layer[]>>({})
  /** Det første er det, der sidst blev klikket på. Alle er på samme skærm. */
  const [selection, setSelection] = useState<Sel[]>([])
  const [chosen, setChosen] = useState<string[]>([])
  const [change, setChange] = useState<Changed | null>(null)
  const [note, setNote] = useState<Note | null>(recovered ? { text: 'En skærm frøs, så appen er åbnet igen med JS slået fra. Alt er gemt.' } : first.problem ? { text: first.problem } : null)
  const [zoom, setZoom] = useState(1)
  const [frames, setFrames] = useState<Frames | null>(null)
  const [tool, setTool] = useState<Tool>('markér')
  const [tab, setTab] = useState<'design' | 'prototype' | 'kode'>('design')
  const [links, setLinks] = useState<Record<string, Links>>({})
  /** Hvor de elementer, der har en pil, er på deres skærm. */
  const [spots, setSpots] = useState<Record<string, Map<string, Box>>>({})
  /** Elementer, som sidens egen JS lytter på. Sat, når prototypen er tjekket. */
  const [busy, setBusy] = useState<ReadonlySet<string> | null>(null)
  const [big, setBig] = useState(false)
  const [codeFile, setCodeFile] = useState('')
  /** Tekst, der skal findes i koden. */
  const [search, setSearch] = useState<{ file: string; text: string } | null>(null)
  const [comparing, setComparing] = useState(false)
  const [writing, setWriting] = useState<{ file: string; key: string } | null>(null)

  const app = useRef<HTMLDivElement>(null)
  const area = useRef<HTMLDivElement>(null)
  const world = useRef<HTMLDivElement>(null)
  const names = useRef<HTMLDivElement>(null)
  const outlines = useRef<HTMLDivElement>(null)
  const mark = useRef<HTMLDivElement>(null)
  const others = useRef<HTMLDivElement>(null)
  /** Stregen, der viser, hvor det trukne ender, og kassen det ender i. */
  const line = useRef<HTMLDivElement>(null)
  const into = useRef<HTMLDivElement>(null)
  const over = useRef<HTMLDivElement>(null)
  const drawn = useRef<HTMLDivElement>(null)
  const arrows = useRef<ArrowsHandle>(null)
  const knob = useRef<HTMLButtonElement>(null)
  const pulling = useRef<SVGPathElement>(null)
  /** Vis det hele, efterhånden som siderne får deres højde. Kun til brugeren selv flytter lærredet. */
  const follow = useRef<string | null>('alle')
  /** Så langt er de markerede trukket lige nu. */
  const pulled = useRef<{ dx: number; dy: number } | null>(null)
  const hovered = useRef<{ file: string; rect: Found['rect'] } | null>(null)
  const view = useRef<View>({ x: 0, y: 0, z: 1 })
  const windows = useRef(new Map<string, Window>())
  const replacing = useRef(false)
  const latest = useRef({ info, screens, selection, chosen, trees, writing, tool, comparing })
  latest.current = { info, screens, selection, chosen, trees, writing, tool, comparing }
  /** Skifter markeringen, også for det, der spørger, før React har tegnet igen. */
  const hold = useCallback((list: Sel[]) => {
    latest.current = { ...latest.current, selection: list }
    setSelection(list)
  }, [])
  /** Skærme, der er ændret og ikke er hentet igen endnu. Imens passer elementernes numre ikke. */
  const loading = useRef(new Set<string>())
  /** Det, der skal markeres, når skærmen er hentet igen. */
  const wanted = useRef<{ file: string; ids: number[] } | null>(null)
  const reloaded = useCallback(async (file: string) => {
    for (let i = 0; i < 100 && loading.current.has(file); i++) await new Promise((r) => setTimeout(r, 40))
  }, [])
  const say = useCallback((text: unknown) => setNote({ text: String(text) }), [])
  const selected = selection[0] ?? null
  const runsJs = useCallback((s: Placed) => info.trusted && s.js !== false && !stopped.has(s.fil), [info.trusted, stopped])

  // En besked, der ikke skal svares på, går væk af sig selv.
  useEffect(() => {
    if (!note || note.action) return
    const timer = setTimeout(() => setNote(null), 4000 + note.text.length * 60)
    return () => clearTimeout(timer)
  }, [note])

  // ---------- Lærredet flyttes uden om React, så det kan følge med musen ----------

  const drawMark = useCallback(() => {
    const { selection, screens, chosen } = latest.current
    const { x, y, z } = view.current
    const put = (el: HTMLElement | null, file: string | undefined, r: Found['rect'] | undefined) => {
      const screen = screens.find((s) => s.fil === file)
      if (!el) return
      el.hidden = !screen || !r
      if (screen && r) Object.assign(el.style, { left: `${x + (screen.x + r.x) * z}px`, top: `${y + (screen.y + r.y) * z}px`, width: `${r.w * z}px`, height: `${r.h * z}px` })
    }
    const { dx, dy } = pulled.current ?? { dx: 0, dy: 0 }
    const moved = (s?: Sel) => s && { ...s.found.rect, x: s.found.rect.x + dx, y: s.found.rect.y + dy }
    put(mark.current, selection[0]?.file, moved(selection[0]))
    selection.slice(1).forEach((s, i) => put((others.current?.children[i] as HTMLElement) ?? null, s.file, moved(s)))
    put(over.current, hovered.current?.file, hovered.current?.rect)
    arrows.current?.draw(view.current, screens)
    if (knob.current) {
      // Prikken, som en ny pil trækkes fra, sidder på elementets højre kant eller på skærmens.
      const whole = screens.find((s) => s.fil === chosen[0])
      const s = selection[0] ? screens.find((s) => s.fil === selection[0].file) : whole
      const r = selection[0]?.found.rect ?? (whole && { x: 0, y: 0, w: whole.bredde, h: Math.min(whole.hoejde, 800) })
      if (s && r) Object.assign(knob.current.style, { left: `${x + (s.x + r.x + r.w) * z}px`, top: `${y + (s.y + r.y + r.h / 2) * z}px` })
    }
    chosen.forEach((file, i) => {
      const s = screens.find((s) => s.fil === file)
      put((outlines.current?.children[i] as HTMLElement) ?? null, file, s && { x: 0, y: 0, w: s.bredde, h: s.hoejde })
    })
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
  const point = useCallback((e: { clientX: number; clientY: number }): At => {
    const r = area.current!.getBoundingClientRect()
    const k = area.current!.clientWidth / r.width
    return { x: (e.clientX - r.left) * k, y: (e.clientY - r.top) * k }
  }, [])
  const toWorld = (at: At): At => ({ x: (at.x - view.current.x) / view.current.z, y: (at.y - view.current.y) / view.current.z })
  const screenAt = (at: At) => {
    const p = toWorld(at)
    return [...latest.current.screens].reverse().find((s) => p.x >= s.x && p.y >= s.y && p.x < s.x + s.bredde && p.y < s.y + s.hoejde)
  }
  useEffect(() => {
    const seen = window.visualViewport
    const undo = () => { if (app.current) app.current.style.transform = seen && seen.scale > 1 ? `scale(${1 / seen.scale})` : '' }
    undo()
    seen?.addEventListener('resize', undo)
    return () => seen?.removeEventListener('resize', undo)
  }, [])

  const showAll = useCallback(() => move(fit(latest.current.screens, size().width, size().height)), [move])
  const showChosen = useCallback(() => {
    const { selection, chosen, screens } = latest.current
    const s = screens.find((s) => s.fil === selection[0]?.file)
    const boxes = s ? selection.map(({ found: { rect: r } }) => ({ ...s, x: s.x + r.x, y: s.y + r.y, bredde: Math.max(r.w, 1), hoejde: Math.max(r.h, 1) })) : screens.filter((s) => chosen.includes(s.fil))
    if (!boxes.length) return showAll()
    const next = fit(boxes, size().width, size().height)
    move(next.z > 4 ? zoomAt(next, size().width / 2, size().height / 2, 4 / next.z) : next)
  }, [move, showAll])
  useEffect(() => {
    if (follow.current === 'alle') return showAll()
    const one = screens.find((s) => s.fil === follow.current)
    if (one) move(fit([one], size().width, size().height))
  }, [heights, showAll, move])
  useEffect(drawMark, [links, spots, tab, selection, chosen, screens, writing, drawMark])
  useEffect(() => move(view.current), [screens, move])

  // Elementer kan flytte sig, efter at de er målt, fx når siden glider ind. Kun rammerne følger med, så felter ikke nulstilles.
  const held = selection.map((s) => `${s.file}|${s.found.key}`).join('\n')
  useEffect(() => {
    if (!held) return
    let asking = false
    const timer = setInterval(() => {
      const now = latest.current.selection
      if (asking || pulled.current || !now.length) return
      asking = true
      ask(windows.current.get(now[0].file), 'rects', { keys: now.map((s) => s.found.key) }).then((v) => {
        if (latest.current.selection !== now || pulled.current) return
        const rects = checkRects(v)
        const next = now.map((s) => {
          const [a, b] = [s.found.rect, rects.get(s.found.key)]
          return !b || (a.x === b.x && a.y === b.y && a.w === b.w && a.h === b.h) ? s : { ...s, found: { ...s.found, rect: b } }
        })
        if (next.some((s, i) => s !== now[i])) hold(next)
      }, () => {}).finally(() => { asking = false })
    }, 150)
    return () => clearInterval(timer)
  }, [held, hold])

  useEffect(() => {
    const el = area.current!
    const wheel = (e: WheelEvent) => {
      if (latest.current.comparing) return
      e.preventDefault()
      follow.current = null
      const at = point(e)
      const unit = e.deltaMode === 1 ? 16 : 1
      if (e.ctrlKey || e.metaKey) move(zoomAt(view.current, at.x, at.y, Math.exp(-Math.max(-24, Math.min(24, e.deltaY * unit)) * 0.01)))
      else if (e.altKey) {
        const s = screenAt(at)
        if (s) void ask(windows.current.get(s.fil), 'scroll', { by: (e.deltaY * unit) / Math.min(1, view.current.z) }).catch(() => {})
      } else move({ ...view.current, x: view.current.x - (e.shiftKey && !e.deltaX ? e.deltaY : e.deltaX) * unit, y: view.current.y - (e.shiftKey && !e.deltaX ? 0 : e.deltaY) * unit })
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
  }, [move, point])

  // ---------- Ændringer ----------

  const applied = useCallback((after: After | null) => {
    if (!after) return
    const { info: next, changes } = after
    hovered.current = null
    setInfo(next)
    const files = new Set(changes.map((c) => c.file))
    const known = next.screens.map((s) => s.fil)
    // CSS, scripts og billeder kan bruges af alle skærme.
    const everyone = [...files].some((f) => f !== 'projekt.json' && !known.includes(f) && !f.endsWith('.html'))
    setRevisions((old) => ({ ...old, ...Object.fromEntries([...files, ...(everyone ? known : [])].map((f) => [f, (old[f] ?? 0) + 1])) }))
    setChosen((old) => old.filter((f) => known.includes(f)))
    for (const f of files) if (known.includes(f)) loading.current.add(f)
    void emit('aendret', [...files]).catch(() => {})
    hold(latest.current.selection.flatMap((s) => {
      if (!known.includes(s.file)) return []
      let { key, id } = s.found
      for (const c of changes) {
        if (c.file !== s.file || id === null || !key.startsWith('i')) continue
        if (id >= c.lost[0] && id < c.lost[1]) return []
        if (c.shift[1] && id >= c.shift[0]) [id, key] = [id + c.shift[1], `i${id + c.shift[1]}`]
      }
      return [key === s.found.key ? s : { file: s.file, found: { ...s.found, key, id } }]
    }))
    const seen = changes.find((c) => c.file !== 'projekt.json' && (c.old || c.new))
    if (seen) setChange(seen)
    if (next.problem) setNote({ text: next.problem })
  }, [hold])
  const run = useCallback(async (work: Promise<After | null>) => {
    try { applied(await work); setNote(null) } catch (e) { say(e) }
  }, [applied, say])

  useEffect(() => {
    const stop = listen<After>('udefra', ({ payload }) => {
      applied(payload)
      const files = payload.changes.map((c) => c.file.replace('skaerme/', ''))
      if (files.length) say(`Ændret i et andet program: ${files.join(', ')}`)
    })
    return () => void stop.then((f) => f())
  }, [applied, say])

  // ---------- Markering ----------

  /** Flytter lærredet, hvis elementet ligger helt uden for vinduet. */
  const show = useCallback((file: string, r: Found['rect']) => {
    const s = latest.current.screens.find((s) => s.fil === file)
    if (!s) return
    const { x, y, z } = view.current
    const { width, height } = size()
    const [left, top] = [x + (s.x + r.x) * z, y + (s.y + r.y) * z]
    if (left < width && top < height && left + r.w * z > 0 && top + r.h * z > 0) return
    follow.current = null
    move({ z, x: width / 2 - (s.x + r.x + r.w / 2) * z, y: height / 2 - (s.y + r.y + Math.min(r.h, height / z) / 2) * z })
  }, [move])
  const pickKey = useCallback(async (file: string, key: string, reveal = false) => {
    const target = windows.current.get(file)
    try {
      if (reveal) await ask(target, 'reveal', { key })
      const found = checkFound(await ask(target, 'describe', { key }))
      if (reveal && found) show(file, found.rect)
      setChosen([])
      wanted.current = null
      hold(found ? [{ file, found }] : [])
      return found
    } catch (e) { say(e); return null }
  }, [say, show, hold])
  /** Markerer flere på én gang. */
  const pickKeys = useCallback(async (file: string, keys: string[]) => {
    const target = windows.current.get(file)
    const found = await Promise.all(keys.map(async (key) => checkFound(await ask(target, 'describe', { key }))))
    setChosen([])
    wanted.current = null
    hold(found.flatMap((f) => (f ? [{ file, found: f }] : [])))
  }, [hold])
  /** Shift+klik lægger et element til eller tager det fra. */
  const toggle = useCallback(async (file: string, key: string) => {
    const now = latest.current.selection
    if (now[0] && now[0].file !== file) return say('Du kan markere flere elementer på én skærm ad gangen.')
    const keys = now.map((s) => s.found.key)
    if (keys.includes(key)) return hold(now.filter((s) => s.found.key !== key))
    // Et element og noget inde i det kan ikke være markeret samtidig.
    const tree = latest.current.trees[file] ?? []
    const related = (a: string, b: string) => pathTo(tree, a).some((l) => l.key === b)
    await pickKeys(file, [key, ...keys.filter((k) => !related(k, key) && !related(key, k))])
  }, [hold, pickKeys, say])
  const pickScreen = useCallback((file: string, more = false) => {
    hold([])
    setWriting(null)
    setChosen((old) => (!more ? [file] : old.includes(file) ? old.filter((f) => f !== file) : [...old, file]))
  }, [hold])
  const target = useCallback(async (at: At, how: Parameters<typeof choose>[3]) => {
    const screen = screenAt(at)
    if (!screen) return null
    const p = toWorld(at)
    const chain = checkChain(await ask(windows.current.get(screen.fil), 'hit', { x: p.x - screen.x, y: p.y - screen.y }))
    const { selection: [selected], trees } = latest.current
    return { file: screen.fil, key: choose(trees[screen.fil] ?? [], chain, selected?.file === screen.fil ? selected.found.key : null, how) }
  }, [])
  // ---------- Skriv direkte på skærmen ----------

  /** Begynder at skrive i teksten. `false`: der er ingen tekst her. */
  const write = useCallback(async (file: string, where: { key: string } | At) => {
    const target = windows.current.get(file)
    const frame = [...document.querySelectorAll<HTMLElement>('.world .screen')].find((el) => el.dataset.file === file)?.querySelector<HTMLIFrameElement>('iframe:last-of-type')
    const begun = checkWrite(await ask(target, 'write', where).catch(() => null))
    if (!begun) return false
    if (begun.why === 'js') setNote({
      text: `“${begun.text.slice(0, 40)}” laves af sidens JS, så teksten står i scriptet.`,
      action: { label: 'Vis i koden', run: () => { setNote(null); setCodeFile(file); setSearch({ file, text: begun.text }); setTab('kode') } },
    })
    else if (begun.why) say('Den samme kode er på siden flere gange, så teksten kan ikke rettes her. Ret den i koden.')
    else {
      latest.current = { ...latest.current, writing: { file, key: begun.key } }
      setWriting({ file, key: begun.key })
      // Tastaturet skal ind i skærmen, og derefter ind i teksten.
      frame?.focus()
      await ask(target, 'take', where).catch(() => {})
    }
    await pickKey(file, begun.key)
    return true
  }, [pickKey, say])
  /** Gemmer det, der er skrevet. */
  const endWriting = useCallback(async () => {
    const session = latest.current.writing
    if (!session) return
    latest.current = { ...latest.current, writing: null }
    setWriting(null)
    // Tastaturet tilbage til appen. `blur` på skærmen er ikke nok i Safaris motor.
    area.current?.focus({ preventScroll: true })
    const done = checkWritten(await ask(windows.current.get(session.file), 'writeEnd').catch(() => null))
    if (!done) return say('Skærmen blev hentet igen, mens du skrev, så det sidste kom ikke med.')
    if (!done.list.length && !done.cut.length) return
    /** Skærmen viser igen det, der står i filen. */
    const back = (why: unknown) => { setRevisions((old) => ({ ...old, [session.file]: (old[session.file] ?? 0) + 1 })); say(why) }
    if (done.empty) return back('Teksten kan ikke være tom, så den gamle er tilbage.')
    if (done.list.some((t) => t.why)) return back('Noget af teksten laves af JS og kan ikke rettes her. Ret den i koden.')
    try { applied(await api.texts(session.file, done.list, done.cut)) } catch (e) { back(e) }
  }, [applied, say])
  useEffect(() => {
    // Escape inde i skærmen. Kun den skærm, der bliver skrevet i, må sige til.
    const told = (e: MessageEvent) => { const w = latest.current.writing; if (w && e.data?.sp === 'skriv' && e.source === windows.current.get(w.file)) void endWriting() }
    const outside = (e: PointerEvent) => { if (!area.current?.contains(e.target as Node)) void endWriting() }
    addEventListener('message', told)
    addEventListener('pointerdown', outside, true)
    return () => { removeEventListener('message', told); removeEventListener('pointerdown', outside, true) }
  }, [endWriting])

  const pick = useCallback(async (hit: Awaited<ReturnType<typeof target>>, at: At, how: Parameters<typeof choose>[3], more: boolean) => {
    try {
      if (!hit) { if (!more) { hold([]); setChosen([]); setWriting(null) } return }
      if (more && latest.current.selection.length) return hit.key ? await toggle(hit.file, hit.key) : undefined
      if (!hit.key || more) return pickScreen(hit.file, more)
      // Dobbeltklik på en tekst skriver i den med det samme, også når den ligger dybt. Ellers går det ét lag dybere.
      if (how === 'dobbelt') {
        const s = latest.current.screens.find((s) => s.fil === hit.file)!
        const p = toWorld(at)
        if (await write(hit.file, { x: p.x - s.x, y: p.y - s.y })) return
      }
      await pickKey(hit.file, hit.key)
    } catch (e) { say(e) }
  }, [pickKey, pickScreen, write, say, hold, toggle])

  // ---------- Hele elementer: flyt, kopiér, indsæt og slet ----------

  const picking = useRef(Promise.resolve())
  /** Afbryder det, der bliver trukket i. */
  const dragging = useRef<(() => void) | null>(null)
  /** Gør én ting ad gangen, så den næste kender resultatet af den forrige. */
  const act = useCallback((work: () => Promise<void> | void) => { picking.current = picking.current.then(work).catch(say) }, [say])
  /** De markerede, når skærmen er klar. Siger til, hvis de ikke kan ændres. */
  const chosenNow = useCallback(async () => {
    const file = latest.current.selection[0]?.file ?? wanted.current?.file
    if (file) await reloaded(file)
    const list = inOrder(latest.current.selection)
    const why = whyNot(list)
    if (why) throw why
    return list.length ? { file: list[0].file, list, picks: list.map((s) => pickOf(s.found)), keys: list.map((s) => s.found.key) } : null
  }, [reloaded])
  /** Skærmen bliver hentet igen, og derefter er de nye elementer markeret. */
  const landed = useCallback(async (file: string, { ids, after }: Put) => {
    if (!after.changes.length) return
    wanted.current = { file, ids }
    applied(after)
    hold([])
    setChosen([])
    setNote(null)
    await reloaded(file)
  }, [applied, hold, reloaded])
  const codes = useCallback(async () => { const h = await chosenNow(); return h ? api.codeOf(h.file, h.picks) : [] }, [chosenNow])
  const insert = useCallback(async (file: string, at: Pick, side: string, codes: string[], label: string) => {
    if (codes.length) await landed(file, await api.put(file, at, side, codes, label))
  }, [landed])
  const relocate = useCallback(async (to: Target) => {
    const h = await chosenNow()
    if (h) await landed(h.file, await api.move(h.file, h.picks, to.at, to.side))
  }, [chosenNow, landed])
  const duplicate = useCallback(async () => {
    const h = await chosenNow()
    if (h) await insert(h.file, h.picks.at(-1)!, 'efter', await api.codeOf(h.file, h.picks), 'Duplikér')
  }, [chosenNow, insert])
  const erase = useCallback(async (label: string) => {
    const h = await chosenNow()
    if (!h) return
    applied(await api.cut(h.file, h.picks, label))
    hold([])
    setNote(null)
  }, [chosenNow, applied, hold])
  /** Flytter frit placerede elementer et antal pixels. */
  const nudge = useCallback(async (dx: number, dy: number) => {
    const h = await chosenNow()
    if (!h || (!dx && !dy)) return
    const frame = windows.current.get(h.file)
    const list = checkNudges(await ask(frame, 'nudged', { keys: h.keys, dx, dy }))
    const all = await Promise.all(list.map((n) => wishes(h.file, frame, h.list.filter((s) => s.found.key === n.key).map((s) => s.found), n.property, n.value)))
    applied(await api.styles(h.file, all.flat(), 'Flyt'))
    await reloaded(h.file)
  }, [chosenNow, applied, reloaded])
  /** Piletryk lægges sammen, så et langt tryk er ét trin i fortryd. */
  const pushed = useRef({ dx: 0, dy: 0, timer: 0 })
  const flush = useCallback(() => {
    const { dx, dy, timer } = pushed.current
    if (!dx && !dy) return
    clearTimeout(timer)
    pushed.current = { dx: 0, dy: 0, timer: 0 }
    act(() => nudge(dx, dy))
  }, [act, nudge])
  const arrow = useCallback((x: number, y: number, far: boolean) => {
    const list = latest.current.selection
    if (list.length && list.every((s) => /absolute|fixed/.test(s.found.styles.position ?? '')) && !whyNot(list)) {
      const p = pushed.current
      clearTimeout(p.timer)
      pushed.current = { dx: p.dx + x * (far ? 10 : 1), dy: p.dy + y * (far ? 10 : 1), timer: window.setTimeout(flush, 400) }
      void ask(windows.current.get(list[0].file), 'lift', { keys: list.map((s) => s.found.key), dx: pushed.current.dx, dy: pushed.current.dy, plain: true }).catch(() => {})
      return
    }
    act(async () => {
      const h = await chosenNow()
      const to = h && checkSpot(await ask(windows.current.get(h.file), 'shuffle', { keys: h.keys, x, y }))
      if (to && !to.same) await relocate(to)
    })
  }, [act, flush, chosenNow, relocate])
  const step = useCallback(async (back: boolean) => {
    flush()
    act(() => run(api.step(back)))
    await picking.current
  }, [act, flush, run])

  /** Det, der sidst blev kopieret i appen. Er udklipsholderen skiftet ud siden, gælder den i stedet. */
  const clip = useRef<{ text: string; codes: string[]; screens: string[]; from: string } | null>(null)
  // Koden hentes, når noget bliver markeret. Udklipsholderen skal have den med det samme, der bliver trykket.
  const ready = useRef<typeof clip.current>(null)
  useEffect(() => {
    ready.current = null
    let gone = false
    const keep = (next: typeof clip.current) => { if (!gone) ready.current = next }
    if (selection.length && !whyNot(selection)) {
      const from = selection[0].file
      api.codeOf(from, selection.map((s) => pickOf(s.found))).then((codes) => keep({ text: codes.join('\n'), codes, screens: [], from }), () => {})
    } else if (chosen.length) {
      Promise.all(chosen.map((f) => api.code(f))).then((all) => keep({ text: all.map((c) => c.text).join('\n'), codes: [], screens: chosen, from: '' }), () => {})
    }
    return () => { gone = true }
  }, [selection, chosen, revisions])
  const toClipboard = useCallback(async (cut: boolean) => {
    const now = ready.current
    if (!now) { await codes(); throw 'Prøv igen om et øjeblik. Skærmen er ved at blive hentet.' }
    const written = navigator.clipboard.writeText(now.text)
    clip.current = now
    await written
    if (cut && now.codes.length) act(() => erase('Klip'))
  }, [act, codes, erase])
  const pasteElements = useCallback(async (codes: string[], from: string) => {
    const h = await chosenNow()
    const file = h?.file ?? (latest.current.chosen.length === 1 ? latest.current.chosen[0] : null)
    if (!file) return say('Markér det, kopien skal stå efter, eller en skærm.')
    let [at, side] = [h?.picks.at(-1), 'efter']
    if (!at) {
      // På en skærm lægges det nederst.
      const last = (latest.current.trees[file] ?? []).filter((l) => l.origin === 'fil').at(-1)
      const found = checkFound(await ask(windows.current.get(file), last ? 'describe' : 'body', { key: last?.key }))
      if (found?.origin !== 'fil') return say('Skærmen er tom. Indsæt det første i koden.')
      ;[at, side] = [pickOf(found), last ? 'efter' : 'i']
    }
    await insert(file, at, side, codes, 'Indsæt')
    if (from !== file) say('Sat ind på en anden skærm. Her gælder skærmens egen stil, så det kan se anderledes ud.')
  }, [chosenNow, insert, say])

  /** Markerer det, rammen rører. Er en hel skærm inde i rammen, er det skærmen. */
  const frame = useCallback(async (a: At, b: At, more: boolean) => {
    const r = { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), w: Math.abs(a.x - b.x), h: Math.abs(a.y - b.y) }
    const { screens, selection: now } = latest.current
    const whole = screens.filter((s) => s.x >= r.x && s.y >= r.y && s.x + s.bredde <= r.x + r.w && s.y + s.hoejde <= r.y + r.h).map((s) => s.fil)
    if (whole.length) { hold([]); return setChosen((old) => (more ? [...new Set([...old, ...whole])] : whole)) }
    const s = [...screens].reverse().find((s) => s.x < r.x + r.w && s.x + s.bredde > r.x && s.y < r.y + r.h && s.y + s.hoejde > r.y)
    if (!s) return
    const keys = checkKeys(await ask(windows.current.get(s.fil), 'touched', { ...r, x: r.x - s.x, y: r.y - s.y }))
    const old = more && now[0]?.file === s.fil ? now.map((n) => n.found.key) : []
    if (keys.length) await pickKeys(s.fil, [...new Set([...old, ...keys])])
  }, [hold, pickKeys])

  const looking = useRef(false)
  const hover = async (e: React.PointerEvent) => {
    if (looking.current || e.buttons || tool !== 'markér' || comparing) return
    looking.current = true
    try {
      const hit = await target(point(e), e.metaKey || e.ctrlKey ? 'inderst' : 'enkelt')
      const found = hit?.key ? checkFound(await ask(windows.current.get(hit.file), 'describe', { key: hit.key })) : null
      hovered.current = hit && found ? { file: hit.file, rect: found.rect } : null
      drawMark()
    } catch { /* Skærmen er ved at blive hentet. */ } finally { looking.current = false }
  }
  const leave = () => { hovered.current = null; drawMark() }

  /** Følger musen, til knappen slippes. */
  const drag = (e: React.PointerEvent, during: (dx: number, dy: number) => void, end?: (moved: boolean) => void) => {
    const begun = point(e)
    let moved = false
    const on = (m: PointerEvent) => {
      const p = point(m)
      if (!moved && Math.hypot(p.x - begun.x, p.y - begun.y) < 3) return
      moved = true
      during(p.x - begun.x, p.y - begun.y)
    }
    const up = () => { removeEventListener('pointermove', on); removeEventListener('pointerup', up); end?.(moved) }
    addEventListener('pointermove', on)
    addEventListener('pointerup', up)
  }
  const space = useRef(false)
  const clicks = useRef({ x: 0, y: 0, time: -1000, count: 0 })
  /** Klik markerer. Trækkes der, flytter elementerne sig, eller der bliver tegnet en ramme om det, der skal markeres. */
  const grab = (e: React.PointerEvent, at: At, how: Parameters<typeof choose>[3]) => {
    const [shift, begun] = [e.shiftKey, toWorld(at)]
    leave()
    let kind: 'flyt' | 'ramme' | null = null
    let [moved, over, working, again] = [false, false, false, false]
    let held: { hit: Awaited<ReturnType<typeof target>>; mine: boolean } | null = null
    let now = { at, alt: e.altKey, deep: false }
    let drop: Target | null = null
    const items = () => inOrder(latest.current.selection)
    const keys = () => items().map((s) => s.found.key)
    const free = () => items().every((s) => /absolute|fixed/.test(s.found.styles.position ?? ''))
    const by = () => { const p = toWorld(now.at); return { dx: Math.round(p.x - begun.x), dy: Math.round(p.y - begun.y) } }
    const put = (el: HTMLElement | null, r: { x: number; y: number; w: number; h: number } | null) => {
      if (!el) return
      el.hidden = !r
      if (r) Object.assign(el.style, { left: `${r.x}px`, top: `${r.y}px`, width: `${r.w}px`, height: `${r.h}px` })
    }
    const seen = (s: Placed, r: Found['rect'] | null | undefined) => { const { x, y, z } = view.current; return r ? { x: x + (s.x + r.x) * z, y: y + (s.y + r.y) * z, w: r.w * z, h: r.h * z } : null }
    const during = async () => {
      if (!held || !kind) return
      if (kind === 'ramme') return put(drawn.current, { x: Math.min(at.x, now.at.x), y: Math.min(at.y, now.at.y), w: Math.abs(now.at.x - at.x), h: Math.abs(now.at.y - at.y) })
      if (!over) { pulled.current = by(); drawMark() }
      if (working) { again = true; return }
      working = true
      try {
        const file = held.hit!.file
        const [frame, s, p] = [windows.current.get(file), latest.current.screens.find((s) => s.fil === file)!, toWorld(now.at)]
        await ask(frame, 'lift', { keys: keys(), ...by(), plain: free() })
        drop = free() ? null : checkSpot(await ask(frame, 'spot', { x: p.x - s.x, y: p.y - s.y, keys: keys(), deep: now.deep }))
        const shown = drop && (!drop.same || now.alt) && !over ? drop : null
        put(line.current, seen(s, shown?.line))
        put(into.current, seen(s, shown?.box))
      } catch { /* Skærmen er ved at blive hentet. */ } finally {
        working = false
        if (again) { again = false; await during() }
      }
    }
    const stop = () => {
      over = true
      dragging.current = null
      removeEventListener('pointermove', on)
      removeEventListener('pointerup', up)
      for (const el of [drawn, line, into]) put(el.current, null)
    }
    const on = (m: PointerEvent) => {
      now = { at: point(m), alt: m.altKey, deep: m.metaKey || m.ctrlKey }
      moved ||= Math.hypot(now.at.x - at.x, now.at.y - at.y) >= 4
      if (moved) void during()
    }
    const land = () => { pulled.current = null; drawMark(); if (held?.hit) void ask(windows.current.get(held.hit.file), 'lift', { keys: [], dx: 0, dy: 0 }).catch(() => {}) }
    const up = () => {
      stop()
      act(async () => {
        if (!held) return
        if (!moved) { if (held.mine && !shift && latest.current.selection.length > 1) await pickKey(held.hit!.file, held.hit!.key!); return }
        if (kind === 'ramme') return await frame(begun, toWorld(now.at), shift)
        if (kind !== 'flyt') return
        while (working) await new Promise((r) => setTimeout(r, 20))
        await during()
        for (const el of [line, into]) put(el.current, null)
        const { dx, dy } = by()
        try {
          if (free()) { if (now.alt) await duplicate(); await nudge(dx, dy) }
          else if (drop && now.alt) await insert(held.hit!.file, drop.at, drop.side, await codes(), 'Duplikér')
          else if (drop && !drop.same) await relocate(drop)
        } finally { land() }
      })
    }
    addEventListener('pointermove', on)
    addEventListener('pointerup', up)
    dragging.current = () => { stop(); land() }
    // Ét ad gangen, så det andet klik kender det, det første markerede.
    act(async () => {
      const hit = await target(at, how)
      const mine = !!hit?.key && latest.current.selection.some((s) => s.file === hit.file && s.found.key === hit.key)
      if (!mine || shift || how === 'dobbelt') await pick(hit, at, how, shift)
      held = { hit, mine }
      if (how === 'dobbelt') return
      kind = !hit?.key || how === 'inderst' ? 'ramme' : shift ? null : 'flyt'
      const why = kind === 'flyt' && whyNot(latest.current.selection)
      if (why) { kind = null; if (moved) say(why) }
      if (moved && !over) void during()
    })
  }
  const down = (e: React.PointerEvent) => {
    if ((e.button !== 0 && e.button !== 1) || comparing) return
    follow.current = null
    if ((e.target as HTMLElement).closest('.message, .banner')) return
    e.preventDefault()
    const session = latest.current.writing
    if (session && e.button === 0) {
      // Klik i den tekst, der bliver skrevet i, flytter markøren. Klik ved siden af gemmer.
      const r = latest.current.selection[0]?.found.rect
      const s = latest.current.screens.find((s) => s.fil === session.file)
      const inside = (p: At) => s && r && p.x >= s.x + r.x - 2 && p.y >= s.y + r.y - 2 && p.x <= s.x + r.x + r.w + 2 && p.y <= s.y + r.y + r.h + 2
      const begun = point(e)
      if (s && inside(toWorld(begun))) {
        const again = e.timeStamp - clicks.current.time < 500
        clicks.current = { ...begun, time: e.timeStamp, count: again ? clicks.current.count + 1 : 1 }
        const caret = (at: At, more: object) => { const p = toWorld(at); void ask(windows.current.get(session.file), 'caret', { x: p.x - s.x, y: p.y - s.y, ...more }).catch(() => {}) }
        caret(begun, { extend: e.shiftKey, word: clicks.current.count === 2 })
        return drag(e, (dx, dy) => caret({ x: begun.x + dx, y: begun.y + dy }, { extend: true }))
      }
    }
    picking.current = picking.current.then(endWriting)
    ;(document.activeElement as HTMLElement | null)?.blur?.()
    if (e.button === 1 || space.current || tool === 'hånd') {
      const from = view.current
      return drag(e, (dx, dy) => move({ ...from, x: from.x + dx, y: from.y + dy }))
    }
    const at = point(e)
    if (tool === 'skærm') {
      let box = { x: at.x, y: at.y, w: 0, h: 0 }
      return drag(e, (dx, dy) => {
        box = { x: Math.min(at.x, at.x + dx), y: Math.min(at.y, at.y + dy), w: Math.abs(dx), h: Math.abs(dy) }
        if (drawn.current) { drawn.current.hidden = false; Object.assign(drawn.current.style, { left: `${box.x}px`, top: `${box.y}px`, width: `${box.w}px`, height: `${box.h}px` }) }
      }, () => {
        if (drawn.current) drawn.current.hidden = true
        const corner = toWorld(box)
        const { z } = view.current
        const spot = { x: Math.round(corner.x), y: Math.round(corner.y), ...(box.w / z >= 40 && box.h / z >= 40 ? { bredde: Math.round(box.w / z), hoejde: Math.round(box.h / z) } : PHONE) }
        setTool('markér')
        void add(null, spot)
      })
    }
    // `detail` tæller kun klik i Safaris motor. På Windows er den altid 0 her, så klikkene tælles selv.
    const last = clicks.current
    const again = e.timeStamp - last.time < 500 && Math.hypot(at.x - last.x, at.y - last.y) < 6
    clicks.current = { ...at, time: e.timeStamp, count: again ? last.count + 1 : 1 }
    const how = e.metaKey || e.ctrlKey ? 'inderst' : clicks.current.count % 2 ? 'enkelt' : 'dobbelt'
    // Ét ad gangen, så det andet klik kender det, det første markerede.
    grab(e, at, how)
  }
  const dragScreen = (e: React.PointerEvent, file: string) => {
    if (e.button !== 0 || tool !== 'markér') return
    e.preventDefault()
    e.stopPropagation()
    ;(document.activeElement as HTMLElement | null)?.blur?.()
    if (!chosen.includes(file) || e.shiftKey) pickScreen(file, e.shiftKey)
    const together = chosen.includes(file) ? chosen : [file]
    const from = info.screens
    let next = from
    drag(e, (dx, dy) => {
      const { z } = view.current
      next = from.map((s) => (together.includes(s.fil) ? { ...s, x: Math.round(s.x + dx / z), y: Math.round(s.y + dy / z) } : s))
      setMoving(next)
    }, (moved) => {
      // Et klik på én af flere markerede vælger kun den. Trækkes der, følger alle med.
      if (!moved && !e.shiftKey) return pickScreen(file)
      if (moved) void run(api.place(next, 'Flyt skærm')).finally(() => setMoving(null))
    })
  }

  // ---------- Prototype ----------

  useEffect(() => {
    let gone = false
    api.prototype().then((all) => { if (!gone) setLinks(all) }, () => {})
    return () => { gone = true }
  }, [info, revisions])
  // Elementerne bliver målt, så længe pilene vises. Sider kan flytte sig, efter at de er hentet.
  useEffect(() => {
    if (tab !== 'prototype') return
    let gone = false
    const look = async () => {
      const all = await Promise.all(Object.entries(links).map(async ([file, l]) => {
        const keys = l.links.filter((x) => x.fil).map((x) => `i${x.id}`)
        const rects = keys.length ? checkRects(await ask(windows.current.get(file), 'rects', { keys }).catch(() => null)) : new Map<string, Box>()
        return [file, rects] as const
      }))
      if (gone) return
      const next = Object.fromEntries(all)
      const flat = (o: Record<string, Map<string, Box>>) => JSON.stringify(Object.entries(o).map(([f, m]) => [f, ...m]))
      setSpots((old) => (flat(old) === flat(next) ? old : next))
    }
    void look()
    const timer = setInterval(() => void look(), 1500)
    return () => { gone = true; clearInterval(timer) }
  }, [tab, links, loads, heights])

  /** Det, en forbindelse kan gå ud fra lige nu: ét element eller én hel skærm. */
  const source = selection.length === 1 && selected.found.origin === 'fil' && selected.found.id !== null ? { file: selected.file, id: selected.found.id, whole: false }
    : !selection.length && chosen.length === 1 && links[chosen[0]]?.body != null ? { file: chosen[0], id: links[chosen[0]].body!, whole: true } : null
  const current = source ? links[source.file]?.links.find((l) => l.id === source.id) : undefined
  const setLink = useCallback((file: string, id: number, link: Connection | null) => act(() => run(api.link(file, id, link))), [act, run])
  const pullLink = (e: React.PointerEvent) => {
    if (!source || e.button) return
    e.preventDefault()
    e.stopPropagation()
    const from = latest.current.screens.find((s) => s.fil === source.file)!
    const r = selected?.found.rect ?? { x: 0, y: 0, w: from.bredde, h: Math.min(from.hoejde, 800) }
    const begun = point(e)
    let at = begun
    drag(e, (dx, dy) => {
      at = { x: begun.x + dx, y: begun.y + dy }
      const { x, y, z } = view.current
      pulling.current?.setAttribute('d', curve({ x: x + (from.x + r.x) * z, y: y + (from.y + r.y) * z, w: r.w * z, h: r.h * z }, at))
      const s = screenAt(at)
      hovered.current = s && s.fil !== source.file ? { file: s.fil, rect: { x: 0, y: 0, w: s.bredde, h: s.hoejde } } : null
      drawMark()
    }, (moved) => {
      pulling.current?.setAttribute('d', '')
      leave()
      const to = moved && screenAt(at)
      if (!to) return
      const old = links[source.file]?.links.find((l) => l.id === source.id)
      const keep = old ? { ...EMPTY, ...Object.fromEntries(Object.keys(EMPTY).map((k) => [k, old[k as keyof Connection]])) } : { ...EMPTY, udloeser: source.whole ? 'pause' : 'klik' }
      if (to.fil !== source.file) {
        const handling = keep.handling === 'aabn-overlay' ? keep.handling : 'gaa-til'
        return setLink(source.file, source.id, { ...keep, handling, maal: nameOf(to.fil) })
      }
      // På den samme skærm ruller den til det element, der blev sluppet på.
      act(async () => {
        const p = toWorld(at)
        const chain = checkChain(await ask(windows.current.get(to.fil), 'hit', { x: p.x - to.x, y: p.y - to.y }))
        const anchors = links[to.fil]?.ankre ?? []
        const found = [...chain].reverse().flatMap((k) => anchors.find((a) => `i${a.id}` === k && a.tag !== 'body') ?? [])[0]
        if (!found || found.id === source.id) return say('Slip på en anden skærm, eller på en sektion med et id for at rulle til den.')
        await run(api.link(source.file, source.id, { ...keep, handling: 'scroll-til', maal: `#${found.navn}` }))
      })
    })
  }
  const problems = useMemo(() => (busy ? check(info.screens, links, busy) : null), [busy, info.screens, links])
  const runCheck = async () => {
    const all = await Promise.all(Object.entries(links).map(async ([file, l]) => {
      const ids = l.loese.map((x) => x.id)
      const heard = ids.length ? await ask(windows.current.get(file), 'listens', { ids }).catch(() => []) : []
      return Array.isArray(heard) ? heard.map((id) => `${file}|${id}`) : []
    }))
    setBusy(new Set(all.flat()))
  }
  const pickProblem = (p: Problem) => {
    if (p.id !== null) return void pickKey(p.file, `i${p.id}`, true)
    pickScreen(p.file)
    const s = latest.current.screens.find((s) => s.fil === p.file)
    if (s) show(p.file, { x: 0, y: 0, w: s.bredde, h: s.hoejde })
  }
  const play = useCallback((file?: string) => {
    const { selection, chosen, info } = latest.current
    const starts = flows(info.screens)
    const from = file ?? selection[0]?.file ?? chosen[0] ?? starts[0]?.file
    if (!from) return say('Der er ingen skærme at afspille endnu.')
    void picking.current.then(endWriting).then(() => api.play(from)).catch(say)
  }, [endWriting, say])

  // ---------- Skærme ----------

  const reactNote = useCallback((): Note => ({
    text: 'Det ligner React eller Vue, og det kan en browser ikke vise. Bed AI\'en om at lave det om til HTML.',
    action: { label: 'Kopiér beskeden til AI\'en', run: () => void navigator.clipboard.writeText(convertPrompt).then(() => say('Kopieret. Indsæt den i samme samtale med AI\'en.'), say) },
  }), [say])
  const add = useCallback(async (text: string | null, spot?: { x: number; y: number; bredde: number; hoejde: number }, name: string | null = null) => {
    const { screens } = latest.current
    const free = { x: screens.length ? Math.max(...screens.map((s) => s.x + s.bredde)) + 120 : 0, y: screens.length ? Math.min(...screens.map((s) => s.y)) : 0, ...COMPUTER }
    try {
      const { file, after } = await api.add(text, spot ?? free, name)
      applied(after)
      pickScreen(file)
      if (!spot) { follow.current = file; move(fit([{ fil: file, ...free }], size().width, size().height)) }
      setNote(null)
    } catch (e) { if (e === 'react') setNote(reactNote()); else say(e) }
  }, [applied, move, pickScreen, reactNote, say])
  const copy = useCallback(async (files: string[]) => {
    try {
      const { files: made, after } = await api.copy(files)
      applied(after)
      hold([])
      setChosen(made)
    } catch (e) { say(e) }
  }, [applied, say, hold])
  const change1 = useCallback((file: string, change: Partial<Placed>, label: string) => {
    void run(api.place(latest.current.info.screens.map((s) => (s.fil === file ? { ...s, ...change } : s)), label))
  }, [run])
  const rename = async (file: string, name: string) => {
    try {
      const done = await api.rename(file, name)
      applied(done.after)
      setChosen([done.file])
    } catch (e) { say(e) }
  }
  const onLoaded = useCallback((file: string, w: Window) => {
    if (latest.current.writing?.file === file) { latest.current.writing = null; setWriting(null); say('Skærmen blev hentet igen, mens du skrev, så det sidste kom ikke med.') }
    windows.current.set(file, w)
    setLoads((old) => ({ ...old, [file]: (old[file] ?? 0) + 1 }))
    const read = () => { if (windows.current.get(file) === w) ask(w, 'tree', {}, 8000).then((v) => setTrees((old) => ({ ...old, [file]: checkTree(v) })), () => {}) }
    read()
    // Det, JavaScript laver lidt senere, skal også med.
    setTimeout(read, 1500)
    // Markeringen følger med over i den nye udgave.
    const next = wanted.current?.file === file ? wanted.current : null
    const now = latest.current.selection
    const keys = next ? next.ids.map((id) => `i${id}`) : now[0]?.file === file ? now.map((s) => s.found.key) : []
    Promise.all(keys.map((key) => ask(w, 'describe', { key }))).then((all) => {
      if (windows.current.get(file) !== w) return
      const found = all.flatMap((v) => checkFound(v) ?? [])
      if (next ? wanted.current === next : latest.current.selection[0]?.file === file && latest.current.selection.map((s) => s.found.key).join() === keys.join()) {
        if (next) wanted.current = null
        if (keys.length) hold(found.map((f) => ({ file, found: f })))
      }
    }, () => {}).finally(() => { if (windows.current.get(file) === w) loading.current.delete(file) })
  }, [say, hold])
  const onHeight = useCallback((file: string, height: number) => setHeights((old) => (old[file] === height ? old : { ...old, [file]: height })), [])
  const onStuck = useCallback((file: string) => {
    setStopped((old) => new Set([...old, file]))
    say(`${shortName(file)} svarede ikke, så JS er slået fra på den.`)
    // Deler skærmen proces med en løkke, kommer den ikke igen af sig selv. Så skal vinduet skiftes ud.
    setTimeout(() => {
      const frame = [...document.querySelectorAll<HTMLElement>('.world .screen')].find((el) => el.dataset.file === file)?.querySelector<HTMLIFrameElement>('iframe:last-of-type')
      ask(frame?.contentWindow, 'ping', {}, 4000).catch(() => { if (!replacing.current) { replacing.current = true; void api.replaceWindow() } })
    }, 4000)
  }, [say])

  // ---------- Tastatur, udklipsholder og filer ----------

  const walk = useCallback((where: 'ind' | 'ud' | 'næste' | 'forrige') => {
    const { selection: [selected], chosen, trees } = latest.current
    if (!selected) {
      const file = chosen[0]
      const top = trees[file]?.[0]
      if (where === 'ind' && top) void pickKey(file, top.key, true)
      return
    }
    const path = pathTo(trees[selected.file] ?? [], selected.found.key)
    const me = path.at(-1)
    if (!me) return
    if (where === 'ind') {
      void write(selected.file, { key: me.key }).then((ok) => { if (!ok && me.kids[0]) void pickKey(selected.file, me.kids[0].key, true) }, say)
      return
    }
    const parent = path.at(-2)
    if (where === 'ud') return parent ? void pickKey(selected.file, parent.key) : pickScreen(selected.file)
    const row = parent?.kids ?? trees[selected.file]
    const next = row[(row.indexOf(me) + (where === 'næste' ? 1 : row.length - 1)) % row.length]
    if (next) void pickKey(selected.file, next.key, true)
  }, [pickKey, pickScreen, write])

  useEffect(() => {
    const typingIn = (e: Event) => (e.target as HTMLElement).closest?.('input, textarea, select, .cm-editor')
    const key = (e: KeyboardEvent) => {
      const typing = typingIn(e)
      if (e.key === ' ' && !typing && !(e.target as HTMLElement).closest?.('button')) { space.current = e.type === 'keydown'; e.preventDefault() }
      if (e.type !== 'keydown') return
      if (e.key === 'Escape' && latest.current.comparing) return setComparing(false)
      if (typing) return
      const command = e.metaKey || e.ctrlKey
      const letter = e.key.toLowerCase()
      if (command && e.altKey && e.key === 'Enter') { e.preventDefault(); return play() }
      const { chosen, selection: [selected], trees } = latest.current
      const any = !!selected || !!wanted.current
      if (command) {
        const shortcuts: Record<string, () => void> = {
          z: () => void step(!e.shiftKey), y: () => void step(false), d: () => { if (any) act(duplicate); else if (chosen.length) void copy(chosen) },
          a: () => {
            // Først alle søskende, og uden markering alle skærme.
            const beside = selected && (pathTo(trees[selected.file] ?? [], selected.found.key).at(-2)?.kids ?? trees[selected.file])
            if (beside) return act(() => pickKeys(selected.file, beside.filter((l) => l.origin === 'fil').map((l) => l.key)))
            hold([])
            setChosen(latest.current.screens.map((s) => s.fil))
          },
          ...(any || chosen.length ? { c: () => void toClipboard(false).catch(say), ...(any ? { x: () => void toClipboard(true).catch(say) } : {}) } : {}),
          '+': () => zoomBy(1.25), '=': () => zoomBy(1.25), '-': () => zoomBy(0.8), '0': () => zoomBy(1 / view.current.z),
        }
        if (shortcuts[letter]) { e.preventDefault(); shortcuts[letter]() }
        return
      }
      if (e.shiftKey && e.code === 'Digit1') return showAll()
      if (e.shiftKey && e.code === 'Digit2') return showChosen()
      if (e.altKey || (e.target as HTMLElement).closest?.('button') && (e.key === 'Enter' || e.key === 'Tab')) return
      if (letter === 'v') setTool('markér')
      if (letter === 'f') setTool('skærm')
      if (letter === 'h') setTool('hånd')
      if (e.key === 'Escape' && dragging.current) return dragging.current()
      if (e.key === 'Escape') { setTool('markér'); wanted.current = null; hold([]); setChosen([]); setWriting(null) }
      if (e.key === 'Enter') { e.preventDefault(); walk(e.shiftKey ? 'ud' : 'ind') }
      if (e.key === 'Tab' && selected) { e.preventDefault(); walk(e.shiftKey ? 'forrige' : 'næste') }
      const way = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key]
      if (way && any) { e.preventDefault(); arrow(way[0], way[1], e.shiftKey) }
      if (e.key === 'Delete' || e.key === 'Backspace') { if (any) act(() => erase('Slet element')); else if (chosen.length) void run(api.remove(chosen)) }
    }
    const zoomBy = (factor: number) => move(zoomAt(view.current, size().width / 2, size().height / 2, factor))
    const paste = (e: ClipboardEvent) => {
      if (typingIn(e)) return
      const text = e.clipboardData?.getData('text/plain')
      if (!text) return
      e.preventDefault()
      const own = clip.current
      if (own && own.text.replace(/\r/g, '') === text.replace(/\r/g, '')) return own.codes.length ? act(() => pasteElements(own.codes, own.from)) : void copy(own.screens.filter((f) => latest.current.info.screens.some((s) => s.fil === f)))
      void add(text)
    }
    addEventListener('keydown', key)
    addEventListener('keyup', key)
    document.addEventListener('paste', paste)
    return () => {
      removeEventListener('keydown', key)
      removeEventListener('keyup', key)
      document.removeEventListener('paste', paste)
    }
  }, [play, step, showAll, showChosen, move, walk, add, copy, run, act, arrow, duplicate, erase, hold, pasteElements, pickKeys, say, toClipboard])

  const drop = async (e: React.DragEvent) => {
    e.preventDefault()
    const files = [...e.dataTransfer.files]
    const pages = files.filter((f) => /\.html?$/i.test(f.name))
    if (files.length && !pages.length) return say('Appen kan kun tage imod .html-filer endnu.')
    for (const f of pages) await add(await f.text(), undefined, f.name.replace(/\.html?$/i, ''))
  }

  const measure = async () => {
    setNote({ text: 'Måler. Rør ikke musen.' })
    const r = size()
    setFrames(await measureZoom(move, fit(screens, r.width, r.height), r.width, r.height))
    setNote(null)
  }
  const list = useMemo(() => placed.map((s) => (
    <Screen key={s.fil} file={s.fil} x={s.x} y={s.y} width={s.bredde} height={s.hoejde} full={s.fuld !== false} js={runsJs(s)} revision={revisions[s.fil] ?? 0} onLoaded={onLoaded} onStuck={onStuck} onHeight={onHeight} />
  )), [placed, runsJs, revisions, onLoaded, onStuck, onHeight])

  const one = chosen.length === 1 ? placed.find((s) => s.fil === chosen[0]) : undefined
  const codeFiles = [...info.screens.map((s) => s.fil), ...info.files]
  const active = selected?.file ?? chosen[0]
  // Kode-fanen følger den skærm, der er markeret.
  useEffect(() => { if (active) setCodeFile(active) }, [active])
  const shownCode = codeFiles.includes(codeFile) ? codeFile : codeFiles[0]
  const goto = useMemo(() => (selected?.found.id != null && selected.found.origin !== 'js' ? { file: selected.file, id: selected.found.id } : null), [selected?.file, selected?.found.id])
  const pickFromCode = useCallback((file: string, id: number) => {
    const now = latest.current.selection[0]
    // <style> og andet, der ikke kan ses, bliver ikke markeret.
    if ((now?.file !== file || now.found.id !== id) && pathTo(latest.current.trees[file] ?? [], `i${id}`).length) void pickKey(file, `i${id}`, true)
  }, [pickKey])

  return (
    <div className="app" ref={app} data-big={tab === 'kode' && big}>
      <header className="top">
        <button className="home" onClick={onClose} title="Til projekterne">{__NAVN__}</button>
        <strong title={info.folder}>{info.name}</strong>
        <div className="tools" role="toolbar" aria-label="Værktøjer">
          {([['markér', 'Markér', 'V'], ['skærm', 'Skærm', 'F'], ['hånd', 'Hånd', 'H']] as const).map(([id, label, key]) => (
            <button key={id} aria-pressed={tool === id} title={`${label} (${key})`} onClick={() => setTool(id)}>{label}</button>
          ))}
        </div>
        <button onClick={() => void navigator.clipboard.writeText(mockupPrompt).then(() => say('Kopieret. Indsæt den hos AI\'en sammen med din opgave.'), say)}>Kopiér AI-prompt</button>
        <span className="space" />
        <button disabled={!info.undo} title={info.undo ? `Fortryd: ${info.undo}` : undefined} onClick={() => void step(true)}>Fortryd</button>
        <button disabled={!info.redo} title={info.redo ? `Gentag: ${info.redo}` : undefined} onClick={() => void step(false)}>Gentag</button>
        <button className="main" title="Afspil (Ctrl/Cmd+Alt+Enter)" onClick={() => play()}>Afspil</button>
        <button onClick={showAll} title="Vis alt (Shift+1)">{Math.round(zoom * 100)} %</button>
      </header>

      <Layers screens={info.screens} trees={trees} chosen={chosen} selected={selected && { file: selected.file, key: selected.found.key }} keys={selection.map((s) => s.found.key)} onScreen={pickScreen} onLayer={(file, key, more) => (more && selection.length ? act(() => toggle(file, key)) : void pickKey(file, key, true))} />

      <div className="area" ref={area} tabIndex={-1} data-tool={tool} onPointerDown={down} onPointerMove={(e) => void hover(e)} onPointerLeave={leave} onMouseDown={(e) => { if (writing && !(e.target as HTMLElement).closest('.message, .banner')) e.preventDefault() }} onDragOver={(e) => e.preventDefault()} onDrop={(e) => void drop(e)}>
        <div className="world" ref={world}>{list}</div>
        <div className="names" ref={names}>
          {screens.map((s) => (
            <div key={s.fil} className="name" data-chosen={chosen.includes(s.fil)} data-file={s.fil}>
              <span onPointerDown={(e) => dragScreen(e, s.fil)}>{shortName(s.fil)}{s.kilde && ` · ${s.kilde}`}{!runsJs(s) && ' · JS fra'}</span>
              {s.start && <button className="flow" title="Afspil forløbet" onPointerDown={(e) => e.stopPropagation()} onClick={() => play(s.fil)}>▶ {s.start}</button>}
            </div>
          ))}
        </div>
        {tab === 'prototype' && <Arrows ref={arrows} links={links} rects={spots} selected={source && `${source.file}|${source.id}`} onPick={(file, id, whole) => (whole ? pickScreen(file) : void pickKey(file, `i${id}`))} />}
        {tab === 'prototype' && <svg className="arrows pulling"><path ref={pulling} /></svg>}
        <div ref={outlines}>{chosen.map((f) => <div key={f} className="mark" hidden />)}</div>
        <div className="over" ref={over} hidden />
        <div className="over" ref={drawn} hidden />
        <div ref={others}>{selection.slice(1).map((s) => <div key={s.found.key} className="mark also" hidden />)}</div>
        <div className="into" ref={into} hidden />
        <div className="line" ref={line} hidden />
        <div className="mark" ref={mark} hidden data-writing={!!writing} data-js={selected ? selected.found.origin !== 'fil' : undefined}>{selected && selection.length === 1 && <b>{selected.found.origin === 'js' ? 'Laves af JS' : kind(selected.found.tag)}</b>}</div>
        {tab === 'prototype' && source && !writing && <button className="knob" ref={knob} aria-label="Træk en forbindelse" title="Træk til en anden skærm" onPointerDown={pullLink} />}
        {!info.trusted && (
          <div className="banner" role="alertdialog" aria-label="Må koden køre?">
            <p>Projektet er ikke lavet på denne computer, så skærmenes JS er slået fra. Slå kun JS til, hvis du stoler på den, du har fået det af.</p>
            <button onClick={() => void api.trust().then(setInfo, say)}>Slå JS til</button>
          </div>
        )}
        {!screens.length && <p className="empty">Kopiér HTML fra en AI, og indsæt det her med Cmd/Ctrl+V. Du kan også trække .html-filer herind eller tegne en tom skærm med F.</p>}
        {note && <div className="message" role="status">{note.text}{note.action && <button onClick={note.action.run}>{note.action.label}</button>}<button onClick={() => setNote(null)}>Luk</button></div>}
        {comparing && <Compare screens={screens.filter((s) => chosen.includes(s.fil)).slice(0, 5)} js={runsJs} revisions={revisions} onName={(file, kilde) => change1(file, { kilde: kilde || undefined }, 'Navn på AI')} onClose={() => setComparing(false)} />}
      </div>

      <aside className="panel">
        <div className="tabs" role="tablist">
          <button role="tab" aria-selected={tab === 'design'} onClick={() => setTab('design')}>Design</button>
          <button role="tab" aria-selected={tab === 'prototype'} onClick={() => setTab('prototype')}>Prototype</button>
          <button role="tab" aria-selected={tab === 'kode'} onClick={() => setTab('kode')}>Kode</button>
        </div>
        {tab === 'kode' && shownCode && (
          <Code key={info.folder} file={shownCode} files={codeFiles} onFile={setCodeFile} revision={revisions[shownCode] ?? 0} goto={goto} search={search} onElement={pickFromCode} onChanged={applied} onStep={step} onMessage={say} big={big} onBig={() => setBig(!big)} />
        )}
        {tab === 'kode' && !shownCode && <section><p>Der er ingen kode endnu. Indsæt en skærm først.</p></section>}
        {tab === 'prototype' && (
          <div className="scrolls">
            {source && (
              <section>
                <h2>{source.whole ? shortName(source.file) : <>{kind(selected.found.tag)} <small>{current?.tekst || selected.found.texts[0]?.text.trim().slice(0, 30)}</small></>}</h2>
                {source.whole && one && <StartPoint screen={one} count={info.screens.filter((s) => s.start).length} onChange={(start, label) => change1(one.fil, { start }, label)} />}
                <LinkEditor key={`${source.file}|${source.id}`} file={source.file} link={current} screens={info.screens} links={links[source.file]} whole={source.whole} onSet={(link) => setLink(source.file, source.id, link)} />
              </section>
            )}
            {!source && <section>{selection.length === 1 ? <p className="note">{whyNot(selection)}</p> : <p>{selection.length || chosen.length > 1 ? 'Markér ét element for at give det en forbindelse.' : 'Markér en knap eller et link, og træk fra den runde prik til en anden skærm. Markér en hel skærm for at gøre den til startpunkt.'}</p>}</section>}
            <Check problems={problems} onRun={() => void runCheck()} onPick={pickProblem} />
          </div>
        )}
        {tab === 'design' && (
          <div className="scrolls">
            {selection.length > 1 && (
              <section>
                <h2>{selection.length} elementer</h2>
                <div className="row"><button onClick={() => act(duplicate)}>Duplikér</button><button onClick={() => act(() => erase('Slet element'))}>Slet</button></div>
                <Several key={selection.map((s) => s.found.key).join()} list={selection} target={windows.current.get(selected.file)} run={run} />
              </section>
            )}
            {selected && selection.length === 1 && (
              <section>
                <h2>{kind(selected.found.tag)} <small>&lt;{selected.found.tag}&gt; {selected.found.classes && `.${selected.found.classes.trim().split(/\s+/).slice(0, 3).join('.')}`}</small></h2>
                <Design key={`${selected.file}|${selected.found.key}`} file={selected.file} found={selected.found} target={windows.current.get(selected.file)} version={loads[selected.file] ?? 0} run={run} />
              </section>
            )}
            {one && <ScreenPanel key={one.fil} screen={one} js={runsJs(one)} trusted={info.trusted} onChange={(c, label) => { if ('js' in c) setStopped((old) => new Set([...old].filter((f) => f !== one.fil))); change1(one.fil, c, label) }} onRename={(name) => void rename(one.fil, name)} height={screens.find((s) => s.fil === one.fil)?.hoejde ?? one.hoejde} onCopy={() => void copy([one.fil])} onRemove={() => void run(api.remove([one.fil]))} />}
            {chosen.length > 1 && (
              <section>
                <h2>{chosen.length} skærme</h2>
                <button className="main" disabled={chosen.length > 5} onClick={() => setComparing(true)}>Sammenlign{chosen.length > 5 && <small>højst 5 ad gangen</small>}</button>
                <div className="row"><button onClick={() => void copy(chosen)}>Duplikér</button><button onClick={() => void run(api.remove(chosen))}>Slet</button></div>
              </section>
            )}
            {!selected && !chosen.length && (
              <section>
                <p>Klik for at markere. Dobbeltklik på en tekst for at skrive i den, og på andet for at gå et lag dybere. Cmd/Ctrl+klik rammer det inderste.</p>
                <p>Zoom med Cmd/Ctrl og rul. Hold mellemrum nede for at flytte lærredet. </p>
                <p>Træk i et element for at flytte det, eller brug piletasterne. Hold Alt nede for at trække en kopi. Vælg flere med Shift+klik, eller træk en ramme.</p>
                <p>Vælg flere skærme med Shift+klik på navnene for at sammenligne dem.</p>
                <button onClick={() => void measure()}>Mål zoom i 6 sekunder</button>
                {frames && <p>{frames.average} billeder i sekundet. Langsomste billede: {frames.slowest} ms. Billeder over 34 ms: {frames.slow} af {frames.frames}.</p>}
              </section>
            )}
            {change && (
              <section>
                <h2>Seneste ændring i koden</h2>
                <p className="where">{change.file}, linje {change.line}</p>
                <pre className="old">{change.before}</pre>
                <pre className="new">{change.after}</pre>
              </section>
            )}
          </div>
        )}
      </aside>
    </div>
  )
}
