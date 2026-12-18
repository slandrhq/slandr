import { useState } from 'react'
import { DEMO_AVATAR } from '@slandr/shared'
import { AnimImg } from './AnimImg'
import { avatarColor, initial, letterAvatar } from '../../lib/avatar'
import { usePresenceStore } from '../../stores/presenceStore'

interface Props {
  id: string | null | undefined
  name: string | null | undefined
  image?: string | null
  size?: number
  // Sized by what holds it instead (a call's tile sizes it in CSS): it fills its parent, and its letter takes the parent's font size
  fill?: boolean
  online?: boolean
  // Whether they're talking now, where a call shows it (the ring's own signal)
  speaking?: boolean
}

// The dot (5.11): online, Away (filled grey) or offline (a grey ring).
const DOT = {
  online: 'bg-[#3f9d6b]',
  away: 'bg-[#9a9384]',
  offline: 'bg-aside shadow-[inset_0_0_0_2px_#9a9384]',
}
// Where the dot sits (0.9.14): on a round avatar 2 px past its box, at its edge; on a square or near-square one (a
// theme's --corner-avatar, a share of the box: 0 is square, 50% round) tucked into the corner, inside the box, where
// 2 px out would hang it off the point. A share in right and bottom is of the same box, so it reads the corner
// itself, never a theme's name: within 2 px of round it moves out as far as it is from round.
const DOT_AT = 'calc(min(2px, 50% - min(var(--corner-avatar, 50%), 50%)) - 2px)'

// The demo picture (0.9.19): a theatre mask, drawn as a line in the page's own color on the theme's ink.
const MASK = 'M5.5 5h13v6.5a6.5 6.5 0 0 1-13 0zM8.6 9.2c.6-.5 1.4-.5 2 0M13.4 9.2c.6-.5 1.4-.5 2 0M9.3 13.3a3.3 3.3 0 0 0 5.4 0'

/** The picture every demo account wears (0.9.19), in the theme's colors; never a presence dot, as it's never online. */
function DemoPicture({ size, fill }: { size: number; fill?: boolean }) {
  // Small (a mention, a reply's line, a voice row) the mask fills more of the circle, with a heavier line
  const small = !fill && size <= 24
  return (
    <span className={`relative inline-flex shrink-0 ${fill ? 'h-full w-full' : ''}`} style={fill ? undefined : { width: size, height: size }}>
      <span aria-hidden="true" className="flex h-full w-full items-center justify-center rounded-avatar bg-ink" style={{ color: 'rgb(var(--paper))' }}>
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={small ? 2.6 : 2.2} strokeLinecap="round" strokeLinejoin="round" className={small ? 'h-[72%] w-[72%]' : 'h-[64%] w-[64%]'}>
          <path d={MASK} />
        </svg>
      </span>
    </span>
  )
}

/**
 * Their photo, or a letter on a color (theirs, or the defaults); the demo picture for a demo account. With
 * `online`, a presence dot; someone online who is Away shows the Away dot.
 * With `speaking`, an animated photo can play while they talk (AnimImg).
 */
export function Avatar({ id, name, image, size = 40, fill, online, speaking }: Props) {
  const letter = letterAvatar(image)
  // A picture that doesn't load (removed, or one a report kept that's gone, 0.9.18) shows their letter instead
  const [broken, setBroken] = useState<string | null>(null)
  const away = usePresenceStore((s) => (id ? s.people[id]?.status === 'away' : false))
  if (image === DEMO_AVATAR) return <DemoPicture size={size} fill={fill} />
  const dot = online === undefined ? null : !online ? 'offline' : away ? 'away' : 'online'
  return (
    <span className={`relative inline-flex shrink-0 ${fill ? 'h-full w-full' : ''}`} style={fill ? undefined : { width: size, height: size }}>
      {image && !letter && broken !== image ? (
        <AnimImg src={image} avatar speaking={speaking} alt="" className="h-full w-full rounded-avatar object-cover" onError={() => setBroken(image)} />
      ) : (
        <span
          aria-hidden="true"
          className="flex h-full w-full items-center justify-center rounded-avatar font-semibold text-[#23211d]"
          style={{ background: avatarColor(id, letter?.color), fontSize: fill ? undefined : size * 0.4 }}
        >
          {letter?.letter ?? initial(name)}
        </span>
      )}
      {dot && <span className={`absolute h-3 w-3 rounded-full border-2 border-aside ${DOT[dot]}`} style={{ right: DOT_AT, bottom: DOT_AT }} />}
    </span>
  )
}
