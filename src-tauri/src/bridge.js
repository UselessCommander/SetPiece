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

  function origin(el) {
    const id = idOf(el)
    if (id === null) return IMPLIED.test(el.tagName) ? 'usynlig' : 'js'
    return document.querySelectorAll(`[${ID}="${id}"]`).length === 1 ? 'fil' : 'flere'
  }

  // ---------- Hvilken regel bestemmer værdien? ----------

  function* allRules(list) {
    for (const rule of list) {
      if (rule.style) yield rule
      let inner = null
      try { inner = rule.cssRules ?? rule.styleSheet?.cssRules } catch { /* Fra et andet websted. */ }
      if (inner?.length) yield* allRules(inner)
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

  /**
   * I stedet for at regne kaskaden ud prøver vi os frem: Sæt en særlig værdi i én regel ad gangen, og se, om elementet
   * får den. Så er lag, vægt, medier og rækkefølge altid som i browseren. Alt sættes tilbage, før der bliver tegnet.
   */
  function winner(start, property) {
    const custom = property.startsWith('--')
    const probe = custom ? 'sp-proeve' : 'rgb(1, 2, 3)'
    const short = property === 'background-color' ? 'background' : null
    const { rules, hidden } = sheets()
    const quiet = document.createElement('style')
    quiet.textContent = '*{transition:none!important;animation:none!important}'
    ;(document.head ?? document.documentElement).append(quiet)
    const read = (el) => getComputedStyle(el).getPropertyValue(property).trim()
    try {
      const has = (style) => style.getPropertyValue(property) || (short && style.getPropertyValue(short))
      const candidates = rules.filter((r) => has(r.style))
      const inherits = custom || property === 'color'
      for (let el = start; el; el = inherits ? el.parentElement : null) {
        for (const rule of candidates) {
          const before = rule.style.cssText
          const priority = rule.style.getPropertyPriority(property) || (short && rule.style.getPropertyPriority(short)) || ''
          rule.style.setProperty(property, probe, priority)
          const hit = read(el) === probe
          rule.style.cssText = before
          if (!hit) continue
          const mark = rule.style.getPropertyValue(RULE).trim().replace(/^["']|["']$/g, '')
          let count = 1
          try { count = document.querySelectorAll(rule.selectorText).length } catch { /* Uden vælger. */ }
          return { from: mark ? 'regel' : 'js-css', mark, selector: rule.selectorText ?? '', count, important: priority === 'important', inherited: el !== start }
        }
        if (el.style && has(el.style)) {
          return { from: origin(el) === 'fil' ? 'element' : 'js', id: idOf(el), important: el.style.getPropertyPriority(property) === 'important', inherited: el !== start }
        }
      }
      return { from: hidden ? 'ukendt' : 'ingen' }
    } finally {
      quiet.remove()
    }
  }

  // ---------- Svar til appen ----------

  const box = (r) => ({ x: r.left, y: r.top, w: r.width, h: r.height })
  function describe(el) {
    const all = texts()
    const range = document.createRange()
    const style = getComputedStyle(el)
    return {
      id: idOf(el),
      origin: origin(el),
      tag: el.tagName.toLowerCase(),
      classes: el.getAttribute('class') ?? '',
      rect: box(el.getBoundingClientRect()),
      color: style.color,
      background: style.backgroundColor,
      texts: [...el.childNodes].filter((n) => n.nodeType === 3 && !blank(n.data)).map((n) => {
        range.selectNodeContents(n)
        return { text: n.data, js: rewritten.has(el), rect: box(range.getBoundingClientRect()), ...(all.get(n) ?? { after: null, ordinal: -1 }) }
      }),
    }
  }
  const byId = (id) => document.querySelector(`[${ID}="${Number(id)}"]`)
  const everything = () => [...document.querySelectorAll('*')]

  const answers = {
    ping: () => true,
    hit: ({ x, y }) => {
      const el = document.elementFromPoint(x, y)
      return el && describe(el)
    },
    describe: ({ id }) => byId(id) && describe(byId(id)),
    winner: ({ id, property }) => byId(id) && winner(byId(id), String(property)),
    // Kun til prøverne.
    all: () => everything().map(describe),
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
