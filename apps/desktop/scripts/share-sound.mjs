// Builds the share's sound helper for Windows 10 (0.10.2): windows/share-sound/ShareSound.cs →
// windows/share-sound/bin/slandr-share-sound.exe, with the C# compiler that ships inside Windows (.NET Framework 4.8's
// csc.exe, %WINDIR%\Microsoft.NET\Framework64\v4.0.30319): no download, no package, no SDK. AnyCPU, so the one exe
// runs on x64 and should run on ARM64 (unchecked). The version is the app's (package.json), and the exe answers
// --version with it.
//
//   node scripts/share-sound.mjs          (on Windows; anywhere else it says "Windows only" and does nothing)
//
// scripts/package.mjs --win calls buildShareSound() and stops the package if it fails: a Windows build without the
// helper would bring back the call heard in a share on Windows 10.
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const app = path.resolve(here, '..')
export const SOURCE_DIR = path.join(app, 'windows', 'share-sound')
export const BIN_DIR = path.join(SOURCE_DIR, 'bin')
export const EXE_NAME = 'slandr-share-sound.exe'

/** The in-box C# compiler: the 64-bit framework's, else the 32-bit one's; null when this Windows has neither. */
export function findCompiler(env = process.env, exists = existsSync) {
  const windir = env.WINDIR || env.SystemRoot || 'C:\\Windows'
  for (const fw of ['Framework64', 'Framework']) {
    const csc = path.win32.join(windir, 'Microsoft.NET', fw, 'v4.0.30319', 'csc.exe')
    if (exists(csc)) return csc
  }
  return null
}

/** The assembly's version: the app's, as four numbers for AssemblyVersion and as written for --version. */
export function assemblyInfo(version) {
  const m = /^(\d+)\.(\d+)\.(\d+)(?:-[\w.]+)?$/.exec(version)
  if (!m) throw new Error(`Not a version: ${version}`)
  const numeric = `${m[1]}.${m[2]}.${m[3]}.0`
  return [
    'using System.Reflection;',
    '[assembly: AssemblyTitle("Slandr share sound")]',
    '[assembly: AssemblyDescription("The computer\'s sound without Slandr\'s own, for a screen share on Windows 10")]',
    '[assembly: AssemblyProduct("Slandr")]',
    '[assembly: AssemblyCopyright("Copyright © 2026 Eric Gallegos. AGPL-3.0-only")]',
    `[assembly: AssemblyVersion("${numeric}")]`,
    `[assembly: AssemblyFileVersion("${numeric}")]`,
    `[assembly: AssemblyInformationalVersion(${JSON.stringify(version)})]`,
    '',
  ].join('\r\n')
}

/** Compiles the helper into bin/ and runs its --version; returns the exe's path. Throws with csc's words on failure. */
export function buildShareSound({ version } = {}) {
  if (process.platform !== 'win32') throw new Error('The share sound helper is built on Windows only (its compiler is part of Windows)')
  const csc = findCompiler()
  if (!csc) throw new Error('No C# compiler in this Windows (.NET Framework 4.8, %WINDIR%\\Microsoft.NET\\Framework64\\v4.0.30319\\csc.exe)')
  const v = version ?? JSON.parse(readFileSync(path.join(app, 'package.json'), 'utf8')).version
  rmSync(BIN_DIR, { recursive: true, force: true })
  mkdirSync(BIN_DIR, { recursive: true })
  const info = path.join(BIN_DIR, 'AssemblyInfo.g.cs')
  writeFileSync(info, assemblyInfo(v))
  const exe = path.join(BIN_DIR, EXE_NAME)
  const r = spawnSync(csc, ['/nologo', '/target:exe', '/platform:anycpu', '/optimize+', '/warnaserror+', '/utf8output', '/codepage:65001',
    `/out:${exe}`, path.join(SOURCE_DIR, 'ShareSound.cs'), info], { encoding: 'utf8', windowsHide: true })
  if (r.status !== 0 || !existsSync(exe)) throw new Error(`csc failed (${r.status ?? r.error?.message}):\n${r.stdout}${r.stderr}`)
  rmSync(info)
  const said = spawnSync(exe, ['--version'], { encoding: 'utf8', windowsHide: true, timeout: 10_000 })
  const expected = `slandr-share-sound ${v} protocol 1`
  if (said.status !== 0 || said.stdout.trim() !== expected) throw new Error(`The built helper says "${(said.stdout ?? '').trim()}" (exit ${said.status}), not "${expected}"`)
  console.log(`built ${exe}: ${expected} (${csc})`)
  return exe
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.platform !== 'win32') {
    console.log('share-sound: Windows only (the helper is compiled by the C# compiler inside Windows); nothing to do here')
  } else {
    try { buildShareSound() } catch (err) { console.error(err.message); process.exit(1) }
  }
}
