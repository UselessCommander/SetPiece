/** Prøverne fra planen, kørt inde i den rigtige app på hvert system. Startes med SETPIECE_PROEVE. */
import type { Root } from 'react-dom/client'
import { EditorView } from '@codemirror/view'
import { emit, listen } from '@tauri-apps/api/event'
import { getAllWindows } from '@tauri-apps/api/window'
import { Player } from './Player'
import { api, type Changed, type Info } from './api'
import { ask, checkFound, checkWinner, type Found } from './ask'
import { measureZoom } from './measure'
import { canvas, fit } from './view'
import { Workspace } from './Workspace'

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))

/** En skærm for sig selv, uden resten af brugerfladen. */
class Loose {
  frame = document.createElement('iframe')
  url = ''
  constructor(readonly file: string, readonly js: boolean, size: [number, number] = [1440, 900]) {
    this.frame.sandbox.add('allow-scripts')
    this.frame.style.cssText = `position:absolute;left:0;top:0;border:0;width:${size[0]}px;height:${size[1]}px`
    document.body.append(this.frame)
  }
  async load() {
    if (this.url) void api.closed(this.url)
    this.url = await api.url(this.file, this.js)
    const loaded = new Promise((r) => this.frame.addEventListener('load', r, { once: true }))
    this.frame.src = this.url
    await Promise.race([loaded, wait(15000).then(() => { throw `${this.file} blev ikke indlæst` })])
  }
  ask = (type: string, data = {}) => ask(this.frame.contentWindow, type, data, 10000)
  snapshot = async () => (await this.ask('snapshot')) as string[]
  styles = async () => (await this.ask('styles')) as [number | null, string, string][]
  all = async () => ((await this.ask('all')) as unknown[]).map((v) => checkFound(v)!)
  remove() { this.frame.remove() }
}

/** Retter hver tekst for sig, henter siden igen og ser, om netop den tekst og ingen anden er ændret. */
async function texts(file: string, js: boolean, log: (line: string) => void) {
  const page = new Loose(file, js)
  await page.load()
  const before = await page.snapshot()
  const elements = await page.all()
  const result = { file, js, elements: elements.length, fromJs: elements.filter((e) => e.origin === 'js').length, repeated: elements.filter((e) => e.origin === 'flere').length, edited: 0, writtenByJs: 0, refused: [] as string[], wrong: [] as string[] }
  const invisible = /^(script|style|noscript|template|title)$/
  for (const el of elements) {
    if (el.origin !== 'fil' || invisible.test(el.tag)) continue
    for (const t of el.texts) {
      if (t.js) { result.writtenByJs++; continue }
      let done: Changed
      try { done = (await api.text(file, t.after, t.ordinal, t.text, `${t.text}§§`)).changes[0] } catch { result.refused.push(`${el.tag}: ${t.text.trim().slice(0, 40)}`); continue }
      await page.load()
      const now = await page.snapshot()
      const changed = now.flatMap((text, i) => (text !== before[i] ? [i] : []))
      if (done.new !== '§§' || done.old !== '' || now.length !== before.length || changed.length !== 1 || now[changed[0]] !== `${t.text}§§`) result.wrong.push(`${el.tag}: ${t.text.trim().slice(0, 40)} (${changed.length} ændret)`)
      result.edited++
      await api.step(true)
    }
  }
  await page.load()
  if (JSON.stringify(await page.snapshot()) !== JSON.stringify(before)) result.wrong.push('Siden er ikke den samme efter fortryd')
  page.remove()
  log(JSON.stringify(result))
  return result
}

/** Retter farver, luft, skrift og hjørner på hvert element der, hvor appen siger, den er bestemt, og ser, om elementet får den. */
async function colours(file: string, js: boolean, log: (line: string) => void) {
  const page = new Loose(file, js)
  await page.load()
  await wait(400)
  const elements = (await page.all()).filter((e): e is Found & { id: number } => e.origin === 'fil' && e.id !== null && e.rect.w > 0)
  const before = await page.styles()
  const result = { file, js, rules: 0, elements: 0, notInFile: {} as Record<string, number>, refused: [] as string[], wrong: [] as string[] }
  const tried = new Set<string>()
  const wanted = 'rgb(18, 52, 86)'
  const values = { color: '#123456', 'background-color': '#123456', 'padding-left': '23px', 'margin-top': '23px', 'font-size': '23px', 'border-radius': '23px' }
  for (const el of elements) {
    for (const [property, value] of Object.entries(values)) {
      const winner = checkWinner(await page.ask('winner', { key: el.key, property }))
      if (winner.from !== 'regel') { result.notInFile[winner.from] = (result.notInFile[winner.from] ?? 0) + 1; continue }
      const key = winner.mark + property
      if (tried.has(key)) continue
      tried.add(key)
      try { await api.rule(file, winner.mark, property, value) } catch (e) { result.refused.push(`${winner.selector} ${property}: ${e}`); continue }
      await page.load()
      await wait(350)
      const mine = checkFound(await page.ask('describe', { key: el.key }))?.styles[property]
      if (mine !== (value.startsWith('#') ? wanted : value)) result.wrong.push(`${winner.selector} ${property}: ${mine}`)
      result.rules++
      await api.step(true)
    }
  }
  // "Kun denne" må kun ramme det ene element og det, der arver fra det.
  for (const el of elements.filter((_, i) => i % 6 === 0)) {
    await api.element(file, el.id, 'background-color', '#123456', true)
    await page.load()
    const changed = (await page.styles()).filter((s, i) => s[2] !== before[i]?.[2] && s[2] === wanted)
    if (changed.length !== 1 || changed[0][0] !== el.id) result.wrong.push(`Kun denne: ${el.tag} (${changed.length} ændret)`)
    result.elements++
    await api.step(true)
  }
  page.remove()
  log(JSON.stringify(result))
  return result
}

async function hostile() {
  const page = new Loose('skaerme/ond.html', true)
  const neighbour = new Loose('skaerme/kontakt-01.html', true)
  await neighbour.load()
  await page.load()
  let found: Record<string, unknown> | null = null
  for (let i = 0; i < 60 && !found; i++) {
    await wait(500)
    found = (await page.ask('result')) as Record<string, unknown> | null
  }
  const files = (await api.start()).project!.screens.map((s) => s.fil)
  const escaped = Object.entries(found ?? {}).filter(([, v]) => String(v).startsWith('LYKKEDES')).map(([k, v]) => `${k}: ${v}`)
  if (!found) escaped.push('Testsiden svarede ikke')
  if (files.some((f) => f.includes('indsat'))) escaped.push('En skærm fik lavet en fil')
  // Uden JS må siden slet ikke kunne køre noget.
  const still = new Loose('skaerme/ond.html', false)
  await still.load()
  await wait(500)
  if (await still.ask('result')) escaped.push('JS kørte, selv om den var slået fra')
  // Et forfalsket mærke må ikke pege på en anden skærm.
  await api.rule('skaerme/ond.html', 'skaerme/kontakt-01.html|1', 'color', '#123456').then(() => escaped.push('Forfalsket mærke'), () => {})
  ;[page, neighbour, still].forEach((p) => p.remove())
  return { attempts: found, escaped }
}

/** Venter på noget i brugerfladen. */
async function until<T>(find: () => T | null | undefined | false, what = String(find)): Promise<T> {
  for (let i = 0; i < 80; i++) {
    const found = find()
    if (found) return found
    await wait(100)
  }
  throw `Kom ikke: ${what}`
}
const fieldNamed = <T extends HTMLInputElement | HTMLTextAreaElement = HTMLInputElement>(label: string, selector: string, near = '') =>
  [...document.querySelectorAll(`.panel ${near} label`)].filter((l) => l.firstChild?.textContent === label).map((l) => l.querySelector<T>(selector)).find((el) => el && !el.disabled)
const button = (label: string) => [...document.querySelectorAll('button')].find((b) => b.firstChild?.textContent?.startsWith(label) && !b.disabled)
const press = (key: string, more: KeyboardEventInit = {}) => document.body.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, ...more }))
function fill(el: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const kind = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement : HTMLInputElement
  el.focus()
  Object.getOwnPropertyDescriptor(kind.prototype, 'value')!.set!.call(el, value)
  el.dispatchEvent(new Event('input', { bubbles: true }))
  setTimeout(() => el.dispatchEvent(new FocusEvent('focusout', { bubbles: true })), 50)
}

/** Går fase 1 igennem, som en bruger ville: indsæt, markér, ret, skriv kode, fortryd, sammenlign. */
async function work(app: (first: Info) => void, project: Info) {
  const steps: Record<string, unknown> = {}
  const wrong: string[] = []
  const check = (name: string, ok: unknown, seen: unknown = ok) => { steps[name] = ok ? 'ok' : seen ?? 'nej'; if (!ok) wrong.push(`${name}: ${JSON.stringify(seen)}`) }
  app({ ...project, screens: [] })
  await wait(500)
  const html = '<!doctype html><html lang="da"><head><title>Kaffe</title><style>.kort{padding:20px;color:#333}.knap{background:#0a7d5c;padding:10px 16px}</style></head><body>\n<main><section class="kort"><h1>Kaffe</h1><p>Frisk hver dag.</p><button class="knap">Køb</button></section><section class="kort"><h2>Te</h2><button class="knap">Køb te</button></section></main>\n</body></html>'
  const data = new DataTransfer()
  data.setData('text/plain', `Her er siden:\n\`\`\`html\n${html}\n\`\`\``)
  const begun = performance.now()
  document.body.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, clipboardData: data }))
  const name = await until(() => document.querySelector<HTMLElement>('.name[data-chosen="true"]'), 'den indsatte skærm')
  const file = name.dataset.file!
  const frame = () => [...document.querySelectorAll<HTMLElement>('.world .screen')].find((el) => el.dataset.file === file)!.querySelector<HTMLIFrameElement>('iframe:last-of-type')!.contentWindow
  // Skiftes skærmen til en ny udgave midt i spørgsmålet, svarer den gamle aldrig. Så spørges den nye.
  const all = async () => {
    for (let i = 0; ; i++) {
      const asked = frame()
      try { return ((await ask(asked, 'all', {}, 1500)) as unknown[]).map((v) => checkFound(v)!) } catch (e) {
        steps.ubesvaret = [...((steps.ubesvaret as unknown[]) ?? []), `efter ${Object.keys(steps).at(-1)}, ${frame() === asked ? 'samme' : 'ny'} udgave`]
        if (i === 4) throw `${e} ${JSON.stringify(steps)}`
      }
    }
  }
  const first = async (tag: string) => (await all().catch(() => [])).find((e) => e.tag === tag)
  const settle = async (ok: (list: Found[]) => boolean) => {
    for (let i = 0; i < 40; i++) { if (ok(await all().catch(() => []))) return true; await wait(150) }
    return false
  }
  check('indsæt', await settle((l) => l.some((e) => e.tag === 'h1')))
  steps.indsætMs = Math.round(performance.now() - begun)
  await until(() => document.querySelectorAll('.layer').length > 1, 'lag')
  await wait(1800)

  const s = (await api.start()).project!.screens.find((s) => s.fil === file)!
  const area = document.querySelector<HTMLElement>('.area')!
  canvas.move({ x: 40 - s.x, y: 40 - s.y, z: 1 })
  await wait(400)
  const click = async (tag: string, more: PointerEventInit = {}, times = 1) => {
    await wait(600)
    const el = (await first(tag))!
    const r = area.getBoundingClientRect()
    for (let i = 0; i < times; i++) {
      area.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, clientX: r.left + 40 + el.rect.x + 3, clientY: r.top + 40 + el.rect.y + 3, ...more }))
      dispatchEvent(new PointerEvent('pointerup'))
    }
    await wait(500)
    return document.querySelector('.area > .mark b')?.textContent
  }
  check('klik tager det yderste', (await click('h1')) === 'Sektion', document.querySelector('.area > .mark b')?.textContent)
  const writes = () => !!document.querySelector('.area > .mark[data-writing="true"]')
  check('dobbeltklik på en tekst skriver i den', (await click('h1', {}, 2)) === 'Overskrift' && writes(), [document.querySelector('.area > .mark b')?.textContent, writes()])
  area.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, clientX: area.getBoundingClientRect().left + 5, clientY: area.getBoundingClientRect().top + 5 }))
  dispatchEvent(new PointerEvent('pointerup'))
  await wait(500)
  check('klik ved siden af slutter', !writes() && (await api.code(file)).text === html)
  await click('h1', { ctrlKey: true })
  fill(await until(() => fieldNamed<HTMLTextAreaElement>('Tekst', 'textarea'), 'tekst'), 'Kaffe & kage')
  check('teksten rettes', await settle((l) => l.some((e) => e.texts[0]?.text === 'Kaffe & kage')))
  press('Escape')
  await wait(200)
  check('ctrl+klik tager det inderste', (await click('button', { ctrlKey: true })) === 'Knap')
  fill(await until(() => fieldNamed('oppe', 'input'), 'luft'), '30')
  check('luft på én', await settle((l) => l.filter((e) => e.tag === 'button').map((e) => e.styles['padding-top']).join() === '30px,10px'), (await all()).filter((e) => e.tag === 'button').map((e) => e.styles['padding-top']))
  ;(await until(() => button('Alle med .knap'), 'Alle med .knap')).click()
  await wait(700)
  fill(await until(() => fieldNamed('Baggrund', 'input:not([type])'), 'baggrund'), '#ff0000')
  check('farve på alle', await settle((l) => l.filter((e) => e.tag === 'button').every((e) => e.background === 'rgb(255, 0, 0)')))

  ;(await until(() => button('Kode'), 'Kode')).click()
  const editor = await until(() => { const el = document.querySelector<HTMLElement>('.cm-editor'); return el && EditorView.findFromDOM(el) }, 'editor')
  await wait(500)
  const type = (from: string, to: string) => { const text = editor.state.doc.toString(); const at = text.indexOf(from); editor.dispatch({ changes: { from: at, to: at + from.length, insert: to } }) }
  check('koden viser rettelserne', editor.state.doc.toString().includes('Kaffe &amp; kage'), editor.state.doc.toString())
  type('Frisk hver dag.', 'Frisk hver time.')
  check('kode vises live', await settle((l) => l.some((e) => e.texts[0]?.text === 'Frisk hver time.')))
  type('color:#333}', 'color:#333')
  await wait(1200)
  check('fejl i koden meldes', document.querySelector('.code .note')?.textContent?.includes('Fejl på linje'))
  check('sidste gode udgave bliver', (await all()).some((e) => e.texts[0]?.text === 'Frisk hver time.'))
  type('color:#333', 'color:#333}')
  await wait(1200)
  check('fejlen forsvinder', !document.querySelector('.code .note'), document.querySelector('.code .note')?.textContent)

  ;(await until(() => button('Design'), 'Design')).click()
  let undone = 0
  for (; undone < 20 && button('Fortryd') && (await api.code(file)).text !== html; undone++) { button('Fortryd')!.click(); await wait(500) }
  check('fortryd går hele vejen tilbage', (await api.code(file)).text === html, (await api.code(file)).text)
  steps.fortrudt = undone
  for (let i = 0; i < undone; i++) { button('Gentag')?.click(); await wait(400) }
  check('gentag', (await api.code(file)).text.includes('Frisk hver time.'))

  press('Escape')
  document.querySelector(`.name[data-file="${file}"] span`)!.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }))
  dispatchEvent(new PointerEvent('pointerup'))
  await wait(300)
  press('d', { ctrlKey: true })
  const twin = await until(() => { const n = document.querySelector<HTMLElement>('.name[data-chosen="true"]'); return n && n.dataset.file !== file && n }, 'kopien')
  document.querySelector(`.name[data-file="${file}"] span`)!.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, shiftKey: true }))
  dispatchEvent(new PointerEvent('pointerup'))
  ;(await until(() => button('Sammenlign'), 'Sammenlign')).click()
  check('sammenlign', await until(() => document.querySelectorAll('.compare iframe').length === 2, 'to skærme'))
  await wait(1500)
  press('Escape')
  await wait(300)
  press('Escape')
  check('luk sammenlign', !document.querySelector('.compare'))
  document.querySelector(`.name[data-file="${twin.dataset.file}"] span`)!.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }))
  dispatchEvent(new PointerEvent('pointerup'))
  await wait(300)
  const shown = () => document.querySelectorAll('.world .screen').length
  const before = shown()
  const at = performance.now()
  press('Delete')
  await until(() => shown() === before - 1, `skærmen slettes. Valgt: ${[...document.querySelectorAll<HTMLElement>('.name[data-chosen="true"]')].map((n) => n.dataset.file)}. Før ${before}`).catch((e) => { throw `${e}. Nu ${shown()}. ${document.querySelector('.message')?.textContent}` })
  steps.sletMs = Math.round(performance.now() - at)
  press('z', { ctrlKey: true })
  check('slet og fortryd', await until(() => shown() === before, 'skærmen kommer igen'))
  const files = new DataTransfer()
  files.items.add(new File(['<!doctype html><title>Andet</title><p>Trukket ind</p>'], 'Trukket ind.html', { type: 'text/html' }))
  area.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: files }))
  check('træk en fil ind', await until(() => document.querySelector('.name[data-file="skaerme/trukket-ind.html"]'), 'filen, der blev trukket ind'))
  return { steps, wrong }
}

/** En side med en forside på 100vh skal vises i fuld højde, uden at forsiden bliver strakt, og med alt fremme. */
async function wholePage(app: (first: Info) => void, base: object) {
  const { file, after } = await api.add('<!doctype html><title>Lang</title><style>html,body{height:100%;margin:0}h1,p{margin:0}.top{min-height:100vh;background:#eee}.ned{height:1500px;opacity:0;transition:opacity .4s}.ned.synlig{opacity:1}</style><div class="top"><h1>Forside</h1></div><div class="ned"><p>Langt nede</p></div><div class="ned"></div><script>const o=new IntersectionObserver((l)=>l.forEach((e)=>{if(e.isIntersecting)e.target.classList.add("synlig")}),{threshold:.1});document.querySelectorAll(".ned").forEach((e)=>o.observe(e))</script>', { x: 0, y: 0, bredde: 1200, hoejde: 800 })
  app({ ...after.info, screens: after.info.screens.filter((s) => s.fil === file) })
  const box = await until(() => { const el = document.querySelector<HTMLElement>('.world .screen'); return el && el.offsetHeight > 800 && el }, 'fuld højde')
  await wait(2500)
  const frame = box.querySelector<HTMLIFrameElement>('iframe:last-of-type')!
  const all = ((await ask(frame.contentWindow, 'all')) as unknown[]).map((v) => checkFound(v)!)
  const shown = (await ask(frame.contentWindow, 'visible')) as boolean
  const seen = { skaerm: box.offsetHeight, side: frame.offsetHeight, forside: all.find((e) => e.classes === 'top')?.rect.h, fremme: shown }
  return { ...base, ...seen, faerdig: true, passer: seen.skaerm === 3800 && seen.side === 3800 && seen.forside === 800 && shown === true }
}

const SHOP = `<!doctype html>
<html lang="da">
<head><title>Butik</title><style>
  body { margin: 0 } main { padding: 20px } .kort { display: flex; gap: 20px } .kort div { width: 100px; height: 60px; background: #ddd }
  .kurv { height: 80px; margin-top: 20px; background: #eee } .top { position: relative; height: 60px } .nyt { position: absolute; right: 10px; top: 5px; width: 40px; height: 20px }
</style></head>
<body>
<main>
  <section class="top">
    <h1>Butik</h1>
    <b class="nyt">Ny</b>
  </section>
  <section class="kort">
    <div id="a"><i>A</i></div>
    <div id="b"><i>B</i></div>
    <div id="c"><i>C</i></div>
  </section>
  <section class="kurv"></section>
</main>
</body>
</html>
`

/** Markér flere, flyt, kopiér, indsæt, slet og ret flere på én gang. Efter hvert trin skal filen være præcis som ventet. */
async function several(app: (first: Info) => void, base: object) {
  const { file, after } = await api.add(SHOP, { x: 0, y: 0, bredde: 500, hoejde: 400 })
  const info = { ...after.info, screens: after.info.screens.filter((s) => s.fil === file) }
  app(info)
  const wrong: string[] = []
  const steps: Record<string, unknown> = {}
  const code = async () => (await api.code(file)).text
  const became = async (name: string, ok: (code: string) => boolean) => {
    for (let i = 0; i < 50; i++) { if (ok(await code())) { steps[name] = 'ok'; await wait(700); return } await wait(100) }
    steps[name] = await code()
    wrong.push(`${name}: ${document.querySelector('.message')?.textContent ?? ''} ${steps[name]}`)
    await wait(300)
  }
  await until(() => document.querySelector('.layers button.arrow'), 'lag')
  await wait(1500)
  canvas.move({ x: 40, y: 40, z: 1 })
  const area = document.querySelector<HTMLElement>('.area')!
  const send = (type: string, x: number, y: number, more: PointerEventInit = {}) => {
    const r = area.getBoundingClientRect()
    ;(type === 'pointerdown' ? area : window).dispatchEvent(new PointerEvent(type, { bubbles: true, button: 0, clientX: r.left + 40 + x, clientY: r.top + 40 + y, ...more }))
  }
  const middle = async (find: (e: Found) => boolean): Promise<[number, number]> => {
    const frame = [...document.querySelectorAll<HTMLIFrameElement>('.world .screen iframe')].at(-1)!.contentWindow
    const e = ((await ask(frame, 'all')) as unknown[]).map((v) => checkFound(v)!).find(find)!
    return [e.rect.x + e.rect.w / 2, e.rect.y + e.rect.h / 2]
  }
  const click = async (at: [number, number], more: PointerEventInit = {}) => { await wait(600); send('pointerdown', ...at, more); send('pointerup', ...at, more); await wait(400) }
  const drag = async (from: [number, number], to: [number, number], more: PointerEventInit = {}) => {
    await wait(600)
    send('pointerdown', ...from, more)
    await wait(300)
    for (let i = 1; i <= 8; i++) { send('pointermove', from[0] + ((to[0] - from[0]) * i) / 8, from[1] + ((to[1] - from[1]) * i) / 8, more); await wait(40) }
    await wait(300)
    const line = document.querySelector<HTMLElement>('.line')
    const seen = line && !line.hidden ? [line.offsetLeft, line.offsetTop, line.offsetHeight] : null
    send('pointerup', ...to, more)
    return seen
  }
  const order = (code: string) => [...code.matchAll(/<div id="(\w)">/g)].map((m) => m[1]).join('')
  const letter = (name: string) => middle((e) => e.tag === 'i' && e.texts[0]?.text === name)
  /** Et sted i kortet uden for bogstavet. */
  const card = async (name: string) => (await letter(name)).map((n, i) => n + [30, 20][i]) as [number, number]
  const marks = () => document.querySelectorAll('.area .mark:not([hidden])').length
  const move = (list: string) => SHOP.replace(/ {4}<div id="a">[^]*?C<\/i><\/div>\n/, [...list].map((l) => `    <div id="${l}"><i>${l.toUpperCase()}</i></div>\n`).join(''))

  // Markér ét kort: et klik ind i sektionen og et dobbeltklik ned til kortet.
  await click(await card('A'), { ctrlKey: true })
  steps.streg = await drag(await letter('A'), (await card('C')).map((n) => n + 26) as [number, number])
  await became('træk til sidst', (c) => c === move('bca'))
  press('ArrowLeft')
  press('ArrowLeft')
  await became('to piletryk', (c) => c === move('abc'))
  await click(await letter('C'), { shiftKey: true })
  if (marks() !== 2) wrong.push(`Shift+klik: ${marks()} markeret`)
  press('d', { ctrlKey: true })
  await became('duplikér to', (c) => c === move('abcac'))
  if (marks() !== 2) wrong.push(`Kopierne: ${marks()} markeret`)
  press('Delete')
  await became('slet to', (c) => c === SHOP)
  await click(await letter('A'))
  await click(await card('B'), { ctrlKey: true })
  await drag(await letter('B'), await middle((e) => e.classes === 'kurv'), { altKey: true })
  await became('alt og træk ind i en tom kasse', (c) => c.includes('<section class="kurv">\n    <div id="b"><i>B</i></div>\n  </section>') && order(c) === 'abcb')
  press('z', { ctrlKey: true })
  await became('fortryd', (c) => c === SHOP)
  await click(await middle((e) => e.classes === 'nyt'), { ctrlKey: true })
  await drag(await middle((e) => e.classes === 'nyt'), (await middle((e) => e.classes === 'nyt')).map((n, i) => n - [30, -12][i]) as [number, number])
  await became('frit element flyttes', (c) => c === SHOP.replace('right: 10px; top: 5px', 'right: 40px; top: 17px'))
  press('ArrowRight', { shiftKey: true })
  press('ArrowUp')
  await became('piletaster på frit element', (c) => c === SHOP.replace('right: 10px; top: 5px', 'right: 30px; top: 16px'))
  press('z', { ctrlKey: true })
  await wait(700)
  press('z', { ctrlKey: true })
  await became('fortryd igen', (c) => c === SHOP)
  // En ramme fra det tomme lærred og ind over de to sidste kort, og derefter samme farve på begge.
  press('Escape')
  const [b, c] = [await letter('B'), await letter('C')]
  await drag([b[0] - 15, b[1] - 5], [c[0] + 20, c[1] + 20], { ctrlKey: true })
  await wait(900)
  if (marks() !== 2) wrong.push(`Ramme: ${marks()} markeret`)
  fill(await until(() => fieldNamed('Baggrund', 'input:not([type])'), 'fælles baggrund'), '#ff0000')
  await became('farve på to', (c) => c === SHOP.replace('id="b"', 'id="b" style="background-color: #ff0000"').replace('id="c"', 'id="c" style="background-color: #ff0000"'))
  press('z', { ctrlKey: true })
  await became('fortryd farve', (c) => c === SHOP)
  // Udklipsholderen: kopiér og indsæt.
  await wait(500)
  press('c', { ctrlKey: true })
  await wait(400)
  const data = new DataTransfer()
  data.setData('text/plain', '<div id="b"><i>B</i></div>\r\n<div id="c"><i>C</i></div>')
  document.body.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, clipboardData: data }))
  await became('kopiér og indsæt', (c) => c === move('abcbc'))
  press('z', { ctrlKey: true })
  await became('fortryd indsæt', (c) => c === SHOP)
  return { ...base, steps, wrong }
}

/** Regner et sted i vinduet om til et sted på skrivebordet. Venter på, at musen rører sig. */
async function onDesk() {
  const moved = await new Promise<PointerEvent>((done) => addEventListener('pointermove', done, { once: true, capture: true }))
  const k = navigator.userAgent.includes('Windows') ? devicePixelRatio : 1
  return (x: number, y: number) => [Math.round((x + moved.screenX - moved.clientX) * k), Math.round((y + moved.screenY - moved.clientY) * k)]
}

const PAGE = (title: string, body: string, more = '') => `<!doctype html>\n<html><head><title>${title}</title></head>\n<body${more}>\n${body}\n</body></html>\n`

/** Forbindelser: træk en pil, ret den, tjek prototypen, og spil den igennem. */
async function prototyping(app: (first: Info) => void, play: (first: Info, file: string) => void, base: object) {
  const pages = [
    PAGE('Proto et', `<button id="frem" style="margin:40px;padding:20px">Frem</button>
<a id="link" href="proto-tre.html">Tre</a> <button>Død</button> <a href="findes-ikke.html">Væk</a>
<button id="over" data-aabn-overlay="proto-tre" data-plads="bund">Overlay</button>
<button id="spring" onclick="location.href='proto-to.html'">Spring</button> <button id="lyt">Lytter</button>
<button id="kode" data-koer-js="this.textContent='Kørt'">Kode</button>
<script>document.querySelector('#lyt').addEventListener('click', () => { location.href = 'proto-to.html' }); const a = document.createElement('a'); a.href = 'proto-to.html'; a.textContent = 'Lavet af JS'; document.body.append(a)</script>`),
    PAGE('Proto to', '<button id="hjem" data-tilbage data-overgang="glid">Tilbage</button><p>Tekst</p><div style="height:2000px"></div>'),
    PAGE('Proto tre', '<p>Ingen vej tilbage</p>'),
    PAGE('Proto fire', '<p>Vent</p>', ' data-gaa-til="proto-et" data-udloeser="pause" data-pause="600"'),
    PAGE('Proto fem', `<p id="h" data-gaa-til="proto-to" data-udloeser="hover">Over</p><p id="t" data-gaa-til="proto-to" data-udloeser="tryk">Ned</p>
<p data-gaa-til="proto-to" data-udloeser="tast" data-tast="k">Tast</p><div style="height:1500px"></div><p data-gaa-til="proto-to" data-udloeser="scroll">Frem</p>`),
  ]
  const files: string[] = []
  let info!: Info
  for (const [i, html] of pages.entries()) { const added = await api.add(html, { x: -9000 + i * 500, y: 0, bredde: 400, hoejde: 500 }); files.push(added.file); info = added.after.info }
  info = { ...info, screens: info.screens.filter((s) => files.includes(s.fil)) }
  const [et, to, tre, fire, fem] = files
  const steps: Record<string, unknown> = { filer: files }
  const wrong: string[] = []
  const check = (name: string, ok: unknown, seen?: unknown) => { steps[name] = ok ? 'ok' : seen ?? 'fejl'; if (!ok) wrong.push(`${name}: ${JSON.stringify(seen)}`) }
  const code = async (file: string) => (await api.code(file)).text
  const became = async (name: string, file: string, ok: (code: string) => boolean) => {
    for (let i = 0; i < 40; i++) { if (ok(await code(file))) { steps[name] = 'ok'; return void (await wait(900)) } await wait(100) }
    check(name, false, [document.querySelector('.message')?.textContent, await code(file)])
  }
  const eventually = async (ok: () => unknown) => { for (let i = 0; i < 50; i++) { if (ok()) return true; await wait(100) } return false }
  app(info)
  await until(() => document.querySelector('.layers button.arrow'), 'lag')
  await wait(1800)
  canvas.move({ x: 9040, y: 40, z: 1 })
  const area = document.querySelector<HTMLElement>('.area')!
  const frame = () => [...document.querySelectorAll<HTMLElement>('.world .screen')].find((e) => e.dataset.file === et)!.querySelector<HTMLIFrameElement>('iframe:last-of-type')!.contentWindow
  const button1 = ((await ask(frame(), 'all')) as unknown[]).map((v) => checkFound(v)!).find((e) => e.tag === 'button')!
  const r = area.getBoundingClientRect()
  const at = (x: number, y: number, more = {}) => ({ bubbles: true, button: 0, clientX: r.left + 40 + x, clientY: r.top + 40 + y, ...more })
  area.dispatchEvent(new PointerEvent('pointerdown', at(button1.rect.x + 5, button1.rect.y + 5, { ctrlKey: true })))
  dispatchEvent(new PointerEvent('pointerup'))
  await wait(600)
  ;(await until(() => button('Prototype'), 'Prototype')).click()
  const knob = await until(() => document.querySelector<HTMLElement>('.knob'), 'prikken')
  check('pile fra links', await eventually(() => [...document.querySelectorAll<SVGGElement>('.arrows:not(.pulling) g')].filter((g) => g.style.display !== 'none').length === 8), document.querySelectorAll('.arrows:not(.pulling) g').length)
  const pull = async (x: number, y: number) => {
    const k = knob.getBoundingClientRect()
    ;(document.querySelector('.knob') ?? knob).dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, clientX: k.left + 8, clientY: k.top + 8 }))
    for (let i = 1; i <= 5; i++) { dispatchEvent(new PointerEvent('pointermove', at(200 + ((x - 200) * i) / 5, y))); await wait(40) }
    const seen = document.querySelector('.arrows.pulling path')?.getAttribute('d')
    dispatchEvent(new PointerEvent('pointerup', at(x, y)))
    return seen
  }
  check('pilen ses, mens den trækkes', await pull(700, 200))
  await became('træk en pil', et, (c) => c === pages[0].replace('padding:20px"', 'padding:20px" data-gaa-til="proto-to"'))
  const pick = (label: string, value: string) => { const el = fieldNamed(label, 'select') as unknown as HTMLSelectElement; Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')!.set!.call(el, value); el.dispatchEvent(new Event('change', { bubbles: true })) }
  await until(() => fieldNamed('Bevægelse', 'select'), 'overgang')
  pick('Bevægelse', 'skub')
  await became('vælg overgang', et, (c) => c.includes('data-gaa-til="proto-to" data-overgang="skub"'))
  ;(await until(() => button('Find det, der mangler'), 'Tjek')).click()
  await wait(700)
  const found = [...document.querySelectorAll('.problem span')].map((e) => e.textContent!)
  const mine = (text: string) => found.some((f) => f.startsWith(text))
  check('tjek finder det, der mangler', mine('Død mangler') && mine('Væk peger') && mine('proto-tre har ingen vej tilbage') && mine('proto-fire har ingen vej ind') && !mine('Lytter') && !mine('Frem') && !mine('proto-to '), found)

  // ---------- Afspil ----------
  try {
  info = (await api.playing()).project
  info = { ...info, screens: info.screens.filter((s) => files.includes(s.fil)) }
  play(info, et)
  const now = () => document.querySelector('.player .top strong')?.textContent
  const sheets = () => [...document.querySelectorAll<HTMLElement>('.sheet')]
  const inside = (type: string, data = {}) => ask(sheets().at(-1)!.querySelector<HTMLIFrameElement>('iframe:last-of-type')!.contentWindow, type, data)
  const all = async () => ((await inside('all')) as unknown[]).map((v) => checkFound(v)!)
  const press1 = async (text: string) => { const el = (await all()).find((e) => e.texts[0]?.text === text); if (el?.id != null) await inside('press', { id: el.id }); else throw `${text} findes ikke på ${now()}` }
  const reach = async (name: string, file: string, count = 1) => { check(name, await eventually(() => now() === file.replace(/^skaerme\/|\.html$/g, '') && sheets().length === count && sheets().every((s) => s.style.visibility !== 'hidden')), [now(), sheets().length, document.querySelector('.message')?.textContent]); await wait(500) }
  await reach('begynder', et)
  await wait(800)
  await press1('Frem')
  await reach('gå til med skub', to)
  await inside('scroll', { to: 300 })
  const p = (await all()).find((e) => e.tag === 'p')!
  await api.element(to, p.id!, 'color', '#ff0000', true)
  await emit('aendret', [to])
  await wait(1800)
  check('rettelsen ses, og skærmen bliver', now() === 'proto-to' && (await all()).find((e) => e.tag === 'p')?.color === 'rgb(255, 0, 0)' && (await inside('scroll')) === 300, [now(), await inside('scroll')])
  await press1('Tilbage')
  await reach('tilbage', et)
  await press1('Spring')
  await reach('sidens egen onclick', to)
  button('Tilbage')!.click()
  await reach('tilbage i linjen', et)
  await press1('Lytter')
  await reach('sidens egen JS skifter side', to)
  button('Tilbage')!.click()
  await reach('tilbage igen', et)
  await inside('code', { id: 0, js: "document.querySelector('a:last-of-type').click()" })
  await reach('link lavet af JS', to)
  button('Tilbage')!.click()
  await reach('tilbage fra JS-link', et)
  await wait(2000)
  await press1('Væk')
  check('link til en skærm, der ikke findes', await eventually(() => document.querySelector('.message')?.textContent?.includes('findes-ikke')) && now() === 'proto-et')
  await press1('Overlay')
  await reach('overlay', tre, 2)
  document.querySelector('.dim')?.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))
  await reach('luk overlay', et)
  await press1('Kode')
  await wait(200)
  check('kør JS', (await all()).some((e) => e.texts[0]?.text === 'Kørt'), document.querySelector('.message')?.textContent)
  await press1('Tre')
  await reach('almindeligt link', tre)
  press('r')
  await reach('genstart', et)
  await emit('afspil', fire)
  await reach('efter en pause', et)
  const ways = { hover: "document.querySelector('#h').dispatchEvent(new PointerEvent('pointerover',{bubbles:true}))", tryk: "document.querySelector('#t').dispatchEvent(new PointerEvent('pointerdown',{bubbles:true}))", tast: "document.body.dispatchEvent(new KeyboardEvent('keydown',{key:'k',bubbles:true}))", scroll: 'scrollTo(0,9999)' }
  for (const [name, js] of Object.entries(ways)) {
    await emit('afspil', fem)
    await reach(`før ${name}`, fem)
    await wait(300)
    await inside('code', { id: 0, js })
    await reach(name, to)
  }
  check('knapper på linjen', button('Vis klikbare områder') && button('Fuld skærm'))
  } catch (e) { wrong.push(`Stoppede: ${e}`) }
  return { ...base, steps, wrong }
}

/** Den rigtige mus trækker en pil, trykker på Afspil og klikker på skærmen i afspillerens eget vindue. */
async function realPlay(app: (first: Info) => void, base: object) {
  const big = 'display:block;height:100vh;background:#cde'
  const one = await api.add(PAGE('Mus et', `<button style="${big};width:100%;border:0">Videre</button>`, ' style="margin:0"'), { x: -9000, y: 0, bredde: 300, hoejde: 300 })
  const two = await api.add(PAGE('Mus to', `<a style="${big.replace('cde', 'edc')}" href="mus-et.html">Hjem</a>`, ' style="margin:0"'), { x: -8600, y: 0, bredde: 300, hoejde: 300 })
  app({ ...two.after.info, screens: two.after.info.screens.filter((s) => [one.file, two.file].includes(s.fil)) })
  await until(() => document.querySelector('.layers button.arrow'), 'lag')
  await wait(1500)
  ;(await until(() => button('Prototype'), 'Prototype')).click()
  canvas.move({ x: 9020, y: 60, z: 1 })
  await wait(400)
  const r = document.querySelector('.area')!.getBoundingClientRect()
  const at = await onDesk()
  const place = (x: number, y: number) => at(r.left + 20 + x, r.top + 60 + y)
  const b = button('Afspil')!.getBoundingClientRect()
  const seen: string[] = []
  void listen<string>('afspiller', ({ payload }) => { seen.push(payload) })
  const spots = { knap: place(150, 150), prik: place(300, 150), til: place(550, 150), afspil: at(b.left + b.width / 2, b.top + b.height / 2) }
  await api.done({ ...base, ...spots }, false)
  let forbundet = false
  let midt: number[] | null = null
  for (let i = 0; i < 350 && seen.length < 3; i++) {
    await wait(100)
    forbundet ||= (await api.code(one.file)).text.includes('data-gaa-til="mus-to"')
    if (forbundet && seen.length && !midt) {
      await wait(1000)
      const w = (await getAllWindows()).find((w) => w.label.startsWith('afspil-'))!
      const [p, s, k] = [await w.innerPosition(), await w.innerSize(), navigator.userAgent.includes('Mac') ? await w.scaleFactor() : 1]
      midt = [Math.round((p.x + s.width / 2) / k), Math.round((p.y + s.height / 2) / k)]
      await api.done({ ...base, ...spots, forbundet, midt }, false)
    }
  }
  return { ...base, faerdig: true, forbundet, midt, set: seen, passer: seen.map((f) => f.replace(/^skaerme\/|\.html$/g, '')).join() === 'mus-et,mus-to,mus-et', besked: document.querySelector('.message')?.textContent }
}

/** Et kort trækkes hen bag de andre med den rigtige mus og kopieres med det rigtige tastatur. */
async function realDrag(app: (first: Info) => void, base: object) {
  const { file, after } = await api.add(SHOP, { x: 0, y: 0, bredde: 500, hoejde: 400 })
  app({ ...after.info, screens: after.info.screens.filter((s) => s.fil === file) })
  await until(() => document.querySelector('.layers button.arrow'), 'lag')
  await wait(1500)
  canvas.move({ x: 30, y: 60, z: 1 })
  await wait(400)
  const r = document.querySelector('.area')!.getBoundingClientRect()
  const at = await onDesk()
  const place = (x: number, y: number) => at(r.left + 30 + x, r.top + 60 + y)
  // Kortene er 100 brede og står ved x = 20, 140 og 260.
  await api.done({ ...base, fra: place(95, 145), til: place(350, 150), tomt: place(-18, -40) }, false)
  const code = async () => (await api.code(file)).text
  const order = (text: string) => [...text.matchAll(/<div id="(\w)">/g)].map((m) => m[1]).join('')
  let [flyttet, kopieret] = [false, false]
  for (let i = 0; i < 200 && !kopieret; i++) {
    await wait(100)
    const now = order(await code())
    flyttet ||= now === 'bca'
    kopieret = now === 'bcaa'
  }
  return { ...base, faerdig: true, flyttet, kopieret, orden: order(await code()), skaerme: (await api.start()).project!.screens.length, besked: document.querySelector('.message')?.textContent }
}

/** Musen og tastaturet styres udefra af koer.mjs, så browserens egne hændelser også bliver prøvet. */
async function realMouse(app: (first: Info) => void, base: object) {
  const { file, after } = await api.add('<!doctype html><title>Mus</title><style>main{padding:20px}</style><main><section><h1>Overskrift</h1><p>Tekst</p></section><section><p>Andet</p></section></main>', { x: 0, y: 0, bredde: 400, hoejde: 500 })
  app({ ...after.info, screens: after.info.screens.filter((s) => s.fil === file) })
  for (let i = 0; ; i++) {
    await wait(300)
    if (document.querySelector('.world .screen iframe') && i > 8) break
    if (i > 60) throw 'Skærmen kom ikke'
  }
  canvas.move({ x: 30, y: 60, z: 1 })
  await wait(500)
  const window_ = document.querySelector<HTMLIFrameElement>('.world .screen iframe:last-of-type')!.contentWindow
  const h1 = ((await ask(window_, 'all')) as unknown[]).map((v) => checkFound(v)!).find((e) => e.tag === 'h1')!
  const r = document.querySelector('.area')!.getBoundingClientRect()
  const seen: unknown[] = []
  addEventListener('pointerdown', (e) => seen.push([e.detail, e.clientX, e.clientY]), true)
  const at = await onDesk()
  await api.done({ ...base, maal: at(r.left + 30 + h1.rect.x + 40, r.top + 60 + h1.rect.y + h1.rect.h / 2), tomt: at(r.left + 12, r.top + 12) }, false)
  const marks: string[] = []
  let writes = false
  for (let i = 0; i < 200; i++) {
    await wait(100)
    const mark = document.querySelector<HTMLElement>('.area > .mark:not([hidden]) b')?.textContent
    if (mark && marks.at(-1) !== mark) marks.push(mark)
    writes ||= !!document.querySelector('.area > .mark[data-writing="true"]')
    if ((await api.code(file)).text.includes('<h1>Rettet<br>igen</h1>')) return { ...base, faerdig: true, rettet: true, mærker: marks, hændelser: seen }
  }
  return { ...base, faerdig: true, rettet: false, skriver: writes, mærker: marks, hændelser: seen, kode: (await api.code(file)).text }
}

export async function runTests(kind: string, root: Root, project: Info, recovered: boolean) {
  const { screens } = project
  const app = (first: Info, recovered = false) => root.render(<Workspace first={first} recovered={recovered} onClose={() => {}} />)
  const base = { system: navigator.userAgent, pixels: devicePixelRatio, kind }
  try {
    if (kind === 'kode') {
      const lines: string[] = []
      const log = (line: string) => { lines.push(line); void api.done({ ...base, undervejs: lines }, false) }
      const reports: unknown[] = []
      for (const file of ['skaerme/booking-01.html', 'skaerme/budget-01.html', 'skaerme/kontakt-01.html']) {
        reports.push(await texts(file, true, log), await colours(file, true, log))
      }
      return void (await api.done({ ...base, reports }))
    }
    if (kind === 'arbejde') return void (await api.done({ ...base, ...(await work(app, project)) }))
    if (kind === 'flere') return void (await api.done(await several(app, base)))
    if (kind === 'forbind') return void (await api.done(await prototyping(app, (first, file) => root.render(<Player project={first} file={file} />), base)))
    if (kind === 'afspil') return void (await api.done(await realPlay(app, base)))
    if (kind === 'traek') return void (await api.done(await realDrag(app, base)))
    if (kind === 'hoejde') return void (await api.done(await wholePage(app, base)))
    if (kind === 'klik') return void (await api.done(await realMouse(app, base)))
    if (kind === 'ond') return void (await api.done({ ...base, ...(await hostile()) }))
    if (kind === 'frys') {
      const first = 'skaerme/budget-01.html'
      if (recovered) {
        // Vinduet er skiftet ud. Rettelsen skal være der endnu og kunne fortrydes.
        app(project, true)
        const page = new Loose(first, false)
        await page.load()
        const saved = (await page.snapshot()).some((t) => t.includes('Reddet'))
        const undone = await api.step(true)
        return void (await api.done({ ...base, outcome: 'vinduet blev skiftet ud', saved, undo: !!undone?.changes.length }))
      }
      const page = new Loose(first, true)
      await page.load()
      const title = (await page.all()).find((e) => e.tag === 'h2')!
      const t = title.texts[0]
      await api.text(first, t.after, t.ordinal, t.text, 'Reddet')
      page.remove()
      const loop = { fil: 'skaerme/loekke.html', x: 0, y: -1000, bredde: 390, hoejde: 844 }
      app({ ...project, screens: [...screens, loop] })
      // Når vi hertil, fryser skærmen alene. Så skal appen slå dens JS fra, og alle skærme skal svare igen.
      let silent: string[] = []
      for (let i = 0; i < 40; i++) {
        await wait(1000)
        if (![...document.querySelectorAll('.name')].some((el) => el.textContent?.includes('loekke') && el.textContent.includes('JS fra'))) continue
        const answers = [...document.querySelectorAll<HTMLElement>('.screen')].map((el) =>
          ask(el.querySelector<HTMLIFrameElement>('iframe:last-of-type')?.contentWindow, 'ping', {}, 3000).then(() => '', () => el.dataset.file!))
        silent = (await Promise.all(answers)).filter(Boolean)
        if (silent.length) continue
        const off = [...document.querySelectorAll('.name')].filter((el) => el.textContent?.includes('JS fra')).length
        const again = new Loose(first, false)
        await again.load()
        const saved = (await again.snapshot()).some((x) => x.includes('Reddet'))
        return void (await api.done({ ...base, outcome: 'kun skærmen frøs', saved, undo: !!(await api.step(true)), jsOff: off }))
      }
      return void (await api.done({ ...base, outcome: 'skærmene kom ikke igen', saved: false, silent }))
    }
    if (kind === 'ramme') {
      // En overskrift, der glider ind fra højre, når siden bliver vist. Rammen skal ende dér, hvor overskriften ender.
      const { file, after } = await api.add('<!doctype html><title>Glid</title><style>h1{color:#c63;animation:ind .8s both}@keyframes ind{from{opacity:0;transform:translateX(30px)}}</style><h1>Tiderne</h1>', { x: 0, y: 0, bredde: 800, hoejde: 600 })
      app({ ...after.info, screens: after.info.screens.filter((s) => s.fil === file) })
      await wait(3000)
      const area = document.querySelector('.area')!
      const r = area.getBoundingClientRect()
      const mark = document.querySelector<HTMLElement>('.area > .mark')!
      canvas.move({ x: 50, y: 50, z: 1 })
      const read = () => [parseFloat(mark.style.left) - 50, parseFloat(mark.style.top) - 50]
      area.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, clientX: r.left + 80, clientY: r.top + 85 }))
      await wait(600)
      const clicked = read()
      fill(await until(() => fieldNamed('Tekst', 'input:not([type])')), '#ff0000')
      await wait(3000)
      const edited = read()
      const frame = [...document.querySelectorAll<HTMLElement>('.world .screen')].find((el) => el.dataset.file === file)!.querySelector<HTMLIFrameElement>('iframe:last-of-type')!.contentWindow
      const h1 = ((await ask(frame, 'all')) as unknown[]).map((v) => checkFound(v)!).find((e) => e.tag === 'h1')!
      const right = [h1.rect.x, h1.rect.y]
      return void (await api.done({ ...base, klikket: clicked, rettet: edited, rigtigt: right, farve: h1.color, passer: Math.abs(edited[0] - right[0]) < 1 && Math.abs(edited[1] - right[1]) < 1 }))
    }
    if (kind === 'zoom' || kind === 'skarp') {
      app(project)
      await wait(9000)
      const area = document.querySelector('.area')!.getBoundingClientRect()
      const start = fit(screens, area.width, area.height)
      if (kind === 'zoom') {
        const frames: Record<string, unknown> = {}
        const measure = async (name: string) => { await wait(600); frames[name] = await measureZoom(canvas.move, start, area.width, area.height, 5) }
        const all = document.querySelectorAll<HTMLElement>('.screen')
        const each = (selector: string, change: (el: HTMLElement) => void) => document.querySelectorAll<HTMLElement>(selector).forEach(change)
        await measure('normal')
        canvas.cull = true
        await measure('skjulUsynlige')
        canvas.cull = false
        all.forEach((el) => (el.style.visibility = ''))
        each('.name', (el) => (el.style.display = 'none'))
        await measure('udenNavne')
        each('.screen iframe', (el) => (el.style.willChange = 'auto'))
        await measure('udenLag')
        all.forEach((el) => (el.style.display = 'none'))
        await measure('tomt')
        return void (await api.done({ ...base, screens: screens.length, area: [area.width, area.height], frames }))
      }
      // Zoomer ind på en skærm, som en bruger ville. Billedet bliver taget udefra bagefter.
      const s = screens[0]
      for (let i = 1; i <= 30; i++) {
        const part = i / 30
        canvas.move({ z: start.z + (2 - start.z) * part, x: start.x + (20 - s.x * 2 - start.x) * part, y: start.y + (20 - s.y * 2 - start.y) * part })
        await wait(16)
      }
      await wait(200)
      // Et klik midt på overskriften skal stadig ramme den.
      const h1 = ((await ask(document.querySelector('iframe')!.contentWindow, 'all')) as unknown[]).map((v) => checkFound(v)!).find((e) => e.tag === 'h1')!
      const r = document.querySelector('.area')!.getBoundingClientRect()
      const k = r.width / document.querySelector('.area')!.clientWidth
      const [x, y] = [20 + (h1.rect.x + 5) * 2, 20 + (h1.rect.y + h1.rect.h / 2) * 2]
      document.querySelector('.area')!.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, ctrlKey: true, clientX: r.left + x * k, clientY: r.top + y * k }))
      await wait(400)
      const hit = document.querySelector('.area > .mark')?.textContent
      press('Escape')
      const inner = checkFound(await ask(document.querySelector('iframe')!.contentWindow, 'describe', { key: 'i0' }))
      return void (await api.done({ ...base, klar: true, klik: hit, forstoerret: visualViewport?.scale, indre: [innerWidth, innerHeight], areal: document.querySelector('.area')!.clientWidth, bredde: inner?.rect.w }, false))
    }
    await api.done({ ...base, fejl: `Ukendt prøve: ${kind}` })
  } catch (e) {
    await api.done({ ...base, fejl: String(e) })
  }
}
