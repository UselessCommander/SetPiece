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

  function describe(el) {
    const all = texts()
    const range = document.createRange()
    const style = getComputedStyle(el)
    return {
      key: keyOf(el),
      id: idOf(el),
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

  const page = () => document.scrollingElement ?? document.documentElement
  const byId = (id) => document.querySelector(`[${ID}="${Number(id)}"]`)
  const everything = () => [...document.querySelectorAll('*')]

  const answers = {
    ping: () => true,
    hit: ({ x, y }) => hit(x, y),
    describe: ({ key }) => byKey(String(key)) && describe(byKey(String(key))),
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
    // Kun til prøverne.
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
    result: () => window.spResult ?? null,
  }

  addEventListener('message', (e) => {
    if (e.source !== app || e.data?.sp !== 'spørg') return
    e.stopImmediatePropagation()
    let data = null
    try { data = answers[e.data.type]?.(e.data) ?? null } catch (error) { data = { error: String(error) } }
    post({ sp: 'svar', n: e.data.n, data }, '*')
  }, true)
})()
