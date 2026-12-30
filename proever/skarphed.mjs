// Måler, om hvid tekst på den orange flade er tegnet skarpt ved 200 % eller strakt op fra 100 %.
// En skarp kant går fra orange til hvid over højst ét punkt. Er den strakt til det dobbelte, tager den mindst to.
import { readFileSync } from 'node:fs'
import { inflateSync } from 'node:zlib'

function pixels(path) {
  const file = readFileSync(path)
  const data = []
  let head
  for (let at = 8; at < file.length;) {
    const size = file.readUInt32BE(at)
    const type = file.toString('latin1', at + 4, at + 8)
    const body = file.subarray(at + 8, at + 8 + size)
    if (type === 'IHDR') head = { width: body.readUInt32BE(0), height: body.readUInt32BE(4), depth: body[8], kind: body[9] }
    if (type === 'IDAT') data.push(body)
    at += size + 12
  }
  const channels = { 2: 3, 6: 4 }[head.kind]
  if (!channels || head.depth % 8) throw new Error('Ukendt slags PNG')
  const step = (channels * head.depth) / 8
  const line = head.width * step
  const raw = inflateSync(Buffer.concat(data))
  const out = Buffer.alloc(line * head.height)
  for (let y = 0; y < head.height; y++) {
    const filter = raw[y * (line + 1)]
    for (let x = 0; x < line; x++) {
      const a = x >= step ? out[y * line + x - step] : 0
      const b = y ? out[(y - 1) * line + x] : 0
      const c = x >= step && y ? out[(y - 1) * line + x - step] : 0
      const p = a + b - c
      const paeth = Math.abs(p - a) <= Math.abs(p - b) && Math.abs(p - a) <= Math.abs(p - c) ? a : Math.abs(p - b) <= Math.abs(p - c) ? b : c
      out[y * line + x] = raw[y * (line + 1) + 1 + x] + [0, a, b, (a + b) >> 1, paeth][filter]
    }
  }
  const byte = head.depth / 8
  return { ...head, at: (x, y) => [0, 1, 2].map((i) => out[y * line + x * step + i * byte]) }
}

export function sharpness(path) {
  const image = pixels(path)
  const orange = ([r, g, b]) => r > 120 && g < 110 && b < 70 && r - g > 80
  const white = ([r, g, b]) => r > 225 && g > 225 && b > 225
  const between = [0, 0, 0, 0, 0]
  for (let y = 0; y < image.height; y++) {
    let since = -1
    for (let x = 0; x < image.width; x++) {
      const p = image.at(x, y)
      if (orange(p)) since = 0
      else if (white(p)) { if (since >= 0 && since < 5) between[since]++; since = -1 }
      else if (since >= 0) since++
    }
  }
  const edges = between.reduce((a, b) => a + b)
  return { billede: [image.width, image.height], kanter: edges, skarpe: edges && Math.round((100 * (between[0] + between[1])) / edges), mellempunkter: between }
}
if (process.argv[1]?.endsWith("skarphed.mjs") && process.argv[2]) console.log(sharpness(process.argv[2]))
