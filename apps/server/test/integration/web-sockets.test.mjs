// Live connections through nginx (0.10.0, S29): one address holds at most SOCKETS_PER_ADDRESS open at once, the rest
// answered 429 (which the app takes as "ask again later"), and the others' are untouched. IPv6 counts by its /64,
// however nginx writes the address, and a /48 holds twice as many.
// With WEB_URL set (CI: the web image on the runner, its API this one, SOCKETS_PER_ADDRESS=5); nothing to check
// without it. The addresses come in X-Forwarded-For, which nginx believes from a private address (set_real_ip_from): CI
// publishes the web container's port 80 (0.10.0: nginx as its own user can't take the machine's), so they arrive from
// Docker's bridge.
import { check, finish } from './helpers.mjs'

const WEB = process.env.WEB_URL
const PER = Number(process.env.SOCKETS_PER_ADDRESS ?? 5)
const url = `${WEB?.replace(/^http/, 'ws')}/socket.io/?EIO=4&transport=websocket`
const open = []
/** Opens one from `address`: 'open', or how it was refused (nginx's 429 shows as an error before any open). */
function connectFrom(address) {
  return new Promise((resolve) => {
    const ws = new WebSocket(url, { headers: { 'X-Forwarded-For': address } })
    ws.onopen = () => { open.push(ws); resolve('open') }
    ws.onerror = () => resolve('refused')
  })
}
const many = async (addresses) => { const out = []; for (const a of addresses) out.push(await connectFrom(a)); return out }

if (!WEB) console.log('  SKIP  nginx in front (WEB_URL isn’t set: CI runs the web image for it)')
else {
  try {
    const four = Array.from({ length: PER }, () => '198.51.100.7')
    check(`one address opens ${PER}`, four.map(() => 'open'), await many(four))
    check('…and no more', 'refused', await connectFrom('198.51.100.7'))
    check('another address isn’t held back', 'open', await connectFrom('198.51.100.8'))
    const sixFour = Array.from({ length: PER }, (_, i) => `2001:db8:5:0:${i + 1}:${i + 1}:${i + 1}:${i + 1}`)
    check(`an IPv6 /64 opens ${PER}`, sixFour.map(() => 'open'), await many(sixFour))
    check('…and no more, whatever its address within the /64 and however it is written',
      ['refused', 'refused'], [await connectFrom('2001:db8:5::9'), await connectFrom('2001:db8:5:0:9::')])
    check('another /64 isn’t held back', 'open', await connectFrom('2001:db8:5:1::9'))
    // A /48 holds twice as many, however many /64s they come from; another /48 isn't held back (IPv4 has no such key)
    const block = [1, 2].flatMap((sub) => Array.from({ length: PER }, (_, i) => `2001:db8:0:${sub}:${i + 1}::1`))
    check(`an IPv6 /48 opens ${2 * PER}, from two /64s`, block.map(() => 'open'), await many(block))
    // (2001:db8::1:2:3:4 is the /64 2001:db8:0:0, which nginx writes with its zeros short)
    check('…and no more from a third /64 in it, however it is written', ['refused', 'refused'], [await connectFrom('2001:db8:0:6::1'), await connectFrom('2001:db8::1:2:3:4')])
    check('another /48 isn’t held back', 'open', await connectFrom('2001:db8:8::1'))
    open.shift().close()
    await new Promise((r) => setTimeout(r, 300))
    check('one closed makes room for one', ['open', 'refused'], [await connectFrom('198.51.100.7'), await connectFrom('198.51.100.7')])
  } catch (err) {
    check('the suite ran to the end', 'no error', String(err?.stack ?? err))
  } finally {
    for (const ws of open) ws.close()
  }
}
await finish()
