// Starting with the computer (0.9.7): Windows through its login items,
// Linux through an autostart entry in ~/.config/autostart. With "hidden"
// the start passes --hidden, and the app stays in the tray until opened.
import { app } from 'electron'
import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import path from 'node:path'

const autostartFile = () => path.join(process.env.XDG_CONFIG_HOME || path.join(app.getPath('home'), '.config'), 'autostart', 'app.slandr.Slandr.desktop')

/** The command that starts this app, as a desktop entry needs it. */
function execLine(hidden) {
  // In development the executable is Electron and the app is the folder.
  const cmd = app.isPackaged ? `"${process.execPath}"` : `"${process.execPath}" "${app.getAppPath()}"`
  return hidden ? `${cmd} --hidden` : cmd
}

export function get() {
  if (process.platform === 'win32') {
    const s = app.getLoginItemSettings()
    return { on: s.openAtLogin, hidden: (s.launchItems?.[0]?.args ?? []).includes('--hidden') || !!s.openAsHidden, supported: true }
  }
  if (process.platform === 'linux') {
    const file = autostartFile()
    if (!existsSync(file)) return { on: false, hidden: false, supported: true }
    let hidden = false
    try { hidden = readFileSync(file, 'utf8').includes('--hidden') } catch { /* unreadable: not hidden */ }
    return { on: true, hidden, supported: true }
  }
  return { on: false, hidden: false, supported: false }
}

/** { on, hidden }: either may be left out to keep its value. */
export function set(change) {
  const now = get()
  const on = change.on ?? now.on, hidden = change.hidden ?? now.hidden
  if (process.platform === 'win32') {
    app.setLoginItemSettings({ openAtLogin: !!on, args: hidden ? ['--hidden'] : [] })
  } else if (process.platform === 'linux') {
    const file = autostartFile()
    if (on) {
      mkdirSync(path.dirname(file), { recursive: true })
      writeFileSync(file, `[Desktop Entry]\nType=Application\nName=Slandr\nExec=${execLine(hidden)}\nIcon=slandr\nX-GNOME-Autostart-enabled=true\n`)
    } else if (existsSync(file)) unlinkSync(file)
  }
  return get()
}
