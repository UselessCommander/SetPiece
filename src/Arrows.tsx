import { forwardRef, useImperativeHandle, useRef } from 'react'
import type { Links, Placed } from './api'
import type { Box } from './ask'
import { name, TRIGGERS } from './links'
import type { View } from './view'

export type ArrowsHandle = { draw: (view: View, screens: Placed[]) => void }
type Props = { links: Record<string, Links>; rects: Record<string, Map<string, Box>>; selected: string | null; onPick: (file: string, id: number, whole: boolean) => void }

type Point = { x: number; y: number }
/** En blød pil fra kanten af det ene til kanten af det andet. */
export function curve(from: Box, to: Box | Point): string {
  const target = 'w' in to ? to : { ...to, w: 0, h: 0 }
  const right = target.x + target.w / 2 >= from.x + from.w / 2
  const a = { x: right ? from.x + from.w : from.x, y: from.y + from.h / 2 }
  // Høje skærme rammes i toppen, så pilen ikke ender langt nede.
  const b = { x: right ? target.x : target.x + target.w, y: target.y + Math.min(target.h / 2, target.w * 0.3 || target.h / 2) }
  const pull = Math.max(30, Math.abs(b.x - a.x) / 2) * (right ? 1 : -1)
  const tip = right ? -7 : 7
  return `M${a.x} ${a.y}C${a.x + pull} ${a.y} ${b.x - pull} ${b.y} ${b.x} ${b.y}m${tip} -5l${-tip} 5l${tip} 5`
}

/** Pilene ligger oven på lærredet og bliver flyttet uden om React, når det zoomes. */
export const Arrows = forwardRef<ArrowsHandle, Props>(function Arrows({ links, rects, selected, onPick }, handle) {
  const svg = useRef<SVGSVGElement>(null)
  const list = Object.entries(links).flatMap(([file, l]) => l.links.filter((x) => x.fil && x.fil !== file).map((x) => ({ file, link: x, whole: x.id === l.body, key: `${file}|${x.id}` })))
  const latest = useRef({ list, rects })
  latest.current = { list, rects }
  useImperativeHandle(handle, () => ({
    draw({ x, y, z }, screens) {
      const at = new Map(screens.map((s) => [s.fil, s]))
      const paths = svg.current?.children
      latest.current.list.forEach(({ file, link, whole }, i) => {
        const [s, t] = [at.get(file), at.get(link.fil!)]
        const r = whole && s ? { x: 0, y: 0, w: s.bredde, h: Math.min(s.hoejde, 800) } : latest.current.rects[file]?.get(`i${link.id}`)
        const group = paths?.[i] as SVGGElement | undefined
        if (!group) return
        // Det, der ikke kan ses på skærmen, fx en skjult menu, får ingen pil.
        const seen = s && t && r && r.w > 0 && r.h > 0 && r.x < s.bredde && r.x + r.w > 0 && r.y < s.hoejde && r.y + r.h > 0
        group.style.display = seen ? '' : 'none'
        if (!seen) return
        const d = curve({ x: x + (s.x + r.x) * z, y: y + (s.y + r.y) * z, w: r.w * z, h: r.h * z }, { x: x + t.x * z, y: y + t.y * z, w: t.bredde * z, h: t.hoejde * z })
        for (const path of group.children) path.setAttribute('d', d)
      })
    },
  }), [])
  return (
    <svg className="arrows" ref={svg} aria-label="Forbindelser">
      {list.map(({ file, link, whole, key }) => (
        <g key={key} data-on={selected === key} data-overlay={link.handling === 'aabn-overlay'} onPointerDown={(e) => { if (e.button) return; e.stopPropagation(); onPick(file, link.id, whole) }}>
          <path className="grip"><title>{`${name(TRIGGERS, link.udloeser)}: ${link.tekst || 'hele skærmen'} til ${link.maal}`}</title></path>
          <path />
        </g>
      ))}
    </svg>
  )
})
