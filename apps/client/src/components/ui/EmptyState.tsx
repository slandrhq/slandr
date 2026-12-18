import type { ReactNode } from 'react'
import { Mark } from '../brand/Logo'
import { S_BOTTOM, S_STROKE, S_TOP, S_TRANSFORM } from '../../lib/brand'

// The two choices of 0.9.13's empty places, one line each.
// The mark: 'lying' is the brand's S as it is turned inside the bubble, alone; 'heavy' the same with an edge
// in its own colour; 'upright' the letter before its turn; 'bubble' the whole mark.
export const EMPTY_MARK = 'lying' as 'lying' | 'heavy' | 'upright' | 'bubble'
// The sentence's face: 'plain' is the body face, bold; 'serif' is the display face.
export const EMPTY_FACE = 'plain' as 'plain' | 'serif'

// The brand's letter (lib/brand.ts): a stroke and its two ends. `edge` thickens it with an outline in its own colour.
function Letter({ edge = 0 }: { edge?: number }) {
  const color = 'rgb(var(--accent))'
  return (
    <>
      <path d={S_STROKE} fill="none" stroke={color} strokeWidth={36 + edge} strokeLinejoin="round" />
      <polygon points={S_TOP} fill={color} stroke={edge ? color : undefined} strokeWidth={edge || undefined} strokeLinejoin="round" />
      <polygon points={S_BOTTOM} fill={color} stroke={edge ? color : undefined} strokeWidth={edge || undefined} strokeLinejoin="round" />
    </>
  )
}
// The letter upright at the bubble's centre, as the kit's generator draws it before the quarter turn (S_TRANSFORM)
const UPRIGHT = 'translate(100 78) scale(1.12) translate(-100 -78) translate(100 78) scale(0.5) translate(-100 -82)'

/** An empty place's mark, in the accent: `size` px wide (the upright one, `size` px tall). Decoration: the sentence under it says what it means. */
export function EmptyMark({ size }: { size: number }) {
  if (EMPTY_MARK === 'bubble') return <Mark size={size} />
  if (EMPTY_MARK === 'upright') return <svg viewBox="58 17 84 122" width={(size * 84) / 122} height={size} aria-hidden="true" className="block shrink-0"><g transform={UPRIGHT}><Letter /></g></svg>
  if (EMPTY_MARK === 'heavy') return <svg viewBox="35 32 130 92" width={size} height={(size * 92) / 130} aria-hidden="true" className="block shrink-0"><g transform={S_TRANSFORM}><Letter edge={12} /></g></svg>
  return <svg viewBox="39 36 122 84" width={size} height={(size * 84) / 122} aria-hidden="true" className="block shrink-0"><g transform={S_TRANSFORM}><Letter /></g></svg>
}

/** The sentence's classes at each size: `page` (the whole page is about it), `list` (a list on a settings page), `small` (a panel, a popover, a list in a card). */
export function emptySentence(kind: 'page' | 'list' | 'small') {
  if (kind === 'small') return 'text-[15px] font-semibold'
  if (EMPTY_FACE === 'serif') return kind === 'page' ? 'font-display text-[28px] font-semibold leading-tight tracking-tight md:text-[32px]' : 'font-display text-2xl font-semibold tracking-tight'
  return kind === 'page' ? 'text-[22px] font-bold leading-tight tracking-tight md:text-[26px]' : 'text-[20px] font-bold leading-tight tracking-tight'
}

/**
 * An empty place (0.9.13): the mark, what's missing as one sentence, at most
 * one plain line about it and at most one button, centred, with no box: the
 * page's own space holds it. The button is for an action the page doesn't
 * already show at that width. Three sizes: `size="page"` where the whole page
 * is about it (a forum, Events, Find a server), the default for a list on a
 * settings page, and `compact` for a panel, a popover or a list inside a
 * card. A search or a filter that finds nothing is a plain grey line, not
 * one of these.
 */
export function EmptyState({ title, children, action, compact = false, size, className = '' }: {
  title: string; children?: ReactNode; action?: ReactNode; compact?: boolean; size?: 'page'; className?: string
}) {
  const kind = compact ? 'small' : size === 'page' ? 'page' : 'list'
  return (
    <div className={`flex flex-col items-center justify-center text-center ${kind === 'small' ? 'px-4 py-6' : kind === 'page' ? 'px-5 py-12' : 'px-5 py-10'} ${className}`}>
      <EmptyMark size={kind === 'small' ? 28 : kind === 'page' ? 56 : 44} />
      <p className={`max-w-full ${kind === 'small' ? 'mt-2.5' : kind === 'page' ? 'mt-4' : 'mt-3'} ${emptySentence(kind)}`}><span className="inline-block max-w-full break-words">{title}</span></p>
      {children && <p className={`mt-1.5 max-w-[480px] leading-normal text-muted ${kind === 'small' ? 'text-[13px]' : kind === 'page' ? 'text-[15px]' : 'text-sm'}`}>{children}</p>}
      {action && <div className={kind === 'page' ? 'mt-5' : 'mt-4'}>{action}</div>}
    </div>
  )
}
