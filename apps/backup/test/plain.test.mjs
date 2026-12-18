// A failed copy off the machine in the Creator's words (offsite.ts's plain()). An SSH server that closes the connection
// before Slandr can sign in (0.10.0, K1e) is usually refusing this address for a while after failed tries (sshd's
// MaxStartups and PerSourcePenalties, fail2ban): it says so, and to wait, instead of "Couldn't reach", which sent the
// Creator checking the address. ssh's real words are taken from the ssh on this machine against stand-ins on 127.0.0.1:
// one that answers SSH's banner and closes, one that closes at once, and a port nothing listens on.
//   pnpm --filter @slandr/backup test
import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import net from 'node:net'
import { keysScanned, plain } from '../src/offsite.ts'

const sftp = { kind: 'sftp', host: 'backups.example.org', user: 'backup', path: '/srv/slandr', hostKey: 'SHA256:abc' }
const s3 = { kind: 's3', endpoint: 'https://s3.example.org', bucket: 'slandr' }
const run = (err, more = {}) => ({ code: 1, out: '', err, stopped: null, timedOut: false, ...more })
const restic = (sshLines) => `${sshLines.map((l) => `subprocess ssh: ${l}`).join('\n')}\nFatal: unable to open repository at sftp:backup@127.0.0.1:/srv/slandr: unable to start the sftp session, error: error receiving version packet from server: server unexpectedly closed connection: unexpected EOF\n`
const CLOSED = 'backups.example.org closed the connection before Slandr could sign in: it may be refusing this address for a little while after failed tries. Wait a minute and try again.'

// The stand-ins, and what this machine's ssh says to each (the words restic passes on, line by line)
const standIns = [], said = {}, ports = {}, connections = { banner: 0, close: 0 }
before(async () => {
  for (const mode of ['banner', 'close']) {
    const server = net.createServer((s) => { connections[mode]++; if (mode === 'banner') s.write('SSH-2.0-OpenSSH_9.6\r\n'); setTimeout(() => s.destroy(), 50) })
    await new Promise((r) => server.listen(0, '127.0.0.1', r))
    standIns.push(server)
    said[mode] = ports[mode] = server.address().port
  }
  const free = net.createServer(); await new Promise((r) => free.listen(0, '127.0.0.1', r)); said.refused = free.address().port; await new Promise((r) => free.close(r))
  for (const mode of ['banner', 'close', 'refused']) {
    // (spawned, not spawnSync: the stand-ins answer from this process)
    said[mode] = await new Promise((resolve) => {
      const ssh = spawn('ssh', ['-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=yes', '-o', 'UserKnownHostsFile=/dev/null', '-o', 'ConnectTimeout=5', '-p', String(said[mode]), 'backup@127.0.0.1', '-s', 'sftp'], { stdio: ['ignore', 'ignore', 'pipe'] })
      let err = ''
      ssh.stderr.setEncoding('utf8').on('data', (d) => { err += d })
      ssh.on('error', () => resolve(null))
      ssh.on('close', () => resolve(err.trim().split('\n').filter(Boolean)))
    })
  }
})
after(() => { for (const s of standIns) s.close() })

test('a server that answers and closes, or closes at once: closed before sign-in, wait a minute', (t) => {
  if (!said.banner) return t.skip('no ssh on this machine')
  for (const mode of ['banner', 'close']) {
    const e = plain(sftp, run(restic(said[mode]), { code: 1 }))
    assert.equal(e.message, CLOSED, `${mode}: ${said[mode].join(' / ')}`)
    assert.equal(e.reason, 'network')
  }
  // one connection each: nothing here tries again
  assert.deepEqual(connections, { banner: 1, close: 1 })
})

// Saving a place checks its host key first (ssh-keyscan), so that's where a server holding this address off meets it
// first (CI, 0.10.0): the same words there, from this machine's ssh-keyscan against the same stand-ins
test('the host-key scan: a server that answers and closes is closed before sign-in too; one that closes at once didn\'t answer as SSH', async (t) => {
  const scan = (port) => new Promise((resolve) => {
    const p = spawn('ssh-keyscan', ['-T', '5', '-p', String(port), '-t', 'ed25519,ecdsa,rsa', '127.0.0.1'], { stdio: ['ignore', 'pipe', 'pipe'] })
    let out = '', err = ''
    p.stdout.setEncoding('utf8').on('data', (d) => { out += d })
    p.stderr.setEncoding('utf8').on('data', (d) => { err += d })
    p.on('error', () => resolve(null))
    p.on('close', () => resolve({ out, err }))
  })
  const banner = await scan(ports.banner)
  if (!banner) return t.skip('no ssh-keyscan on this machine')
  assert.throws(() => keysScanned(banner, 'backups.example.org', ports.banner), (e) => e.message === CLOSED && e.reason === 'network')
  const closed = await scan(ports.close)
  assert.throws(() => keysScanned(closed, 'backups.example.org', ports.close), (e) => e.message === `backups.example.org didn’t answer as an SSH server on port ${ports.close}. Check the address and the port.`)
})

test('ssh\'s other form of it (during the key exchange), and restic\'s exit status line beside it', () => {
  for (const lines of [['kex_exchange_identification: Connection closed by remote host'], ['kex_exchange_identification: Connection closed by remote host', 'Connection closed by 203.0.113.5 port 22']]) {
    assert.equal(plain(sftp, run(`${restic(lines)}subprocess ssh: exit status 255\n`)).message, CLOSED)
  }
})

test('a refused connection, a timeout, an unknown host, a refused key and a changed host key keep their words', (t) => {
  if (said.refused) assert.match(plain(sftp, run(restic(said.refused))).message, /^Couldn’t reach backups\.example\.org\. Check the address/)
  assert.equal(plain(sftp, run(restic(['ssh: connect to host 203.0.113.5 port 22: Connection timed out']))).message, 'Couldn’t reach backups.example.org. Check the address and that it’s up.')
  assert.equal(plain(sftp, run(restic(['Connection closed by 203.0.113.5 port 22']), { timedOut: true })).message, 'Couldn’t reach backups.example.org: it didn’t answer in time. Check the address and that it’s up.')
  assert.equal(plain(sftp, run('dial tcp: lookup backups.example.org: no such host')).message, 'backups.example.org couldn’t be found. Check the address.')
  assert.match(plain(sftp, run(restic(['backup@203.0.113.5: Permission denied (publickey).']))).message, /^backups\.example\.org refused Slandr’s key\./)
  assert.match(plain(sftp, run(restic(['Host key verification failed.']))).message, /^backups\.example\.org’s key isn’t the one you pinned/)
  t.diagnostic(`this machine's ssh, refused: ${said.refused?.join(' / ')}`)
})

test('a bucket\'s closed connection is not an SSH server\'s', () => {
  assert.match(plain(s3, run('Fatal: unable to open config file: Stat: Get "https://s3.example.org/slandr/config": Connection closed')).message, /^Couldn’t reach s3\.example\.org/)
})
