import { type View, zoomAt } from './view'

export type Frames = { frames: number; seconds: number; average: number; slowest: number; p95: number; slow: number }

/** Zoomer ud og ind i nogle sekunder og måler tiden mellem hvert billede. */
export function measureZoom(set: (view: View) => void, start: View, width: number, height: number, seconds = 6): Promise<Frames> {
  return new Promise((resolve) => {
    const times: number[] = []
    const begun = performance.now()
    let last = begun
    const next = () => {
      const now = performance.now()
      times.push(now - last)
      last = now
      const t = (now - begun) / 1000
      if (t > seconds) {
        set(start)
        const sorted = times.slice(2).sort((a, b) => a - b)
        const at = (q: number) => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * q))] ?? 0
        return resolve({
          frames: times.length, seconds: t, average: Math.round((times.length / t) * 10) / 10,
          slowest: Math.round(at(1)), p95: Math.round(at(0.95) * 10) / 10, slow: sorted.filter((ms) => ms > 34).length,
        })
      }
      // Fra hele projektet og ind til dobbelt størrelse og tilbage, to gange.
      const wave = (1 - Math.cos((t / seconds) * Math.PI * 4)) / 2
      const target = start.z * Math.pow(2 / start.z, wave)
      set(zoomAt(start, width * 0.45, height * 0.4, target / start.z))
      requestAnimationFrame(next)
    }
    requestAnimationFrame(next)
  })
}
