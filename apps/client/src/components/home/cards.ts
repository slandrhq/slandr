import { canOpenInstanceAdmin, tk } from '@slandr/shared'
import { registerHomeCard } from './registry'
import { DmCard, DM_EMPTY } from './DmCard'
import { MentionsCard, useMentionsShowing } from './MentionsCard'
import { ThreadsCard, useThreadsShowing } from './ThreadsCard'
import { FriendsCard, FRIENDS_EMPTY } from './FriendsCard'
import { ServersCard, SERVERS_EMPTY } from './ServersCard'
import { ThemesCard } from './ThemesCard'
import { LiveNowCard, useLiveNews, useLiveShowing } from './LiveNowCard'
import { ModeratorsCard, useModeratorNews, useModShowing } from './ModeratorsCard'
import { HealthCard, useHealthShowing } from './HealthCard'
import { ComingUpCard, useComingNews, useComingShowing } from './ComingUpCard'
import { FrontCard, useFrontNews, useFrontShowing } from './FrontCard'

// Slandr's own cards, registered as any module's would be. Their titles and when they show are marked for the catalog
// (tk) and translated where they're drawn (cardTitle, Appearance); what each reads is a note for developers. The order (0.9.14, the approved 16.0): what is happening
// now leads (Live now, Waiting for moderators, Instance health take the top of the three columns), then what is new
// since you were here, the places you go back to, what is coming up, and how it looks. Places step by 10, so a
// module's card can sit between two. Only the cards that show are laid out, across and then down (registry.ts).
registerHomeCard({ id: 'live', title: tk('Live now'), place: 0, reads: 'voiceStore, seeded by useLiveNowStore (GET /api/users/me/voice)', shows: 'news', useShowing: useLiveShowing, when: tk('Only while someone is in a call or on a stage'), empty: null, foot: null, useNews: useLiveNews, Card: LiveNowCard }) // i18n-english: `reads` is a note for developers
registerHomeCard({ id: 'mod', title: tk('Waiting for moderators'), place: 10, reads: 'useModQueueStore (GET /api/users/me/held)', shows: 'news', useShowing: useModShowing, when: tk('Only while something waits for you'), empty: null, foot: null, for: (me) => me.moderates, useNews: useModeratorNews, newsAlone: true, Card: ModeratorsCard }) // i18n-english: `reads` is a note for developers
registerHomeCard({ id: 'health', title: tk('Instance health'), place: 20, reads: 'useHealthStore (GET /api/instance/health)', shows: 'news', useShowing: useHealthShowing, when: tk('Only while the instance needs you'), empty: null, foot: '/admin', for: (me) => canOpenInstanceAdmin(me.instance), Card: HealthCard }) // i18n-english: `reads` is a note for developers
registerHomeCard({ id: 'dms', title: tk('Direct messages'), place: 30, reads: 'dmStore.conversations (GET /api/dms)', shows: 'always', when: tk('Always'), empty: DM_EMPTY, foot: '/dms', Card: DmCard }) // i18n-english: `reads` is a note for developers
registerHomeCard({ id: 'mentions', title: tk('Mentions'), place: 40, reads: 'mentionsStore (GET /api/users/me/mentions) and the servers’ mention counts', shows: 'news', useShowing: useMentionsShowing, when: tk('Only while there is one'), empty: null, foot: '/mentions', Card: MentionsCard }) // i18n-english: `reads` is a note for developers
registerHomeCard({ id: 'threads', title: tk('Threads you follow'), place: 50, reads: 'followedThreadsStore.home (GET /api/users/me/threads)', shows: 'news', useShowing: useThreadsShowing, when: tk('Only while one has news'), empty: null, foot: '/threads', Card: ThreadsCard }) // i18n-english: `reads` is a note for developers
registerHomeCard({ id: 'friends', title: tk('Friends'), place: 60, reads: 'friendStore.data and presenceStore, and Live now’s calls', shows: 'always', when: tk('Always'), empty: FRIENDS_EMPTY, foot: '/friends', Card: FriendsCard }) // i18n-english: `reads` is a note for developers
registerHomeCard({ id: 'servers', title: tk('Your servers'), place: 70, reads: 'serverStore.servers', shows: 'always', when: tk('Always'), empty: SERVERS_EMPTY, foot: null, Card: ServersCard }) // i18n-english: `reads` is a note for developers
// The front page (0.9.19): among the places you go back to, in place of the pill at Home's foot. A card like the others,
// pushed away and switched off the same way, except while the rules wait for you (a lock where its arrow goes)
registerHomeCard({ id: 'front', title: tk('Front page'), place: 75, reads: 'the instance info’s about, and GET /api/instance/about', shows: 'news', useShowing: useFrontShowing, when: tk('Always, once it’s written. No push arrow while the rules wait for you.'), empty: null, foot: null, useNews: useFrontNews, Card: FrontCard }) // i18n-english: `reads` is a note for developers
registerHomeCard({ id: 'coming', title: tk('Coming up'), place: 80, reads: 'useComingUpStore (GET /api/users/me/events)', shows: 'news', useShowing: useComingShowing, when: tk('Only while an event is in the next seven days'), empty: null, foot: null, useNews: useComingNews, Card: ComingUpCard }) // i18n-english: `reads` is a note for developers
registerHomeCard({ id: 'themes', title: tk('Themes'), place: 90, reads: 'the account’s appearance and GET /api/themes', shows: 'always', when: tk('Always'), empty: null, foot: '/settings/appearance', Card: ThemesCard }) // i18n-english: `reads` is a note for developers

/** Slandr's own cards: the only ones whose phrase the headline borrows, for now. */
export const SLANDR_CARDS = ['live', 'mod', 'health', 'dms', 'mentions', 'threads', 'friends', 'servers', 'front', 'coming', 'themes']
