import type { GroupEvent } from '@slandr/shared'
import type { DmGroup, DmPerson } from '../stores/dmStore'
import i18n from 'i18next'
import { newerThanThisApp } from './known'
import { andList } from './clock'

// The words of groups and their calls (0.9.20): plain functions read while a component draws, translated with the app's
// i18next itself. Who did something is one of three, and each is its own whole sentence ("You added…", "Someone
// added…", "Theo added…"), since a language says the verb differently for "you"; the people listed are values,
// joined as the language lists them (lib/clock's andList).
const t = i18n.t.bind(i18n)

/** A group's name, or its people's until it has one: "Mara, Priya and Jonas". */
export function groupTitle(group: Pick<DmGroup, 'name' | 'people'>) {
  if (group.name) return group.name
  const names = group.people.map((p) => p.name)
  if (names.length === 0) return t('Just you')
  if (names.length <= 3) return andList(names)
  return t('{{first}}, {{second}} and {{count}} more', { first: names[0], second: names[1], count: names.length - 2 })
}

/**
 * "you" and "someone" among the people a sentence names, in the role they have there: the ones added or removed
 * (`object`: "Theo added you"), or the ones a group was started with (`with`: "…started the group with you"). A
 * language whose word for them changes with the role (a case, a preposition joined to it) translates each.
 */
const AMONG = {
  object: { you: () => t('you', { context: 'object' }), someone: () => t('someone', { context: 'object' }) },
  with: { you: () => t('you', { context: 'with' }), someone: () => t('someone', { context: 'with' }) },
}

/** Says it as you, someone unknown, or someone by name: three whole sentences */
function byWhom(actor: { id: string; name: string } | null, me: string, you: () => string, someone: () => string, named: (name: string) => string) {
  return !actor ? someone() : actor.id === me ? you() : named(actor.name)
}

/**
 * A group event as a line (2.8): "Theo added Priya and Sol", "You renamed
 * the group Drawings crew". Names come from the people you know of; anyone
 * gone is "someone".
 */
export function eventText(event: GroupEvent, actor: { id: string; name: string } | null, me: string, people: Map<string, Pick<DmPerson, 'name'>>, other?: string) {
  // The people it names, as a list ("you" and "someone" in their role in the sentence: AMONG)
  const among = AMONG[event.kind === 'started' ? 'with' : 'object']
  const names = (event.userIds ?? []).map((id, i) => (id === me ? among.you() : people.get(id)?.name ?? event.names?.[i] ?? among.someone()))
  const who = (you: () => string, someone: () => string, named: (name: string) => string) => byWhom(actor, me, you, someone, named)
  const many = names.length ? andList(names) : among.someone()
  switch (event.kind) {
    case 'started': return who(() => t('You started the group with {{people}}', { people: many }), () => t('Someone started the group with {{people}}', { people: many }), (name) => t('{{name}} started the group with {{people}}', { name, people: many }))
    case 'added': return who(() => t('You added {{people}}', { people: many }), () => t('Someone added {{people}}', { people: many }), (name) => t('{{name}} added {{people}}', { name, people: many }))
    case 'removed': return who(() => t('You removed {{people}}', { people: many }), () => t('Someone removed {{people}}', { people: many }), (name) => t('{{name}} removed {{people}}', { name, people: many }))
    case 'left': return who(() => t('You left the group'), () => t('Someone left the group'), (name) => t('{{name}} left the group', { name }))
    case 'renamed': {
      const group = event.name
      return group
        ? who(() => t('You named the group {{group}}', { group }), () => t('Someone named the group {{group}}', { group }), (name) => t('{{name}} named the group {{group}}', { name, group }))
        : who(() => t('You took the group’s name away'), () => t('Someone took the group’s name away'), (name) => t('{{name}} took the group’s name away', { name }))
    }
    // Encryption (0.9.2). In 1.0.0 these are history: nothing here encrypts, and a request never starts (batch 100-no-e2ee)
    case 'encrypted': return who(() => t('You turned on encryption. Messages sent here with it on were encrypted on the devices in this conversation.'), () => t('Someone turned on encryption. Messages sent here with it on were encrypted on the devices in this conversation.'), (name) => t('{{name}} turned on encryption. Messages sent here with it on were encrypted on the devices in this conversation.', { name }))
    // Continued without encryption (1.0.0): this version doesn't encrypt, so the instance switched it off when someone
    // here asked (POST /api/dms/:channelId/unencrypted); no device sealed a turn-off
    case 'unencrypted': if (event.unavailable) return who(() => t('You continued without encryption, since this version of Slandr doesn’t encrypt. New messages are stored readable by this instance; any encrypted ones above stay encrypted.'), () => t('Someone continued without encryption, since this version of Slandr doesn’t encrypt. New messages are stored readable by this instance; any encrypted ones above stay encrypted.'), (name) => t('{{name}} continued without encryption, since this version of Slandr doesn’t encrypt. New messages are stored readable by this instance; any encrypted ones above stay encrypted.', { name }))
      return who(() => t('You turned off encryption. New messages are stored readable by this instance; the ones above stay encrypted.'), () => t('Someone turned off encryption. New messages are stored readable by this instance; the ones above stay encrypted.'), (name) => t('{{name}} turned off encryption. New messages are stored readable by this instance; the ones above stay encrypted.', { name }))
    case 'encryption-waiting': return who(() => t('You asked to encrypt this conversation. This version of Slandr doesn’t encrypt, so messages go as before.'), () => t('Someone asked to encrypt this conversation. This version of Slandr doesn’t encrypt, so messages go as before.'), (name) => t('{{name}} asked to encrypt this conversation. This version of Slandr doesn’t encrypt, so messages go as before.', { name }))
    // A device of someone's joined, or they started their encryption over (0.10.0 E2, S12). The instance writes these
    // lines, so they say so (1.0.0: no safety numbers to compare in this version, so the lines no longer ask for it)
    case 'e2ee-device-added': return who(() => t('This instance says you added a device.'), () => t('This instance says someone added a device.'), (name) => t('This instance says {{name}} added a device.', { name }))
    case 'e2ee-started-over': return who(() => t('This instance says you started your encryption over.'), () => t('This instance says someone started their encryption over.'), (name) => t('This instance says {{name}} started their encryption over.', { name }))
    // Someone restarted this conversation's encryption (0.10.0 E3-3): a new group, the same devices. The instance's word too
    case 'e2ee-restarted': return who(() => t('This instance says you restarted this conversation’s encryption.'), () => t('This instance says someone restarted this conversation’s encryption.'), (name) => t('This instance says {{name}} restarted this conversation’s encryption.', { name }))
    // A call (0.9.18, part two): its words as this person sees them
    case 'call': {
      const words = callWords(event, actor, me, people, other)
      return words.sub && !words.missed ? `${words.text} · ${words.sub}` : words.text
    }
    // A kind newer than this app (the desktop app's own copy can be a release behind its server, 0.9.20)
    default: newerThanThisApp(event.kind); return who(() => t('You changed the conversation'), () => t('Someone changed the conversation'), (name) => t('{{name}} changed the conversation', { name }))
  }
}

/** How long a call lasted: "12 min", "1 h 5 min", "under a minute". */
export function callLength(startedAt: string, endedAt: string) {
  const minutes = Math.round((new Date(endedAt).getTime() - new Date(startedAt).getTime()) / 60_000)
  if (minutes < 1) return t('under a minute')
  if (minutes < 60) return t('{{count}} min', { count: minutes })
  const hours = Math.floor(minutes / 60)
  return minutes % 60 ? t('{{hours}} h {{minutes}} min', { hours, minutes: minutes % 60 }) : t('{{count}} h', { count: hours })
}

/**
 * A call's line in its conversation (0.9.18, part two), as one person sees it: "Mara started a call" while it runs;
 * then "Call · 12 min" with who called whom, or a missed call ("Missed call from Mara" with Call back, "Mara missed
 * your call"). In a group, someone rung who never came sees a missed call too. `other`: a DM's other person.
 * `sub` is the line's second part as a conversation's preview says it; `subAt(time)` is that part with the call's time
 * in it, each case a whole message (0.9.20: "You called Mara at 8:40 PM", "8:40 PM, ended when encryption was turned
 * on", or the time alone), as the call's own line draws it (components/chat/DmCall's CallLineRow).
 */
export function callWords(event: GroupEvent, actor: { id: string; name: string } | null, me: string, people: Map<string, Pick<DmPerson, 'name'>>, other?: string) {
  const call = event.call
  const mine = actor?.id === me
  const group = !other
  const rung = call?.rung ?? []
  // A DM's other person (in a DM, `other` is always given: the "They" that stood in for a missing name never showed)
  const otherName = other ?? ''
  const started = () => byWhom(actor, me, () => t('You started a call'), () => t('Someone started a call'), (name) => t('{{name}} started a call', { name }))
  // The time alone, where the line has nothing else to say
  const timeOnly = (time: string) => time
  if (!call?.endedAt) return { text: started(), sub: '', subAt: timeOnly, missed: false, callBack: false, ended: false }
  const nobody = call.joined.length === 0
  // Ended when encryption was turned on in the conversation (a call in the clear) or off (an encrypted call)
  const reason = call.reason === 'encrypted' ? t('ended when encryption was turned on') : call.reason === 'unencrypted' ? t('ended when encryption was turned off') : ''
  const reasonAt = (time: string) => (call.reason === 'encrypted' ? t('{{time}}, ended when encryption was turned on', { time }) : t('{{time}}, ended when encryption was turned off', { time }))
  // Nobody was rung (they don't take calls from the caller) and nobody came: it was only started
  // …or ended by encryption before anyone came: why it ended, not a missed call
  if (nobody && (rung.length === 0 || reason)) return { text: started(), sub: reason, subAt: reason ? reasonAt : timeOnly, missed: false, callBack: false, ended: true }
  if (nobody && mine) return { text: group ? t('Nobody answered your call') : t('{{name}} missed your call', { name: otherName }), sub: '', subAt: timeOnly, missed: true, callBack: false, ended: true }
  if ((nobody || (rung.includes(me) && !call.joined.includes(me))) && !mine) return { text: actor ? t('Missed call from {{name}}', { name: actor.name }) : t('Missed call from Someone'), sub: '', subAt: timeOnly, missed: true, callBack: true, ended: true }
  const who = mine
    ? (group ? t('You called') : t('You called {{name}}', { name: otherName }))
    : actor ? (group ? t('{{name}} called', { name: actor.name }) : t('{{name}} called you', { name: actor.name }))
      : (group ? t('Someone called') : t('Someone called you'))
  const whoAt = (time: string) => mine
    ? (group ? t('You called at {{time}}', { time }) : t('You called {{name}} at {{time}}', { name: otherName, time }))
    : actor ? (group ? t('{{name}} called at {{time}}', { name: actor.name, time }) : t('{{name}} called you at {{time}}', { name: actor.name, time }))
      : (group ? t('Someone called at {{time}}', { time }) : t('Someone called you at {{time}}', { time }))
  return { text: t('Call · {{length}}', { length: callLength(call.startedAt, call.endedAt) }), sub: reason || who, subAt: reason ? reasonAt : whoAt, missed: false, callBack: false, ended: true }
}
