/** Taler med en skærm. Svarene er fremmed indhold og bliver kontrolleret, før de bruges. */

export type Box = { x: number; y: number; w: number; h: number }
export type FoundText = { text: string; /** Skrevet af JavaScript, så filens tekst bliver ikke vist. */ js: boolean; rect: Box; after: number | null; ordinal: number }
export type Found = {
  /** `i12` er starttag 12 i filen. `j3` findes kun, mens siden vises. */
  key: string
  id: number | null
  /** Det sidste nummer inde i elementet og det første efter det. */
  last: number
  next: number | null
  /** `fil`: står i HTML-filen. `js`: lavet af JavaScript. `flere`: samme kode er på siden flere gange. */
  origin: 'fil' | 'js' | 'flere' | 'usynlig'
  tag: string
  classes: string
  rect: Box
  color: string
  background: string
  styles: Record<string, string>
  texts: FoundText[]
}
/** Et lag: ét element på siden. */
export type Layer = { key: string; origin: Found['origin']; tag: string; name: string; text: string; kids: Layer[] }
export type Home = { mark: string; selector: string; count: number }
export type Winner = {
  from: 'regel' | 'element' | 'js' | 'js-css' | 'ukendt' | 'ingen'
  mark: string
  selector: string
  count: number
  important: boolean
  inherited: boolean
  id: number | null
}

const waiting = new Map<string, { from: Window; done: (data: unknown) => void }>()
addEventListener('message', (e) => {
  if (e.data?.sp !== 'svar' || typeof e.data.n !== 'string') return
  const question = waiting.get(e.data.n)
  // Kun den skærm, der blev spurgt, må svare.
  if (question && question.from === e.source) question.done(e.data.data)
})

export function ask(target: Window | null | undefined, type: string, data: Record<string, unknown> = {}, wait = 3000): Promise<unknown> {
  return new Promise((resolve, reject) => {
    if (!target) return reject('Skærmen er ikke klar.')
    const n = crypto.randomUUID()
    const timer = setTimeout(() => { waiting.delete(n); reject('Skærmen svarer ikke.') }, wait)
    waiting.set(n, { from: target, done: (answer) => { clearTimeout(timer); waiting.delete(n); resolve(answer) } })
    target.postMessage({ ...data, sp: 'spørg', n, type }, '*')
  })
}

const text = (v: unknown, most = 400) => (typeof v === 'string' ? v.slice(0, most) : '')
const count = (v: unknown) => (typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 ? v : null)
const number = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : 0)
const box = (v: unknown): Box => {
  const b = (v ?? {}) as Record<string, unknown>
  return { x: number(b.x), y: number(b.y), w: number(b.w), h: number(b.h) }
}

export const checkKey = (v: unknown) => (typeof v === 'string' && /^[ij]\d{1,7}$/.test(v) ? v : null)
export const checkChain = (v: unknown) => (Array.isArray(v) ? v.slice(0, 500).flatMap((k) => checkKey(k) ?? []) : [])

export function checkTree(v: unknown): Layer[] {
  let left = 4000
  const visit = (list: unknown, depth: number): Layer[] => (Array.isArray(list) && depth < 70 ? list : []).flatMap((n) => {
    const key = checkKey(n?.key)
    if (!key || left-- <= 0) return []
    const origin = ['fil', 'flere', 'usynlig'].includes(n.origin) ? n.origin : 'js'
    return [{ key, origin, tag: text(n.tag, 40), name: text(n.name, 60), text: text(n.text, 60), kids: visit(n.kids, depth + 1) }]
  })
  return visit(v, 0)
}

export function checkHome(v: unknown): Home | null {
  const h = v as Record<string, unknown> | null
  return h && typeof h.mark === 'string' && h.mark ? { mark: text(h.mark), selector: text(h.selector), count: count(h.count) ?? 0 } : null
}

export function checkFound(v: unknown): Found | null {
  if (!v || typeof v !== 'object') return null
  const f = v as Record<string, unknown>
  const id = count(f.id)
  const origin = ['fil', 'flere', 'usynlig'].includes(f.origin as string) ? (f.origin as Found['origin']) : 'js'
  const styles: Record<string, string> = {}
  if (f.styles && typeof f.styles === 'object') for (const [name, value] of Object.entries(f.styles).slice(0, 60)) styles[name.slice(0, 40)] = text(value)
  return {
    key: checkKey(f.key) ?? '', styles,
    id, last: count(f.last) ?? id ?? 0, next: count(f.next), origin: id === null && origin !== 'usynlig' ? 'js' : origin, tag: text(f.tag, 60), classes: text(f.classes), rect: box(f.rect), color: text(f.color, 80), background: text(f.background, 80),
    texts: (Array.isArray(f.texts) ? f.texts.slice(0, 200) : []).map((t) => ({ text: text(t?.text, 1e6), js: t?.js === true, rect: box(t?.rect), after: count(t?.after), ordinal: count(t?.ordinal) ?? 1e9 })),
  }
}

export const checkKeys = checkChain
export function checkRects(v: unknown): Map<string, Box> {
  return new Map((Array.isArray(v) ? v.slice(0, 500) : []).flatMap((r) => { const key = checkKey(r?.key); return key ? [[key, box(r.rect)] as const] : [] }))
}

/** Hvor noget skal ind: før, efter eller inde i et element. */
export type Target = { at: { id: number; last: number; next: number | null }; side: 'foer' | 'efter' | 'i'; line: Box | null; box: Box; same: boolean }
export function checkSpot(v: unknown): Target | null {
  const s = v as Record<string, unknown> | null
  const [id, last] = [count(s?.id), count(s?.last)]
  if (!s || id === null || last === null || !['foer', 'efter', 'i'].includes(s.side as string)) return null
  return { at: { id, last, next: count(s.next) }, side: s.side as Target['side'], line: s.line ? box(s.line) : null, box: box(s.box), same: s.same === true }
}

export type Nudge = { key: string; property: string; value: string }
export const checkNudges = (v: unknown): Nudge[] => (Array.isArray(v) ? v.slice(0, 2000) : []).flatMap((n) => {
  const key = checkKey(n?.key)
  return key && ['left', 'top', 'right', 'bottom'].includes(n.property) && /^-?\d{1,6}px$/.test(n.value) ? [{ key, property: n.property, value: n.value }] : []
})

/** Hvad der skete, da der blev trykket på en tekst for at skrive i den. */
export function checkWrite(v: unknown): { key: string; why: string; text: string } | null {
  const w = v as Record<string, unknown> | null
  const key = checkKey(w?.key)
  return w && key ? { key, why: text(w.why, 20), text: text(w.text) } : null
}

export type Written = { empty: boolean; list: { after: number | null; ordinal: number; shown: string; wanted: string; why: string }[]; cut: number[] }
export function checkWritten(v: unknown): Written | null {
  const w = v as Record<string, unknown> | null
  if (!w || !Array.isArray(w.list)) return null
  return {
    empty: w.empty === true,
    list: w.list.slice(0, 500).map((t) => ({ after: count(t?.after), ordinal: count(t?.ordinal) ?? 1e9, shown: text(t?.shown, 1e6), wanted: text(t?.wanted, 1e6), why: text(t?.why, 20) })),
    cut: (Array.isArray(w.cut) ? w.cut.slice(0, 200) : []).flatMap((id) => count(id) ?? []),
  }
}

export function checkWinner(v: unknown): Winner {
  const w = (v ?? {}) as Record<string, unknown>
  const from = ['regel', 'element', 'js', 'js-css', 'ingen'].includes(w.from as string) ? (w.from as Winner['from']) : 'ukendt'
  return { from, mark: text(w.mark), selector: text(w.selector), count: count(w.count) ?? 0, important: w.important === true, inherited: w.inherited === true, id: count(w.id) }
}
