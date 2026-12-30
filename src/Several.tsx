import { useState } from 'react'
import { type After, api } from './api'
import { Value } from './Design'
import { type Sel, whyNot, wishes } from './selection'

const FIELDS: [string, string, [string, string][]][] = [
  ['Farver', '', [['color', 'Tekst'], ['background-color', 'Baggrund']]],
  ['Størrelse', 'pair', [['width', 'Bredde'], ['height', 'Højde']]],
  ['Luft indeni', 'sides', [['padding-top', 'oppe'], ['padding-right', 'højre'], ['padding-bottom', 'nede'], ['padding-left', 'venstre']]],
  ['Luft udenom', 'sides', [['margin-top', 'oppe'], ['margin-right', 'højre'], ['margin-bottom', 'nede'], ['margin-left', 'venstre']]],
  ['Skrift', 'pair', [['font-size', 'Størrelse'], ['font-weight', 'Tykkelse']]],
  ['Hjørner', '', [['border-radius', 'Runding']]],
]

/** Felter for alle markerede elementer på én gang. */
export function Several({ list, target, run }: { list: Sel[]; target?: Window; run: (work: Promise<After | null>) => Promise<void> }) {
  const [saving, setSaving] = useState(false)
  const why = whyNot(list)
  if (why) return <p className="note">{why}</p>
  const { file } = list[0]
  const found = list.map((s) => s.found)
  const save = (property: string, value: string) => {
    setSaving(true)
    void run(wishes(file, target, found, property, value).then((w) => api.styles(file, w, 'Ret stil'))).finally(() => setSaving(false))
  }
  return FIELDS.map(([title, look, fields]) => (
    <fieldset key={title} className={look}>
      <legend>{title}</legend>
      {fields.map(([property, label]) => {
        const values = new Set(found.map((f) => f.styles[property] ?? ''))
        return <Value key={property} label={label} property={property} shown={values.size === 1 ? [...values][0] : ''} mixed={values.size > 1} sources={[]} ready={!saving} onSave={save} onVariable={() => {}} />
      })}
    </fieldset>
  ))
}
