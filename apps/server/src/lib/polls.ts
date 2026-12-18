import { and, asc, count, eq, inArray, isNull } from 'drizzle-orm'
import type { Poll } from '@slandr/shared'
import { messages, pollAnswers, pollVotes, polls, user, type getDb } from '../db/index.js'
import { avatarOf } from './avatar.js'

type Db = ReturnType<typeof getDb>

export const pollEnded = (p: { endsAt: Date; endedAt: Date | null }) => !!p.endedAt || p.endsAt.getTime() <= Date.now()

/**
 * Polls as one person sees them (0.7.5), by message id. Results (counts,
 * and who voted unless it's anonymous) only once they've voted or it's
 * ended; an anonymous poll never says who voted for what.
 */
export async function pollsFor(db: Db, messageIds: string[], me: string): Promise<Map<string, Poll>> {
  if (!messageIds.length) return new Map()
  const rows = await db.select({ poll: polls, channelId: messages.channelId, authorId: messages.authorId }).from(polls)
    // A deleted message's poll is never served (0.9.21; its rows go with it now, and older ones are left out here)
    .innerJoin(messages, eq(messages.id, polls.messageId)).where(and(inArray(polls.messageId, messageIds), isNull(messages.deletedAt)))
  if (!rows.length) return new Map()
  const ids = rows.map((r) => r.poll.id)
  const answers = await db.select().from(pollAnswers).where(inArray(pollAnswers.pollId, ids)).orderBy(asc(pollAnswers.position))
  const counts = await db.select({ answerId: pollVotes.answerId, n: count() }).from(pollVotes).where(inArray(pollVotes.pollId, ids)).groupBy(pollVotes.answerId)
  const voters = await db.select({ pollId: pollVotes.pollId, answerId: pollVotes.answerId, id: user.id, name: user.name, image: avatarOf(user) })
    .from(pollVotes).innerJoin(user, eq(user.id, pollVotes.userId)).where(inArray(pollVotes.pollId, ids)).orderBy(asc(pollVotes.createdAt))
  const totals = await db.selectDistinct({ pollId: pollVotes.pollId, userId: pollVotes.userId }).from(pollVotes).where(inArray(pollVotes.pollId, ids))
  const out = new Map<string, Poll>()
  for (const { poll, channelId, authorId } of rows) {
    const mine = voters.filter((v) => v.pollId === poll.id && v.id === me).map((v) => v.answerId)
    const ended = pollEnded(poll)
    const shown = ended || mine.length > 0
    const theirs = answers.filter((a) => a.pollId === poll.id)
    out.set(poll.messageId, {
      id: poll.id, messageId: poll.messageId, channelId, question: poll.question, multiple: poll.multiple, anonymous: poll.anonymous,
      endsAt: (poll.endedAt ?? poll.endsAt).toISOString(), ended,
      total: totals.filter((t) => t.pollId === poll.id).length,
      answers: theirs.map((a) => ({ id: a.id, text: a.text, emoji: a.emoji })),
      results: shown ? theirs.map((a) => ({
        answerId: a.id,
        votes: counts.find((c) => c.answerId === a.id)?.n ?? 0,
        voters: poll.anonymous ? null : voters.filter((v) => v.answerId === a.id).slice(0, 50).map(({ id, name, image }) => ({ id, name, image })),
      })) : null,
      myVotes: mine,
      canEnd: authorId === me && !ended,
    })
  }
  return out
}

/** Messages with their polls, for history and threads. */
export async function withPolls<T extends { id: string }>(db: Db, rows: T[], me: string): Promise<(T & { poll?: Poll })[]> {
  const found = await pollsFor(db, rows.map((r) => r.id), me)
  return rows.map((r) => (found.has(r.id) ? { ...r, poll: found.get(r.id) } : r))
}

/**
 * A deleted message's poll goes with it (0.9.21): its question, answers and votes, so nothing of what was asked stays
 * behind the empty message. Every delete calls it: one message, someone's recent ones, an erasure.
 */
export async function dropPollsOf(db: Db, messageIds: string[]) {
  if (messageIds.length) await db.delete(polls).where(inArray(polls.messageId, messageIds))
}

/** Make a poll for a message just sent (in the same transaction). */
export async function createPoll(db: Db | Parameters<Parameters<Db['transaction']>[0]>[0], messageId: string, p: { question: string; answers: { text: string; emoji?: string | null }[]; multiple: boolean; anonymous: boolean; minutes?: number; hours?: number }) {
  const [poll] = await db.insert(polls).values({
    messageId, question: p.question, multiple: p.multiple, anonymous: p.anonymous, endsAt: new Date(Date.now() + (p.minutes ?? (p.hours ?? 24) * 60) * 60_000),
  }).returning({ id: polls.id })
  await db.insert(pollAnswers).values(p.answers.map((a, position) => ({ pollId: poll.id, position, text: a.text, emoji: a.emoji || null })))
  return poll.id
}

/** A message's poll id and state, or null. */
export async function pollOf(db: Db, pollId: string) {
  const [row] = await db.select({ poll: polls, channelId: messages.channelId, authorId: messages.authorId, deletedAt: messages.deletedAt })
    .from(polls).innerJoin(messages, eq(messages.id, polls.messageId)).where(eq(polls.id, pollId)).limit(1)
  return row ?? null
}

export async function replaceVotes(db: Db, pollId: string, userId: string, answerIds: string[]) {
  await db.transaction(async (tx) => {
    await tx.delete(pollVotes).where(and(eq(pollVotes.pollId, pollId), eq(pollVotes.userId, userId)))
    if (answerIds.length) await tx.insert(pollVotes).values(answerIds.map((answerId) => ({ pollId, answerId, userId })))
  })
}
