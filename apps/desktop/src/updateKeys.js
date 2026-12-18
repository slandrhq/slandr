// The public keys an update's signature must be made with (0.10.0 K10, src/updateSignature.js). The app accepts a
// signature by either; only `current` signs (scripts/upload.mjs --key). Public keys aren't secret: this file is
// committed. The private halves never are: they live on the release manager's computer, each encrypted with its own
// passphrase (scripts/update-key.mjs, the README's key ceremony).
//
// Rotating: ship a release whose list is [the old `next` as `current`, a new `next`], signed with the old `next`
// (upload.mjs signs only with the checkout's `current`, so it is that release's own). Every app trusts the old `next`,
// so every app takes it, including one that skipped releases. There is no revocation list.
//
// The key ceremony made these on 2026-11-20. scripts/package.mjs refuses a real build with the placeholder or a test
// key here: a release can't ship an app that trusts nothing, or trusts a test key. A test build (--variant test) puts
// the test keys from test/fixtures/ in its own copy of this file instead.
export const UPDATE_KEYS = Object.freeze([
  Object.freeze({ role: 'current', id: 'e087b1d79d5a796a', x: 'dwjumEv_OOTt0FW0HYug0Z4NJ6jqCKfQmgZ_ki2WN1Y' }),
  Object.freeze({ role: 'next', id: '2372b413e1513b6e', x: 'mG0BSNMjKjOaBR4IbWNoz2SwKJXK3t0cGqoTyGNXauc' }),
])
