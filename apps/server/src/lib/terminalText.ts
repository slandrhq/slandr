/**
 * Text somebody else chose (an account's name, a message's first words) as a command prints it in a terminal (1.0.1):
 * as it is, but with control characters and the marks that reorder a line escaped, so it can't add a line, a colour or a
 * link of its own there, or rub out what was printed.
 */
export const shown = (s: string) =>
  // eslint-disable-next-line no-control-regex
  s.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]/g, (ch) => `\\u${ch.charCodeAt(0).toString(16).padStart(4, '0')}`)
