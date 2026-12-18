/**
 * A value the server sent, looked up in one of the app's own tables (0.9.20). The desktop app carries its own copy of
 * the client, which can be a release older than the server it talks to: a storage row, an audit category or a
 * service's state newer than the app gets the fallback, never undefined, so the page shows something plain instead of
 * breaking ("Cannot read properties of undefined"). Only the table's own keys count: a "constructor" or "toString"
 * from the server is as unknown as any other word.
 */
/**
 * The `default` of a switch over a value the server sends (0.9.20): at runtime a case newer than this app passes
 * through to the fallback beside it, while the typecheck still fails when a case this app knows of has none (the value
 * is `never` only once every known case is handled). Returns the value, for the fallback to show.
 */
export const newerThanThisApp = (value: never): unknown => value

export function known<V>(table: Readonly<Record<string, V>>, key: string | null | undefined, fallback: NoInfer<V>): V {
  return key != null && Object.prototype.hasOwnProperty.call(table, key) ? table[key] as V : fallback
}
