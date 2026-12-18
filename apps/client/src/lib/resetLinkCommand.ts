// What whoever runs the server types for a one-time reset link (the docs' form; it works for the Creator's account,
// whose Forgot? an Admin never sees: 0103-first-hour-2 S3). The address goes in single quotes when it has anything
// outside [A-Za-z0-9@._+-] (an apostrophe is allowed in an address), so the line pastes into a shell as it is
// (0103-first-hour-2 fix 2).
const RESET_LINK_COMMAND = 'deploy/slandr reset-link' // i18n-english: a command typed as it is

export function shellWord(s: string): string {
  return /^[A-Za-z0-9@._+-]+$/.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'`
}

export function resetLinkCommand(email: string | null | undefined): string {
  return email ? `${RESET_LINK_COMMAND} ${shellWord(email)}` : RESET_LINK_COMMAND
}
