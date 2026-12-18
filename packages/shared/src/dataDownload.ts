/**
 * What a data download holds (0.10.0 F7, S49), file by file: the server writes its README from this list, and the
 * download suite reads a zip's names against it and each entry's `privacy` words against the sentence in the hosted
 * instance's privacy notice that says what the download holds, so the three say the same.
 *
 * `name` is a file, a pattern (`*` stands for any name without a slash) or a folder (ending in `/`); `about` is the
 * README's line for it (English, as the README is); `privacy` the phrases of that sentence it answers for.
 */
export interface DataDownloadFile { name: string; about: string; privacy: string[] }

export const DATA_DOWNLOAD_FILES: readonly DataDownloadFile[] = [
  { name: 'README.txt', about: 'this file', privacy: [] },
  {
    name: 'profile.json',
    about: 'your account, settings, friends and blocked people, the servers you are in (with your profile in each), your banner, your badges, and your answer to "Are you 18 or older?"',
    privacy: ['your profile (with its picture and banner)', 'settings', 'friends and blocks', 'badges', 'which rules and terms you accepted (and when, from October 27, 2026)', 'your answer to "Are you 18 or older?"', "the servers you're in with your profile in each (its picture and banner too)"],
  },
  {
    name: 'servers/*.json',
    about: 'your own messages in each server you wrote in, with their channel and time, and your forum posts\' titles (a server you have left or were banned from is marked)',
    privacy: ["your messages in every server you wrote in (ones you've left or were banned from included, with your forum posts' titles)"],
  },
  {
    name: 'dms/*.json',
    about: 'every direct message and group DM you are in, both sides, and your own messages in a group DM you have left (marked so)',
    privacy: ["your DMs and group DMs (both sides, and your own messages in a group you've left)"],
  },
  { name: 'reactions.json', about: 'the reactions you added, where and when (not other people\'s), if any', privacy: ['your reactions and poll votes'] },
  { name: 'votes.json', about: 'your votes in polls: the question, your answer, where and when, if any', privacy: ['your reactions and poll votes'] },
  {
    name: 'sign-in.json',
    about: 'how you sign in: email and password, each sign-in service and passkey, and since when (never a password or token)',
    privacy: ['how you sign in (never the passwords or tokens themselves)'],
  },
  {
    name: 'sessions.json',
    about: 'where you are signed in now: since when, the browser, and the network address kept with it',
    privacy: ["where you're signed in (each browser and network address)"],
  },
  {
    name: 'reports.json',
    about: 'reports you made: what, where, when, your words and what happened to it (not who handled it), if any',
    privacy: ['the reports you made'],
  },
  { name: 'pages.json', about: 'the versions of shared pages you saved, with their text, if any', privacy: ['your versions of shared pages'] },
  { name: 'call-reports.json', about: 'call problems you reported, with what your device sent (kept 30 days), if any', privacy: ['the call problems and problems you reported in the last 30 days'] },
  {
    name: 'problem-reports.json',
    about: 'problems you reported, with the details and actions your device sent (kept 30 days), if any',
    privacy: ['the call problems and problems you reported in the last 30 days'],
  },
  { name: 'hosting.json', about: 'how you became a Host, and your requests to host servers with their answers, if any', privacy: ['how you became a Host and your requests to host'] },
  {
    name: 'kept-because-of-a-ban.json',
    about: 'what a ban keeps about this account, and until when, if one does',
    privacy: ['what is kept because of a ban, if anything (not the codes themselves)'],
  },
  { name: 'files/', about: 'files you uploaded (other people\'s files are listed by name in the messages)', privacy: ['your files'] },
  { name: 'avatar.webp', about: 'your profile photo, if you uploaded one', privacy: ['your profile (with its picture and banner)'] },
  { name: 'banner.webp', about: 'your profile banner, if you uploaded one', privacy: ['your profile (with its picture and banner)'] },
  {
    name: 'server-profiles/',
    about: 'the picture and banner of your profile in each server, if you uploaded them',
    privacy: ["the servers you're in with your profile in each (its picture and banner too)"],
  },
  {
    name: 'uploaded-to-servers/',
    about: 'the emoji, sounds and GIFs you uploaded to servers, a folder for each server',
    privacy: ['the emoji, sounds and GIFs you uploaded to servers'],
  },
]

/** Whether a name in a download's zip is one DATA_DOWNLOAD_FILES lists. */
export function inDataDownload(name: string) {
  return DATA_DOWNLOAD_FILES.some((f) => f.name.endsWith('/')
    ? name.startsWith(f.name) && name.length > f.name.length
    : new RegExp(`^${f.name.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '[^/]+')}$`).test(name))
}
