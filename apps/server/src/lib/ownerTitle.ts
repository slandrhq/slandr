import type { FastifyInstance } from 'fastify'
import { INSTANCE_RANK_WORDS, INSTANCE_STAFF_WORDS, lookKey, ownerTitleImitates } from '@slandr/shared'
import { instanceRoles } from '../db/index.js'
import { offeredNow, tFor } from './i18n.js'

type Db = FastifyInstance['db']

/** The built-in ranks' words and the default title in one language, from its catalog (a phrase with no translation is its English) */
function wordsIn(language: string) {
  const t = tFor(language)
  return {
    ranks: [t('Creator'), t('Admin'), t('Host'), t('User')],
    staff: [t('Creator'), t('Admin')],
    principal: t('Principal'),
  }
}

/**
 * What a title chosen for a server's owner (0.9.20) comes to: null when it is the default ("Principal" since 0.9.21, in
 * any language the instance offers, read as it looks: lookalike.ts), else the title as typed ("Master", the default
 * until 0.9.21, typed by hand is kept as typed); or the instance rank it passes for
 * (the built-in four in English and every language offered, and the instance's own roles' names), which refuses it.
 * The word filter is the caller's (nameRefusal, for the server it's in).
 */
export async function readOwnerTitle(db: Db, title: string | null): Promise<{ title: string | null; imitates: string | null }> {
  if (!title) return { title: null, imitates: null }
  const languages = [...new Set(['en', ...offeredNow()])].map(wordsIn)
  if (languages.some((w) => lookKey(w.principal) === lookKey(title))) return { title: null, imitates: null }
  const own = await db.select({ name: instanceRoles.name }).from(instanceRoles)
  const ranks = [...INSTANCE_RANK_WORDS, ...languages.flatMap((w) => w.ranks), ...own.map((r) => r.name)]
  const staff = [...INSTANCE_STAFF_WORDS, ...languages.flatMap((w) => w.staff)]
  return { title, imitates: ownerTitleImitates(title, ranks, staff) }
}
