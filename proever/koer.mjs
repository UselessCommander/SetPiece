// Kører prøverne i den byggede app, skriver resultaterne ud og fejler, hvis noget ikke holder.
import { execFileSync, spawn } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { mouse } from './mus.mjs'
import { sharpness } from './skarphed.mjs'

const windows = process.platform === 'win32'
const app = resolve('target', process.env.PROFIL ?? 'release', windows ? 'setpiece.exe' : 'setpiece')
const out = resolve('rapport')
mkdirSync(out, { recursive: true })
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const read = (path) => { try { return JSON.parse(readFileSync(path, 'utf8')) } catch { return null } }

function photo(path) {
  if (process.platform === 'darwin') execFileSync('screencapture', ['-x', path])
  else if (windows) {
    execFileSync('powershell', ['-NoProfile', '-Command', `Add-Type -AssemblyName System.Windows.Forms,System.Drawing; $b=[System.Windows.Forms.Screen]::PrimaryScreen.Bounds; $i=New-Object System.Drawing.Bitmap $b.Width,$b.Height; [System.Drawing.Graphics]::FromImage($i).CopyFromScreen($b.Location,[System.Drawing.Point]::Empty,$b.Size); $i.Save('${path}')`])
  } else execFileSync('import', ['-window', 'root', path])
}

/** Venter på en færdig rapport. `ready` afgør, hvornår den er det. */
async function run(kind, seconds, ready, picture, during) {
  // KUN=klik kører kun den ene prøve.
  if (process.env.KUN && process.env.KUN !== kind) return null
  const path = join(out, `${kind}.json`)
  rmSync(path, { force: true })
  const child = spawn(app, { env: { ...process.env, SETPIECE_PROEVE: kind, SETPIECE_RAPPORT: path }, stdio: ['ignore', 'inherit', 'inherit'] })
  const gone = new Promise((r) => child.on('exit', r))
  let report = null
  for (let i = 0; i < seconds * 2 && !report; i++) {
    await sleep(500)
    const now = read(path)
    if (during) await during(now, i)
    if (now && (ready(now) || now.fejl)) report = now
  }
  if (picture && report) {
    await sleep(1000)
    try { photo(join(out, `${kind}.png`)) } catch (e) { console.log(`Intet billede: ${e}`) }
  }
  if (child.exitCode === null) {
    await Promise.race([gone, sleep(3000)])
    child.kill()
  }
  await Promise.race([gone, sleep(3000)])
  console.log(`\n===== ${kind} =====\n${JSON.stringify(report ?? { fejl: 'Ingen rapport', delvis: read(path) }, null, 1)}`)
  return report
}

if (!existsSync(app)) throw new Error(`Mangler ${app}`)
const problems = []
const want = (ok, text) => { if (!ok) problems.push(text) }

const hostile = await run('ond', 60, (r) => r.escaped)
want(hostile?.escaped?.length === 0, `Isolering: ${hostile?.escaped?.join(', ') ?? hostile?.fejl ?? 'ingen rapport'}`)
const freeze = await run('frys', 90, (r) => r.outcome)
want(freeze?.saved && freeze?.undo && !freeze?.silent?.length, `Frossen skærm: ${JSON.stringify(freeze)}`)
// Flere gange, for skærmene bliver hentet igen hele tiden, og det må ikke komme an på tilfældet.
for (let i = 0; i < 4; i++) {
  const use = await run('arbejde', 90, (r) => r.steps)
  want(use?.wrong?.length === 0, `Brugerfladen: ${JSON.stringify(use?.wrong ?? use)}`)
}
const height = await run('hoejde', 40, (r) => 'passer' in r)
want(height?.passer, `Hele siden: ${JSON.stringify(height)}`)
// Rigtig mus og rigtigt tastatur: klik, dobbeltklik ind i overskriften, dobbeltklik igen, skriv.
let clicked = false
const real = await run('klik', 60, (r) => r.faerdig, true, async (now, i) => {
  try {
    if (!now?.maal) return mouse.move(500 + (i % 5) * 7, 400)
    if (clicked) return
    clicked = true
    mouse.click(...now.tomt, 1)
    await sleep(1000)
    mouse.click(...now.maal, 2)
    await sleep(1200)
    mouse.click(...now.maal, 2)
    await sleep(1200)
    mouse.type('Rettet')
    mouse.key('enter')
    mouse.type('igen')
    mouse.key('escape')
  } catch (e) { console.log(`Musen kunne ikke styres: ${e}`) }
})
want(real?.rettet, `Dobbeltklik og skriv: ${JSON.stringify(real)}`)
const many = await run('flere', 120, (r) => r.steps)
want(many?.wrong?.length === 0, `Flere elementer: ${JSON.stringify(many?.wrong ?? many)}`)
// Rigtig mus: klik ned til et kort, træk det hen bag de andre, og kopiér det med tastaturet.
let pulled = false
const hand = await run('traek', 60, (r) => r.faerdig, true, async (now, i) => {
  try {
    if (!now?.fra) return mouse.move(500 + (i % 5) * 7, 400)
    if (pulled) return
    pulled = true
    mouse.click(...now.tomt, 1)
    await sleep(1000)
    mouse.click(...now.fra, 2)
    await sleep(1500)
    mouse.drag(...now.fra, ...now.til)
    await sleep(3000)
    mouse.shortcut('c')
    await sleep(800)
    mouse.shortcut('v')
  } catch (e) { console.log(`Musen kunne ikke styres: ${e}`) }
})
want(hand?.flyttet && hand?.kopieret, `Træk og kopiér: ${JSON.stringify(hand)}`)
const linked = await run('forbind', 90, (r) => r.steps)
want(linked?.wrong?.length === 0, `Prototype: ${JSON.stringify(linked?.wrong ?? linked)}`)
// Rigtig mus: træk en pil, tryk på Afspil, og klik to gange i afspillerens eget vindue.
let step = 0
const played = await run('afspil', 60, (r) => r.faerdig, true, async (now, i) => {
  try {
    if (!now?.prik) return mouse.move(500 + (i % 5) * 7, 400)
    if (step === 0) {
      step = 1
      mouse.click(...now.knap, 1)
      await sleep(1000)
      mouse.drag(...now.prik, ...now.til)
      await sleep(2500)
      mouse.click(...now.afspil, 1)
    } else if (step === 1 && now.midt) {
      step = 2
      mouse.click(...now.midt, 1)
      await sleep(2000)
      mouse.click(...now.midt, 1)
    }
  } catch (e) { console.log(`Musen kunne ikke styres: ${e}`) }
})
want(played?.passer, `Afspil: ${JSON.stringify(played)}`)
const code = await run('kode', 480, (r) => r.reports)
want(code?.reports?.every((r) => !r.wrong.length), `Kode: ${JSON.stringify(code?.reports?.flatMap((r) => r.wrong) ?? code)}`)
const box = await run('ramme', 40, (r) => 'passer' in r)
want(box?.passer && box.farve === 'rgb(255, 0, 0)', `Rammen sidder forkert: ${JSON.stringify(box)}`)
await run('zoom', 80, (r) => r.frames)
const zoomed = await run('skarp', 40, (r) => r.klar, true)
want(zoomed?.klik === 'Overskrift', `Klik ved høj zoom ramte ${zoomed?.klik}`)
try {
  const found = sharpness(join(out, 'skarp.png'))
  console.log(`Skarphed: ${JSON.stringify(found)}`)
  want(found.kanter > 500 && found.skarpe > 80, `Teksten er sløret ved 200 %: ${JSON.stringify(found)}`)
} catch (e) { want(false, `Skarphed kunne ikke måles: ${e}`) }

for (const p of problems) console.log(`::error::${p.replaceAll('\n', ' ')}`)
if (!problems.length) console.log('\nAlle prøver bestod.')
process.exitCode = problems.length ? 1 : 0
