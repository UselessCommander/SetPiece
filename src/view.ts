import type { Placed } from './api'

export type View = { x: number; y: number; z: number }

/** Lærredet, som det er lige nu. Prøverne bruger det til at zoome på samme måde som en bruger. */
export const canvas = {
  move: (_: View) => {},
  /** Skærme uden for vinduet bliver ikke tegnet. */
  cull: false,
}
const [SMALLEST, LARGEST] = [0.02, 8]
export const clampZoom = (z: number) => Math.min(LARGEST, Math.max(SMALLEST, z))

/** Zoomer, så punktet under musen bliver stående. */
export function zoomAt(view: View, px: number, py: number, factor: number): View {
  const z = clampZoom(view.z * factor)
  return { z, x: px - ((px - view.x) * z) / view.z, y: py - ((py - view.y) * z) / view.z }
}

export function fit(screens: Placed[], width: number, height: number): View {
  if (!screens.length) return { x: 0, y: 0, z: 1 }
  const [left, top] = [Math.min(...screens.map((s) => s.x)), Math.min(...screens.map((s) => s.y))]
  const [right, bottom] = [Math.max(...screens.map((s) => s.x + s.bredde)), Math.max(...screens.map((s) => s.y + s.hoejde))]
  // Over navnet står forløbet, når skærmen er et startpunkt.
  const above = screens.some((s) => s.start) ? 32 : 0
  const z = clampZoom(Math.min((width - 80) / (right - left), (height - 80 - above) / (bottom - top)))
  return { z, x: (width - (right - left) * z) / 2 - left * z, y: (height + above - (bottom - top) * z) / 2 - top * z }
}

/**
 * WebKit tegner lag i 100 % og strækker dem, så tekst bliver sløret ved høj zoom (WebKit-fejl 27684). På Mac forstørrer
 * vi derfor hele siden, så alt bliver tegnet i høj opløsning, og skalerer appen tilsvarende ned. Så er kun opløsningen ændret.
 */
export const sharpFactor = (z: number) => (z > 1 && navigator.userAgent.includes('Macintosh') ? z : 1)
