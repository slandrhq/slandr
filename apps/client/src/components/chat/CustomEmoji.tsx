import { useEmojiStore } from '../../stores/emojiStore'
import { AnimImg } from '../ui/AnimImg'

/**
 * A server's own emoji in a message or reaction (0.7.7): its image (animated
 * as your setting says), named for screen readers; a deleted one is its :name:.
 */
export function CustomEmoji({ id, name, size = 22, playing }: { id: string; name: string; size?: number; playing?: boolean }) {
  const emoji = useEmojiStore((s) => s.byId[id])
  if (!emoji) return <span>:{name}:</span>
  return <AnimImg src={emoji.url} alt={`:${emoji.name}:`} title={`:${emoji.name}:`} data-own="" playing={playing} draggable={false}
    className="inline-block object-contain align-[-0.3em]" style={{ width: size, height: size }} />
}
