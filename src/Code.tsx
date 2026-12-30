import { css } from '@codemirror/lang-css'
import { html } from '@codemirror/lang-html'
import { javascript } from '@codemirror/lang-javascript'
import { ensureSyntaxTree, HighlightStyle, syntaxHighlighting, syntaxTree } from '@codemirror/language'
import { type Diagnostic, linter, lintGutter } from '@codemirror/lint'
import { Annotation, EditorState, Prec } from '@codemirror/state'
import { EditorView, keymap } from '@codemirror/view'
import { tags as t } from '@lezer/highlight'
import { basicSetup } from 'codemirror'
import { undo } from '@codemirror/commands'
import { useCallback, useEffect, useRef, useState } from 'react'
import { type After, api } from './api'

/** Fejl i CSS og JS. HTML er aldrig ugyldig; browseren retter selv op på den. */
export function problems(state: EditorState, file: string): { from: number; to: number }[] {
  const tree = ensureSyntaxTree(state, state.doc.length, 500) ?? syntaxTree(state)
  const found: { from: number; to: number }[] = []
  let inside = file.endsWith('.html') ? 0 : 1
  tree.iterate({
    enter: (n) => {
      if (n.name === 'Script' || n.name === 'StyleSheet') inside++
      if (inside && n.type.isError && found.length < 20) found.push({ from: n.from, to: Math.max(n.to, Math.min(n.from + 1, state.doc.length)) })
    },
    leave: (n) => { if (n.name === 'Script' || n.name === 'StyleSheet') inside-- },
  })
  return found
}

const colours = HighlightStyle.define([
  { tag: [t.tagName, t.keyword], color: '#ff9c78' },
  { tag: [t.attributeName, t.propertyName], color: '#9fd6bd' },
  { tag: [t.string, t.attributeValue], color: '#e8cf8b' },
  { tag: [t.number, t.unit, t.color, t.bool, t.null], color: '#c7b6f2' },
  { tag: [t.className, t.function(t.variableName), t.labelName], color: '#8fc4ee' },
  { tag: t.comment, color: '#7f948a', fontStyle: 'italic' },
  { tag: [t.punctuation, t.bracket], color: '#9db0a7' },
])
const look = EditorView.theme({
  '&': { height: '100%', color: '#e9e6dd', backgroundColor: '#0c1512', fontSize: '12.5px' },
  '.cm-scroller': { fontFamily: 'ui-monospace, Menlo, Consolas, monospace' },
  '.cm-gutters': { backgroundColor: '#0c1512', color: '#5f766b', border: 0 },
  '.cm-activeLine, .cm-activeLineGutter': { backgroundColor: '#ffffff0a' },
  '&.cm-focused .cm-selectionBackground, .cm-selectionBackground': { backgroundColor: '#2f6a55 !important' },
  '.cm-cursor': { borderLeftColor: '#ff7a4d' },
  '.cm-tooltip, .cm-panels': { backgroundColor: '#22332d', color: '#e9e6dd', border: '1px solid #2c3f38' },
}, { dark: true })

/** Ændringer, appen selv laver i editoren. */
const Ours = Annotation.define<boolean>()

export type Goto = { file: string; id: number }
type Props = {
  file: string
  files: string[]
  onFile: (file: string) => void
  /** Tæller op, når filen er ændret, uanset af hvem. */
  revision: number
  goto: Goto | null
  /** Tekst, der skal findes, fx i et script. */
  search: { file: string; text: string } | null
  /** Markøren er flyttet ind i et element. */
  onElement: (file: string, id: number) => void
  onChanged: (after: After) => void
  onStep: (back: boolean) => Promise<void>
  onMessage: (text: string) => void
  big: boolean
  onBig: () => void
}

/** Den sidste søgning, så den ikke gentages, når fanen åbnes igen. */
let searched: object | null = null

export function Code(props: Props) {
  const { file, files, revision, goto, big } = props
  const place = useRef<HTMLDivElement>(null)
  const view = useRef<EditorView | null>(null)
  /** Filen, som Rust kender den. */
  const base = useRef('')
  const [error, setError] = useState<number | null>(null)
  const [other, setOther] = useState<string | null>(null)
  const latest = useRef(props)
  latest.current = props
  const queue = useRef<Promise<unknown>>(Promise.resolve())
  const timer = useRef(0)

  const text = () => view.current!.state.doc.toString()
  const replace = useCallback((next: string) => {
    const v = view.current!
    const now = v.state.doc.toString()
    if (now === next) return
    // Kun det, der er forskelligt, så markøren bliver stående.
    let from = 0
    while (from < now.length && from < next.length && now[from] === next[from]) from++
    let same = 0
    while (same < Math.min(now.length, next.length) - from && now[now.length - 1 - same] === next[next.length - 1 - same]) same++
    v.dispatch({ changes: { from, to: now.length - same, insert: next.slice(from, next.length - same) }, annotations: Ours.of(true) })
  }, [])

  /** Gemmer det skrevne. Er koden i stykker, vises den sidste udgave, der virkede, til den er hel igen. */
  const commit = useCallback((force = false) => {
    clearTimeout(timer.current)
    const work = queue.current.then(async () => {
      const v = view.current
      if (!v) return
      const wanted = text()
      if (wanted === base.current) { setError(null); return void api.draft(file, '', null) }
      const wrong = problems(v.state, file)[0]
      if (wrong && !force) return setError(v.state.doc.lineAt(wrong.from).number)
      try {
        const after = await api.type(file, base.current, wanted)
        base.current = wanted
        setError(null)
        latest.current.onChanged(after)
      } catch (e) {
        if (e !== 'ændret') return latest.current.onMessage(String(e))
        setOther((await api.code(file)).text)
      }
    })
    queue.current = work.catch(() => {})
    return work
  }, [file])

  // Én editor for hver fil.
  useEffect(() => {
    let gone = false
    let follow = 0
    const language = file.endsWith('.css') ? css() : file.endsWith('.js') ? javascript() : html()
    api.code(file).then(({ text: known, draft }) => {
      if (gone || !place.current) return
      base.current = draft ? draft[0] : known
      const state = EditorState.create({
        doc: draft ? draft[1] : known,
        extensions: [
          Prec.highest(keymap.of([
            { key: 'Mod-z', run: (v) => { if (text() !== base.current && undo(v)) return true; void latest.current.onStep(true); return true } },
            { key: 'Mod-Shift-z', run: () => { void latest.current.onStep(false); return true } },
            { key: 'Mod-y', run: () => { void latest.current.onStep(false); return true } },
            { key: 'Mod-s', run: () => { void commit(); return true } },
          ])),
          basicSetup, language, look, syntaxHighlighting(colours), lintGutter(), EditorView.lineWrapping,
          EditorState.phrases.of({ Find: 'Find', Replace: 'Erstat', next: 'næste', previous: 'forrige', all: 'alle', replace: 'erstat', 'replace all': 'erstat alle', 'match case': 'store/små', 'by word': 'hele ord', close: 'luk' }),
          linter((v): Diagnostic[] => problems(v.state, file).map((p) => ({ ...p, severity: 'error', message: 'Koden kan ikke læses her.' })), { delay: 300 }),
          EditorView.updateListener.of((u) => {
            const ours = u.transactions.some((tr) => tr.annotation(Ours))
            if (u.docChanged && !ours) {
              void api.draft(file, base.current, text())
              clearTimeout(timer.current)
              timer.current = window.setTimeout(() => void commit(), 350)
            }
            if (!ours && u.selectionSet && !u.docChanged && u.view.hasFocus && file.endsWith('.html')) {
              clearTimeout(follow)
              follow = window.setTimeout(() => {
                if (text() !== base.current) return
                let node = syntaxTree(u.view.state).resolveInner(u.view.state.selection.main.head, 1)
                while (node.name !== 'Element' && node.parent) node = node.parent
                if (node.name === 'Element') api.tagAt(file, node.from).then((id) => { if (id !== null) latest.current.onElement(file, id) }, () => {})
              }, 200)
            }
          }),
        ],
      })
      view.current = new EditorView({ state, parent: place.current })
      if (draft) void commit()
      jump()
      find()
    }, (e) => latest.current.onMessage(String(e)))
    return () => {
      gone = true
      clearTimeout(follow)
      // Det sidste, der blev skrevet, gemmes, hvis det kan. Ellers ligger det som kladde.
      if (view.current && text() !== base.current) void commit()
      const old = view.current
      void queue.current.then(() => old?.destroy())
      view.current = null
      setError(null)
      setOther(null)
    }
  }, [file, commit])

  // Filen er ændret: af designfanen, af fortryd eller af et andet program.
  useEffect(() => {
    if (!view.current) return
    const work = queue.current.then(async () => {
      const known = (await api.code(file)).text
      if (!view.current || known === base.current) return
      if (text() === base.current || text() === known) {
        base.current = known
        replace(known)
        setError(null)
        void api.draft(file, '', null)
      } else setOther(known)
    })
    queue.current = work.catch(() => {})
  }, [revision, file, replace])

  // Vis stedet for det markerede element, men aldrig mens der bliver skrevet.
  const jump = useCallback(() => {
    const to = latest.current.goto
    if (!to || to.file !== file || !view.current || view.current.hasFocus || text() !== base.current) return
    api.place_of(to.file, to.id).then((p) => {
      const v = view.current
      if (!v || v.hasFocus || p.to > v.state.doc.length) return
      v.dispatch({ selection: { anchor: p.from, head: p.to }, effects: EditorView.scrollIntoView(p.from, { y: 'center' }), annotations: Ours.of(true) })
    }, () => {})
  }, [file])
  useEffect(jump, [goto?.file, goto?.id, revision, jump])

  const { search } = props
  const find = useCallback(() => {
    const to = latest.current.search
    const v = view.current
    if (!to || to.file !== file || !v || to === searched) return
    searched = to
    const all = v.state.doc.toString()
    // Er teksten sat sammen af flere stykker, ledes der efter det længste, der står i koden.
    const words = to.text.split(/\s+/)
    for (let n = words.length; n > 0; n--) for (let i = 0; i + n <= words.length; i++) {
      const piece = words.slice(i, i + n).join(' ')
      const at = piece.length > 2 ? all.lastIndexOf(piece) : -1
      if (at < 0) continue
      v.focus()
      return v.dispatch({ selection: { anchor: at, head: at + piece.length }, effects: EditorView.scrollIntoView(at, { y: 'center' }), annotations: Ours.of(true) })
    }
    latest.current.onMessage('Teksten blev ikke fundet i koden.')
  }, [file])
  useEffect(find, [search, find])

  const keepMine = () => { base.current = other!; setOther(null); void commit(true) }
  const useOther = () => { base.current = other!; replace(other!); setOther(null); setError(null); void api.draft(file, '', null) }

  return (
    <div className="code">
      <div className="row">
        <select aria-label="Fil" value={file} onChange={(e) => props.onFile(e.target.value)}>{files.map((f) => <option key={f} value={f}>{f.replace('skaerme/', '')}</option>)}</select>
        <button onClick={props.onBig}>{big ? 'Gør smal' : 'Gør stor'}</button>
      </div>
      {error !== null && <p className="note" role="status">Fejl på linje {error}. Skærmen viser den sidste udgave, der virkede. <button onClick={() => void commit(true)}>Gem alligevel</button></p>}
      {other !== null && (
        <div className="both" role="alertdialog" aria-label="To udgaver">
          <p>Filen er ændret et andet sted, mens du skrev. Hvilken udgave vil du beholde?</p>
          <div><strong>Din</strong><pre>{onlyIn(text(), other)}</pre><button onClick={keepMine}>Behold min</button></div>
          <div><strong>Den anden</strong><pre>{onlyIn(other, text())}</pre><button onClick={useOther}>Brug den anden</button></div>
        </div>
      )}
      <div className="editor" ref={place} />
    </div>
  )
}

/** De linjer, der kun står i den ene udgave. */
function onlyIn(mine: string, theirs: string) {
  const left = new Map<string, number>()
  for (const line of theirs.split('\n')) left.set(line, (left.get(line) ?? 0) + 1)
  const only = mine.split('\n').flatMap((line, i) => {
    const n = left.get(line) ?? 0
    left.set(line, n - 1)
    return n > 0 ? [] : [`${i + 1}: ${line.trim()}`]
  })
  return only.length ? only.slice(0, 40).join('\n') : 'Her mangler linjer, som den anden har.'
}
