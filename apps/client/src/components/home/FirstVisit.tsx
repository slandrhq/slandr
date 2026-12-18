import { Link } from 'react-router-dom'
import { useTranslation } from 'react-i18next'
import { useInstanceStore } from '../../stores/instanceStore'
import { useTip } from '../../lib/tips'
import { GuideCard } from '../layout/GettingStarted'
import { CardSlot, useArrival } from './arrival'
import { useHomeDialog } from './dialogs'
import { ThemesCard } from './ThemesCard'
import { FrontCard, useFrontShowing } from './FrontCard'
import { useHomeOrder } from './order'

const button = 'flex h-11 items-center justify-center rounded-10 px-4 text-sm font-semibold no-underline'

/**
 * A first visit (no server, no conversation, no friend, no request either
 * way): no empty cards. The ways in, the Guide beside them (or "Message
 * someone" once the Guide is dismissed), the Themes card, and (0.9.19) the
 * Front page card whenever Home's grid would draw it: with the pill gone from
 * Home's foot it's the way to the front page, and to Write the front page for
 * the Creator right after setup. They arrive as Home's cards do, in that order.
 */
export function FirstVisit({ canCreate, canAsk = false }: { canCreate: boolean; canAsk?: boolean }) {
  const { t } = useTranslation()
  const findable = useInstanceStore((s) => s.info?.publicServers !== false)
  const guide = useTip('guide')
  const open = useHomeDialog((s) => s.open)
  const first = useArrival(0), second = useArrival(1)
  const { hidden } = useHomeOrder()
  const front = useFrontShowing() && !hidden.has('front')
  return (
    <div className="grid gap-4 md:grid-cols-2 md:gap-[18px]">
      <section aria-labelledby="first-people" style={first.style} className={`card-lift rounded-14 border border-line bg-surface p-5 ${first.className}`}>
        <h2 id="first-people" className="font-display text-[21px] font-semibold tracking-tight">{t('Find your people')}</h2>
        <p className="mt-1 text-sm leading-[1.55] text-muted">{t('A server is where a community talks. Someone sent you an invite? Paste it in.')}</p>
        <div className="mt-4 flex flex-col gap-2">
          <button onClick={() => open('join')} className={`${button} bg-accent text-on-accent hover:bg-accent-dark`}>{t('Join with an invite')}</button>
          {findable && <Link to="/servers/find" className={`${button} border border-edge text-ink hover:bg-hover`}>{t('Find a server')}</Link>}
          {canCreate && <button onClick={() => open('create')} className={`${button} border border-edge hover:bg-hover`}>{t('Create a server')}</button>}
          {/* A User while Ask to host is on (0.9.20) */}
          {!canCreate && canAsk && <button onClick={() => open('ask')} className={`${button} border border-edge hover:bg-hover`}>{t('Ask to host a server')}</button>}
        </div>
      </section>
      {guide.show ? <div style={second.style} className={`[&>section]:!mb-0 [&>section]:h-full ${second.className}`}><GuideCard /></div> : (
        <section aria-labelledby="first-message" style={second.style} className={`card-lift rounded-14 border border-line bg-surface p-5 ${second.className}`}>
          <h2 id="first-message" className="font-display text-[21px] font-semibold tracking-tight">{t('Message someone')}</h2>
          <p className="mt-1 text-sm leading-[1.55] text-muted">{t('You can talk to a friend without a server. Send them your friend link, or look them up.')}</p>
          <div className="mt-4 flex flex-col gap-2"><button onClick={() => open('friend')} className={`${button} border border-edge hover:bg-hover`}>{t('Add a friend')}</button></div>
        </section>
      )}
      <CardSlot.Provider value={{ place: 2 }}><ThemesCard /></CardSlot.Provider>
      {/* Its own height, not the row's (the Themes card beside it is taller) */}
      {front && <div className="min-w-0 self-start"><CardSlot.Provider value={{ place: 3 }}><FrontCard /></CardSlot.Provider></div>}
    </div>
  )
}
