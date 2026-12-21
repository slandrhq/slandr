/**
 * The rules that take secrets out of a log line (0.9.18, moved here from the server's lib/logClean.ts in 0.9.19, part
 * eleven), shared so that a problem report's errors are scrubbed the same on the device, where the person sees them
 * before sending, and again by the server, which trusts nothing the device scrubbed: control characters; tokens
 * (Bearer and Basic, JWTs, Better Auth's cookies and Slandr's device pass, token=, password=, credential= (TURN's) and
 * the like, a bot's token and other services' keys by their shapes, a private key, query strings whole, a webhook's
 * token, the codes in reset, invite, friend and verification links, a password inside an address, the values in
 * Postgres's "Key (…)=(…)", what a failed query was given); email addresses; and, unless asked not to, addresses (IPv4
 * to its /24, IPv6 to its /48). Scrubbing a scrubbed line changes nothing.
 *
 * Each rule takes time in step with the text's length, whatever is in it (1.0.1): a line can hold a page of someone's
 * text, and the server cleans it on its one thread. A pattern that reads on looking for its end ("letters, then @") and
 * starts again one letter later when it isn't there takes the square of that, so those read what they went through
 * either way, and only then say whether it was one: their last group is there when it was (`found`). Nothing inside what
 * they went through could have been one either, as it would have needed the same end.
 */

type Rule = [RegExp, string | ((match: string, ...groups: (string | undefined)[]) => string)]
/** `to`, when the pattern's second group is there (its first put back before it); else what was read, as it was */
const found = (to: string) => (match: string, before: string | undefined, end: string | undefined) => (end === undefined ? match : `${before ?? ''}${to}`)

const RULES: Rule[] = [
  // eslint-disable-next-line no-control-regex
  [/\x1b\[[0-9;?]*[A-Za-z]/g, ''],
  // eslint-disable-next-line no-control-regex
  [/[\x00-\x08\x0b-\x1f\x7f]/g, ''],
  // An Authorization header's value whatever its scheme (a bot's token is "Bot …"), the scheme kept to read
  [/(authorization["']?\s*[=:]\s*["']?)(Bot|Bearer|Basic)\s+[^\s"',;}]+/gi, '$1$2 ‹secret›'],
  [/((?:Bearer|Basic)\s+)(?!‹)[A-Za-z0-9._~+/=-]{8,}/gi, '$1‹secret›'],
  [/()eyJ(?:[A-Za-z0-9_-]{8,}(\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]*)?|[A-Za-z0-9_-]*)/g, found('‹token›')],
  // Tokens and keys by their own shapes, wherever they show (0.10.0, K9): a Slandr bot's token (slandr_ and 40
  // characters), an Anthropic key, and other services' keys by their shapes (S78: GitHub, AWS's key id, Stripe,
  // DigitalOcean), at their lengths there or a little shorter (a cleaner only hides; it needn't be sure)
  [/\bslandr_[A-Za-z0-9_-]{20,}/g, '‹token›'],
  [/\bsk-ant-[A-Za-z0-9_-]{16,}/g, '‹secret›'],
  [/\b(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{30,})/g, '‹token›'],
  [/\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/g, '‹secret›'],
  [/\b(?:[sr]k_(?:live|test)|whsec)_[A-Za-z0-9]{16,}/g, '‹secret›'],
  [/\bdo[por]_v1_[a-f0-9]{32,}/g, '‹token›'],
  // A private key (PEM), to its end or the line's
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----(?:[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----|[\s\S]*$)/g, '‹secret›'],
  [/(better-auth\.[A-Za-z_.]+=)[^;\s"]+/g, '$1‹secret›'],
  // Slandr's device pass (0.10.0, K1), __Host- on https: sealed, but it lets a browser past the email-wide hold on
  // wrong passwords, so it's no line's business (K9)
  [/(slandr\.known=)[^;\s"]+/g, '$1‹secret›'],
  // A password in an address, with a user name or without one (redis://:password@redis, 0.10.0)
  [/(:\/\/[^:/@\s]*:)[^@\s]+(@)?/g, found('‹secret›@')],
  [/(\/api\/webhooks\/[^/\s]+\/)[^/?\s"]+/g, '$1‹secret›'],
  [/()\?[^\s"'<>=]*(=[^\s"'<>]*)?/g, found('?‹query›')],
  [/(["']?(?:token|secret|password|passwd|api[_-]?key|apikey|(?:secret|private|access)[_-]?key|authorization|cookie|signature|credentials?)["']?\s*[=:]\s*["']?)(?!(?:Bot|Bearer|Basic)\s|‹)[^"'&\s,;}]+/gi, '$1‹secret›'],
  [/(\/(?:invite|invites|i|links|reset-password|verify-email)\/)[A-Za-z0-9_-]+/g, '$1‹code›'],
  // An attachment's file name (/api/attachments/:id/:name), which can say what's in it
  [/(\/api\/attachments\/[^/\s?"]+\/)[^/?\s"]+/g, '$1‹name›'],
  [/(Key \([^)]*)(\)=\([^)]*)?/g, found(')=(‹value›')],
  // What a failed query was given (drizzle's "params: …", which can be a message's text), and a value Postgres quotes back
  [/(\bparams: )(?!‹values›)[\s\S]*$/, '$1‹values›'],
  // What JSON.parse was given, quoted back in its error ("…" is not valid JSON): a request's body
  // (its closing quote is left to be the next one's opening when that isn't what follows)
  [/()"[^"\\]*(?:\\.[^"\\]*)*("(?:\.\.\.)? is not valid JSON)?/g, found('"‹input›" is not valid JSON')], // i18n-english: a log's words
  // (with no closing quote too: a long text is cut before it's cleaned)
  [/(invalid input (?:syntax|value) for [\w ]+)(: "[^"]*"?)?/g, found(': ‹value›')],
  [/()[A-Za-z0-9._%+-]+(@[A-Za-z0-9.-]+\.[A-Za-z]{2,})?/g, found('‹email›')],
]
const ADDRESSES: Rule[] = [
  // (not one already cut, which the helper's cleaning hands over: 10.0.0.0/24 stays as it is, never 10.0.0.0/24/24)
  [/\b(\d{1,3}\.\d{1,3}\.\d{1,3})\.(?:0\/24\b|\d{1,3}\b)/g, '$1.0/24'],
  [/\b([0-9a-fA-F]{1,4}):([0-9a-fA-F]{1,4}):([0-9a-fA-F]{0,4}):[0-9a-fA-F:]*[0-9a-fA-F]\b/g, '$1:$2:$3::/48'],
  [/:::\/48/g, '::/48'],
]

/** One line with the rules applied (the server's cleanLine also takes out its own secret settings' values, and cuts it). */
export function scrubLogLine(line: string, { addresses = true }: { addresses?: boolean } = {}) {
  let out = line
  for (const [re, to] of addresses ? [...RULES, ...ADDRESSES] : RULES) out = typeof to === 'string' ? out.replace(re, to) : out.replace(re, to)
  return out
}
