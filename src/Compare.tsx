import { useEffect, useRef, useState } from 'react'
import type { Placed } from './api'
import { ask } from './ask'
import { shortName } from './Layers'
import { Screen } from './Screen'

type Props = {
  screens: Placed[]
  js: (s: Placed) => boolean
  revisions: Record<string, number>
  onName: (file: string, kilde: string) => void
  onClose: () => void
}

/** Skærme side om side. De ruller sammen. */
export function Compare({ screens, js, revisions, onName, onClose }: Props) {
  const box = useRef<HTMLDivElement>(null)
  const [size, setSize] = useState({ width: 0, height: 0 })
  useEffect(() => {
    const look = new ResizeObserver(([e]) => setSize({ width: e.contentRect.width, height: e.contentRect.height }))
    look.observe(box.current!)
    return () => look.disconnect()
  }, [])
  const gap = 16
  const width = (size.width - gap * (screens.length + 1)) / screens.length
  const scales = screens.map((s) => Math.min(1, width / s.bredde))

  const scales_ = useRef(scales)
  scales_.current = scales
  useEffect(() => {
    const el = box.current!
    const wheel = (e: WheelEvent) => {
      e.preventDefault()
      const by = e.deltaY * (e.deltaMode === 1 ? 16 : 1)
      el.querySelectorAll('.column').forEach((c, i) => void ask(c.querySelector<HTMLIFrameElement>('iframe:last-of-type')?.contentWindow, 'scroll', { by: by / scales_.current[i] }, 1000).catch(() => {}))
    }
    el.addEventListener('wheel', wheel, { passive: false })
    return () => el.removeEventListener('wheel', wheel)
  }, [])

  return (
    <div className="compare" role="dialog" aria-label="Sammenlign skærme">
      <header><strong>Sammenlign</strong><span>Rul for at rulle dem alle sammen.</span><button onClick={onClose}>Luk (Esc)</button></header>
      <div className="columns" ref={box} style={{ gap, padding: `0 ${gap}px ${gap}px` }}>
        {width > 0 && screens.map((s, i) => (
          <div className="column" key={s.fil} style={{ width }}>
            <label><input defaultValue={s.kilde ?? ''} placeholder="Navn på AI'en" onBlur={(e) => { if (e.target.value.trim() !== (s.kilde ?? '')) onName(s.fil, e.target.value.trim()) }} onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur() }} /><small>{shortName(s.fil)}, {s.bredde} px bred</small></label>
            <div className="shot" style={{ width: s.bredde * scales[i] }}>
              <div style={{ transform: `scale(${scales[i]})`, transformOrigin: '0 0' }}>
                <Screen file={s.fil} x={0} y={0} width={s.bredde} height={Math.max(200, (size.height - 80) / scales[i])} js={js(s)} revision={revisions[s.fil] ?? 0} />
              </div>
            </div>
          </div>
        ))}
      </div>
    </div>
  )
}
