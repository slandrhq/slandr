import { useState } from 'react'
import { Trans, useTranslation } from 'react-i18next'
import { Link } from 'react-router-dom'
import { Checkbox } from './Checkbox'
import { Document } from './Document'
import { Modal } from './Modal'
import { desktop } from '../../lib/desktop'
import { useAboutPage, useAboutTitle, useAboutWritten, usePrivacyNotice, type useSignUpTerms } from '../../lib/about'

/**
 * "I've read and accept the rules and terms on <instance>'s front page" (1.12;
 * the front page since 0.9.18), on every way to create an account once the
 * page is written. The page opens over the form, so nothing typed is lost.
 * With a privacy notice written (1.0.0) the box names it too, and plain links
 * under it open both pages in a new tab, without the dialog.
 */
export function AcceptAboutBox({ checked, onChange, privacy = false }: { checked: boolean; onChange: (checked: boolean) => void; privacy?: boolean }) {
  const { t } = useTranslation()
  const title = useAboutTitle()
  const [reading, setReading] = useState<'front' | 'privacy' | null>(null)
  const open = (which: 'front' | 'privacy') => (e: React.MouseEvent) => { e.preventDefault(); setReading(which) }
  const link = 'font-semibold text-accent underline-offset-2 hover:underline'
  return (
    <div className="rounded-xl border border-line bg-paper p-3.5">
      <Checkbox id="accept-about" checked={checked} onChange={onChange}>
        {privacy
          ? <Trans t={t}>I’ve read and accept the rules and terms on <button type="button" onClick={open('front')} className={link}>{{ title }}</button>, and I’ve read its <button type="button" onClick={open('privacy')} className={link}>privacy notice</button>.</Trans>
          : <Trans t={t}>I’ve read and accept the rules and terms on <button type="button" onClick={open('front')} className={link}>{{ title }}</button>.</Trans>}
      </Checkbox>
      {privacy && <PlainLinks front />}
      {reading === 'front' && <AboutDialog title={title} onClose={() => setReading(null)} onAccept={() => { onChange(true); setReading(null) }} />}
      {reading === 'privacy' && <PrivacyDialog onClose={() => setReading(null)} />}
    </div>
  )
}

/**
 * Sign-up's terms (1.0.0), on every way to create an account: the box while the front page is written (naming the
 * privacy notice too when there is one); with only a privacy notice, a line saying that creating an account confirms
 * having read it (nothing to accept); with neither, nothing, as before.
 */
export function SignUpTerms({ terms }: { terms: ReturnType<typeof useSignUpTerms> }) {
  const { t } = useTranslation()
  const [reading, setReading] = useState(false)
  if (terms.mustAccept) return <AcceptAboutBox checked={terms.accepted} onChange={terms.setAccepted} privacy={terms.showsPrivacy} />
  if (!terms.showsPrivacy) return null
  return (
    <div className="text-[13px] leading-normal text-muted">
      <p id="sign-up-privacy">
        <Trans t={t}>By creating an account you confirm you’ve read its <button type="button" onClick={(e) => { e.preventDefault(); setReading(true) }} className="font-semibold text-accent underline-offset-2 hover:underline">privacy notice</button>.</Trans>
      </p>
      <PlainLinks />
      {reading && <PrivacyDialog onClose={() => setReading(false)} />}
    </div>
  )
}

/**
 * The pages themselves, as plain links that open a new tab (so nothing typed is lost): the way that needs no dialog.
 * The desktop app has no tabs (it opens nothing for a page of its own instance), so there they open in its window.
 */
function PlainLinks({ front = false }: { front?: boolean }) {
  const { t } = useTranslation()
  const title = useAboutTitle()
  const link = 'inline-flex min-h-6 items-center font-semibold text-accent underline underline-offset-2'
  const tab = desktop ? {} : { target: '_blank', rel: 'noopener' }
  return (
    <p className="mt-2 flex flex-wrap items-center gap-x-1.5 text-[13px] leading-normal text-muted">
      <span>{desktop ? t('Open on its own:') : t('Open in a new tab:')}</span>
      {front && <><a href="/about" {...tab} className={link}>{title}</a><span aria-hidden="true">·</span></>}
      <a href="/privacy" {...tab} className={link}>{t('Privacy notice')}</a>
    </p>
  )
}

function PrivacyDialog({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation()
  const { notice, failed } = usePrivacyNotice()
  return (
    <Modal title={t('Privacy notice')} onClose={onClose} width={720}>
      <div className="-mx-1 max-h-[60vh] overflow-y-auto px-1">
        {failed && !notice && <p className="text-muted">{t('This page didn’t load. Close it and try again.')}</p>}
        {notice && <Document source={notice.body} className="!text-[16px]" />}
      </div>
      <div className="mt-5 flex justify-end gap-2 border-t border-line pt-4">
        <button type="button" onClick={onClose} className="h-11 rounded-pill border border-edge px-5 text-[15px] font-semibold hover:bg-hover">{t('Close')}</button>
      </div>
    </Modal>
  )
}

function AboutDialog({ title, onClose, onAccept }: { title: string; onClose: () => void; onAccept: () => void }) {
  const { t } = useTranslation()
  const { page, failed } = useAboutPage()
  return (
    <Modal title={title} onClose={onClose} width={720}>
      <div className="-mx-1 max-h-[60vh] overflow-y-auto px-1">
        {failed && !page && <p className="text-muted">{t('This page didn’t load. Close it and try again.')}</p>}
        {page && <Document source={page.body} className="!text-[16px]" />}
      </div>
      <div className="mt-5 flex justify-end gap-2 border-t border-line pt-4">
        <button type="button" onClick={onClose} className="h-11 rounded-pill border border-edge px-5 text-[15px] font-semibold hover:bg-hover">{t('Close')}</button>
        <button type="button" onClick={onAccept} className="h-11 rounded-pill bg-accent px-5 text-[15px] font-semibold text-on-accent hover:bg-accent-dark">{t('I accept')}</button>
      </div>
    </Modal>
  )
}

/** A link to the front page, under the sign-in and sign-up cards, once it's written. */
export function AboutLink() {
  const title = useAboutTitle()
  if (!useAboutWritten()) return null
  return (
    <Link to="/about" className="mt-4 inline-flex h-11 items-center gap-1.5 text-sm font-semibold text-accent no-underline">
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9" /><path d="M12 11v5M12 7.5h.01" /></svg>
      {title}
    </Link>
  )
}
