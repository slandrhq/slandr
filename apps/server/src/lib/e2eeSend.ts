import { eq, sql } from 'drizzle-orm'
import { tk } from '@slandr/shared'
import { channels, type getDb } from '../db/index.js'

type Db = ReturnType<typeof getDb>
type Q = Pick<Db, 'select'>

/**
 * Why a send to a direct conversation was refused (1.0.0): `ENCRYPTED_ONLY`, a plain message, edit or reaction while
 * the conversation is encrypted (`on`), which this version of Slandr can't write in; `ENCRYPTION_UNAVAILABLE`, anything
 * sealed (a message, an edit or an event with an epoch, a sealed file), which this version takes nowhere.
 */
export type SendRefusal = 'ENCRYPTED_ONLY' | 'ENCRYPTION_UNAVAILABLE'
export class SendRefused extends Error {
  constructor(public code: SendRefusal) { super(code) }
}
/** Each refusal's words: a message's (`send`), an edit's (`save`) */
export const REFUSED_WORDS: Record<SendRefusal, { send: string; save: string }> = {
  ENCRYPTED_ONLY: {
    send: tk('This conversation is encrypted, and this version of Slandr can’t send encrypted messages. To send here, continue without encryption.'),
    save: tk('This conversation is encrypted, and this version of Slandr can’t send encrypted messages. To send here, continue without encryption.'),
  },
  ENCRYPTION_UNAVAILABLE: {
    send: tk('Encrypted messages aren’t in this version of Slandr. Reload Slandr.'),
    save: tk('Encrypted messages aren’t in this version of Slandr. Reload Slandr.'),
  },
}

/**
 * The guard a plain send to a direct conversation passes first inside its insert's transaction (0.10.0 E3-4; 1.0.0 keeps
 * only the flag): the conversation's row, `for share`, and a plain message while it's `on` is ENCRYPTED_ONLY. Turning a
 * conversation off updates that row, so it waits for the sends in flight, and a send that waited for it reads what it
 * was turned to. Anything sealed is refused before its transaction (ENCRYPTION_UNAVAILABLE) and never comes here.
 */
export async function guardSend(tx: Q, p: { channelId: string }) {
  // (named, so each connection plans it once)
  const [ch] = await tx.select({ encryption: channels.encryption }).from(channels).where(eq(channels.id, sql.placeholder('channelId'))).for('share').prepare('e2ee_send_flag').execute({ channelId: p.channelId })
  if (ch?.encryption === 'on') throw new SendRefused('ENCRYPTED_ONLY')
}
