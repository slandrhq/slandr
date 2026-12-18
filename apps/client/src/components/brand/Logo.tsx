import { useTranslation } from 'react-i18next'
import { useId } from 'react'
import { useInstanceStore } from '../../stores/instanceStore'
import { BUBBLE, PRODUCT_NAME, PRODUCT_SITE, S_BOTTOM, S_STROKE, S_TOP, S_TRANSFORM, WORDMARK, WORD_TRANSFORM } from '../../lib/brand'
import { Link } from 'react-router-dom'

// The speech bubble in the accent, with the S cut out so the page shows through.
function Bubble({ mask }: { mask: string }) {
  return (
    <>
      <defs>
        <mask id={mask} maskUnits="userSpaceOnUse" x="0" y="0" width="200" height="200">
          <rect width="200" height="200" fill="#fff" />
          <g transform={S_TRANSFORM}>
            <path d={S_STROKE} fill="none" stroke="#000" strokeWidth="36" strokeLinejoin="round" />
            <polygon points={S_TOP} />
            <polygon points={S_BOTTOM} />
          </g>
        </mask>
      </defs>
      <path d={BUBBLE} fill="rgb(var(--accent))" mask={`url(#${mask})`} />
    </>
  )
}

/** The mark alone (phones, small spaces). `label` names it; without one it's decoration. */
export function Mark({ size = 32, label }: { size?: number; label?: string }) {
  const mask = `slandr-s-${useId().replace(/:/g, '')}`
  return (
    <svg viewBox="17 17.5 166 166" width={size} height={size} role={label ? 'img' : undefined} aria-label={label} aria-hidden={label ? undefined : true} className="block shrink-0">
      <Bubble mask={mask} />
    </svg>
  )
}

/** The mark and the "Slandr" wordmark (the desktop top bar, sign-in). */
export function Lockup({ height = 36, label = 'Slandr' }: { height?: number; label?: string }) {
  const mask = `slandr-s-${useId().replace(/:/g, '')}`
  return (
    <svg viewBox="14 10 618 180" height={height} width={(height * 618) / 180} role="img" aria-label={label} className="block shrink-0">
      <Bubble mask={mask} />
      <path d={WORDMARK} transform={WORD_TRANSFORM} fill="rgb(var(--wordmark))" stroke="rgb(var(--wordmark))" strokeWidth="2.18" strokeLinejoin="round" />
    </svg>
  )
}

/**
 * The lockup with the instance's address under the wordmark (the top bar on
 * a computer): its left edge on the capital S's, and halfway between the
 * wordmark and the bottom of the bar (a 64 px bar with the lockup centered
 * in it, as every header that uses this is). It's placed over the lockup's
 * box, so it adds no height; a copy with no height gives the box its width,
 * for an address longer than the word.
 *
 * `menu` (the desktop app, 0.9.20): the address is InstanceMenu's button, laid
 * over the lockup outside it, so only the copy that gives the box its width is
 * drawn here, as wide as that button (its 4 px each side, the host with its
 * port, the 4 px gap and the 11 px arrow), so the logo's highlight covers it.
 */
export function InstanceLockup({ height = 34, menu = false }: { height?: number; menu?: boolean }) {
  // In the lockup's box the S starts 1.105 heights in. The wordmark ends 0.64
  // down and the bar 1.44 down, so the middle of the gap is 1.04 down: the
  // 12 px line's top goes 0.85 down, which puts the letters' middle there.
  const left = height * 1.105
  const name = menu ? window.location.host : window.location.hostname
  const text = 'max-w-[min(46vw,420px)] truncate whitespace-nowrap text-[12px] leading-none text-muted'
  return (
    <span className="relative block">
      <Lockup height={height} />
      <span aria-hidden="true" className={`invisible block h-0 ${text}`}
        style={menu ? { marginLeft: left - 4, paddingLeft: 4, paddingRight: 4 + 4 + 11 + 4 } : { marginLeft: left }}>{name}</span>
      {!menu && <span className={`absolute ${text}`} style={{ left, top: height * 0.85 }}>{name}</span>}
    </span>
  )
}

/**
 * "Powered by Slandr" (0.9.0, from the kit's badges): a pill 28 px high with
 * the mark, at the foot of the settings menus, linking to the software's
 * site. Drawn here rather than pasted as an image, so themes restyle it and
 * a rebranded build changes it in one place (lib/brand.ts).
 */
/** Source code (0.9.1; 1.0.0: to /source, which names this version's source and the instance's own, not a repository) */
export function SourceLink({ className = '' }: { className?: string }) {
  const { t } = useTranslation()
  return (
    <Link to="/source" className={`text-xs text-muted underline-offset-2 hover:text-ink hover:underline ${className}`}>
      {t('Source code')}
    </Link>
  )
}

/**
 * The attribution line for the sign-in pages (0.9.1): what this runs on, and where its source is; and (1.0.0) the
 * instance's privacy notice, once it's written.
 */
export function Attribution() {
  const { t } = useTranslation()
  const privacy = useInstanceStore((s) => !!s.info?.privacy?.written)
  return (
    <p className="mt-3 text-center text-xs text-muted">
      <a href={PRODUCT_SITE} target="_blank" rel="noreferrer" className="text-muted no-underline hover:text-ink hover:underline">{t('Powered by {{product}}', { product: PRODUCT_NAME })}</a>
      <span aria-hidden="true"> · </span>
      <SourceLink />
      {privacy && <>
        <span aria-hidden="true"> · </span>
        <a href="/privacy" className="text-xs text-muted underline-offset-2 hover:text-ink hover:underline">{t('Privacy notice')}</a>
      </>}
    </p>
  )
}

export function PoweredBy({ className = '' }: { className?: string }) {
  const { t } = useTranslation()
  return (
    <a href={PRODUCT_SITE} target="_blank" rel="noreferrer" data-powered-by
      className={`inline-flex h-7 items-center gap-1.5 rounded-pill border border-edge bg-surface pl-1.5 pr-3 text-[12px] font-semibold text-ink no-underline hover:bg-hover ${className}`}>
      {/* The mark sits on the label's axis as in the lockup: its body
          centered on the line, the tail hanging below (the body's center is
          36% down the mark's box, so a 16 px mark drops 2.2 px). */}
      <span className="flex translate-y-[2.2px]"><Mark size={16} /></span>
      <span>{t('Powered by {{product}}', { product: PRODUCT_NAME })}</span>
    </a>
  )
}
