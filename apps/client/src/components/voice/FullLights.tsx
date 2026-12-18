import { useLayoutEffect, useRef } from 'react'
import { useTranslation } from 'react-i18next'
import type { VoiceParticipant } from '@slandr/shared'
import { Avatar } from '../ui/Avatar'
import { useVoiceStore } from '../../stores/voiceStore'
import { lightsMax, lightsMemory, lightsSize, lightsStep } from '../../lib/callLights'
import { useSpeaking, useVoicePerson } from './VoiceSidebar'
import { HeadphonesOffIcon, MicOffIcon } from './icons'

// How someone is, for their light: muted or deafened by themselves or by a moderator
type Held = { muted: boolean; deafened: boolean; serverMuted?: boolean; serverDeafened?: boolean }

/**
 * Who's talking, over a share watched in full screen (0.10.2): the call's people as small avatars at the screen's top
 * right, you first, each lit while they talk (lib/callLights says who, in what order, and how many fold into "+N").
 * On the full-screen marks' backing, so it reads over a white picture and a black one. Only a picture: no pointer
 * (a click or a move over it reaches the stage and wakes the controls), and hidden from screen readers, since who
 * talks changes several times a second; the call's tiles and the People row still say it. The stage already draws
 * again at every change of who's talking, so the row and its avatars (six at most) are drawn again with it. `onWidth`
 * tells the stage how wide it is drawn, so the marks top left stop short of it.
 *
 * The see-through backing is its own layer behind the avatars, not the row's background: a dimmed avatar inside an
 * element with a backdrop blur made Chromium draw a dark square round it, over a light share.
 */
export function FullLights({ serverId, channelId, people, me, mine, width, top, onWidth }: {
  serverId: string; channelId: string
  // The call's people in call order, you among them
  people: VoiceParticipant[]; me: string | undefined
  // Yours as this device knows it, at once (the call's list hears it a moment later)
  mine: Held
  // The full-screen box's width, and where the row's top goes
  width: number; top: number
  onWidth: (w: number) => void
}) {
  const { t } = useTranslation()
  const max = lightsMax(width)
  const { avatar, gap } = lightsSize(width)
  const order = people.map((p) => p.userId)
  // Who talks now, read whether or not some are folded, so the first fold keeps whoever just talked. One string, so
  // the row is drawn again only when that changes, not at every word
  const talkingNow = useVoiceStore((s) => (s.connection?.channelId !== channelId ? ''
    : people.filter((p) => p.userId !== me && s.speaking[p.userId] && !p.muted && !p.deafened && !p.serverMuted && !p.serverDeafened).map((p) => p.userId).join(' ')))
  // When each last talked, who talked at the last drawing, and who had the places then
  const memory = useRef(lightsMemory()).current
  const row = lightsStep(memory, { order, me, talking: new Set(talkingNow ? talkingNow.split(' ') : []), max, now: Date.now() })
  const byId = new Map(people.map((p) => [p.userId, p]))
  const you = me ? byId.get(me) : undefined

  const ref = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    const measure = () => onWidth(el.offsetWidth)
    measure()
    const watch = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure)
    watch?.observe(el)
    return () => { watch?.disconnect(); onWidth(0) }
  }, [onWidth])

  if (!row.you && !row.shown.length) return null
  return (
    <div ref={ref} data-full-lights="" aria-hidden="true" style={{ top, gap }}
      className="pointer-events-none absolute right-4 z-10 isolate flex items-center rounded-pill p-[5px]">
      <span aria-hidden className="absolute inset-0 -z-10 rounded-pill border border-pill-line bg-pill/45 backdrop-blur-[6px]" />
      {row.you && you && (
        <>
          <Light serverId={serverId} channelId={channelId} p={you} held={mine} size={avatar} />
          {row.shown.length > 0 && <span className="h-4 w-px shrink-0 bg-on-pill/30" />}
        </>
      )}
      {row.shown.map((id) => <Light key={id} serverId={serverId} channelId={channelId} p={byId.get(id)!} held={byId.get(id)!} size={avatar} />)}
      {row.more > 0 && (
        <span data-more={row.more} style={{ height: avatar, minWidth: avatar }}
          className="flex shrink-0 items-center justify-center rounded-pill bg-pill px-1 text-[11px] font-semibold tabular-nums text-on-pill">
          {t('+{{more, number}}', { more: row.more })}
        </span>
      )}
    </div>
  )
}

// The ring a talking person's avatar wears: the Talker pill's say color between two hairs of the pill's (the outer one
// keeps the ring apart from a light share or backing), with a soft glow unless motion is Calm
const LIT = 'opacity-100 shadow-[0_0_0_1px_var(--pill),0_0_0_3px_var(--say),0_0_0_4px_var(--pill),0_0_12px_2px_rgb(var(--accent)/0.55)] calm:shadow-[0_0_0_1px_var(--pill),0_0_0_3px_var(--say),0_0_0_4px_var(--pill)]'

function Light({ serverId, channelId, p, held, size }: { serverId: string; channelId: string; p: VoiceParticipant; held: Held; size: number }) {
  const { t } = useTranslation()
  const member = useVoicePerson(serverId, p.userId)
  const speaking = useSpeaking(channelId, p)
  const deaf = held.deafened || !!held.serverDeafened
  const off = deaf || held.muted || !!held.serverMuted
  const lit = speaking && !off
  // The mark's red when a moderator did it, as the full-screen mute mark's
  const theirs = held.serverDeafened || (!held.deafened && held.serverMuted)
  const dot = size >= 28 ? 16 : 14
  return (
    <span data-light={p.userId} data-lit={lit ? '' : undefined} data-held={off ? (deaf ? 'deafened' : 'muted') + (theirs ? '-moderator' : '') : undefined}
      className="relative flex shrink-0">
      <span style={{ width: size, height: size }}
        className={`flex rounded-avatar transition-[opacity,box-shadow] duration-quick still:transition-none still:duration-0 ${lit ? LIT : off ? 'opacity-[.45]' : 'opacity-60'}`}>
        <Avatar id={p.userId} name={member?.name ?? t('Someone')} image={member?.image} size={size} speaking={lit} />
      </span>
      {off && (
        <span style={{ width: dot, height: dot }}
          className={`absolute -bottom-1 -right-1 flex items-center justify-center rounded-pill border border-pill-line bg-pill ${theirs ? 'text-pill-danger' : 'text-on-pill'}`}>
          {deaf ? <HeadphonesOffIcon size={dot - 4} /> : <MicOffIcon size={dot - 4} />}
        </span>
      )}
    </span>
  )
}
