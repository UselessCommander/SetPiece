import { useEffect, useRef, useState } from 'react'
import type { Placed } from './api'
import type { Layer } from './ask'
import { kind, layerName, pathTo } from './tree'

type Props = {
  screens: Placed[]
  trees: Record<string, Layer[]>
  chosen: string[]
  selected: { file: string; key: string } | null
  keys: string[]
  onScreen: (file: string, more: boolean) => void
  onLayer: (file: string, key: string, more: boolean) => void
}

export const shortName = (file: string) => file.replace(/^skaerme\//, '').replace(/\.html$/, '')

export function Layers({ screens, trees, chosen, selected, keys, onScreen, onLayer }: Props) {
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set())
  const list = useRef<HTMLDivElement>(null)

  // Vis altid det markerede.
  useEffect(() => {
    if (!selected) return
    const above = pathTo(trees[selected.file] ?? [], selected.key).slice(0, -1).map((l) => `${selected.file}|${l.key}`)
    setOpen((old) => new Set([...old, selected.file, ...above]))
    const timer = setTimeout(() => list.current?.querySelector('[aria-selected=true]')?.scrollIntoView({ block: 'nearest' }), 30)
    return () => clearTimeout(timer)
  }, [selected?.file, selected?.key])

  const toggle = (id: string) => setOpen((old) => { const next = new Set(old); if (!next.delete(id)) next.add(id); return next })
  const arrow = (id: string, any: boolean) => (any
    ? <button className="arrow" aria-label={open.has(id) ? 'Fold sammen' : 'Fold ud'} onClick={(e) => { e.stopPropagation(); toggle(id) }}>{open.has(id) ? '▾' : '▸'}</button>
    : <i className="arrow" />)

  const row = (file: string, layer: Layer, depth: number): React.ReactNode => {
    const id = `${file}|${layer.key}`
    const mine = selected?.file === file && keys.includes(layer.key)
    return (
      <div key={layer.key}>
        <div role="treeitem" aria-selected={mine} className="layer" style={{ paddingLeft: 8 + depth * 14 }} onClick={(e) => onLayer(file, layer.key, e.shiftKey || e.metaKey || e.ctrlKey)}>
          {arrow(id, layer.kids.length > 0)}
          <span className="what">{kind(layer.tag)}</span>
          <span className="title">{layerName(layer) === kind(layer.tag) ? '' : layerName(layer)}</span>
          {layer.origin === 'js' && <em>JS</em>}
        </div>
        {open.has(id) && layer.kids.map((k) => row(file, k, depth + 1))}
      </div>
    )
  }

  return (
    <nav className="layers" ref={list} role="tree" aria-label="Skærme og lag">
      <h2>Skærme</h2>
      {screens.map((s) => (
        <div key={s.fil}>
          <div role="treeitem" aria-selected={chosen.includes(s.fil)} className="layer of-screen" onClick={(e) => onScreen(s.fil, e.shiftKey)}>
            {arrow(s.fil, !!trees[s.fil]?.length)}
            <span className="title">{shortName(s.fil)}</span>
            {s.js === false && <em>JS fra</em>}
          </div>
          {open.has(s.fil) && trees[s.fil]?.map((l) => row(s.fil, l, 1))}
        </div>
      ))}
    </nav>
  )
}
