/*
 * The lock (0.10.0 E1 to 0.10.2): which conversations this browser last had as encrypted, and which stopped being without
 * its doing, kept per account in localStorage under `slandr.e2ee.lock.<account>` (channel ids, nothing of what's in them).
 * Earlier versions held what was sent there until the person said Send unencrypted.
 *
 * Encrypted messages aren't in this version (1.0.0): the lock is never read or written, so it holds nothing (the e2ee
 * store's lockHeld and lockAsks answer false), and what an earlier version stored stays as it was for the version that
 * brings encrypted messages back. As before, this browser's own Sign out (stores/authStore.ts logout) and deleting the
 * account here (pages/account/Profile.tsx) forget it.
 */
const keyOf = (account: string) => `slandr.e2ee.lock.${account}`

export function forgetLock(account: string | undefined) {
  if (!account) return
  try { localStorage.removeItem(keyOf(account)) } catch { /* nothing was kept there */ }
}
