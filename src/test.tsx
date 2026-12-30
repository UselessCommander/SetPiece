/** Prøverne fra planen, kørt inde i den rigtige app på hvert system. Startes med SETPIECE_PROEVE. */
import type { Root } from 'react-dom/client'
import { App } from './App'
import { api, type Changed, type Placed } from './api'
import { ask, checkFound, checkWinner, type Found } from './ask'
import { measureZoom } from './measure'
import { canvas, fit } from './view'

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
      try { done = await api.text(file, t.after, t.ordinal, t.text, `${t.text}§§`) } catch { result.refused.push(`${el.tag}: ${t.text.trim().slice(0, 40)}`); continue }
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

/** Retter farven på hvert element der, hvor appen siger, den er bestemt, og ser, om elementet får den. */
async function colours(file: string, js: boolean, log: (line: string) => void) {
  const page = new Loose(file, js)
  await page.load()
  await wait(400)
  const elements = (await page.all()).filter((e): e is Found & { id: number } => e.origin === 'fil' && e.id !== null && e.rect.w > 0)
  const before = await page.styles()
  const result = { file, js, rules: 0, elements: 0, notInFile: {} as Record<string, number>, refused: [] as string[], wrong: [] as string[] }
  const tried = new Set<string>()
  const wanted = 'rgb(18, 52, 86)'
  for (const el of elements) {
    for (const property of ['color', 'background-color'] as const) {
      const winner = checkWinner(await page.ask('winner', { id: el.id, property }))
      if (winner.from !== 'regel') { result.notInFile[winner.from] = (result.notInFile[winner.from] ?? 0) + 1; continue }
      const key = winner.mark + property
      if (tried.has(key)) continue
      tried.add(key)
      try { await api.rule(file, winner.mark, property, '#123456') } catch (e) { result.refused.push(`${winner.selector} ${property}: ${e}`); continue }
      await page.load()
      await wait(350)
      const now = await page.styles()
      const mine = now.find(([id]) => id === el.id)
      if (mine?.[property === 'color' ? 1 : 2] !== wanted) result.wrong.push(`${winner.selector} ${property}: ${mine}`)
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
  const files = (await api.start()).screens.map((s) => s.fil)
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

export async function runTests(kind: string, root: Root, screens: Placed[], folder: string, recovered: boolean) {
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
    if (kind === 'ond') return void (await api.done({ ...base, ...(await hostile()) }))
    if (kind === 'frys') {
      const first = 'skaerme/budget-01.html'
      if (recovered) {
        // Vinduet er skiftet ud. Rettelsen skal være der endnu og kunne fortrydes.
        root.render(<App first={screens} recovered folder={folder} />)
        const page = new Loose(first, false)
        await page.load()
        const saved = (await page.snapshot()).some((t) => t.includes('Reddet'))
        const undone = await api.step(true)
        return void (await api.done({ ...base, outcome: 'vinduet blev skiftet ud', saved, undo: undone?.new.length !== undefined }))
      }
      const page = new Loose(first, true)
      await page.load()
      const title = (await page.all()).find((e) => e.tag === 'h2')!
      const t = title.texts[0]
      await api.text(first, t.after, t.ordinal, t.text, 'Reddet')
      page.remove()
      const loop = { fil: 'skaerme/loekke.html', x: 0, y: -1000, bredde: 390, hoejde: 844 }
      root.render(<App first={[...screens, loop]} recovered={false} folder={folder} />)
      // Når vi hertil, fryser skærmen alene. Så skal appen slå dens JS fra, og alle skærme skal svare igen.
      let silent: string[] = []
      for (let i = 0; i < 40; i++) {
        await wait(1000)
        if (![...document.querySelectorAll('.name')].some((el) => el.textContent?.includes('loekke.html') && el.textContent.includes('JS fra'))) continue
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
      const fil = await api.paste('<!doctype html><title>Glid</title><style>h1{color:#c63;animation:ind .8s both}@keyframes ind{from{opacity:0;transform:translateX(30px)}}</style><h1>Tiderne</h1>')
      const only = { fil, x: 0, y: 0, bredde: 800, hoejde: 600 }
      root.render(<App first={[only]} recovered={false} folder={folder} />)
      await wait(3000)
      const area = document.querySelector('.area')!
      const r = area.getBoundingClientRect()
      const mark = document.querySelector<HTMLElement>('.mark')!
      canvas.move({ x: 50, y: 50, z: 1 })
      const read = () => [parseFloat(mark.style.left) - 50, parseFloat(mark.style.top) - 50]
      area.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, clientX: r.left + 80, clientY: r.top + 85 }))
      await wait(600)
      const clicked = read()
      const field = document.querySelector<HTMLInputElement>('.colour input')!
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, '#ff0000')
      field.dispatchEvent(new Event('input', { bubbles: true }))
      await wait(200)
      document.querySelector<HTMLButtonElement>('.colour button')!.click()
      await wait(3000)
      const edited = read()
      const frame = document.querySelector<HTMLIFrameElement>('.screen iframe:last-of-type')!.contentWindow
      const h1 = ((await ask(frame, 'all')) as unknown[]).map((v) => checkFound(v)!).find((e) => e.tag === 'h1')!
      const right = [h1.rect.x, h1.rect.y]
      return void (await api.done({ ...base, klikket: clicked, rettet: edited, rigtigt: right, farve: h1.color, passer: Math.abs(edited[0] - right[0]) < 1 && Math.abs(edited[1] - right[1]) < 1 }))
    }
    if (kind === 'zoom' || kind === 'skarp') {
      root.render(<App first={screens} recovered={false} folder={folder} />)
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
      document.querySelector('.area')!.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, clientX: r.left + x * k, clientY: r.top + y * k }))
      await wait(400)
      const hit = document.querySelector('.mark')?.textContent
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
      const inner = checkFound(await ask(document.querySelector('iframe')!.contentWindow, 'describe', { id: 0 }))
      return void (await api.done({ ...base, klar: true, klik: hit, forstoerret: visualViewport?.scale, indre: [innerWidth, innerHeight], areal: document.querySelector('.area')!.clientWidth, bredde: inner?.rect.w }, false))
    }
    await api.done({ ...base, fejl: `Ukendt prøve: ${kind}` })
  } catch (e) {
    await api.done({ ...base, fejl: String(e) })
  }
}
