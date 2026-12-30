import type { Layer } from './ask'

const KINDS: Record<string, string> = {
  a: 'Link', button: 'Knap', img: 'Billede', picture: 'Billede', svg: 'Ikon', video: 'Video', canvas: 'Tegneflade', iframe: 'Indlejret side',
  p: 'Tekst', span: 'Tekst', strong: 'Fed tekst', b: 'Fed tekst', em: 'Kursiv', i: 'Kursiv', small: 'Lille tekst', label: 'Feltnavn',
  ul: 'Liste', ol: 'Liste', li: 'Punkt', nav: 'Menu', header: 'Top', footer: 'Bund', main: 'Indhold', section: 'Sektion', article: 'Artikel', aside: 'Sidespalte',
  form: 'Formular', input: 'Felt', textarea: 'Tekstfelt', select: 'Valgliste', option: 'Valg', table: 'Tabel', thead: 'Tabeltop', tbody: 'Tabelindhold', tr: 'Række', td: 'Celle', th: 'Overskriftscelle', hr: 'Streg',
}
export const kind = (tag: string) => (/^h[1-6]$/.test(tag) ? 'Overskrift' : KINDS[tag] ?? 'Boks')

/** Et navn, der er til at læse: teksten, hvis der er en, ellers id eller klasse. */
export const layerName = (l: { tag: string; name: string; text: string }) => l.text || l.name || kind(l.tag)

/** Vejen ned til laget, med laget selv til sidst. */
export function pathTo(tree: Layer[], key: string): Layer[] {
  for (const layer of tree) {
    if (layer.key === key) return [layer]
    const below = pathTo(layer.kids, key)
    if (below.length) return [layer, ...below]
  }
  return []
}

/**
 * Hvilket lag et klik rammer. Som i Figma: først det yderste, og derefter søskende til det, der er markeret.
 * `inderst` rammer det inderste, og `dobbelt` går ét lag dybere. `null` er selve skærmen.
 */
export function choose(tree: Layer[], chain: string[], selected: string | null, how: 'enkelt' | 'dobbelt' | 'inderst'): string | null {
  const path = pathTo(tree, [...chain].reverse().find((k) => pathTo(tree, k).length) ?? '')
  if (!path.length) return null
  if (how === 'inderst') return path.at(-1)!.key
  // Er kassen bare pakket om det hele, springes den over, så klikket rammer sektionerne i den.
  const wraps = (l: Layer, beside: Layer[]) => beside.length === 1 || (l.kids.length > 1 && (l.tag === 'main' || /^(root|app|__next|page|wrapper)$/i.test(l.name)))
  let first = 0
  while (first < path.length - 1 && wraps(path[first], first ? path[first - 1].kids : tree)) first++
  if (path.length === 1 && path[0].tag === 'body') return null
  const current = selected ? pathTo(tree, selected) : []
  const at = path.findIndex((l) => l.key === selected)
  if (how === 'dobbelt' && at >= 0) return path[Math.min(at + 1, path.length - 1)].key
  let shared = 0
  while (shared < current.length - 1 && path[shared]?.key === current[shared].key) shared++
  return path[Math.min(Math.max(shared, at >= 0 ? at : first), path.length - 1)].key
}
