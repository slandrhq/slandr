// The addresses connections really used (0.10.0 DA, fix round 3), for client.js's requests to other hosts: each
// request in flight watches its URL, and every address a connection for that URL reports while it's in flight counts
// for it (its own, a parallel request's, its preflight's, a redirect's), so a request for the same URL at the same
// time can't take another's record. Plain JavaScript, no Electron, so its tests run in plain Node.

export function addressWatch() {
  const watching = new Map()
  return {
    /** A request starts: its watcher, until stop(). */
    watch(url) {
      let heard
      const w = { addresses: [], heard: new Promise((r) => { heard = r }), hear(ip) { if (ip) w.addresses.push(ip); heard() } }
      if (!watching.has(url)) watching.set(url, new Set())
      watching.get(url).add(w)
      w.stop = () => { const set = watching.get(url); set?.delete(w); if (set && !set.size) watching.delete(url) }
      return w
    },
    /** A connection for this URL reported its address (webRequest's onResponseStarted or onBeforeRedirect). */
    saw(url, ip) { for (const w of watching.get(url) ?? []) w.hear(ip) },
    get size() { return watching.size },
  }
}

/** May the answer go to the page? Not if any address heard is local, nor if none was heard at all (fail closed). */
export const mayAnswer = (w, isLocal) => w.addresses.length > 0 && !w.addresses.some(isLocal)
