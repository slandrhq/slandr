// Sign out, tried until it has an answer, and sign-in waiting for it (0.10.0 K8, T2 part 1: lib/signOut.ts). The
// retries run with short pauses here (10 and 30 ms for 1 and 3 s) and the try's 8 s as 60 ms; the browser-sign-in suite
// runs the real ones against the server.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createAuthClient } from 'better-auth/client'
import {
  endSessionWith, holdForSignOut, signOutOnItsWay, startsSession, STARTS_SESSION, SIGN_OUT_TRY_MS, SIGN_OUT_PAUSES_MS, ReplacedWhileWaiting,
  SIGN_OUT_PENDING, pendingSignOut, keepPending, dropPending, afterAuthAnswer, stillLeaving, takeProviderStart, PROVIDER_START, SIGN_OUT_LOCK,
} from '../../src/lib/signOut.ts'

// The browser's storage, as a Map (T2 part 2 keeps an unanswered sign-out there); `broken` makes every call throw, as a
// private window's or a full one can
const stored = new Map()
let broken = false
const guard = (fn) => (...a) => { if (broken) throw new Error('SecurityError'); return fn(...a) }
Object.defineProperty(globalThis, 'localStorage', {
  configurable: true, writable: true,
  value: { getItem: guard((k) => stored.get(k) ?? null), setItem: guard((k, v) => { stored.set(k, String(v)) }), removeItem: guard((k) => { stored.delete(k) }) },
})
// …and this tab's session storage (a provider's start keeps a note there for its way back)
const tabStored = new Map()
Object.defineProperty(globalThis, 'sessionStorage', {
  configurable: true, writable: true,
  value: { getItem: (k) => tabStored.get(k) ?? null, setItem: (k, v) => { tabStored.set(k, String(v)) }, removeItem: (k) => { tabStored.delete(k) } },
})

const fast = { tryMs: 60, pauses: [10, 30] }
const API = 'http://api.test:3184/api/auth'

/** A send that answers each try from `answers` in turn ('drop' rejects, 'hang' waits for the try's abort), logging when */
function sender(answers) {
  const log = []
  const t0 = Date.now()
  const send = (signal) => {
    const what = answers[Math.min(log.length, answers.length - 1)]
    log.push({ at: Date.now() - t0, what })
    if (what === 'drop') return Promise.reject(new TypeError('Failed to fetch'))
    if (what === 'hang') return new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason)))
    return Promise.resolve({ status: what })
  }
  return { send, log }
}

test('the real timings are the planned ones: 8 s a try, then 1 s and 3 s pauses', () => {
  assert.equal(SIGN_OUT_TRY_MS, 8000)
  assert.deepEqual([...SIGN_OUT_PAUSES_MS], [1000, 3000])
})

test('an ordinary sign-out is one request, done', async () => {
  const { send, log } = sender([200])
  assert.equal(await endSessionWith(send, fast), 'done')
  assert.equal(log.length, 1)
})

test('a second call while one is on its way gets the same promise and sends nothing more', async () => {
  const { send, log } = sender([200])
  const a = endSessionWith(send, fast)
  const b = endSessionWith(send, fast)
  assert.equal(a, b)
  assert.equal(await a, 'done')
  assert.equal(log.length, 1)
  // …and once it has answered, the next sign-out is a new one
  assert.equal(await signOutOnItsWay(), null)
  assert.equal(await endSessionWith(send, fast), 'done')
  assert.equal(log.length, 2)
})

for (const [why, first] of [['no answer', 'drop'], ['a 5xx', 503], ['a 502 from a proxy', 502], ['a 429', 429], ['a try past its time', 'hang']]) {
  test(`${why} is tried again; the next answer ends it`, async () => {
    const { send, log } = sender([first, 200])
    assert.equal(await endSessionWith(send, fast), 'done')
    assert.equal(log.length, 2)
  })
}

test('three tries at most (at once, after the first pause, after the second), then unreached; never throws', async () => {
  const { send, log } = sender(['drop'])
  assert.equal(await endSessionWith(send, fast), 'unreached')
  assert.equal(log.length, 3)
  assert.ok(log[1].at - log[0].at >= 9, `second try after the first pause (${log[1].at - log[0].at} ms)`)
  assert.ok(log[2].at - log[1].at >= 29, `third try after the second pause (${log[2].at - log[1].at} ms)`)
})

test('a try that has no answer in its time is aborted: its signal fires, the next try goes', async () => {
  const signals = []
  const send = (signal) => {
    signals.push(signal)
    return signals.length === 1 ? new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason))) : Promise.resolve({ status: 200 })
  }
  const t0 = Date.now()
  assert.equal(await endSessionWith(send, fast), 'done')
  assert.equal(signals[0].aborted, true)
  assert.equal(signals[1].aborted, false)
  assert.ok(Date.now() - t0 >= 60, 'the first try was given its time')
})

test('three 503s in a row (a store outage) end unreached, three requests', async () => {
  const { send, log } = sender([503])
  assert.equal(await endSessionWith(send, fast), 'unreached')
  assert.equal(log.length, 3)
})

test('a refusal (4xx other than 429) is not tried again', async () => {
  for (const status of [400, 401, 403]) {
    const { send, log } = sender([status])
    assert.equal(await endSessionWith(send, fast), 'unreached')
    assert.equal(log.length, 1)
  }
})

test('the paths that start a session, and only those', () => {
  for (const p of ['/sign-in/email', '/sign-in/social', '/sign-up/email', '/two-factor/verify-totp', '/two-factor/verify-backup-code', '/passkey/verify-authentication']) {
    assert.ok(STARTS_SESSION.includes(p), p)
    assert.equal(startsSession(`${API}${p}`), true, p)
    assert.equal(startsSession(new URL(`${API}${p}?x=1`)), true, `${p} with a query`)
    assert.equal(startsSession(`/api/auth${p}`), true, `${p} on this site`)
  }
  for (const p of ['/sign-out', '/get-session', '/passkey/generate-authenticate-options', '/request-password-reset', '/sign-in/email-otp-x', '/two-factor/enable']) {
    assert.equal(startsSession(`${API}${p}`), false, p)
  }
  assert.equal(startsSession('http://api.test/api/other/sign-in/email'), false)
})

test('nothing waits when no sign-out is on its way', async () => {
  const t0 = Date.now()
  await holdForSignOut(`${API}/sign-in/email`)
  assert.ok(Date.now() - t0 < 20)
})

test('two of the same kind waiting: the newer goes, the older fails unsent; different kinds both go', async () => {
  let answer
  const out = endSessionWith(() => new Promise((r) => { answer = () => r({ status: 200 }) }), fast)
  const order = []
  const older = holdForSignOut(`${API}/passkey/verify-authentication`).then(() => order.push('older sent'), (e) => order.push(e instanceof ReplacedWhileWaiting ? 'older replaced' : `older ${e}`))
  const email = holdForSignOut(`${API}/sign-in/email`).then(() => order.push('email sent'))
  const newer = holdForSignOut(`${API}/passkey/verify-authentication`).then(() => order.push('newer sent'))
  await new Promise((r) => setTimeout(r, 5))
  assert.deepEqual(order, [], 'all wait')
  answer()
  await Promise.all([out, older, email, newer])
  assert.deepEqual(order.sort(), ['email sent', 'newer sent', 'older replaced'])
  // …and after it, one alone goes as ever
  await holdForSignOut(`${API}/passkey/verify-authentication`)
})

// Better Auth's client as the app makes it (lib/auth-client.ts): the gate in fetchOptions.onRequest, the network a
// stand-in. The sign-in's request must leave only after the sign-out's answer, which pins that @better-fetch/fetch (as
// locked) awaits an async onRequest; and the sign-out's own request mustn't wait for itself.
test('through Better Auth\'s client: a sign-in sent while the sign-out is on its way leaves after its answer', async () => {
  const sent = []
  let answerSignOut
  const customFetchImpl = async (input) => {
    const url = String(input instanceof Request ? input.url : input)
    const path = new URL(url).pathname
    sent.push({ path, at: performance.now() })
    if (path.endsWith('/sign-out')) {
      await new Promise((r) => { answerSignOut = r })
      return Response.json({ success: true })
    }
    return Response.json({ token: 't', user: { id: 'u1', email: 'a@x.test' } })
  }
  const client = createAuthClient({
    baseURL: 'http://api.test:3184',
    fetchOptions: { customFetchImpl, onRequest: async (context) => { await holdForSignOut(context.url); return context } },
  })
  const out = endSessionWith(async (signal) => {
    const res = await client.signOut({ fetchOptions: { signal } })
    return { status: res.error ? (res.error.status ?? 0) : 200 }
  }, fast)
  // (the sign-out's request is on its way)
  await new Promise((r) => setTimeout(r, 5))
  assert.deepEqual(sent.map((s) => s.path), ['/api/auth/sign-out'])
  const signIn = client.signIn.email({ email: 'a@x.test', password: 'pw-pw-pw-pw' })
  await new Promise((r) => setTimeout(r, 20))
  assert.deepEqual(sent.map((s) => s.path), ['/api/auth/sign-out'], 'the sign-in waits')
  const answeredAt = performance.now()
  answerSignOut()
  assert.equal(await out, 'done')
  const res = await signIn
  assert.equal(res.error, null)
  assert.deepEqual(sent.map((s) => s.path), ['/api/auth/sign-out', '/api/auth/sign-in/email'])
  assert.ok(sent[1].at >= answeredAt, 'sent after the answer')
  assert.ok(sent[1].at - answeredAt < 50, `and straight after it (${(sent[1].at - answeredAt).toFixed(1)} ms)`)
})

test('through Better Auth\'s client: a try past its time is aborted and the sign-in goes after the second try', async () => {
  const sent = []
  let tries = 0
  const customFetchImpl = async (input, init) => {
    const url = String(input instanceof Request ? input.url : input)
    const path = new URL(url).pathname
    sent.push(path)
    if (path.endsWith('/sign-out') && ++tries === 1) {
      return new Promise((_, reject) => init.signal.addEventListener('abort', () => reject(init.signal.reason)))
    }
    return Response.json(path.endsWith('/sign-out') ? { success: true } : { token: 't', user: { id: 'u1' } })
  }
  const client = createAuthClient({
    baseURL: 'http://api.test:3184',
    fetchOptions: { customFetchImpl, onRequest: async (context) => { await holdForSignOut(context.url); return context } },
  })
  const out = endSessionWith(async (signal) => {
    const res = await client.signOut({ fetchOptions: { signal } })
    return { status: res.error ? (res.error.status ?? 0) : 200 }
  }, fast)
  const signIn = client.signIn.email({ email: 'a@x.test', password: 'pw-pw-pw-pw' })
  assert.equal(await out, 'done')
  await signIn
  assert.deepEqual(sent, ['/api/auth/sign-out', '/api/auth/sign-out', '/api/auth/sign-in/email'])
})

// ---- T2 part 2: a sign-out that couldn't reach the server, kept in this browser until it's answered

test('kept under its key, the account\'s id; done drops it, unreached keeps it', async () => {
  assert.equal(SIGN_OUT_PENDING, 'slandr.signOutPending')
  keepPending('u1')
  assert.equal(stored.get(SIGN_OUT_PENDING), 'u1')
  assert.equal(pendingSignOut(), 'u1')
  assert.equal(await endSessionWith(sender(['drop']).send, fast), 'unreached')
  assert.equal(pendingSignOut(), 'u1', 'unreached: still kept')
  assert.equal(await endSessionWith(sender([403]).send, fast), 'unreached')
  assert.equal(pendingSignOut(), 'u1', 'refused: still kept')
  assert.equal(await endSessionWith(sender([200]).send, fast), 'done')
  assert.equal(pendingSignOut(), null, 'answered: gone')
  assert.equal(stored.has(SIGN_OUT_PENDING), false)
})

test('ten unreached in a row, then answered: three tries each, one more, and nothing kept', async () => {
  keepPending('u1')
  const { send, log } = sender([...Array(30).fill('drop'), 200])
  for (let i = 0; i < 10; i++) assert.equal(await endSessionWith(send, fast), 'unreached')
  assert.equal(log.length, 30)
  assert.equal(pendingSignOut(), 'u1')
  assert.equal(await endSessionWith(send, fast), 'done')
  assert.equal(log.length, 31)
  assert.equal(pendingSignOut(), null)
})

test('storage that throws: nothing kept, nothing thrown, the sign-out still runs', async () => {
  broken = true
  try {
    assert.doesNotThrow(() => keepPending('u1'))
    assert.equal(pendingSignOut(), null)
    assert.doesNotThrow(() => dropPending())
    assert.equal(await endSessionWith(sender(['drop']).send, fast), 'unreached')
    assert.equal(await endSessionWith(sender([200]).send, fast), 'done')
    await holdForSignOut(`${API}/sign-in/email`, () => { throw new Error('not asked: nothing is kept') })
  } finally { broken = false }
  assert.equal(stored.has(SIGN_OUT_PENDING), false)
})

test('a sign-in with a kept sign-out sends that first and waits for it; without one, nothing is sent first', async () => {
  const { send, log } = sender([200])
  let asked = 0
  const endPending = () => { asked++; return endSessionWith(send, fast) }
  await holdForSignOut(`${API}/sign-in/email`, endPending)
  assert.equal(asked, 0, 'nothing kept: not asked')
  keepPending('u1')
  await holdForSignOut(`${API}/get-session`, endPending)
  assert.equal(asked, 0, 'a request that starts no session: not asked')
  await holdForSignOut(`${API}/sign-in/email`, endPending)
  assert.equal(asked, 1)
  assert.equal(log.length, 1)
  assert.equal(pendingSignOut(), null, 'answered: gone before the sign-in goes')
  // …unreached, the sign-in still goes after the tries, and it stays kept
  keepPending('u1')
  const dead = sender(['drop'])
  await holdForSignOut(`${API}/sign-in/email`, () => endSessionWith(dead.send, fast))
  assert.equal(dead.log.length, 3)
  assert.equal(pendingSignOut(), 'u1')
  dropPending()
})

test('a provider\'s start answered keeps the sign-out, noting it for the way back (read round 1, N2); refused, or another path, notes nothing', () => {
  keepPending('u1')
  afterAuthAnswer(`${API}/sign-in/social`, false)
  assert.equal(tabStored.has(PROVIDER_START), false)
  afterAuthAnswer(`${API}/sign-in/email`, true)
  afterAuthAnswer(`${API}/get-session`, true)
  assert.equal(tabStored.has(PROVIDER_START), false)
  afterAuthAnswer(`${API}/sign-in/social?x=1`, true)
  assert.equal(pendingSignOut(), 'u1', 'kept until the provider has brought the page back signed in')
  assert.equal(takeProviderStart(), 'u1')
  assert.equal(takeProviderStart(), null, 'taken once')
  dropPending()
  afterAuthAnswer(`${API}/sign-in/social`, true)
  assert.equal(takeProviderStart(), null, 'nothing kept: no note')
})

test('through Better Auth\'s client as the app makes it: a sign-in with a kept sign-out sends the sign-out first', async () => {
  const sent = []
  const customFetchImpl = async (input) => {
    const path = new URL(String(input instanceof Request ? input.url : input)).pathname
    sent.push(path)
    return Response.json(path.endsWith('/sign-out') ? { success: true } : { token: 't', user: { id: 'u2' } })
  }
  let client
  const endSession = () => endSessionWith(async (signal) => {
    const res = await client.signOut({ fetchOptions: { signal } })
    return { status: res.error ? (res.error.status ?? 0) : 200 }
  }, fast)
  client = createAuthClient({
    baseURL: 'http://api.test:3184',
    fetchOptions: {
      customFetchImpl,
      onRequest: async (context) => { await holdForSignOut(context.url, endSession); return context },
      onResponse: async ({ response, request }) => { afterAuthAnswer(request.url, response.ok); return response },
    },
  })
  keepPending('u1')
  const res = await client.signIn.email({ email: 'b@x.test', password: 'pw-pw-pw-pw' })
  assert.equal(res.error, null)
  assert.deepEqual(sent, ['/api/auth/sign-out', '/api/auth/sign-in/email'])
  assert.equal(pendingSignOut(), null)
  // …and a provider's start, kept one refused (a 4xx): the start still goes, and its answer drops it
  sent.length = 0
  keepPending('u1')
  const refusing = async (input) => {
    const path = new URL(String(input instanceof Request ? input.url : input)).pathname
    sent.push(path)
    return path.endsWith('/sign-out') ? Response.json({ code: 'FORBIDDEN' }, { status: 403 }) : Response.json({ url: 'https://idp.test/authorize', redirect: false })
  }
  client = createAuthClient({
    baseURL: 'http://api.test:3184',
    fetchOptions: {
      customFetchImpl: refusing,
      onRequest: async (context) => { await holdForSignOut(context.url, endSession); return context },
      onResponse: async ({ response, request }) => { afterAuthAnswer(request.url, response.ok); return response },
    },
  })
  await client.signIn.social({ provider: 'google', callbackURL: 'http://app.test/', disableRedirect: true })
  assert.deepEqual(sent, ['/api/auth/sign-out', '/api/auth/sign-in/social'])
  assert.equal(pendingSignOut(), 'u1', 'still kept: the provider hasn\'t answered yet')
  assert.equal(takeProviderStart(), 'u1')
  dropPending()
})

// ---- read round 1, S1 and S2: another tab of this browser

test('stillLeaving: only while the kept sign-out names that account (storage that can\'t be read can\'t say, so yes)', () => {
  keepPending('u1')
  assert.equal(stillLeaving('u1'), true)
  assert.equal(stillLeaving('u2'), false)
  assert.equal(stillLeaving(null), false)
  dropPending()
  assert.equal(stillLeaving('u1'), false)
  broken = true
  try { assert.equal(stillLeaving('u1'), true) } finally { broken = false }
})

test('a sign-out for an account no longer kept (another tab had it answered, or signed in) sends nothing and drops nothing', async () => {
  const { send, log } = sender([200])
  assert.equal(await endSessionWith(send, { ...fast, leaving: 'u1' }), 'done')
  assert.equal(log.length, 0)
  keepPending('u2')
  assert.equal(await endSessionWith(send, { ...fast, leaving: 'u1' }), 'done')
  assert.equal(log.length, 0)
  assert.equal(pendingSignOut(), 'u2', 'another account\'s kept sign-out stays')
  assert.equal(await endSessionWith(send, { ...fast, leaving: 'u2' }), 'done')
  assert.equal(log.length, 1)
  assert.equal(pendingSignOut(), null)
})

test('Web Locks: a sign-in waits for another tab\'s sign-out on its way, then sends nothing more when that one was answered', async () => {
  assert.ok(globalThis.navigator?.locks, 'this Node has Web Locks (the browsers do)')
  keepPending('u1')
  let release
  // (another tab: holds the lock while its sign-out is on its way)
  const otherTab = navigator.locks.request(SIGN_OUT_LOCK, () => new Promise((r) => { release = r }))
  await new Promise((r) => setTimeout(r, 5))
  let asked = 0, through = false
  const hold = holdForSignOut(`${API}/sign-in/email`, () => { asked++; return Promise.resolve('done') }).then(() => { through = true })
  await new Promise((r) => setTimeout(r, 40))
  assert.equal(through, false, 'waits while the other tab holds it')
  dropPending() // (that tab's answer came: it drops the key)
  release()
  await otherTab
  await hold
  assert.equal(through, true)
  assert.equal(asked, 0, 'nothing more sent')
})

test('Web Locks: the other tab\'s sign-out couldn\'t reach the server: this one sends it once the lock is free', async () => {
  keepPending('u1')
  let release
  const otherTab = navigator.locks.request(SIGN_OUT_LOCK, () => new Promise((r) => { release = r }))
  await new Promise((r) => setTimeout(r, 5))
  const { send, log } = sender([200])
  const hold = holdForSignOut(`${API}/sign-in/email`, () => endSessionWith(send, { ...fast, leaving: 'u1' }))
  await new Promise((r) => setTimeout(r, 30))
  assert.equal(log.length, 0)
  release() // (unreached there: the key stays)
  await otherTab
  await hold
  assert.equal(log.length, 1, 'sent here, then the sign-in')
  assert.equal(pendingSignOut(), null)
})

test('Web Locks: this tab\'s sign-out holds the lock while it tries, so another tab\'s shared hold waits for its answer', async () => {
  let answer
  const out = endSessionWith(() => new Promise((r) => { answer = r }), fast)
  await new Promise((r) => setTimeout(r, 5))
  const free = await navigator.locks.request(SIGN_OUT_LOCK, { mode: 'shared', ifAvailable: true }, (lock) => lock !== null)
  assert.equal(free, false, 'held while on its way')
  answer({ status: 200 })
  assert.equal(await out, 'done')
  assert.equal(await navigator.locks.request(SIGN_OUT_LOCK, { mode: 'shared', ifAvailable: true }, (lock) => lock !== null), true)
})
