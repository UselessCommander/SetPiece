import { memo, useEffect, useRef, useState } from 'react'
import { api } from './api'
import { ask } from './ask'

type Props = {
  file: string
  x: number
  y: number
  width: number
  height: number
  js: boolean
  /** Tæller op, når filen er ændret. */
  revision: number
  onLoaded?: (file: string, window: Window) => void
  onStuck?: (file: string) => void
}

/** Én skærm i sin rigtige størrelse. Den nye udgave indlæses bag den gamle, så intet blinker. */
export const Screen = memo(function Screen({ file, x, y, width, height, js, revision, onLoaded, onStuck }: Props) {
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
    if (url !== newest.current || !next || shown.current === url) return
    // Bliv samme sted på siden.
    const old = frames.current.get(shown.current)?.contentWindow
    if (old) {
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
    <div className="screen" data-file={file} style={{ left: x, top: y, width, height }}>
      {urls.map((url) => (
        <iframe
          key={url}
          ref={(el) => { if (el) frames.current.set(url, el); else frames.current.delete(url) }}
          src={url}
          title={file}
          // Aldrig allow-same-origin: så kunne en skærm nå appen.
          sandbox="allow-scripts"
          tabIndex={-1}
          style={{ width, height, opacity: url === ready || urls.length === 1 ? 1 : 0 }}
          onLoad={() => void loaded(url)}
        />
      ))}
    </div>
  )
})
