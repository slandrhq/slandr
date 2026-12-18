// A thread follows you once you reply (0103-first-hour): the follow state a thread:updated leaves held for it. Your own
// reply that the server counts you a follower for turns "Not following" into following (why: took part, or the reason
// held). Someone else's reply changes nothing (an Unfollow click's PUT may still be on its way, and that is the truth),
// and a broadcast never turns following off. Nothing held (the thread never opened here): nothing made up.
export type FollowState = { following: boolean; why: 'chose' | 'took part' | null }

export function followAfterReply(held: FollowState | undefined, lastAuthorId: string | null, participantIds: readonly string[], me: string | undefined): FollowState | undefined {
  if (!held || held.following || !me || lastAuthorId !== me || !participantIds.includes(me)) return held
  return { following: true, why: held.why ?? 'took part' }
}
