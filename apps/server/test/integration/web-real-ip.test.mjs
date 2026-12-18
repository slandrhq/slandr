// Whom nginx believes X-Forwarded-For from (0.10.0, S94): REAL_IP_FROM. With WEB_URL set (CI: the web image on the
// runner, its port 80 published, so these arrive from Docker's bridge's gateway) and WEB_BELIEVES saying what the web
// container was given: "no" (REAL_IP_FROM a range that leaves the gateway out, as Caddy's and a tunnel's are written),
// then every connection counts as the gateway, whatever X-Forwarded-For it sends; "yes" (REAL_IP_FROM the gateway, as
// a proxy on this machine's is), then each counts as its X-Forwarded-For says. Measured with the live connections one
// address may hold open (SOCKETS_PER_ADDRESS, 5 here), which nginx counts by the address it believes. Nothing to check
// without WEB_URL.
import { check, finish } from './helpers.mjs'

const WEB = process.env.WEB_URL
const BELIEVES = process.env.WEB_BELIEVES
const PER = Number(process.env.SOCKETS_PER_ADDRESS ?? 5)
const url = `${WEB?.replace(/^http/, 'ws')}/socket.io/?EIO=4&transport=websocket`
const open = []
/** Opens one, with `address` in X-Forwarded-For: 'open', or 'refused' (nginx's 429 shows as an error before any open). */
function connectFrom(address) {
  return new Promise((resolve) => {
    const ws = new WebSocket(url, { headers: address ? { 'X-Forwarded-For': address } : {} })
    ws.onopen = () => { open.push(ws); resolve('open') }
    ws.onerror = () => resolve('refused')
  })
}
const many = async (addresses) => { const out = []; for (const a of addresses) out.push(await connectFrom(a)); return out }
const closeAll = async () => { for (const ws of open.splice(0)) ws.close(); await new Promise((r) => setTimeout(r, 300)) }

if (!WEB || !['yes', 'no'].includes(BELIEVES ?? '')) console.log('  SKIP  nginx in front (WEB_URL and WEB_BELIEVES aren’t set: CI runs the web image for it)')
else {
  try {
    const forged = Array.from({ length: PER + 1 }, (_, i) => `198.51.100.${i + 1}`)
    const forged6 = Array.from({ length: PER + 1 }, (_, i) => `2001:db8:${i + 1}::1`)
    if (BELIEVES === 'no') {
      check(`a new X-Forwarded-For on each of ${PER + 1}: counted as the one address they come from, the last refused`,
        [...forged.slice(0, PER).map(() => 'open'), 'refused'], await many(forged))
      await closeAll()
      check('…IPv6 ones the same', [...forged6.slice(0, PER).map(() => 'open'), 'refused'], await many(forged6))
      await closeAll()
      check('…and none at all the same', [...forged.slice(0, PER).map(() => 'open'), 'refused'], await many(forged.map(() => '')))
    } else {
      check(`a new X-Forwarded-For on each of ${PER + 1}: each counted as its own, none refused`, forged.map(() => 'open'), await many(forged))
      await closeAll()
      check('…IPv6 ones the same', forged6.map(() => 'open'), await many(forged6))
      await closeAll()
      const one = Array.from({ length: PER + 1 }, () => '198.51.100.77')
      check(`…one X-Forwarded-For on ${PER + 1}: one address, the last refused`, [...one.slice(0, PER).map(() => 'open'), 'refused'], await many(one))
    }
  } catch (err) {
    check('the suite ran to the end', 'no error', String(err?.stack ?? err))
  } finally {
    for (const ws of open) ws.close()
  }
}
await finish()
