// LiveKit's own end-to-end encryption, left out of Slandr's builds (1.0.0, batch 100-no-e2ee, critic M1).
//
// Calls use livekit-client, whose main module carries an E2EE manager and key providers: frame keys, their derivation and
// ratchet. Its Room makes the manager only when a room is given encryption options, which Slandr never gives since
// encrypted messages and calls left this version (src/lib/voiceRoom.ts). But a bundler keeps a class that extends another
// module's object, so the manager and the providers were built in all the same. In a build (vite.config.ts's
// slandr-no-livekit-e2ee) they're cut from LiveKit's module (the providers stay as empty classes, since the module still
// exports them by name) and its one `new E2EEManager(…)` becomes a refusal; what only they used (the key functions, the
// salt, AES-GCM, HKDF, PBKDF2) is then left out by the bundler. A dev server's prebundled copy is LiveKit's as published.
// test/unit/no-e2ee-client.test.mjs checks each cut against the livekit-client installed.

/** Each cut: what's taken out of livekit-client's dist/livekit-client.esm.mjs, and what's put in its place */
export const LIVEKIT_E2EE_CUTS = [
  { name: 'the key providers', cut: /class BaseKeyProvider extends eventsExports\.EventEmitter \{[\s\S]*?\n\}var CryptorErrorReason;/, put: 'class BaseKeyProvider {}\nclass ExternalE2EEKeyProvider extends BaseKeyProvider {}\nvar CryptorErrorReason;' },
  { name: 'the E2EE manager', cut: /class E2EEManager extends eventsExports\.EventEmitter \{[\s\S]*?\nE2EEManager\.disposeRegistry = typeof FinalizationRegistry[^\n]*\n {2}cleanup\(\);\n\}\);/, put: '' },
  { name: 'the Room making one', cut: /this\.e2eeManager = new E2EEManager\(e2eeOptions, dcEncryptionEnabled\);/, put: "throw new Error('Encrypted calls aren’t in this build of Slandr.');" },
]

/** livekit-client's module with the cuts made, and the names of any cut not found (then the build stops) */
export function cutLiveKitE2ee(code) {
  let out = code
  const missing = []
  for (const { name, cut, put } of LIVEKIT_E2EE_CUTS) {
    if (!cut.test(out)) { missing.push(name); continue }
    out = out.replace(cut, put)
  }
  return { code: out, missing }
}
