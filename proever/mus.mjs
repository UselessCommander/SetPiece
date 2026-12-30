// Styrer den rigtige mus og det rigtige tastatur på hvert system.
import { execFileSync } from 'node:child_process'

const windows = (script) => execFileSync('powershell', ['-NoProfile', '-Command', `
Add-Type -AssemblyName System.Windows.Forms
Add-Type 'using System; using System.Runtime.InteropServices; public class M { [DllImport("user32.dll")] public static extern bool SetProcessDPIAware(); [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y); [DllImport("user32.dll")] public static extern void mouse_event(uint f, int x, int y, uint d, UIntPtr e); }'
[void][M]::SetProcessDPIAware()
${script}`])
const mac = (script) => execFileSync('osascript', ['-l', 'JavaScript', '-e', `ObjC.import('CoreGraphics'); ObjC.import('unistd')
const send = (type, x, y) => { $.CGEventPost(0, $.CGEventCreateMouseEvent($(), type, { x, y }, 0)); $.usleep(40000) }
${script}`])

export const mouse = {
  windows: {
    move: (x, y) => windows(`[void][M]::SetCursorPos(${x}, ${y}); [M]::mouse_event(1, 1, 0, 0, [UIntPtr]::Zero)`),
    click: (x, y, times) => windows(`[void][M]::SetCursorPos(${x}, ${y}); Start-Sleep -Milliseconds 80
      1..${times} | % { [M]::mouse_event(2, 0, 0, 0, [UIntPtr]::Zero); Start-Sleep -Milliseconds 30; [M]::mouse_event(4, 0, 0, 0, [UIntPtr]::Zero); Start-Sleep -Milliseconds 90 }`),
    type: (text) => windows(`[System.Windows.Forms.SendKeys]::SendWait('${text}')`),
    key: (name) => windows(`[System.Windows.Forms.SendKeys]::SendWait('${{ enter: '{ENTER}', escape: '{ESC}' }[name]}')`),
  },
  mac: {
    move: (x, y) => mac(`send(5, ${x}, ${y})`),
    click: (x, y, times) => mac(`send(5, ${x}, ${y}); for (let i = 0; i < ${times}; i++) { send(1, ${x}, ${y}); send(2, ${x}, ${y}) }`),
    type: (text) => execFileSync('osascript', ['-e', `tell application "System Events" to keystroke "${text}"`]),
    key: (name) => execFileSync('osascript', ['-e', `tell application "System Events" to key code ${{ enter: 36, escape: 53 }[name]}`]),
  },
  linux: {
    move: (x, y) => execFileSync('xdotool', ['mousemove', x, y].map(String)),
    click: (x, y, times) => execFileSync('xdotool', ['mousemove', x, y, 'click', '--repeat', times, '--delay', 100, 1].map(String)),
    type: (text) => execFileSync('xdotool', ['type', '--delay', '40', text]),
    key: (name) => execFileSync('xdotool', ['key', { enter: 'Return', escape: 'Escape' }[name]]),
  },
}[{ win32: 'windows', darwin: 'mac' }[process.platform] ?? 'linux']
