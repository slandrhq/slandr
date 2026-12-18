// 64-bit permissions (0.7.5) are bigints, which JSON can't carry: replies
// and socket events send them as decimal strings. Imported first by app.ts.
declare global {
  interface BigInt { toJSON(): string }
}
BigInt.prototype.toJSON = function toJSON(this: bigint) { return this.toString() }
export {}
