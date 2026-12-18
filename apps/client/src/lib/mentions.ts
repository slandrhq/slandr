import i18n from 'i18next'
import { EVERYONE_TOKEN, HERE_TOKEN, markdownToPlain, mentionToken, roleMentionToken } from '@slandr/shared'
import type { Member, MentionRef } from './types'

export type Segment = { text: string } | { mention: { id: string; label: string; me: boolean } }

// Every kind of mention (0.7.5): @everyone and @here, a role, a person.
const ANY_MENTION = /<!(everyone|here)>|<@&([0-9a-f-]{36})>|<@([A-Za-z0-9_-]{1,64})>/g

/** A role mention's name: the message's own reference, or "deleted-role". */
export const roleName = (id: string, refs: MentionRef[] | undefined) => refs?.find((r) => r.kind === 'role' && r.id === id)?.name ?? 'deleted-role'

/**
 * A message split into text and mentions, each mention labelled with the
 * person's current name (from the member list, else the message's own
 * reference), "Deleted User", or "someone" for a person the server can't
 * name.
 */
export function segments(content: string, refs: MentionRef[] | undefined, members: Map<string, Member>, me: string | undefined, myRoles?: Set<string>): Segment[] {
  const out: Segment[] = []
  let last = 0
  for (const match of content.matchAll(ANY_MENTION)) {
    const at = match.index ?? 0
    if (at > last) out.push({ text: content.slice(last, at) })
    if (match[1]) out.push({ mention: { id: match[1], label: `@${match[1]}`, me: true } })
    else if (match[2]) out.push({ mention: { id: match[2], label: `@${roleName(match[2], refs)}`, me: !!myRoles?.has(match[2]) } })
    else {
      const id = match[3]
      const ref = refs?.find((r) => r.id === id && r.kind !== 'role')
      const name = members.get(id)?.name ?? ref?.name ?? (ref?.deleted ? i18n.t('Deleted User') : i18n.t('someone'))
      out.push({ mention: { id, label: `@${name}`, me: id === me } })
    }
    last = at + match[0].length
  }
  if (last < content.length) out.push({ text: content.slice(last) })
  return out
}

export interface Picked {
  id: string
  name: string
  // @everyone, @here or a role (0.7.5); absent for a person
  kind?: 'everyone' | 'here' | 'role'
}

const tokenOf = (p: Picked) => (p.kind === 'everyone' ? EVERYONE_TOKEN : p.kind === 'here' ? HERE_TOKEN : p.kind === 'role' ? roleMentionToken(p.id) : mentionToken(p.id))

/**
 * Composer text shows mentions as "@Name"; the message stores <@id>. Turns
 * each picked person's "@Name" (left to right, in the order they were
 * picked) into their token. A name edited after picking stays plain text.
 */
export function toStored(text: string, picked: Picked[]): string {
  let out = text
  let from = 0
  for (const p of picked) {
    const at = out.indexOf(`@${p.name}`, from)
    if (at === -1) continue
    const token = tokenOf(p)
    out = out.slice(0, at) + token + out.slice(at + p.name.length + 1)
    from = at + token.length
  }
  return out
}

/** The reverse, for editing a message: tokens back to "@Name", with who they were. */
export function toEditable(content: string, refs: MentionRef[] | undefined, members: Map<string, Member>): { text: string; picked: Picked[] } {
  const picked: Picked[] = []
  const text = content.replace(ANY_MENTION, (token, group: string | undefined, role: string | undefined, id: string | undefined) => {
    if (group) { picked.push({ id: group, name: group, kind: group as 'everyone' | 'here' }); return `@${group}` }
    if (role) {
      const name = refs?.find((r) => r.kind === 'role' && r.id === role)?.name
      if (!name) return token
      picked.push({ id: role, name, kind: 'role' })
      return `@${name}`
    }
    const name = members.get(id!)?.name ?? refs?.find((r) => r.id === id && r.kind !== 'role')?.name
    if (!name) return token // can't name them: keep the token as it is
    picked.push({ id: id!, name })
    return `@${name}`
  })
  return { text, picked }
}

/** The "@query" being typed just before the caret, if any. */
export function activeQuery(text: string, caret: number): { start: number; query: string } | null {
  const match = /(^|\s)@([^\s@]{0,32})$/.exec(text.slice(0, caret))
  return match ? { start: caret - match[2].length - 1, query: match[2] } : null
}

/** People a word of whose name starts with the query, case-insensitive, at most five. */
export function candidates(members: Member[], query: string): Member[] {
  const q = query.toLowerCase()
  return members
    .filter((m) => m.name.toLowerCase().split(/\s+/).some((w) => w.startsWith(q)))
    .sort((a, b) => a.name.localeCompare(b.name))
    .slice(0, 5)
}

/** A message as one line of plain text (pins, search, previews): no formatting, spoilers hidden, mentions as @Name. */
export function plainText(content: string, refs: MentionRef[] | undefined, members: Map<string, Member>): string {
  return markdownToPlain(content, (id, kind) => {
    if (kind === 'role') return roleName(id, refs)
    const ref = refs?.find((r) => r.id === id && r.kind !== 'role')
    return members.get(id)?.name ?? ref?.name ?? (ref?.deleted ? i18n.t('Deleted User') : i18n.t('someone'))
  })
}
