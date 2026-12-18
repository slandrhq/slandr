import { useLayoutEffect, useRef, useState, type CSSProperties } from 'react'
import { useMotion } from '../../lib/media'

/**
 * A name in the dense layout's name column (0.7.4), left-aligned beside the
 * time. When it doesn't fit, it scrolls slowly from left to right and back to
 * show the rest; unless Motion is Full it's cut off with "…" instead.
 * The full name is always the title, and what screen readers hear.
 */
export function ScrollingName({ name, title, className = '', style }: { name: string; title?: string; className?: string; style?: CSSProperties }) {
  const box = useRef<HTMLSpanElement>(null)
  const text = useRef<HTMLSpanElement>(null)
  const [shift, setShift] = useState(0)
  const still = useMotion() !== 'full'

  useLayoutEffect(() => {
    const outer = box.current, inner = text.current
    if (!outer || !inner) return
    const measure = () => setShift(Math.max(0, Math.ceil(inner.scrollWidth - outer.clientWidth)))
    measure()
    const watch = new ResizeObserver(measure)
    watch.observe(outer)
    return () => watch.disconnect()
  }, [name])

  const moving = shift > 0 && !still
  return (
    <span ref={box} title={title ?? name} style={style} data-own=""
      className={`block overflow-hidden whitespace-nowrap text-left ${still ? 'text-ellipsis' : ''} ${className}`}>
      <span ref={text} className={moving ? 'name-scroll' : still ? '' : 'inline-block'}
        style={moving ? ({ '--shift': `-${shift}px`, '--scroll-time': `${Math.min(8, 2.5 + shift / 25)}s` } as CSSProperties) : undefined}>
        {name}
      </span>
    </span>
  )
}
