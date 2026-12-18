import { sql, type AnyColumn } from 'drizzle-orm'
import { DEMO_AVATAR } from '@slandr/shared'

/**
 * A person's avatar as everyone else sees it, for `image` in anything sent
 * to clients: their photo URL; "letter:<letter>:<color>" when they chose a
 * letter avatar (either part may be empty: the default); or null for the
 * default letter avatar; the demo picture (DEMO_AVATAR) for a demo account
 * (0.9.19), whatever else it has. Pass the table (or its alias) the person
 * is from.
 */
// A literal, not a parameter: the same expression may sit in a select and its group by.
const DEMO_PICTURE = sql.raw(`'${DEMO_AVATAR.replace(/'/g, "''")}'`)

export function avatarOf(t: { image: AnyColumn; avatarLetter: AnyColumn; avatarColor: AnyColumn; avatarStyle: AnyColumn; demoAt: AnyColumn }) {
  return sql<string | null>`case
    when ${t.demoAt} is not null then ${DEMO_PICTURE}
    when ${t.image} is not null and ${t.avatarStyle} is distinct from 'letter' then ${t.image}
    when ${t.avatarLetter} is null and ${t.avatarColor} is null then null
    else 'letter:' || coalesce(${t.avatarLetter}, '') || ':' || coalesce(${t.avatarColor}, '')
  end`
}
