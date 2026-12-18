// The cases slandr.yml's rules must report (ruleid) and must leave alone (ok): `semgrep --test .semgrep`
// (security.yml). Not part of the app: Semgrep's own scans leave .semgrep/ out.
import type { FastifyInstance } from 'fastify'
import cp from 'node:child_process'
import * as cpx from 'child_process'
import { exec, execSync, spawn, spawnSync, execFile } from 'node:child_process'
import { exec as run } from 'node:child_process'
import { promisify } from 'node:util'
import util from 'node:util'
const cp2 = require('child_process')
const { exec: run2 } = require('node:child_process')

export async function routes(fastify: FastifyInstance) {
  fastify.post('/a', async (request) => {
    const { exec: e } = require('node:child_process')
    // ruleid: slandr-shell-command
    e((request.body as { cmd: string }).cmd)
  })
}

export async function bad(cmd: string, win: boolean) {
  // ruleid: slandr-shell-command
  cp.exec(cmd)
  // ruleid: slandr-shell-command
  cpx.execSync(`ls ${cmd}`)
  // ruleid: slandr-shell-command
  cp2.exec(cmd, () => {})
  // ruleid: slandr-shell-command
  exec(cmd)
  // ruleid: slandr-shell-command
  execSync('ls ' + cmd)
  // ruleid: slandr-shell-command
  run(cmd)
  // ruleid: slandr-shell-command
  run2(cmd)
  const execP = promisify(exec)
  // ruleid: slandr-shell-command
  await execP(cmd)
  // ruleid: slandr-shell-command
  await util.promisify(cpx.exec)(cmd)
  const mod = await import('node:child_process')
  // ruleid: slandr-shell-command
  mod.exec(cmd)
  // ruleid: slandr-shell-command
  ;(await import('node:child_process')).execSync(cmd)
  // ruleid: slandr-spawn-with-shell
  spawn(cmd, { shell: true })
  // ruleid: slandr-spawn-with-shell
  spawn('x', [cmd], { shell: '/bin/sh' })
  // ruleid: slandr-spawn-with-shell
  cpx.spawnSync('x', [cmd], { cwd: '/', shell: true })
  // ruleid: slandr-spawn-with-shell
  spawnSync('npm', [cmd], { shell: win })
  // ruleid: slandr-shell-dash-c
  spawn('sh', ['-c', cmd])
  // ruleid: slandr-shell-dash-c
  execFile('/bin/bash', ['-c', cmd])
  // ruleid: slandr-shell-dash-c
  cpx.spawn('bash', ['-lc', cmd])
}

export function fine(file: string) {
  // ok: slandr-shell-command
  exec('git status')
  // ok: slandr-shell-command
  cp.execSync('ls -la')
  // ok: slandr-shell-command
  run('git status')
  // ok: slandr-shell-dash-c
  spawn('ffmpeg', ['-i', file, '-c', 'copy'])
  // ok: slandr-shell-dash-c
  spawnSync('git', ['-C', file, '-c', 'user.name=x'])
  // ok: slandr-spawn-with-shell
  spawnSync('npm', [file], { shell: process.platform === 'win32' })
  // ok: slandr-spawn-with-shell
  spawn('x', [file], { shell: false })
  // ok: slandr-shell-dash-c
  spawn('sh', ['-c', 'echo fixed'])
  // ok: slandr-shell-dash-c
  execFile('python3', ['-c', file])
  // ok: slandr-shell-command
  console.log(file)
}
