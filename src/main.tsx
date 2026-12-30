import { createRoot } from 'react-dom/client'
import { App } from './App'
import { api } from './api'
import './style.css'

const root = createRoot(document.getElementById('root')!)

// Rust holder øje med pulsen. Stopper den, er vinduet frosset.
const beat = () => void api.pulse()
beat()
setInterval(beat, 700)

api.start().then(async ({ screens, folder, recovered, test }) => {
  if (test) {
    const { runTests } = await import('./test')
    return runTests(test, root, screens, folder, recovered)
  }
  root.render(<App first={screens} recovered={recovered} folder={folder} />)
}, (e) => root.render(<p className="note">{String(e)}</p>))
