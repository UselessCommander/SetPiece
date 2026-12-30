import type { Pick, Wish } from './api'
import { ask, checkWinner, type Found } from './ask'

export type Sel = { file: string; found: Found }

export const pickOf = (f: Found): Pick => ({ id: f.id!, last: f.last, next: f.next })
/** Som i filen, så det første kommer først. */
export const inOrder = (list: Sel[]) => [...list].sort((a, b) => (a.found.id ?? 0) - (b.found.id ?? 0))

/** Hvorfor elementerne ikke kan flyttes, kopieres eller slettes. */
export function whyNot(list: Sel[]): string | null {
  const bad = list.find((s) => s.found.origin !== 'fil' || s.found.id === null)
  if (!bad) return null
  return bad.found.origin === 'js' ? 'Elementet laves af sidens JS og kan kun ændres i koden.' : 'Den samme kode er på siden flere gange, så elementet kan kun ændres i koden.'
}

/**
 * Hvor en værdi skal skrives for hvert element. Rammer en regel netop de markerede og ingen andre, rettes reglen.
 * Ellers skrives den i elementets egen style.
 */
export async function wishes(file: string, target: Window | undefined, list: Found[], property: string, value: string): Promise<Wish[]> {
  const winners = await Promise.all(list.map(async (f) => checkWinner(await ask(target, 'winner', { key: f.key, property }))))
  const mine = (mark: string) => mark.slice(0, mark.lastIndexOf('|')) === file
  const covers = (i: number) => {
    const w = winners[i]
    return w.from === 'regel' && !w.inherited && mine(w.mark) && w.count === winners.filter((o) => o.mark === w.mark && o.from === 'regel' && !o.inherited).length
  }
  const used = new Set<string>()
  return list.flatMap((f, i) => {
    const w = winners[i]
    const mark = covers(i) ? w.mark : null
    if (mark && used.has(mark)) return []
    if (mark) used.add(mark)
    return [{ mark, id: f.id!, property, value, important: w.important && !w.inherited }]
  })
}
