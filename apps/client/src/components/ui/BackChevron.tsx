/**
 * The way back, drawn one way everywhere (0.9.13): 22 px alone in a 44 px
 * target, 18 px beside a label, with gap-1.5 between the two.
 */
export function BackChevron({ size = 18 }: { size?: 18 | 22 }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M15 5l-7 7 7 7" /></svg>
  )
}
