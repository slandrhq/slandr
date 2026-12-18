import { ServerIconHex, graphemes, serverInitials, tk, type ServerIconColor } from '@slandr/shared'

// Made server icons (4.1): white letters or a symbol on a deep color. (The colors' and symbols' names marked for the
// catalog, translated where they're drawn.)
// The hexes are shared's (0.9.18), so the card the server draws itself and its page's band use the same colours.
export const SERVER_ICON_COLORS: Record<ServerIconColor, { name: string; hex: string }> = {
  plum: { name: tk('Plum'), hex: ServerIconHex.plum },
  crimson: { name: tk('Crimson'), hex: ServerIconHex.crimson },
  amber: { name: tk('Amber'), hex: ServerIconHex.amber },
  ochre: { name: tk('Ochre'), hex: ServerIconHex.ochre },
  moss: { name: tk('Moss'), hex: ServerIconHex.moss },
  pine: { name: tk('Pine'), hex: ServerIconHex.pine },
  ocean: { name: tk('Ocean'), hex: ServerIconHex.ocean },
  iris: { name: tk('Iris'), hex: ServerIconHex.iris },
  violet: { name: tk('Violet'), hex: ServerIconHex.violet },
  slate: { name: tk('Slate'), hex: ServerIconHex.slate },
}

// Quick picks for the letters box
export const ICON_SYMBOLS = [['★', tk('star')], ['♥', tk('heart')], ['♪', tk('music note')], ['☾', tk('moon')], ['⚑', tk('flag')], ['✿', tk('flower')], ['☀', tk('sun')], ['⚙', tk('gear')], ['✦', tk('spark')], ['♞', tk('knight')]] as const

export interface IconSource {
  name: string
  iconUrl?: string | null
  iconColor?: string | null
  iconLabel?: string | null
  iconStyle?: 'made' | 'upload' | null
}

/** What a server's icon shows: its image, or letters on a color (null: the accent/neutral tile). */
export function iconOf(s: IconSource): { image: string } | { label: string; color: string | null; long: boolean } {
  if (s.iconUrl && s.iconStyle !== 'made') return { image: s.iconUrl }
  const label = s.iconLabel || serverInitials(s.name)
  const color = s.iconColor && s.iconColor in SERVER_ICON_COLORS ? SERVER_ICON_COLORS[s.iconColor as ServerIconColor].hex : null
  return { label, color, long: graphemes(label).length > 1 }
}
