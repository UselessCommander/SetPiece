import { getCurrentWindow } from '@tauri-apps/api/window'
import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { api, type Start } from './api'
import { PlayerWindow } from './Player'
import './style.css'
import { Welcome } from './Welcome'
import { Workspace } from './Workspace'

const root = createRoot(document.getElementById('root')!)

// Rust holder øje med pulsen. Stopper den, er vinduet frosset.
const player = getCurrentWindow().label.startsWith('afspil-')
const beat = () => void api.pulse()
if (!player) {
  beat()
  setInterval(beat, 700)
}

// Slippes en fil uden for lærredet, må vinduet ikke åbne den i stedet for appen.
for (const name of ['dragover', 'drop']) addEventListener(name, (e) => e.preventDefault())

function Main({ start }: { start: Start }) {
  const [project, setProject] = useState(start.project)
  const [recent, setRecent] = useState(start.recent)
  if (!project) return <Welcome recent={recent} onOpen={setProject} />
  return <Workspace key={project.folder} first={project} recovered={start.recovered && project === start.project} onClose={() => void api.close().then((list) => { setRecent(list); setProject(null) })} />
}

if (player) root.render(<PlayerWindow />)
else api.start().then(async (start) => {
  if (start.test) {
    const { runTests } = await import('./test')
    return runTests(start.test, root, start.project!, start.recovered)
  }
  root.render(<Main start={start} />)
}, (e) => root.render(<p className="note">{String(e)}</p>))
