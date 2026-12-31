import { memo, useEffect, useRef, useState } from 'react'
import { api } from './api'
import { ask } from './ask'

type Props = {
  file: string
  x: number
  y: number
  width: number
  /** Vinduets højde. Det er den, `100vh` på siden betyder. */
  height: number
  /** Vis hele siden. Skærmen bliver så høj som indholdet. */
  full?: boolean
  js: boolean
  /** Tæller op, når filen er ændret. */
  revision: number
  onLoaded?: (file: string, window: Window) => void
  onStuck?: (file: string) => void
  onHeight?: (file: string, height: number) => void
}

const checkHeight = (v: unknown, least: number) => (typeof v === 'number' && Number.isFinite(v) ? Math.min(30000, Math.max(least, Math.ceil(v))) : least)

/** Én skærm i sin rigtige størrelse. Den nye udgave indlæses bag den gamle, så intet blinker. */
export const Screen = memo(function Screen({ file, x, y, width, height, full, js, revision, onLoaded, onStuck, onHeight }: Props) {
  /** Højden på hver udgave af siden. */
  const [heights, setHeights] = useState<Record<string, number>>({})
  const first = useRef(true)
  const [urls, setUrls] = useState<string[]>([])
  const [ready, setReady] = useState('')
  const frames = useRef(new Map<string, HTMLIFrameElement>())
  const newest = useRef('')

  useEffect(() => {
    let gone = false
    api.url(file, js).then((url) => {
      if (gone) return void api.closed(url)
      newest.current = url
      // Den, der ses nu, bliver liggende, til den nye er klar.
      setUrls((old) => [...old.filter((u) => u === shown.current), url])
    }, () => {})
    return () => { gone = true }
  }, [file, js, revision])
  const shown = useRef('')
  useEffect(() => () => frames.current.forEach((_, url) => void api.closed(url)), [])

  const loaded = async (url: string) => {
    const next = frames.current.get(url)?.contentWindow
    if (url !== newest.current || !next) return
    // Siden har hentet sig selv igen.
    if (shown.current === url) { if (!full) onLoaded?.(file, next); return }
    if (full) {
      const now = await ask(next, 'full', { height }, 3000).catch(() => null)
      if (url !== newest.current) return
      setHeights({ [url]: checkHeight(now, height), [shown.current]: heights[shown.current] })
      await ask(next, 'settle', {}, first.current ? 1 : 600).catch(() => null)
      if (url !== newest.current) return
      first.current = false
    }
    // Bliv samme sted på siden.
    const old = frames.current.get(shown.current)?.contentWindow
    if (old && !full) {
      const top = await ask(old, 'scroll', {}, 300).catch(() => 0)
      if (typeof top === 'number' && top > 0) await ask(next, 'scroll', { to: top }, 300).catch(() => 0)
      if (url !== newest.current) return
    }
    shown.current = url
    setReady(url)
    setUrls((all) => {
      all.filter((u) => u !== url).forEach((u) => void api.closed(u))
      return [url]
    })
    onLoaded?.(file, next)
  }

  const tall = full ? heights[ready] ?? height : height
  useEffect(() => { if (ready) onHeight?.(file, tall) }, [ready, tall, file, onHeight])

  // Siden kan vokse, efter at den er hentet. Og vinduets højde kan være ændret i panelet.
  useEffect(() => {
    if (!full || !ready) return
    let gone = false
    const follow = async () => {
      let known = tall
      let begun = known
      let steps = 0
      while (!gone) {
        const asked = performance.now()
        const answer = await ask(frames.current.get(ready)?.contentWindow, 'grown', { height, known }, 25000).catch(() => null)
        if (gone) return
        if (answer === null) { await new Promise((r) => setTimeout(r, 2000)); continue }
        const next = checkHeight(answer, height)
        if (next === known) continue
        // En side, der bliver ved med at vokse, fordi skærmen vokser, får sin første højde tilbage.
        if (performance.now() - asked > 3000 || next < known) [begun, steps] = [known, 0]
        else if (++steps > 5) { setHeights((old) => ({ ...old, [ready]: begun })); return }
        known = next
        setHeights((old) => ({ ...old, [ready]: next }))
      }
    }
    void follow()
    return () => { gone = true }
  }, [full, ready, height])

  // Kører skærmen i sin egen proces, fryser den alene. Så opdager vi det her.
  useEffect(() => {
    if (!ready || !js || !onStuck) return
    const timer = setInterval(() => {
      const url = shown.current
      ask(frames.current.get(url)?.contentWindow, 'ping', {}, 5000).catch(() => { if (shown.current === url && frames.current.has(url)) onStuck(file) })
    }, 6000)
    return () => clearInterval(timer)
  }, [ready, js, file, onStuck])

  return (
    <div className="screen" data-file={file} style={{ left: x, top: y, width, height: tall }}>
      {urls.map((url) => (
        <iframe
          key={url}
          ref={(el) => { if (el) frames.current.set(url, el); else frames.current.delete(url) }}
          src={url}
          title={file}
          // Aldrig allow-same-origin: så kunne en skærm nå appen.
          sandbox="allow-scripts"
          tabIndex={-1}
          style={{ width, height: (full && heights[url]) || height, opacity: url === ready || urls.length === 1 ? 1 : 0 }}
          onLoad={() => void loaded(url)}
        />
      ))}
    </div>
  )
})
