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
    drag: (x, y, a, b) => windows(`[void][M]::SetCursorPos(${x}, ${y}); Start-Sleep -Milliseconds 200; [M]::mouse_event(2, 0, 0, 0, [UIntPtr]::Zero); Start-Sleep -Milliseconds 500
      1..10 | % { [void][M]::SetCursorPos([int](${x} + (${a} - ${x}) * $_ / 10), [int](${y} + (${b} - ${y}) * $_ / 10)); [M]::mouse_event(1, 0, 0, 0, [UIntPtr]::Zero); Start-Sleep -Milliseconds 60 }
      Start-Sleep -Milliseconds 500; [M]::mouse_event(4, 0, 0, 0, [UIntPtr]::Zero)`),
    shortcut: (letter) => windows(`[System.Windows.Forms.SendKeys]::SendWait('^${letter}')`),
    type: (text) => windows(`[System.Windows.Forms.SendKeys]::SendWait('${text}')`),
    key: (name) => windows(`[System.Windows.Forms.SendKeys]::SendWait('${{ enter: '{ENTER}', escape: '{ESC}' }[name]}')`),
  },
  mac: {
    move: (x, y) => mac(`send(5, ${x}, ${y})`),
    click: (x, y, times) => mac(`send(5, ${x}, ${y}); for (let i = 0; i < ${times}; i++) { send(1, ${x}, ${y}); send(2, ${x}, ${y}) }`),
    drag: (x, y, a, b) => mac(`send(5, ${x}, ${y}); $.usleep(200000); send(1, ${x}, ${y}); $.usleep(500000)
      for (let i = 1; i <= 10; i++) { send(6, ${x} + (${a} - ${x}) * i / 10, ${y} + (${b} - ${y}) * i / 10); $.usleep(20000) }
      $.usleep(500000); send(2, ${a}, ${b})`),
    shortcut: (letter) => execFileSync('osascript', ['-e', `tell application "System Events" to keystroke "${letter}" using command down`]),
    type: (text) => execFileSync('osascript', ['-e', `tell application "System Events" to keystroke "${text}"`]),
    key: (name) => execFileSync('osascript', ['-e', `tell application "System Events" to key code ${{ enter: 36, escape: 53 }[name]}`]),
  },
  linux: {
    move: (x, y) => execFileSync('xdotool', ['mousemove', x, y].map(String)),
    click: (x, y, times) => execFileSync('xdotool', ['mousemove', x, y, 'click', '--repeat', times, '--delay', 100, 1].map(String)),
    drag: (x, y, a, b) => {
      execFileSync('xdotool', ['mousemove', x, y, 'sleep', 0.2, 'mousedown', 1, 'sleep', 0.5].map(String))
      for (let i = 1; i <= 10; i++) execFileSync('xdotool', ['mousemove', Math.round(x + ((a - x) * i) / 10), Math.round(y + ((b - y) * i) / 10), 'sleep', 0.06].map(String))
      execFileSync('xdotool', ['sleep', '0.5', 'mouseup', '1'])
    },
    shortcut: (letter) => execFileSync('xdotool', ['key', `ctrl+${letter}`]),
    type: (text) => execFileSync('xdotool', ['type', '--delay', '40', text]),
    key: (name) => execFileSync('xdotool', ['key', { enter: 'Return', escape: 'Escape' }[name]]),
  },
}[{ win32: 'windows', darwin: 'mac' }[process.platform] ?? 'linux']
