import type { Connection, Links, Placed, ProtoLink } from './api'

export const EMPTY: Connection = { udloeser: 'klik', handling: 'gaa-til', maal: '', tast: '', pause: '', overgang: '', retning: '', varighed: '', easing: '', plads: '' }
export const TRIGGERS = [['klik', 'Klik'], ['hover', 'Musen over'], ['tryk', 'Tryk ned'], ['tast', 'Tast'], ['pause', 'Efter en pause'], ['scroll', 'Rullet frem']] as const
export const ACTIONS = [['gaa-til', 'Gå til'], ['tilbage', 'Tilbage'], ['aabn-overlay', 'Åbn overlay'], ['luk-overlay', 'Luk overlay'], ['scroll-til', 'Rul til'], ['aabn-link', 'Åbn link'], ['koer-js', 'Kør JS']] as const
export const MOVES = [['', 'Ingen'], ['oploes', 'Opløs'], ['glid', 'Glid ind over'], ['skub', 'Skub']] as const
export const SIDES = [['', 'Fra højre'], ['venstre', 'Fra venstre'], ['op', 'Nedefra'], ['ned', 'Oppefra']] as const
export const EASINGS = [['', 'Blød slutning'], ['ease-in', 'Blød start'], ['ease-in-out', 'Blød i begge ender'], ['linear', 'Jævn']] as const
export const PLACES = [['', 'Midt på'], ['bund', 'I bunden'], ['top', 'I toppen'], ['hoejre', 'I højre side'], ['venstre', 'I venstre side']] as const

export const name = (list: readonly (readonly [string, string])[], id: string) => list.find(([k]) => k === id)?.[1] ?? id
export const nameOf = (file: string) => file.replace(/^skaerme\//, '').replace(/\.html$/, '')

/** Kan forbindelsen gemmes, eller mangler der noget? */
export function complete(c: Connection) {
  if (c.udloeser === 'tast' && !c.tast) return false
  if (c.handling === 'tilbage' || c.handling === 'luk-overlay') return true
  if (c.handling === 'aabn-link') return /^(https?:\/\/|mailto:|tel:)./i.test(c.maal)
  return !!c.maal.trim()
}

/** Forløbene: de skærme, der er startpunkter. Er der ingen, begynder prototypen på den første skærm. */
export function flows(screens: Placed[]) {
  const starts = screens.filter((s) => s.start)
  const first = [...screens].sort((a, b) => a.x - b.x || a.y - b.y)[0]
  return starts.length ? starts.map((s) => ({ file: s.fil, name: s.start! })) : first ? [{ file: first.fil, name: 'Hele prototypen' }] : []
}

export type Problem = { file: string; id: number | null; what: string; why: string }
/** Knapper og links uden mål, skærme uden vej ind og skærme uden vej tilbage. `busy` er elementer, som sidens egen JS lytter på. */
export function check(screens: Placed[], all: Record<string, Links>, busy: ReadonlySet<string>): Problem[] {
  const out: Problem[] = []
  const starts = flows(screens).map((f) => f.file)
  const ways = new Map<string, ProtoLink[]>(screens.map((s) => [s.fil, all[s.fil]?.links ?? []]))
  const label = (l: { tekst: string; tag: string }) => l.tekst || `<${l.tag}>`
  for (const s of screens) {
    const mine = all[s.fil]
    if (!mine) continue
    for (const l of mine.links) {
      if ((l.handling === 'gaa-til' || l.handling === 'aabn-overlay') && !l.fil) out.push({ file: s.fil, id: l.id, what: label(l), why: l.maal ? `peger på skærmen ${l.maal}, som ikke findes` : 'mangler et mål' })
      if (l.handling === 'scroll-til' && l.maal !== '#top' && !mine.ankre.some((a) => `#${a.navn}` === l.maal)) out.push({ file: s.fil, id: l.id, what: label(l), why: `ruller til ${l.maal}, som ikke findes på skærmen` })
    }
    for (const l of mine.loese) if (l.peger || !busy.has(`${s.fil}|${l.id}`)) out.push({ file: s.fil, id: l.id, what: label(l), why: l.peger ? `peger på ${l.peger}, som ikke findes` : 'mangler et mål' })
  }
  if (screens.length < 2) return out
  const next = (file: string) => (ways.get(file) ?? []).flatMap((l) => l.fil ?? [])
  const reach = (from: string[]) => {
    const seen = new Set(from)
    for (const file of seen) for (const f of next(file)) seen.add(f)
    return seen
  }
  const inside = reach(starts)
  for (const s of screens) {
    if (!inside.has(s.fil)) { out.push({ file: s.fil, id: null, what: nameOf(s.fil), why: 'har ingen vej ind' }); continue }
    if (starts.includes(s.fil)) continue
    const entries = [...ways.values()].flat().filter((l) => l.fil === s.fil)
    const onlyOverlay = entries.every((l) => l.handling === 'aabn-overlay')
    const back = [...reach([s.fil])].some((f) => starts.includes(f) || ways.get(f)?.some((l) => l.handling === 'tilbage'))
    if (!onlyOverlay && !back) out.push({ file: s.fil, id: null, what: nameOf(s.fil), why: 'har ingen vej tilbage' })
  }
  return out
}
