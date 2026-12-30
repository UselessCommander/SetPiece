import { invoke } from '@tauri-apps/api/core'

export type Placed = { fil: string; x: number; y: number; bredde: number; hoejde: number; kilde?: string; js?: boolean; /** `false`: skærmen er kun så høj som `hoejde`. Ellers viser den hele siden. */ fuld?: boolean }
export type Info = {
  name: string; folder: string; trusted: boolean; screens: Placed[]; files: string[]
  problem: string | null; undo: string | null; redo: string | null
}
export type Changed = { file: string; line: number; before: string; after: string; old: string; new: string; shift: [number, number] }
export type After = { changes: Changed[]; info: Info }
export type RuleInfo = { file: string; line: number; selector: string; value: string | null }
export type Recent = { name: string; path: string }
export type Start = { project: Info | null; recent: Recent[]; recovered: boolean; test: string | null }
export type Spot = { x: number; y: number; bredde: number; hoejde: number }

export const api = {
  start: () => invoke<Start>('start'),
  create: (name: string) => invoke<Info | null>('project_new', { name }),
  open: (path: string | null) => invoke<Info | null>('project_open', { path }),
  example: () => invoke<Info>('project_example'),
  close: () => invoke<Recent[]>('project_close'),
  trust: () => invoke<Info>('project_trust'),

  url: (file: string, js: boolean) => invoke<string>('screen_url', { file, js }),
  closed: (url: string) => invoke('screen_closed', { url }),
  add: (text: string | null, spot: Spot, name: string | null = null, kilde: string | null = null) => invoke<{ file: string; after: After }>('screen_add', { text, name, kilde, spot }),
  remove: (files: string[]) => invoke<After>('screens_remove', { files }),
  copy: (files: string[]) => invoke<{ files: string[]; after: After }>('screens_copy', { files }),
  rename: (file: string, name: string) => invoke<{ file: string; after: After }>('screen_rename', { file, name }),
  place: (screens: Placed[], label: string) => invoke<After>('screens_place', { screens, label }),

  text: (file: string, after: number | null, ordinal: number, shown: string, wanted: string) => invoke<After>('edit_text', { file, after, ordinal, shown, wanted }),
  texts: (file: string, list: { after: number | null; ordinal: number; shown: string; wanted: string }[], cut: number[]) => invoke<After>('edit_texts', { file, list, cut }),
  ruleInfo: (screen: string, mark: string, property: string) => invoke<RuleInfo>('rule_info', { screen, mark, property }),
  rule: (screen: string, mark: string, property: string, value: string) => invoke<After>('edit_rule', { screen, mark, property, value }),
  element: (file: string, id: number, property: string, value: string, important: boolean) => invoke<After>('edit_element', { file, id, property, value, important }),
  step: (back: boolean) => invoke<After | null>('step', { back }),

  place_of: (file: string, id: number) => invoke<{ line: number; code: string; from: number; to: number }>('element', { file, id }),
  tagAt: (file: string, place: number) => invoke<number | null>('tag_at', { file, place }),
  code: (file: string) => invoke<{ text: string; draft: [string, string] | null }>('code', { file }),
  draft: (file: string, base: string, text: string | null) => invoke('draft', { file, base, text }),
  type: (file: string, base: string, text: string) => invoke<After>('type_code', { file, base, text }),

  sharpen: (factor: number) => invoke('sharpen', { factor }),
  pulse: () => invoke('pulse'),
  replaceWindow: () => invoke('replace_window'),
  done: (report: unknown, close = true) => invoke('test_done', { report: JSON.stringify(report, null, 1), close }),
}
