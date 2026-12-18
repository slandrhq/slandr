import { useEffect, type ReactNode } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { Trans, useTranslation } from 'react-i18next'
import { DASHBOARD, DASHBOARD_WORD, InstancePermissions, canOpenInstanceAdmin, hasInstanceAccess, tk } from '@slandr/shared'
import { AppShell } from '../components/layout/AppShell'
import { PhoneHeader } from '../components/layout/PhoneSettings'
import { ServerTile } from '../components/layout/ServerSwitcher'
import { Avatar } from '../components/ui/Avatar'
import { BackChevron } from '../components/ui/BackChevron'
import { Mark } from '../components/brand/Logo'
import { WhoRuns } from '../components/ui/WhoRuns'
import { greeting } from '../components/home/HomeHeadline'
import { useAboutTitle, useAboutWritten } from '../lib/about'
import { PRODUCT_NAME } from '../lib/brand'
import { rankName } from '../lib/instanceAccess'
import { isInstalledApp } from '../lib/pwa'
import { dismissTip } from '../lib/tips'
import { useTitle } from '../lib/title'
import { clockTime } from '../lib/clock'
import { useAuthStore } from '../stores/authStore'
import { useInstanceStore } from '../stores/instanceStore'
import { useServerStore } from '../stores/serverStore'

// The Guide (2.13, 2.17): how this place works, in five short parts. The
// examples are drawn with the app's own pieces and made-up people in a
// made-up "Workshop" server, so they match the app as it is, in your theme
// and accent, and never go stale like screenshots would.

const PARTS = [
  { id: 'place', title: tk('What this place is'), short: tk('This place') },
  { id: 'talking', title: tk('Talking'), short: tk('Talking') },
  { id: 'calls', title: tk('Calls'), short: tk('Calls') },
  { id: 'people', title: tk('People and privacy'), short: tk('People') },
  { id: 'roles', title: tk('Roles'), short: tk('Roles') },
] as const
type PartId = (typeof PARTS)[number]['id']

// "an Admin", "a User": a u that sounds like "you" (User, Unicorn) takes "a". English's own: each sentence that uses it
// is two messages, one for each article (a language without articles says both the same way).
const article = (word: string) => (/^[aeio]/i.test(word) || /^u(?![^aeiou][aeiou])/i.test(word) ? 'an' : 'a')

export default function Guide() {
  const { t } = useTranslation()
  useTitle(t('The Guide'))
  const name = useInstanceStore((s) => s.info?.name) ?? t('this instance')
  const aboutTitle = useAboutTitle()
  const aboutWritten = useAboutWritten()
  const [params, setParams] = useSearchParams()
  const at = Math.max(0, PARTS.findIndex((p) => p.id === params.get('part')))
  const part = PARTS[at]
  const go = (i: number) => {
    setParams(i === 0 ? {} : { part: PARTS[i].id }, { replace: true })
    document.getElementById('guide-top')?.scrollIntoView({ block: 'start' })
  }
  // Opening the Guide is what its card on Home was for.
  useEffect(() => { dismissTip('guide') }, [])

  return (
    <AppShell bare>
      <nav aria-label={t('The Guide')} className="seam hidden w-[300px] shrink-0 flex-col overflow-y-auto bg-sidebar px-5 py-6 md:flex">
        <Link to="/home" className="flex h-11 items-center gap-1.5 rounded-10 px-2.5 text-sm font-medium text-ink no-underline row-bar hover:bg-hover">
          <BackChevron />
          {t(DASHBOARD)}
        </Link>
        <div className="px-2.5 pb-4 pt-5">
          <div className="font-display text-[32px] font-semibold tracking-tight">{t('The Guide')}</div>
          <div className="mt-0.5 text-sm text-muted">{t('How {{instance}} works', { instance: name })}</div>
        </div>
        <ol className="space-y-0.5">
          {PARTS.map((p, i) => (
            <li key={p.id}>
              <button onClick={() => go(i)} aria-current={i === at ? 'step' : undefined}
                className={`flex min-h-12 w-full items-center gap-3 rounded-10 px-2.5 py-1.5 text-left text-[15px] ${i === at ? 'bg-selected font-semibold' : 'font-medium row-bar hover:bg-hover'}`}>
                <PartNumber n={i + 1} on={i === at} />
                {t(p.title)}
              </button>
            </li>
          ))}
        </ol>
        <div className="flex-1" />
        {aboutWritten && (
          <Link to="/about" className="mt-6 flex min-h-14 items-center gap-3 rounded-xl border border-line bg-surface px-3 py-2 text-ink no-underline hover:bg-hover">
            <ScrollIcon />
            <span className="min-w-0 flex-1">
              <span className="block text-[15px] font-semibold">{aboutTitle}</span>
              <span className="block text-[13px] text-muted">{t('The rules and terms here')}</span>
            </span>
          </Link>
        )}
      </nav>

      <main className="flex min-w-0 flex-1 flex-col overflow-y-auto">
        <PhoneHeader back={{ to: '/home', label: t('Back to {{page}}', { page: t(DASHBOARD) }) }} title={t('The Guide')} sub={t('How {{instance}} works', { instance: name })} />
        <div role="tablist" aria-label={t('Parts of the Guide')} className="flex shrink-0 flex-wrap gap-1.5 border-b border-line px-3 py-2.5 md:hidden">
          {PARTS.map((p, i) => (
            <button key={p.id} role="tab" aria-selected={i === at} onClick={() => go(i)}
              className={`flex h-11 shrink-0 items-center gap-1.5 rounded-pill border border-edge pl-1.5 pr-3 text-sm ${i === at ? 'bg-selected font-semibold' : 'font-medium'}`}>
              <PartNumber n={i + 1} on={i === at} />
              {t(p.short)}
            </button>
          ))}
        </div>
        <div id="guide-top" className="mx-auto w-full max-w-[720px] scroll-mt-4 px-[18px] pb-28 pt-4 md:px-16 md:pb-16 md:pt-10">
          <div className="mb-2 hidden text-[13px] font-semibold uppercase tracking-[.06em] text-muted md:block">{t('Part {{number}} of {{total}}', { number: at + 1, total: PARTS.length })}</div>
          <h1 className="mb-3 font-display text-[26px] font-semibold tracking-tight md:mb-3.5 md:text-[36px] lg:text-[44px] lg:leading-[1.1]">{t(part.title)}</h1>
          {/* Who runs it (0.10.0, K9), where the Guide says what this place is */}
          {part.id === 'place' && <WhoRuns signedIn className="mb-5 rounded-12 border border-line bg-surface px-[18px] py-3.5 text-sm leading-relaxed text-ink-soft" />}
          <Part id={part.id} />
          <div className="mt-4 hidden gap-2.5 md:flex">
            {at > 0 && <button onClick={() => go(at - 1)} className="h-11 rounded-10 border border-edge px-5 text-[15px] font-semibold hover:bg-hover">{t('Back')}</button>}
            {at < PARTS.length - 1
              ? <button onClick={() => go(at + 1)} className="h-11 rounded-10 bg-accent px-5 text-[15px] font-semibold text-on-accent hover:bg-accent-dark">{t('Next: {{part}}', { part: t(PARTS[at + 1].title) })}</button>
              : <Link to="/home" className="flex h-11 items-center rounded-10 bg-accent px-5 text-[15px] font-semibold text-on-accent no-underline hover:bg-accent-dark">{t('Done')}</Link>}
          </div>
        </div>
        {/* Phones: back and next stay at the bottom. */}
        <div className="fixed inset-x-0 bottom-0 z-20 flex gap-2 border-t border-line bg-paper px-4 pb-[calc(1rem+env(safe-area-inset-bottom))] pt-3 md:hidden">
          {at > 0 && (
            <button onClick={() => go(at - 1)} aria-label={t('Back a part')} className="flex h-[50px] w-[52px] items-center justify-center rounded-xl border border-edge">
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M15 5l-7 7 7 7" /></svg>
            </button>
          )}
          {at < PARTS.length - 1
            ? <button onClick={() => go(at + 1)} className="h-[50px] flex-1 rounded-xl bg-accent text-base font-semibold text-on-accent">{t('Next: {{part}}', { part: t(PARTS[at + 1].title) })}</button>
            : <Link to="/home" className="flex h-[50px] flex-1 items-center justify-center rounded-xl bg-accent text-base font-semibold text-on-accent no-underline">{t('Done')}</Link>}
        </div>
      </main>
    </AppShell>
  )
}

function PartNumber({ n, on }: { n: number; on: boolean }) {
  return (
    <span aria-hidden="true" className={`flex h-[26px] w-[26px] shrink-0 items-center justify-center rounded-full border border-edge text-xs font-bold ${on ? 'border-accent bg-accent text-on-accent' : 'bg-surface text-muted'}`}>{n}</span>
  )
}

const ScrollIcon = () => (
  <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="shrink-0 text-ink-soft" aria-hidden="true"><path d="M7 4h11v13a3 3 0 0 1-3 3H6a3 3 0 0 1-3-3v-1h11v1a3 3 0 0 0 3 3" /><path d="M7 4a2 2 0 0 0-2 2v10M10 8h5M10 11.5h5" /></svg>
)

const P = ({ children }: { children: ReactNode }) => <p className="mb-3 text-base leading-[1.65] md:mb-4 md:text-[17px]">{children}</p>

/** An example: drawn with the app's pieces, not something to click. */
function Example({ caption, children }: { caption: string; children: ReactNode }) {
  const { t } = useTranslation()
  return (
    <figure className="my-4 md:my-6">
      <div className="relative rounded-2xl border border-line bg-sidebar px-3 pb-3 pt-[30px] md:px-[18px] md:pb-[18px] md:pt-[34px]">
        <span className="absolute left-3 top-2.5 text-[11px] font-bold uppercase tracking-[.08em] text-muted md:left-[18px]">{t('Example')}</span>
        <div aria-hidden="true" className="pointer-events-none select-none">{children}</div>
      </div>
      <figcaption className="mt-2 text-[13px] leading-normal text-muted">{caption}</figcaption>
    </figure>
  )
}

function Message({ id, name, role, time, children, extra }: { id: string; name: string; role?: string; time: string; children: ReactNode; extra?: ReactNode }) {
  return (
    <div className="flex gap-2.5 px-1 py-1.5">
      <Avatar id={id} name={name} image={null} size={32} />
      <div className="min-w-0 flex-1">
        <div className="flex items-baseline gap-2">
          <span data-own="" className="text-sm font-semibold">{name}</span>
          {role && <span className="text-xs font-medium text-muted">{role}</span>}
          <span className="text-xs text-muted">{time}</span>
        </div>
        <div className="text-sm leading-normal">{children}</div>
        {extra}
      </div>
    </div>
  )
}

// The examples' made-up people, servers and channels are names, the same in every language (drawn as names, data-own,
// as a real server's would be)
const PEOPLE = { priya: 'Priya', jonas: 'Jonas' } // i18n-english: made-up people's names
const SAMPLE = { chat: 'chat', buildLog: 'build-log', help: 'help', lounge: 'Lounge' } // i18n-english: a made-up server's channels' names
const WORKSHOP = { name: 'Workshop', iconColor: 'amber' } // i18n-english: a made-up server's name
// The dashboard's rail in the example: Workshop and two more made-up servers.
const RAIL = [WORKSHOP, { name: 'Garden Club', iconColor: 'pine' }, { name: 'Book Circle', iconColor: 'ocean' }] // i18n-english: made-up servers' names
// The example's reactions: a heart three people gave, and the button to add one
const SAMPLE_REACTIONS = { heart: '♥ 3', add: '☺ +' }
// An example's time of day, in the app's clock (4:02 PM, or 16:02)
const sampleTime = (hour: number, minute: number) => clockTime(new Date(2026, 0, 1, hour, minute))
const link = 'text-accent underline decoration-accent/40 underline-offset-2'

// The dashboard's cards in the example (0.9.19), drawn small: a head with the card's name, rows under hairlines
const miniRow = 'flex h-[30px] items-center gap-2 border-t border-line px-2.5'
function MiniCard({ title, aside, className = '', children }: { title: string; aside?: string; className?: string; children: ReactNode }) {
  return (
    <div className={`overflow-hidden rounded-10 border border-line bg-surface ${className}`}>
      <div className="flex h-7 items-center gap-1.5 px-2.5">
        <span className="min-w-0 flex-1 truncate font-display text-[13px] font-semibold">{title}</span>
        {aside && <span className="shrink-0 text-[11px] text-muted">{aside}</span>}
      </div>
      {children}
    </div>
  )
}

function Part({ id }: { id: PartId }) {
  const { t } = useTranslation()
  const instanceName = useInstanceStore((s) => s.info?.name)
  const me = useAuthStore((s) => s.user)
  const aboutWritten = useAboutWritten()
  const page = t(DASHBOARD_WORD)
  switch (id) {
    case 'place': return (
      <>
        <P>{instanceName
          ? t('{{instance}} is a place to talk with people you know, on a computer its Admins run themselves. It runs {{product}}, free software anyone can host.', { instance: instanceName, product: PRODUCT_NAME })
          : t('This instance is a place to talk with people you know, on a computer its Admins run themselves. It runs {{product}}, free software anyone can host.', { product: PRODUCT_NAME })}</P>
        <ForYou />
        <P><Trans t={t}><strong>Servers</strong> are groups, each with its own people and rules; you join one with an invite link. <strong>Channels</strong> are the rooms inside: text channels for writing, voice channels for calls. <strong>Your {{ page }}</strong> gathers the rest as cards: what’s new since you were last here, your servers, your friends and your messages. Those messages, one to one or in groups of up to 10, are yours alone, outside every server.</Trans></P>
        <Example caption={t('{{server}}, a server: its channels on the left, {{channel}} open. The logo at the top takes you to your {{page}}.', { server: WORKSHOP.name, channel: `#${SAMPLE.chat}`, page })}>
          <div className="overflow-hidden rounded-xl border border-line bg-paper">
            <div className="flex h-10 items-center gap-2 border-b border-line px-2.5">
              <Mark size={22} />
              <span className="flex-1" />
              <ServerTile server={WORKSHOP} current={false} size={24} />
              <span data-own="" className="font-display text-[15px] font-semibold">{WORKSHOP.name}</span>
            </div>
            <div className="flex h-[170px] md:h-[186px]">
              <div className="w-[118px] shrink-0 border-r border-line bg-sidebar px-2 py-2.5 md:w-[168px]">
                <div className="px-2 pb-1.5 font-display text-[15px] font-semibold">{t('Channels')}</div>
                {[SAMPLE.chat, SAMPLE.buildLog, SAMPLE.help].map((c, i) => (
                  <div key={c} className={`flex h-[30px] items-center rounded-7 px-2 text-[13px] ${i === 0 ? 'bg-selected font-semibold' : 'font-medium'} ${i === 2 ? 'max-md:hidden' : ''}`}><span data-own="">{`# ${c}`}</span></div>
                ))}
                <div className="px-2 pb-1 pt-2.5 text-[10px] font-bold uppercase tracking-[.08em] text-muted">{t('Voice')}</div>
                <div className="flex h-[30px] items-center gap-1.5 px-2 text-[13px] font-medium"><SpeakerIcon size={14} /><span data-own="">{SAMPLE.lounge}</span></div>
              </div>
              <div className="min-w-0 flex-1 px-2.5 py-2">
                <div data-own="" className="px-1 pb-1 font-display text-base font-semibold">{SAMPLE.chat}</div>
                <Message id="guide-priya" name={PEOPLE.priya} time={sampleTime(16, 2)}>{t('Photos from the bench are up.')}</Message>
                <Message id="guide-jonas" name={PEOPLE.jonas} time={sampleTime(16, 6)}>{t('Welcome, everyone!')}</Message>
              </div>
            </div>
          </div>
        </Example>
        <Example caption={t('Your {{page}}: your servers down the left edge, then cards for what’s new, your messages, friends and servers, in the order you choose. From here, the logo takes you back to the channel you were last in.', { page })}>
          <div className="flex h-[158px] overflow-hidden rounded-xl border border-line bg-paper">
            <div className="flex w-[46px] shrink-0 flex-col items-center gap-1.5 border-r border-line bg-sidebar py-2">
              {RAIL.map((s) => <ServerTile key={s.name} server={s} current={false} size={30} />)}
              <span className="flex h-[30px] w-[30px] shrink-0 items-center justify-center rounded-[var(--corner-avatar,32%)] border border-dashed border-faint text-sm text-muted">+</span>
            </div>
            <div className="min-w-0 flex-1 px-3 py-2.5">
              <div className="truncate font-display text-[15px] font-semibold leading-tight">{me ? greeting(me.name) : t('Good afternoon')}</div>
              <div className="mb-2 truncate text-[11px] text-muted">{t('Since you were here: 2 conversations with new messages.')}</div>
              <div className="grid grid-cols-1 gap-2 lg:grid-cols-2">
                <MiniCard title={t('Direct messages')} aside={t('2 new')}>
                  {[['guide-jonas', PEOPLE.jonas, t('See you Thursday.')], ['guide-priya', PEOPLE.priya, t('Sent you the drawings.')]].map(([id, n, last]) => (
                    <div key={id} className={miniRow}>
                      <Avatar id={id} name={n} image={null} size={22} />
                      <span className="min-w-0 flex-1 truncate text-[12px]"><span data-own="" className="font-semibold">{n}</span> <span className="text-muted">{last}</span></span>
                      <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-accent" />
                    </div>
                  ))}
                </MiniCard>
                <MiniCard title={t('Your servers')} className="max-lg:hidden">
                  {RAIL.slice(0, 2).map((s) => (
                    <div key={s.name} className={miniRow}>
                      <ServerTile server={s} current={false} size={22} />
                      <span data-own="" className="min-w-0 flex-1 truncate text-[12px] font-semibold">{s.name}</span>
                    </div>
                  ))}
                </MiniCard>
              </div>
            </div>
          </div>
        </Example>
        <P>
          {!isInstalledApp() && <><Trans t={t}><Link to="/settings/install" className={link}>Install the app</Link> to open {{ instance: instanceName ?? t('this instance') }} from your home screen or dock.</Trans>{' '}</>}
          <Trans t={t}>Turn on <Link to="/settings/notifications" className={link}>notifications</Link> to hear about messages and mentions while it’s closed.</Trans>
        </P>
      </>
    )
    case 'talking': return (
      <>
        <P><Trans t={t}>Write in the box at the bottom and press Enter; Shift and Enter starts a new line. You can make text <strong>bold</strong> or <em>italic</em>, hide a spoiler, and attach photos and files.</Trans></P>
        <Example caption={t('A message with bold text, a mention, reactions and a thread. You were mentioned, so it stands out for you.')}>
          <div className="rounded-xl border border-line bg-paper px-2.5 py-2">
            <Message id="guide-priya" name={PEOPLE.priya} role={t('Provost')} time={sampleTime(16, 2)}
              extra={
                <>
                  <div className="mt-1.5 flex gap-1.5">
                    <span className="flex h-[26px] items-center gap-1 rounded-pill border border-accent bg-accent-soft px-2 text-xs font-semibold text-accent-ink">{SAMPLE_REACTIONS.heart}</span>
                    <span className="flex h-[26px] items-center rounded-pill border border-edge bg-surface px-2 text-xs font-semibold text-ink-soft">{SAMPLE_REACTIONS.add}</span>
                  </div>
                  <div className="mt-1.5 text-[13px] font-semibold text-accent">{t('{{count}} replies', { count: 2, defaultValue_one: '{{count}} reply' })} <span className="font-normal text-muted">{t('{{name}}, {{time}}', { name: PEOPLE.jonas, time: sampleTime(16, 10) })}</span></div>
                </>
              }>
              <Trans t={t}>Photos from the <strong>bench</strong> are up. <span className="rounded bg-accent px-1 font-semibold text-on-accent">@{{ name: me?.name ?? t('you', { context: 'mention' }) }}</span> yours is the walnut one.</Trans>
            </Message>
            <div className="mt-2 flex h-10 items-center rounded-10 border border-edge bg-surface px-3 text-sm text-muted">{t('Write to {{channel}}', { channel: `#${SAMPLE.chat}` })}</div>
          </div>
        </Example>
        <P><Trans t={t}><strong>Mention</strong> someone with @ and their name, and they’re told. <strong>React</strong> to a message, or <strong>reply in a thread</strong> to keep a side conversation out of the channel. <strong>Pins</strong> keep what matters at hand, and <strong>Search</strong> finds anything you can read.</Trans></P>
      </>
    )
    case 'calls': return (
      <>
        <P><Trans t={t}>Click a voice channel to open it and join: everyone there hears you. Mute yourself, turn on your camera or share your screen from the bar, and <strong>Leave</strong> when you’re done. Someone else’s screen share shows as a tile: press <strong>Watch</strong> to see and hear it, or press <strong>LIVE</strong> beside their name in the channel list to go straight to it.</Trans></P>
        <Example caption={t('In a call: the bar stays at the bottom while you read other channels.')}>
          <div className="rounded-14 border-2 border-accent bg-surface px-3.5 py-3">
            <div className="flex items-center gap-2.5">
              <span className="text-accent"><SpeakerIcon size={20} /></span>
              <span className="min-w-0 flex-1">
                <span data-own="" className="block text-[15px] font-bold">{SAMPLE.lounge}</span>
                <span className="block text-xs text-muted"><span data-own="">{WORKSHOP.name}</span> · {t('{{count}} people', { count: 3, defaultValue_one: '{{count}} person' })}</span>
              </span>
              <span className="flex -space-x-1.5">
                {[['guide-priya', PEOPLE.priya], ['guide-jonas', PEOPLE.jonas], [me?.id ?? 'guide-you', me?.name ?? t('You')]].map(([id, n]) => <Avatar key={id} id={id} name={n} image={null} size={26} />)}
              </span>
            </div>
            <div className="mt-3 flex flex-wrap gap-2">
              {[t('Mute'), t('Camera'), t('Share')].map((l) => <span key={l} className="flex h-9 items-center rounded-pill bg-selected px-3.5 text-[13px] font-semibold">{l}</span>)}
              <span className="flex-1" />
              <span className="flex h-9 items-center rounded-pill bg-leave px-3.5 text-[13px] font-semibold text-on-leave">{t('Leave')}</span>
            </div>
          </div>
        </Example>
        <P>{t('On an iPhone, keep the app open during a call: iPhones end it when the app goes to the background.')}</P>
      </>
    )
    case 'people': return (
      <>
        <P><Trans t={t}>Your <strong>status</strong> is Online, Away, or Invisible: you look offline, and everything still works. <strong>Friends</strong> can message you without sharing a server, and in <strong>Privacy</strong> you choose who can send you friend requests.</Trans></P>
        <Example caption={t('Someone’s profile card: their status, a way to message them, and under ⋯, Block and Report.')}>
          <div className="w-full rounded-14 border border-line bg-surface p-4 md:w-80">
            <div className="flex items-center gap-3">
              <Avatar id="guide-jonas" name={PEOPLE.jonas} image={null} size={52} />
              <span>
                <span data-own="" className="block font-display text-xl font-semibold">{PEOPLE.jonas}</span>
                <span className="block text-[13px] text-muted">{t('Away · active 25 min ago')}</span>
              </span>
            </div>
            <div className="mt-3 text-[11px] font-bold uppercase tracking-[.08em] text-muted">{t('About')}</div>
            <div className="mt-0.5 text-sm">{t('Woodworking, mostly chairs.')}</div>
            <div className="mt-3.5 flex gap-2">
              <span className="flex h-[38px] flex-1 items-center justify-center rounded-10 bg-accent text-sm font-semibold text-on-accent">{t('Message')}</span>
              <span className="flex h-[38px] flex-1 items-center justify-center rounded-10 border border-edge text-sm font-semibold">{t('Add friend')}</span>
              <span className="flex h-[38px] w-[38px] items-center justify-center rounded-10 border border-edge">⋯</span>
            </div>
          </div>
        </Example>
        <P>{aboutWritten
          ? <Trans t={t}><strong>Block</strong> someone to hide their messages and stop their DMs. <strong>Report</strong> anything that breaks a server’s rules or <Link to="/about" className={link}>{{ instance: instanceName ?? t('this instance') }}’s</Link>: the server’s moderators or the Admins read it.</Trans>
          : <Trans t={t}><strong>Block</strong> someone to hide their messages and stop their DMs. <strong>Report</strong> anything that breaks a server’s rules or {{ instance: instanceName ?? t('this instance') }}’s: the server’s moderators or the Admins read it.</Trans>}</P>
      </>
    )
    case 'roles': return <Roles />
  }
}

const SpeakerIcon = ({ size }: { size: number }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M4 9.5h3.5L12 5.5v13l-4.5-4H4z" /><path d="M15.5 9a4 4 0 0 1 0 6M18 6.5a7.5 7.5 0 0 1 0 11" /></svg>
)

/** What kind of account you have here, by what it can do (custom roles included). */
function useKind() {
  const { t } = useTranslation()
  const access = useAuthStore((s) => s.instance)
  const label = rankName(access) || t('User')
  const kind = canOpenInstanceAdmin(access) ? 'admin' : hasInstanceAccess(access, InstancePermissions.OWN_SERVERS) ? 'host' : 'user'
  return { kind, label, access } as const
}

/** Tailored to you (2.13): what to do first, for your rank. */
function ForYou() {
  const { t } = useTranslation()
  const { kind, label } = useKind()
  const owned = useServerStore((s) => s.ownership?.owned ?? 0)
  const lead = article(label) === 'an' ? t('You’re an {{rank}}.', { rank: label }) : t('You’re a {{rank}}.', { rank: label })
  const [text, action] =
    kind === 'admin' ? [t('You help run this place: its people, reports and servers, and the front page, are in the Control panel.'), <Link key="a" to="/admin" className={actionClass}>{t('Open the Control panel')}</Link>]
      : kind === 'host' ? [t('You can create servers of your own, and you’re the Principal of each.'), <Link key="h" to="/home" state={{ dialog: 'create' }} className={actionClass}>{owned ? t('Create a server') : t('Create your first server')}</Link>]
        : [t('You can join servers with an invite link and talk with anyone you share a server with. Want a server of your own? Ask an Admin to make you a Host.'), null]
  return (
    <div role="note" className="my-4 flex items-start gap-3.5 rounded-14 border border-accent/25 bg-accent-soft px-[18px] py-4 md:my-[22px]">
      <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="mt-0.5 shrink-0 text-accent" aria-hidden="true"><circle cx="12" cy="8" r="3.5" /><path d="M5 20c1.2-3.5 3.8-5 7-5s5.8 1.5 7 5" /></svg>
      <div className="min-w-0 flex-1">
        <p className="text-[15px] leading-[1.55] md:text-base"><strong>{lead}</strong> {text}</p>
        {action}
      </div>
    </div>
  )
}
const actionClass = 'mt-3 inline-flex h-10 items-center rounded-10 bg-accent px-4 text-sm font-semibold text-on-accent no-underline hover:bg-accent-dark'

function Roles() {
  const { t } = useTranslation()
  const name = useInstanceStore((s) => s.info?.name) ?? t('this instance')
  const { kind, label, access } = useKind()
  // The instance's built-in ranks, highest first: found by their English names (what the account's role is called, or
  // Creator), drawn in the app's language
  const site = (['Creator', 'Admin', 'Host', 'User'] as const).map((key) => ({ key, label: t(RANK_WORDS[key]) }))
  // Your place on the instance: a custom role shows under its own name, beside the built-in ones.
  const rank = access?.isCreator ? 'Creator' : access?.role?.name ?? 'User'
  const mine = site.some((s) => s.key === rank) ? rank : null
  const at = kind === 'admin' ? 1 : kind === 'host' ? 2 : 3
  const sites = mine ? site : [...site.slice(0, at), { key: label, label }, ...site.slice(at)]
  const ok = (text: string) => ({ text, ok: true })
  const no = (text: string) => ({ text, ok: false })
  const can = [
    ok(t('Join servers with an invite link')),
    ok(t('Message people you share a server with, and your friends')),
    ...(kind === 'user' ? [no(t('Create servers (Hosts can)'))] : [ok(t('Create servers, as their Principal'))]),
    ...(kind === 'admin' ? [ok(t('Look after people, reports and servers in the Control panel'))] : []),
    ...(hasInstanceAccess(access, InstancePermissions.EDIT_ABOUT) ? [ok(t('Write the front page'))] : []),
  ]
  return (
    <>
      <P><Trans t={t}>Two sets of roles decide what people can do. <strong>On {{ instance: name }}</strong>, the Creator set it up, Admins run it, Hosts can create servers, and Users join them. <strong>In each server</strong>, the Principal owns it, Provosts manage it, Proctors keep it friendly, and everyone else is a Member. Servers can add their own roles too.</Trans></P>
      <Example caption={t('Highest first. Your place on this instance is marked; in a server, yours depends on that server.')}>
        <div className="grid gap-3 md:grid-cols-2">
          <RoleBox title={t('On {{instance}}', { instance: name })} roles={sites} mine={mine ?? label} />
          <RoleBox title={t('In a server')} roles={SERVER_RANKS.map((key) => ({ key, label: t(RANK_WORDS[key]) }))} mine={null} />
        </div>
      </Example>
      {/* Each server's own title for its owner (0.9.20) */}
      <P>{t('A server may call its Principal something else, like “President” in a club or “Captain” on a team: its Principal chooses the title in Server settings → Roles.')}</P>
      <h2 className="mt-5 text-base font-bold md:mt-6 md:text-lg">{article(label) === 'an' ? t('What you can do, as an {{rank}}', { rank: label }) : t('What you can do, as a {{rank}}', { rank: label })}</h2>
      <ul className="mt-3 md:mt-4">
        {can.map((c) => (
          <li key={c.text} className={`flex items-start gap-2.5 border-t border-line py-2 text-[15px] leading-normal md:text-base ${c.ok ? '' : 'text-muted'}`}>
            {c.ok
              ? <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" className="mt-0.5 shrink-0 text-ok" aria-label={t('Yes')}><path d="M5 12.5l4.5 4.5L19 7.5" /></svg>
              : <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" className="mt-0.5 shrink-0" aria-label={t('No')}><path d="M7 7l10 10M17 7L7 17" /></svg>}
            {c.text}
          </li>
        ))}
      </ul>
    </>
  )
}

// The ranks' and the built-in server roles' names, marked for the catalog
const RANK_WORDS = { Creator: tk('Creator'), Admin: tk('Admin'), Host: tk('Host'), User: tk('User'), Principal: tk('Principal'), Provost: tk('Provost'), Proctor: tk('Proctor'), Member: tk('Member') } as const
const SERVER_RANKS = ['Principal', 'Provost', 'Proctor', 'Member'] as const

/** A set of roles, highest first; yours marked (`mine` is a role's key: its English name, or a custom role's own) */
function RoleBox({ title, roles, mine }: { title: string; roles: { key: string; label: string }[]; mine: string | null }) {
  const { t } = useTranslation()
  return (
    <div className="rounded-xl border border-line bg-surface p-3.5">
      <div className="mb-2 text-xs font-bold uppercase tracking-[.08em] text-muted">{title}</div>
      <div className="flex flex-wrap gap-1.5">
        {roles.map((r) => (
          <span key={r.key} className={`flex h-[30px] items-center gap-1.5 rounded-pill px-3 text-[13px] ${r.key === mine ? 'border-2 border-accent bg-accent-soft font-bold text-accent-ink' : 'border border-edge bg-surface font-medium'}`}>
            {r.label}
            {r.key === mine && <span className="text-[10px] font-bold uppercase tracking-[.06em]">{t('you', { context: 'mine' })}</span>}
          </span>
        ))}
      </div>
    </div>
  )
}
