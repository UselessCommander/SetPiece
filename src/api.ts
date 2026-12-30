import { invoke } from '@tauri-apps/api/core'

export type Placed = { fil: string; x: number; y: number; bredde: number; hoejde: number }
export type Changed = { file: string; line: number; before: string; after: string; old: string; new: string }
export type RuleInfo = { file: string; line: number; selector: string; value: string }
export type Property = 'color' | 'background-color'

export const api = {
  start: () => invoke<{ screens: Placed[]; folder: string; recovered: boolean; test: string | null }>('start'),
  url: (file: string, js: boolean) => invoke<string>('screen_url', { file, js }),
  closed: (url: string) => invoke('screen_closed', { url }),
  text: (file: string, after: number | null, ordinal: number, shown: string, wanted: string) => invoke<Changed>('edit_text', { file, after, ordinal, shown, wanted }),
  ruleInfo: (screen: string, mark: string, property: string) => invoke<RuleInfo>('rule_info', { screen, mark, property }),
  rule: (screen: string, mark: string, property: string, value: string) => invoke<Changed>('edit_rule', { screen, mark, property, value }),
  element: (file: string, id: number, property: string, value: string, important: boolean) => invoke<Changed>('edit_element', { file, id, property, value, important }),
  step: (back: boolean) => invoke<Changed | null>('step', { back }),
  line: (file: string, id: number) => invoke<[number, string]>('line_of_element', { file, id }),
  paste: (text: string) => invoke<string>('paste_screen', { text }),
  save: (screens: Placed[]) => invoke('save_layout', { screens }),
  sharpen: (factor: number) => invoke('sharpen', { factor }),
  pulse: () => invoke('pulse'),
  replaceWindow: () => invoke('replace_window'),
  done: (report: unknown, close = true) => invoke('test_done', { report: JSON.stringify(report, null, 1), close }),
}
