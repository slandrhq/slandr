import { useEffect, useState, type ImgHTMLAttributes } from 'react'
import { useAppearance, animatedImages } from '../../lib/appearance'

/** An image we stored animated (0.7.7): <name>.anim.webp, with its first frame at <name>.webp. */
export const isAnimated = (url: string | null | undefined) => !!url && /\.anim\.webp$/.test(url)
export const stillOf = (url: string) => url.replace(/\.anim\.webp$/, '.webp')

/**
 * An avatar, icon, banner, emoji or GIF that may be animated (0.7.7): it
 * plays as your Animated images setting says. Always; when pointed at (or
 * focused, or pressed and held on a touch screen); or never, as a still.
 * `playing` lets a parent play it while the whole row is hovered.
 *
 * An `avatar` also follows Animated avatars: at When talking it plays only
 * while `speaking`, which a call passes from what lights the ring around it,
 * and is a still everywhere else.
 */
export function AnimImg({ src, playing, avatar, speaking, ...rest }: ImgHTMLAttributes<HTMLImageElement> & { src: string; playing?: boolean; avatar?: boolean; speaking?: boolean }) {
  const appearance = useAppearance()
  const whenSpeaking = !!avatar && appearance.animatedAvatars === 'speaking'
  const mode = whenSpeaking ? (speaking ? 'always' : 'never') : animatedImages(appearance)
  const [hover, setHover] = useState(false)
  // Fetched before their first word, so it starts with the ring.
  const ahead = whenSpeaking && speaking === false && isAnimated(src)
  useEffect(() => { if (ahead) new Image().src = src }, [ahead, src])
  const play = mode === 'always' || (mode === 'hover' && (hover || !!playing))
  const url = isAnimated(src) && !play ? stillOf(src) : src
  if (!isAnimated(src) || mode !== 'hover') return <img src={url} {...rest} />
  return (
    <img src={url} {...rest}
      onMouseEnter={(e) => { setHover(true); rest.onMouseEnter?.(e) }} onMouseLeave={(e) => { setHover(false); rest.onMouseLeave?.(e) }}
      onTouchStart={(e) => { setHover(true); rest.onTouchStart?.(e) }} onTouchEnd={(e) => { setHover(false); rest.onTouchEnd?.(e) }} />
  )
}
