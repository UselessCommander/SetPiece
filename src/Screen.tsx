import { memo, useEffect, useRef, useState } from 'react'
import { api, type Placed } from './api'
import { ask } from './ask'

type Props = {
  placed: Placed
  js: boolean
  /** Tæller op, når filen er ændret. */
  revision: number
  onWindow: (file: string, window: Window | null) => void
  onLoaded: (file: string) => void
  onStuck: (file: string) => void
}

/** Én skærm i sin rigtige størrelse. Den nye udgave indlæses bag den gamle, så intet blinker. */
export const Screen = memo(function Screen({ placed, js, revision, onWindow, onLoaded, onStuck }: Props) {
  const [urls, setUrls] = useState<string[]>([])
  const [ready, setReady] = useState('')
  const frames = useRef(new Map<string, HTMLIFrameElement>())
  const { fil: file } = placed

  useEffect(() => {
    let gone = false
    void api.url(file, js).then((url) => { if (!gone) setUrls((old) => [...old.slice(-1), url]) })
    return () => { gone = true }
  }, [file, js, revision])

  const loaded = (url: string) => {
    if (url !== urls.at(-1)) return
    setReady(url)
    urls.filter((u) => u !== url).forEach((u) => void api.closed(u))
    setUrls([url])
    onWindow(file, frames.current.get(url)?.contentWindow ?? null)
    onLoaded(file)
  }

  // Kører skærmen i sin egen proces, fryser den alene. Så opdager vi det her.
  useEffect(() => {
    if (!ready || !js) return
    const timer = setInterval(() => {
      ask(frames.current.get(ready)?.contentWindow, 'ping', {}, 5000).catch((e) => { if (frames.current.has(ready)) onStuck(file); void e })
    }, 6000)
    return () => clearInterval(timer)
  }, [ready, js, file, onStuck])

  return (
    <div className="screen" data-file={file} style={{ left: placed.x, top: placed.y, width: placed.bredde, height: placed.hoejde }}>
      {urls.map((url) => (
        <iframe
          key={url}
          ref={(el) => { if (el) frames.current.set(url, el); else frames.current.delete(url) }}
          src={url}
          title={file}
          // Aldrig allow-same-origin: så kunne en skærm nå appen.
          sandbox="allow-scripts"
          tabIndex={-1}
          style={{ width: placed.bredde, height: placed.hoejde, opacity: url === ready || urls.length === 1 ? 1 : 0 }}
          onLoad={() => loaded(url)}
        />
      ))}
    </div>
  )
})
