// Kører først i hver skærm. Svarer på appens spørgsmål om, hvad der ligger hvor.
// Skærmens egen kode kan se og efterligne alt herfra. Derfor kan svarene kun pege på noget i skærmens egen fil,
// og Rust kontrollerer dem mod filen, før noget bliver ændret.
(() => {
  document.currentScript?.remove()
  const ID = 'data-sp-id'
  const RULE = '--sp-r'
  const app = window.parent
  const post = app.postMessage.bind(app)

  // Isolerede sider har ingen localStorage, og mange mockups går ned uden.
  const memory = () => {
    const data = new Map()
    const own = {
      getItem: (k) => (data.has(String(k)) ? data.get(String(k)) : null),
      setItem: (k, v) => void data.set(String(k), String(v)),
      removeItem: (k) => void data.delete(String(k)),
      clear: () => data.clear(),
      key: (i) => [...data.keys()][i] ?? null,
    }
    return new Proxy(own, {
      get: (_, k) => (k === 'length' ? data.size : k in own ? own[k] : data.get(String(k))),
      set: (_, k, v) => (data.set(String(k), String(v)), true),
      has: (_, k) => k in own || data.has(String(k)),
      deleteProperty: (_, k) => (data.delete(String(k)), true),
      ownKeys: () => [...data.keys()],
      getOwnPropertyDescriptor: (_, k) => (data.has(String(k)) ? { value: data.get(String(k)), writable: true, enumerable: true, configurable: true } : undefined),
    })
  }
  for (const name of ['localStorage', 'sessionStorage']) Object.defineProperty(window, name, { value: memory(), configurable: true })
  let cookies = ''
  Object.defineProperty(document, 'cookie', { get: () => cookies, set: (v) => { cookies = [cookies, String(v).split(';')[0]].filter(Boolean).join('; ') }, configurable: true })

  // Skærmen viser hele siden på én gang. Alt på siden er altså synligt, også selv om lærredet er zoomet ind på noget andet.
  const Watch = window.IntersectionObserver
  if (Watch) window.IntersectionObserver = class IntersectionObserver extends Watch {
    constructor(done, options) { super(done, { ...options, root: options?.root ?? document }) }
  }

  // Tjek prototype skal vide, om sidens egen kode lytter på en knap.
  const heard = new WeakSet()
  const listen = EventTarget.prototype.addEventListener
  EventTarget.prototype.addEventListener = function addEventListener(type, ...rest) {
    if (/^(click|submit|pointer(down|up)|mouse(down|up)|touch(start|end))$/.test(type) && this instanceof Element) heard.add(this)
    return listen.call(this, type, ...rest)
  }

  const idOf = (el) => (el.hasAttribute(ID) ? Number(el.getAttribute(ID)) : null)
  const blank = (text) => !/[^ \t\n\r\f]/.test(text)
  const IMPLIED = /^(HTML|HEAD|BODY|TBODY|COLGROUP)$/

  /** Hver tekst med det nummererede tag, den kommer efter. Samme tælling som i Rust. */
  function texts() {
    const found = new Map()
    let after = null
    let ordinal = 0
    const visit = (parent) => {
      for (const node of parent.childNodes) {
        if (node.nodeType === 3 && !blank(node.data)) found.set(node, { after, ordinal: ordinal++ })
        if (node.nodeType !== 1) continue
        const id = idOf(node)
        if (id !== null) [after, ordinal] = [id, 0]
        // Det, JavaScript har lavet, findes ikke i filen og må ikke tælle med.
        else if (!IMPLIED.test(node.tagName)) continue
        visit(node)
      }
    }
    visit(document)
    return found
  }

  // Et tag fra filen kan få sin tekst skiftet ud af JavaScript. Browserens egen læsning fjerner aldrig tekst,
  // og den er færdig, når siden er læst, så begge dele afslører det.
  const rewritten = new WeakSet()
  let reading = true
  const look = (changes) => {
    for (const c of changes) {
      const isText = (n) => n.nodeType === 3 && !blank(n.data)
      if ([...c.removedNodes].some(isText) || (!reading && [...c.addedNodes].some(isText))) rewritten.add(c.target)
    }
  }
  const observer = new MutationObserver(look)
  observer.observe(document, { childList: true, subtree: true })
  document.addEventListener('readystatechange', () => { look(observer.takeRecords()); reading = false }, { once: true, capture: true })

  /** Talt på forhånd, når hele siden bliver gennemgået. */
  let counted = null
  function origin(el) {
    const id = idOf(el)
    if (id === null) return IMPLIED.test(el.tagName) ? 'usynlig' : 'js'
    const same = counted ? counted.get(String(id)) : document.querySelectorAll(`[${ID}="${id}"]`).length
    return same === 1 ? 'fil' : 'flere'
  }

  // ---------- Hvilken regel bestemmer værdien? ----------

  function* allRules(list) {
    for (const rule of list) {
      // Ikke @font-face og trin i @keyframes. De hører ikke til et element.
      if (rule.style && (rule.selectorText !== undefined || rule.constructor.name === 'CSSNestedDeclarations')) yield rule
      let inner = null
      try { inner = rule.cssRules ?? rule.styleSheet?.cssRules } catch { /* Fra et andet websted. */ }
      if (inner?.length && !(rule instanceof CSSKeyframesRule)) yield* allRules(inner)
    }
  }
  function sheets() {
    let hidden = false
    const rules = []
    for (const sheet of [...document.styleSheets, ...(document.adoptedStyleSheets ?? [])]) {
      if (sheet.disabled) continue
      try { rules.push(...allRules(sheet.cssRules)) } catch { hidden = true }
    }
    return { rules, hidden }
  }

  const SHORT = { 'background-color': 'background', 'font-size': 'font', 'font-weight': 'font', 'line-height': 'font' }
  for (const side of ['top', 'right', 'bottom', 'left']) for (const box of ['padding', 'margin']) SHORT[`${box}-${side}`] = box
  const INHERITS = new Set(['color', 'font-size', 'font-weight', 'line-height', 'text-align'])
  const PROBE = '--sp-p'
  try { CSS.registerProperty({ name: PROBE, syntax: '*', inherits: false }) } catch { /* Findes allerede. */ }

  /**
   * I stedet for at regne kaskaden ud lader vi browseren gøre det: Hver regel, der sætter egenskaben, får sit nummer i en
   * variabel, ingen bruger. Det nummer, elementet ender med, er reglen, der vinder. Alt fjernes, før der bliver tegnet.
   */
  function vote(rules, priority, work) {
    rules.forEach((r, i) => r.style.setProperty(PROBE, String(i), priority(r.style)))
    try { return work((el) => rules[Number(getComputedStyle(el).getPropertyValue(PROBE).trim() || NaN)]) } finally { rules.forEach((r) => r.style.removeProperty(PROBE)) }
  }
  const markOf = (rule) => rule.style.getPropertyValue(RULE).trim().replace(/^["']|["']$/g, '')
  function about(rule) {
    let count = 1
    try { count = document.querySelectorAll(rule.selectorText).length } catch { /* Uden vælger. */ }
    return { mark: markOf(rule), selector: rule.selectorText ?? '', count }
  }

  function winner(start, property) {
    const short = SHORT[property]
    const { rules, hidden } = sheets()
    const has = (style) => style.getPropertyValue(property) || (short && style.getPropertyValue(short))
    const priority = (style) => style.getPropertyPriority(property) || (short && style.getPropertyPriority(short)) || ''
    const inherits = property.startsWith('--') || INHERITS.has(property)
    return vote(rules.filter((r) => has(r.style)), priority, (chosen) => {
      for (let el = start; el; el = inherits ? el.parentElement : null) {
        const own = el.style && has(el.style)
        const rule = chosen(el)
        // Elementets egen style vinder, medmindre kun reglen er !important.
        if (own && (!rule || priority(el.style) || !priority(rule.style))) {
          return { from: origin(el) === 'fil' ? 'element' : 'js', id: idOf(el), important: !!priority(el.style), inherited: el !== start }
        }
        if (rule) return { from: markOf(rule) ? 'regel' : 'js-css', ...about(rule), important: !!priority(rule.style), inherited: el !== start }
      }
      return { from: hidden ? 'ukendt' : 'ingen' }
    })
  }

  /** Den regel med en klasse, der vejer tungest for elementet. Her kan en ny egenskab skrives. */
  function home(el) {
    const mine = sheets().rules.filter((r) => markOf(r) && r.selectorText?.includes('.') && !r.selectorText.includes(':'))
    return vote(mine, () => '', (chosen) => { const rule = chosen(el); return rule ? about(rule) : null })
  }

  // ---------- Svar til appen ----------

  const box = (r) => ({ x: r.left, y: r.top, w: r.width, h: r.height })
  const SHOWN = ['color', 'background-color', 'width', 'height', 'gap', 'font-size', 'font-weight', 'line-height', 'text-align', 'border-radius', 'display', 'position', 'background-image',
    ...['top', 'right', 'bottom', 'left'].flatMap((s) => [`padding-${s}`, `margin-${s}`])]

  // Et element fra filen kendes på sit nummer, også når siden er hentet igen. Andre får et midlertidigt navn.
  const loose = new Map()
  const names = new WeakMap()
  function keyOf(el) {
    if (origin(el) === 'fil') return `i${idOf(el)}`
    if (!names.has(el)) {
      names.set(el, `j${loose.size}`)
      loose.set(names.get(el), new WeakRef(el))
    }
    return names.get(el)
  }
  function byKey(key) {
    const el = /^i\d+$/.test(key) ? byId(key.slice(1)) : loose.get(key)?.deref()
    return el?.isConnected ? el : null
  }

  /** Numrene i elementet: det sidste inde i det, og det første efter det. Rust ser, om filen siger det samme. */
  function reach(el) {
    const id = idOf(el)
    const inside = new Set([el, ...el.querySelectorAll(`[${ID}]`)].map(idOf))
    let next = null
    for (const other of document.querySelectorAll(`[${ID}]`)) { const n = idOf(other); if (n > id && !inside.has(n) && (next === null || n < next)) next = n }
    return { last: Math.max(...inside), next }
  }

  function describe(el) {
    const all = texts()
    const range = document.createRange()
    const style = getComputedStyle(el)
    return {
      key: keyOf(el),
      id: idOf(el),
      ...(idOf(el) === null ? {} : reach(el)),
      origin: origin(el),
      tag: el.tagName.toLowerCase(),
      classes: el.getAttribute('class') ?? '',
      rect: box(el.getBoundingClientRect()),
      color: style.color,
      background: style.backgroundColor,
      styles: Object.fromEntries(SHOWN.map((p) => [p, style.getPropertyValue(p)])),
      texts: [...el.childNodes].filter((n) => n.nodeType === 3 && !blank(n.data)).map((n) => {
        range.selectNodeContents(n)
        return { text: n.data, js: rewritten.has(el), rect: box(range.getBoundingClientRect()), ...(all.get(n) ?? { after: null, ordinal: -1 }) }
      }),
    }
  }

  const SKIP = /^(SCRIPT|STYLE|LINK|META|TITLE|BASE|TEMPLATE|NOSCRIPT|BR|WBR|SOURCE|TRACK|PARAM)$/i
  const layers = (el) => [...el.children].filter((c) => !SKIP.test(c.tagName))
  function tree() {
    let left = 4000
    const visit = (el, depth) => {
      left--
      const own = [...el.childNodes].filter((n) => n.nodeType === 3).map((n) => n.data).join(' ').trim().replace(/\s+/g, ' ')
      return {
        key: keyOf(el), origin: origin(el), tag: el.tagName.toLowerCase(), name: el.id || (el.getAttribute('class') ?? '').trim().split(/\s+/)[0],
        text: (own || el.getAttribute('alt') || el.getAttribute('placeholder') || '').slice(0, 60),
        kids: depth > 60 || el.namespaceURI?.endsWith('svg') ? [] : layers(el).flatMap((c) => (left > 0 ? [visit(c, depth + 1)] : [])),
      }
    }
    counted = new Map()
    for (const el of document.querySelectorAll(`[${ID}]`)) counted.set(el.getAttribute(ID), (counted.get(el.getAttribute(ID)) ?? 0) + 1)
    try { return document.body ? layers(document.body).map((el) => visit(el, 0)) : [] } finally { counted = null }
  }

  /** Fra siden og indad til det, der ligger under musen. */
  function hit(x, y) {
    const chain = []
    for (let el = document.elementFromPoint(x, y); el && el !== document.documentElement; el = el.parentElement ?? el.getRootNode().host) chain.unshift(keyOf(el))
    return chain
  }

  // ---------- Hele siden på én gang ----------

  /**
   * Skærmen er så høj som siden. `100vh` skal stadig være vinduets højde, ellers strækker en forside sig uden ende.
   * Derfor bliver vh regnet ud fra `--sp-vh`. Det sker kun i visningen og aldrig i filen.
   */
  let view = 0
  let extra = 0
  const own = document.createElement('style')
  own.textContent = 'html{scrollbar-width:none}html::-webkit-scrollbar{display:none}'
  ;(document.head ?? document.documentElement).append(own)
  const tall = (css) => css
    .replace(/(^|[\s(,:*/+])(-?\d*\.?\d+)[sld]?v[hb](?![\w-])/gi, '$1calc($2 * var(--sp-vh))')
    .replace(/(^|[\s(,:*/+])(-?\d*\.?\d+)[sld]?vm(in|ax)(?![\w-])/gi, '$1calc($2 * m$3(1vw, var(--sp-vh)))')
  const HTML = /(^|,)\s*(html|:root)\s*(,|$)/i
  const seen = new WeakMap()
  function retell(rules) {
    for (const rule of rules) {
      if (rule.style) {
        const text = rule.style.cssText
        let next = tall(text)
        if (HTML.test(rule.selectorText ?? '')) next = next.replace(/((?:^|[\s;])(?:min-)?height:\s*)([\d.]+)%/gi, '$1calc($2 * var(--sp-vh))')
        if (next !== text) rule.style.cssText = next
      }
      let inner = null
      try { inner = rule.cssRules ?? rule.styleSheet?.cssRules } catch { /* Fra et andet websted. */ }
      if (inner?.length) retell(inner)
    }
  }
  function measure() {
    if (!own.isConnected) (document.head ?? document.documentElement).append(own)
    for (const sheet of [...document.styleSheets, ...(document.adoptedStyleSheets ?? [])]) {
      try {
        if (seen.get(sheet) === sheet.cssRules.length) continue
        retell(sheet.cssRules)
        seen.set(sheet, sheet.cssRules.length)
      } catch { /* Fra et andet websted. */ }
    }
    for (const el of document.querySelectorAll('[style*="vh"], [style*="vmin"], [style*="vmax"], [style*="vb"]')) {
      const next = tall(el.style.cssText)
      if (next !== el.style.cssText) el.style.cssText = next
    }
    const natural = Math.ceil(document.documentElement.getBoundingClientRect().height)
    // Noget kan stikke ud under siden, fx et element med fast placering.
    const all = page().scrollHeight
    if (all > innerHeight) extra = Math.max(0, all - natural)
    return Math.max(view, natural + extra)
  }
  function full(height) {
    if (height !== view) {
      view = height
      own.textContent += `:root{--sp-vh:${height / 100}px}`
    }
    return measure()
  }
  /** Svarer først, når siden har fået en anden højde. */
  const grown = (height, known) => new Promise((done) => {
    const look = () => { const now = full(height); if (Math.abs(now - known) > 1) { clearInterval(timer); done(now) } }
    const timer = setInterval(look, 500)
    setTimeout(() => { clearInterval(timer); done(known) }, 20000)
  })

  // ---------- Skriv direkte på siden ----------

  // Siden må gerne ændre sig, mens der bliver skrevet. Bagefter er det kun teksterne, der sendes til appen.
  let writing = null
  const text = (n) => n.nodeType === 3
  const hasText = (el) => [...el.childNodes].some((n) => text(n) && !blank(n.data))
  /** Hele overskriften, også når musen er på et fremhævet ord i den. */
  function whole(el) {
    while (el.parentElement && hasText(el.parentElement) && getComputedStyle(el).display.startsWith('inline')) el = el.parentElement
    return el
  }
  function write({ key, x, y }) {
    const start = key ? byKey(String(key)) : document.elementFromPoint(x, y)
    if (!start || !hasText(start) || /^(TEXTAREA|SELECT|OPTION)$/.test(start.tagName) || start.namespaceURI?.endsWith('svg')) return null
    const el = whole(start)
    const known = texts()
    const nodes = []
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
    while (walker.nextNode()) {
      const node = walker.currentNode
      if (blank(node.data)) continue
      const from = origin(node.parentElement)
      nodes.push({ node, shown: node.data, why: from !== 'fil' ? from : rewritten.has(node.parentElement) || !known.has(node) ? 'js' : '', ...known.get(node) })
    }
    const mine = nodes.find((n) => n.node.parentElement === start)
    if (mine?.why) return { key: keyOf(start), why: mine.why, text: mine.shown.trim() }
    if (writing) end()
    writing = { el, nodes, inside: new Set(el.querySelectorAll('*')), before: ['style', 'contenteditable', 'spellcheck'].map((a) => [a, el.getAttribute(a)]) }
    for (const [name, value] of [['outline', 'none'], ['user-select', 'text'], ['-webkit-user-select', 'text'], ['cursor', 'text']]) el.style.setProperty(name, value, 'important')
    el.setAttribute('contenteditable', 'true')
    el.setAttribute('spellcheck', 'false')
    return { key: keyOf(el), why: '' }
  }
  /** Når skærmen har fået tastaturet: Enter markerer hele teksten, og et klik sætter markøren, hvor der blev klikket. */
  function take({ key, x, y }) {
    if (!writing) return false
    writing.el.focus({ preventScroll: true })
    if (key) getSelection().selectAllChildren(writing.el)
    else caret({ x, y })
    return true
  }
  function caret({ x, y, extend, word }) {
    if (!writing) return false
    const range = document.caretRangeFromPoint?.(x, y)
    const selection = getSelection()
    if (!range || !writing.el.contains(range.startContainer)) {
      if (!extend) { selection.selectAllChildren(writing.el); selection.collapseToEnd() }
      return true
    }
    if (extend && selection.anchorNode) selection.extend(range.startContainer, range.startOffset)
    else selection.collapse(range.startContainer, range.startOffset)
    if (word) { selection.modify('move', 'backward', 'word'); selection.modify('extend', 'forward', 'word') }
    return true
  }
  /** Slutter og fortæller, hvad der nu står i hver af de tekster, der var der i forvejen. */
  function end() {
    const w = writing
    writing = null
    if (!w) return null
    const now = new Map()
    const known = new Set(w.nodes.map((n) => n.node))
    let last = null
    let waiting = ''
    let run = []
    // Browseren deler tekster op, når der bliver skrevet. Det nye hører til den gamle tekst i samme stykke.
    const close = () => {
      const old = run.filter((p) => p.node)
      if (old.length) {
        let into = old[0].node
        for (const p of run) { if (p.node) into = p.node; now.set(into, (now.get(into) ?? '') + p.text) }
        if (waiting) { now.set(old[0].node, waiting + now.get(old[0].node)); waiting = '' }
        last = into
      } else {
        const added = run.map((p) => p.text).join('')
        if (!blank(added)) { if (last) now.set(last, now.get(last) + added); else waiting += added }
      }
      run = []
    }
    const visit = (parent) => {
      for (const node of parent.childNodes) {
        if (text(node)) { if (known.has(node) || !blank(node.data) || run.length) run.push({ node: known.has(node) ? node : null, text: node.data }) }
        else if (node.nodeType !== 1) continue
        else if (w.inside.has(node)) { close(); visit(node); close() }
        else if (node.tagName === 'BR') run.push({ node: null, text: '\u2028' })
        else visit(node)
      }
    }
    visit(w.el)
    close()
    // Browseren sætter selv et usynligt linjeskift til sidst.
    if (last) now.set(last, now.get(last).replace(/\u2028+(\s*)$/, '$1'))
    const list = w.nodes.map((n) => {
      let wanted = now.get(n.node) ?? ''
      if (!n.shown.includes('\u00a0')) wanted = wanted.replace(/\u00a0/g, ' ')
      return { after: n.after ?? null, ordinal: n.ordinal ?? 0, shown: n.shown, wanted, why: n.why }
    })
    for (const [name, value] of w.before) if (value === null) w.el.removeAttribute(name); else w.el.setAttribute(name, value)
    getSelection().removeAllRanges()
    w.el.blur()
    return {
      empty: blank(list.map((n) => n.wanted).join('').replace(/\u2028/g, '')),
      list: list.filter((n) => n.wanted !== n.shown),
      cut: [...w.inside].filter((n) => n.tagName === 'BR' && !n.isConnected && idOf(n) !== null).map(idOf),
    }
  }
  const stop = () => post({ sp: 'skriv' }, '*')
  const insert = (what, value) => document.execCommand(what, false, value)
  // Sidens egne genveje må ikke mærke, at der bliver skrevet.
  for (const name of ['keydown', 'keyup', 'keypress']) addEventListener(name, (e) => {
    if (!writing) return
    e.stopImmediatePropagation()
    const command = e.metaKey || e.ctrlKey
    const button = e.key === ' ' && writing.el.closest('button, summary')
    if (button) e.preventDefault()
    if (name !== 'keydown' || e.isComposing) return
    if (button) insert('insertText', ' ')
    else if (e.key === 'Escape' || e.key === 'Tab' || (command && (e.key === 'Enter' || e.key.toLowerCase() === 's'))) { e.preventDefault(); stop() }
    else if (e.key === 'Enter') { e.preventDefault(); insert('insertLineBreak') }
  }, true)
  addEventListener('beforeinput', (e) => {
    if (!writing) return
    e.stopImmediatePropagation()
    if (/^(format|insertParagraph|insertOrdered|insertUnordered|insertFromDrop)/.test(e.inputType)) e.preventDefault()
  }, true)
  addEventListener('paste', (e) => {
    if (!writing) return
    e.preventDefault()
    e.stopImmediatePropagation()
    insert('insertText', (e.clipboardData?.getData('text/plain') ?? '').replace(/\s*[\r\n]+\s*/g, ' '))
  }, true)

  // ---------- Flyt elementer ----------

  // Mens der trækkes, følger elementet musen. Det sker kun i visningen, og filen ændres først, når der slippes.
  const LIFT = 'data-sp-loeft'
  const lifting = document.createElement('style')
  function lift({ keys, dx, dy, plain }) {
    const els = keys.flatMap((k) => byKey(String(k)) ?? [])
    for (const el of document.querySelectorAll(`[${LIFT}]`)) if (!els.includes(el)) el.removeAttribute(LIFT)
    for (const el of els) el.setAttribute(LIFT, '')
    lifting.textContent = els.length ? `[${LIFT}]{translate:${Number(dx)}px ${Number(dy)}px!important;transition:none!important;will-change:translate!important;pointer-events:none!important;${plain ? '' : 'opacity:.7!important;z-index:2147483000!important'}}[${LIFT}] *{pointer-events:none!important}` : ''
    if (!lifting.isConnected) (document.head ?? document.documentElement).append(lifting)
    return true
  }

  const free = (el) => /^(absolute|fixed)$/.test(getComputedStyle(el).position)
  const real = (r) => r.width > 0 && r.height > 0
  const HOME = { LI: /^(UL|OL|MENU)$/, TR: /^(TBODY|THEAD|TFOOT)$/, TD: /^TR$/, TH: /^TR$/, DT: /^DL$/, DD: /^DL$/, TBODY: /^TABLE$/, THEAD: /^TABLE$/, TFOOT: /^TABLE$/, OPTION: /^(SELECT|OPTGROUP)$/ }
  const BOX = /^(DIV|SECTION|ARTICLE|MAIN|HEADER|FOOTER|NAV|ASIDE|FORM|FIELDSET|FIGURE|BODY|LI|TD|TH|DD|DETAILS|DIALOG|BLOCKQUOTE)$/
  const fits = (box, els) => (origin(box) === 'fil' || box === document.body) && !hasText(box) && els.every((el) => (HOME[el.tagName] ?? BOX).test(box.tagName))
  /** De søskende, noget kan sættes ved siden af. */
  const row = (box, els) => layers(box).filter((k) => !els.includes(k) && origin(k) === 'fil' && real(k.getBoundingClientRect()) && !free(k))

  function sideways(box, kid, kids) {
    const s = getComputedStyle(box)
    if (s.display.includes('flex')) return s.flexDirection.startsWith('row')
    if (s.display.includes('grid')) return s.gridTemplateColumns.trim().split(/\s+/).length > 1
    if (getComputedStyle(kid).display.startsWith('inline')) return true
    const a = kid.getBoundingClientRect()
    return kids.some((k) => { const b = k.getBoundingClientRect(); return k !== kid && (b.left >= a.right || b.right <= a.left) && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > Math.min(a.height, b.height) / 2 })
  }
  const backwards = (box, across) => {
    const s = getComputedStyle(box)
    const turned = s.display.includes('flex') && s.flexDirection.endsWith('reverse')
    return turned !== (across && s.direction === 'rtl')
  }
  function beside(box, els, ref, after, line) {
    const now = layers(box)
    const next = now.filter((k) => !els.includes(k))
    next.splice(next.indexOf(ref) + (after ? 1 : 0), 0, ...els)
    return { key: keyOf(ref), id: idOf(ref), ...reach(ref), side: after ? 'efter' : 'foer', line, box: boxOf(box), same: next.length === now.length && next.every((k, i) => k === now[i]) }
  }
  const boxOf = (el) => box(el.getBoundingClientRect())

  /** Hvor det, der trækkes i, skal ind, hvis der slippes her. */
  function spot({ x, y, keys, deep }) {
    const els = keys.flatMap((k) => byKey(String(k)) ?? [])
    const under = document.elementFromPoint(x, y)
    if (!els.length || !under || !document.body) return null
    const parent = els[0].parentElement
    const up = []
    for (let el = under; el && el !== document.documentElement; el = el.parentElement) if (!els.some((e) => e.contains(el))) up.push(el)
    const open = up.filter((el) => fits(el, els))
    // Søskende bytter plads. Ind i en af dem kommer man, når den er tom, eller med Cmd/Ctrl.
    const empty = open.find((el) => el !== parent && !layers(el).some((k) => !els.includes(k)))
    const alike = parent.className && open.find((el) => el.tagName === parent.tagName && el.className === parent.className)
    // Lidt ved siden af tæller også. Ellers er det let at tabe elementet ud af rækken.
    const p = parent.getBoundingClientRect()
    const home = x > p.left - 16 && x < p.right + 16 && y > p.top - 16 && y < p.bottom + 16
    const into = (deep ? open[0] : empty ?? (home ? parent : alike)) ?? open[0]
    if (!into) return null
    const kids = row(into, els)
    if (!kids.length) return origin(into) === 'fil' && !layers(into).some((k) => !els.includes(k)) ? { key: keyOf(into), id: idOf(into), ...reach(into), side: 'i', line: null, box: boxOf(into), same: els.every((el) => el.parentElement === into) } : null
    const far = (k) => { const r = k.getBoundingClientRect(); return Math.hypot(Math.max(r.left - x, 0, x - r.right), Math.max(r.top - y, 0, y - r.bottom)) }
    const ref = kids.reduce((a, b) => (far(b) < far(a) ? b : a))
    const r = ref.getBoundingClientRect()
    const across = sideways(into, ref, kids)
    const past = across ? x > (r.left + r.right) / 2 : y > (r.top + r.bottom) / 2
    const s = getComputedStyle(into)
    const air = Math.min(12, (parseFloat(across ? s.columnGap : s.rowGap) || 0) / 2)
    const line = across ? { x: past ? r.right + air : r.left - air, y: r.top, w: 0, h: r.height } : { x: r.left, y: past ? r.bottom + air : r.top - air, w: r.width, h: 0 }
    return beside(into, els, ref, past !== backwards(into, across), line)
  }
  /** Én plads frem eller tilbage blandt søskende. `x` og `y` er pilens retning. */
  function shuffle({ keys, x, y }) {
    const els = keys.flatMap((k) => byKey(String(k)) ?? [])
    const parent = els[0]?.parentElement
    if (!parent || els.some((el) => el.parentElement !== parent)) return null
    const all = layers(parent).filter((k) => els.includes(k) || (origin(k) === 'fil' && real(k.getBoundingClientRect()) && !free(k)))
    const forward = (x || y) > 0 !== backwards(parent, !!x)
    const ref = forward ? all.slice(all.indexOf(els.at(-1)) + 1).find((k) => !els.includes(k)) : all.slice(0, all.indexOf(els[0])).reverse().find((k) => !els.includes(k))
    return ref ? beside(parent, els, ref, forward, null) : null
  }
  /** De værdier, der flytter et frit placeret element. Er det holdt fast i højre side, er det den, der skal rettes. */
  function nudged({ keys, dx, dy }) {
    return keys.flatMap((k) => {
      const el = byKey(String(k))
      if (!el || !free(el)) return []
      const s = getComputedStyle(el)
      const set = (p) => winner(el, p).from !== 'ingen'
      return [['left', 'right', Number(dx), 'width', 'offsetLeft'], ['top', 'bottom', Number(dy), 'height', 'offsetTop']].flatMap(([a, b, by, size, offset]) => {
        if (!by) return []
        const [first, second] = [set(a), set(b)]
        const list = []
        const now = (p, spare) => (Number.isFinite(parseFloat(s[p])) ? parseFloat(s[p]) : spare)
        if (first || !second) list.push([a, now(a, el[offset]) + by])
        if (second && !(first && set(size))) list.push([b, now(b, 0) - by])
        return list.map(([property, value]) => ({ key: k, property, value: `${Math.round(value)}px` }))
      })
    })
  }
  /** De elementer, en ramme rører: det yderste lag, hvor der er noget at vælge imellem. */
  function touched({ x, y, w, h }) {
    const area = (el) => { const r = el.getBoundingClientRect(); return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, ok: real(r) } }
    let list = document.body ? layers(document.body) : []
    for (;;) {
      const hits = list.filter((el) => { const r = area(el); return r.ok && r.left < x + w && r.right > x && r.top < y + h && r.bottom > y })
      const one = hits.length === 1 ? hits[0] : null
      const r = one && area(one)
      const around = r && r.left <= x && r.top <= y && r.right >= x + w && r.bottom >= y + h
      if (!one || !(around || list.length === 1) || one.namespaceURI?.endsWith('svg') || !layers(one).length) return hits.map(keyOf)
      list = layers(one)
    }
  }

  // ---------- Afspil ----------

  /** Forbindelserne på siden: nummer og udløser. Appen bestemmer selv, hvad der sker, når en af dem bliver udløst. */
  let links = null
  let areas = false
  const spots = document.createElement('style')
  spots.textContent = '[data-sp-omraade]{outline:2px solid #ff7a4d!important;outline-offset:2px!important;box-shadow:inset 0 0 0 999px #ff7a4d33!important}'
  const linkAt = (start, trigger) => {
    for (let el = start; el?.closest; el = el.parentElement ?? el.getRootNode().host) {
      const link = links.get(idOf(el))
      if (link?.udloeser === trigger) return { el, link }
    }
    return null
  }
  const fire = (id) => post({ sp: 'proto', id }, '*')
  function mark(on) {
    if (!spots.isConnected) (document.head ?? document.documentElement).append(spots)
    for (const el of document.querySelectorAll('[data-sp-omraade]')) el.removeAttribute('data-sp-omraade')
    if (on) for (const el of document.querySelectorAll(`[${ID}], a[href]`)) if (el !== document.body && links.has(idOf(el))) el.setAttribute('data-sp-omraade', '')
  }
  function play({ list, show }) {
    const begun = !links
    links = new Map(list.map((l) => [l.id, l]))
    areas = !!show
    mark(areas)
    for (const l of list) if (l.udloeser === 'scroll' && !l.seen) watch(byId(l.id), l.id)
    if (begun) start()
    return true
  }
  /** Først når elementet har været ude af syne og bliver rullet frem. */
  const watched = new WeakSet()
  function watch(el, id) {
    if (!el || watched.has(el)) return
    watched.add(el)
    let away = false
    new Watch(([e]) => { if (!e.isIntersecting) away = true; else if (away) { away = false; fire(id) } }, { root: document, threshold: 0.4 }).observe(el)
  }
  const typed = (el) => !!el?.closest?.('input, textarea, select, [contenteditable]')
  function start() {
    const on = (type, work) => listen.call(window, type, work, true)
    on('click', (e) => {
      const target = e.composedPath()[0]
      const found = linkAt(target.nodeType === 1 ? target : target.parentElement, 'klik')
      const anchor = target.closest?.('a[href]')
      const href = anchor?.getAttribute('href').trim() ?? ''
      if (found && found.link.fra !== 'href') {
        if (anchor || found.el.closest('button, input')) e.preventDefault()
        // Forbindelsen gælder i stedet for det, knappen ellers gjorde. Ellers når en menu at blinke, før skærmen skifter.
        if (found.link.fra === 'onclick' || /^(gaa-til|tilbage|aabn-overlay)$/.test(found.link.handling)) e.stopImmediatePropagation()
        return fire(found.link.id)
      }
      if (found || (anchor && !href.startsWith('#'))) {
        // Et almindeligt link. Stopper sidens egen kode det selv, som faner og menuer gør, sker der ikke mere.
        let stopped = false
        e.preventDefault()
        Object.defineProperty(e, 'preventDefault', { value: () => { stopped = true } })
        setTimeout(() => {
          if (stopped || /^javascript:/i.test(href)) return
          if (found) fire(found.link.id)
          else post({ sp: 'proto', href: href.slice(0, 2000) }, '*')
        })
        return
      }
      if (anchor) return
      // Et klik ved siden af viser kort, hvor der kan klikkes.
      if (!areas && !target.closest?.('button, input, select, textarea, label, summary, [onclick]')) { mark(true); setTimeout(() => mark(areas), 350) }
    })
    on('pointerdown', (e) => { const found = linkAt(e.target, 'tryk'); if (found) fire(found.link.id) })
    let over = null
    on('pointerover', (e) => {
      const found = linkAt(e.target, 'hover')
      if (found && found.el !== over) fire(found.link.id)
      over = found?.el ?? null
    })
    on('keydown', (e) => {
      if (typed(e.target) || e.metaKey || e.ctrlKey || e.altKey) return
      const key = e.key === ' ' ? 'mellemrum' : e.key.toLowerCase()
      const link = [...links.values()].find((l) => l.udloeser === 'tast' && l.tast.toLowerCase() === key)
      if (link) { e.preventDefault(); fire(link.id) } else if (key === 'escape' || key === 'r') post({ sp: 'proto', key }, '*')
    })
    on('submit', (e) => e.preventDefault())
  }
  const anchored = (to) => { const id = String(to).replace(/^#/, ''); return document.getElementById(id) ?? document.getElementsByName(id)[0] ?? (id === 'top' ? document.documentElement : null) }

  const page = () => document.scrollingElement ?? document.documentElement
  const byId = (id) => document.querySelector(`[${ID}="${Number(id)}"]`)
  const everything = () => [...document.querySelectorAll('*')]

  const answers = {
    ping: () => true,
    hit: ({ x, y }) => hit(x, y),
    describe: ({ key }) => byKey(String(key)) && describe(byKey(String(key))),
    rects: ({ keys }) => keys.map((k) => { const el = byKey(String(k)); return el && { key: String(k), rect: boxOf(el) } }),
    body: () => document.body && describe(document.body),
    lift,
    spot,
    shuffle,
    nudged,
    touched,
    winner: ({ key, property }) => byKey(String(key)) && winner(byKey(String(key)), String(property)),
    home: ({ key }) => byKey(String(key)) && home(byKey(String(key))),
    tree,
    reveal: ({ key }) => {
      const el = byKey(String(key))
      const r = el?.getBoundingClientRect()
      if (r && (r.bottom < 0 || r.top > innerHeight || r.right < 0 || r.left > innerWidth)) el.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' })
      return true
    },
    scroll: ({ to, by }) => {
      const el = page()
      if (typeof to === 'number') el.scrollTo({ top: to, behavior: 'instant' })
      if (typeof by === 'number') el.scrollBy({ top: by, behavior: 'instant' })
      return el.scrollTop
    },
    height: () => Math.max(page().scrollHeight, document.body?.scrollHeight ?? 0),
    full: ({ height }) => full(Number(height)),
    grown: ({ height, known }) => grown(Number(height), Number(known)),
    // Når en ny udgave tager over, må intet glide ind forfra.
    settle: () => new Promise((done) => {
      const finish = () => { for (const a of document.getAnimations()) try { a.finish() } catch { /* Kører uden ende. */ } }
      setTimeout(finish, 60)
      setTimeout(() => { finish(); done(true) }, 140)
    }),
    write,
    take,
    caret,
    writeEnd: end,
    play,
    slide: ({ to }) => { anchored(to)?.scrollIntoView({ behavior: 'smooth', block: 'start' }); return true },
    // Siden kører selv den JS, der står på dens eget element. Er JS slået fra, afviser browseren det.
    code: ({ id, js }) => { new Function(String(js)).call(byId(id)); return true },
    listens: ({ ids }) => ids.filter((id) => { for (let el = byId(id); el && el !== document.body; el = el.parentElement) if (heard.has(el) || el.onclick || el.onsubmit) return true; return false }),
    // Kun til prøverne.
    press: ({ id }) => { byId(id)?.click(); return true },
    all: () => everything().map((el) => describe(el)),
    snapshot: () => {
      const out = []
      const walker = document.createTreeWalker(document, NodeFilter.SHOW_TEXT)
      while (walker.nextNode()) if (!blank(walker.currentNode.data)) out.push(walker.currentNode.data)
      return out
    },
    styles: () => everything().map((el) => {
      const s = getComputedStyle(el)
      return [idOf(el), s.color, s.backgroundColor]
    }),
    visible: () => everything().every((el) => getComputedStyle(el).opacity === '1'),
    result: () => window.spResult ?? null,
  }

  addEventListener('message', (e) => {
    if (e.source !== app || e.data?.sp !== 'spørg') return
    e.stopImmediatePropagation()
    let data = null
    try { data = answers[e.data.type]?.(e.data) ?? null } catch (error) { data = { error: String(error) } }
    const answer = (data) => post({ sp: 'svar', n: e.data.n, data }, '*')
    if (data?.then) data.then(answer, () => answer(null))
    else answer(data)
  }, true)
})()
