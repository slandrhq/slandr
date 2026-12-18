import { tk, type AvatarColor } from '@slandr/shared'

// Letter avatars (5.2): light pastels with dark text, kept apart from the
// accents. (Each color's name marked for the catalog, translated where it's drawn.) Someone who hasn't picked a color gets one from their id.
export const AVATAR_COLORS: Record<AvatarColor, { name: string; hex: string }> = {
  gold: { name: tk('Gold'), hex: '#f0c76e' },
  peach: { name: tk('Peach'), hex: '#f2a57f' },
  salmon: { name: tk('Salmon'), hex: '#e9a48f' },
  rose: { name: tk('Rose'), hex: '#e8a4b8' },
  lilac: { name: tk('Lilac'), hex: '#b9a5f2' },
  sky: { name: tk('Sky'), hex: '#8fb8f0' },
  mint: { name: tk('Mint'), hex: '#86d3c8' },
  lime: { name: tk('Lime'), hex: '#c7d97e' },
}
const PALETTE = Object.values(AVATAR_COLORS).map((c) => c.hex)

export function avatarColor(id: string | null | undefined, chosen?: string | null) {
  if (chosen && chosen in AVATAR_COLORS) return AVATAR_COLORS[chosen as AvatarColor].hex
  if (!id) return '#d9d2c1'
  let hash = 0
  for (let i = 0; i < id.length; i++) hash = (hash * 31 + id.charCodeAt(i)) | 0
  return PALETTE[Math.abs(hash) % PALETTE.length]
}

export function initial(name: string | null | undefined) {
  return (name?.trim()[0] ?? '?').toUpperCase()
}

/**
 * The server sends a chosen letter avatar as the image "letter:<letter>:<color>"
 * (either may be empty: the default). Its parts, or null for a photo URL.
 */
export function letterAvatar(image: string | null | undefined): { letter: string | null; color: string | null } | null {
  if (!image?.startsWith('letter:')) return null
  const [, letter, color] = image.split(':')
  return { letter: letter || null, color: color || null }
}

/** Your own avatar, the way everyone else gets it (see letterAvatar). */
export function myAvatar(user: { image?: string | null; avatarLetter?: string | null; avatarColor?: string | null; avatarStyle?: string | null }) {
  if (user.image && user.avatarStyle !== 'letter') return user.image
  if (!user.avatarLetter && !user.avatarColor) return null
  return `letter:${user.avatarLetter ?? ''}:${user.avatarColor ?? ''}`
}
