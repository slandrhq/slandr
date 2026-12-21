import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { HostChainView, HostMadeView } from '@slandr/shared'
import { api } from '../../lib/api'
import { andList } from '../../lib/clock'
import { CHAIN_DEPTH_WORDS, dayWord, madeByWords, madeWords, withArticle } from '../../lib/hosting'
import { Avatar } from '../ui/Avatar'
import { Modal, primaryButton, secondaryButton } from '../ui/Modal'
import { ChoiceDot } from '../ui/Choice'

/**
 * Instance admin → Users (0.9.20, board 20.5): under a Host's rank, how they became one and when ("by Eric’s invite",
 * "by asking · Bram said yes", "earned"…) and "made N", which opens their chain: up to whoever made them, down to the
 * Hosts their invites made. Taking Host away from someone whose invites made Hosts asks whether those keep it.
 */

interface Person { id: string; name: string; hosting?: HostMadeView | null; role: { name: string } | null; owns: string[] }

const first = (name: string) => name.trim().split(/\s+/)[0]
// English's article before a rank ("a Host", "an Admin"): the sentences that use it are two whole messages each
const anRank = (rank: string) => withArticle(rank).startsWith('an ')

export function HostLine({ account, open, onToggle, onPick }: { account: Person; open: boolean; onToggle: () => void; onPick: (name: string) => void }) {
  const { t } = useTranslation()
  const h = account.hosting!
  const when = h.at ? dayWord(h.at) : null
  return (
    <div className="relative basis-full text-right text-[12px] leading-snug text-muted lg:mt-1 lg:text-left">
      {h.ended ? (
        <>{t('Host until {{day}} · {{how}}', { day: dayWord(h.ended.at), how: madeByWords(h) })}<br />{h.ended.by ? t('{{name}} took Host away', { name: first(h.ended.by) }) : t('Host taken away')}</>
      ) : (
        <>
          {madeByWords(h)}
          {h.made > 0 && <> · <button type="button" aria-expanded={open} aria-haspopup="dialog" onClick={onToggle}
            className="relative font-semibold text-accent-ink hover:underline before:absolute before:inset-x-0 before:-inset-y-3 before:content-[''] md:before:hidden">{madeWords(h.made)}</button></>}
          {when && <><br />{when}</>}
        </>
      )}
      {open && <Chain account={account} onPick={onPick} onClose={onToggle} />}
    </div>
  )
}

/** "How Aiko became a Host, and whom she made": a little tree under the line. */
function Chain({ account, onPick, onClose }: { account: Person; onPick: (name: string) => void; onClose: () => void }) {
  const { t } = useTranslation()
  const [chain, setChain] = useState<HostChainView | null>(null)
  const [failed, setFailed] = useState(false)
  // Brought into view once it's drawn: under a row at the foot of the window it would open out of sight
  const box = useRef<HTMLDivElement>(null)
  // On a phone the rank ends short of the screen's right edge, so opening from there it would run off the left one
  useLayoutEffect(() => {
    const over = 16 - (box.current?.getBoundingClientRect().left ?? 16)
    if (over > 0) box.current!.style.marginRight = `${-over}px`
  }, [])
  useEffect(() => { if (chain) box.current?.scrollIntoView({ block: 'nearest' }) }, [chain])
  useEffect(() => { api.get<HostChainView>(`/api/instance/users/${account.id}/hosting-chain`).then(setChain).catch(() => setFailed(true)) }, [account.id])
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose() }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [onClose])
  const node = (p: { id: string; name: string; image: string | null }, sub: string, here = false) => (
    <button type="button" onClick={() => (here ? onClose() : onPick(p.name))} className="flex min-h-12 w-full items-center gap-2.5 rounded-10 px-1.5 text-left hover:bg-hover">
      <Avatar id={p.id} name={p.name} image={p.image} size={32} />
      <span className="min-w-0">
        <span className="flex items-center gap-1.5 text-[15px] font-semibold text-ink">{p.name}{here && <span className="rounded-pill bg-accent-soft px-2 py-px text-[11px] font-semibold text-accent-ink">{t('This row')}</span>}</span>
        <span className="block text-[12px] text-muted">{sub}</span>
      </span>
    </button>
  )
  const name = first(account.name)
  const deepest = chain ? Math.max(0, ...chain.down.map((d) => d.depth)) : 0
  return (
    <>
      <div className="fixed inset-0 z-30" onMouseDown={onClose} aria-hidden="true" />
      <div ref={box} role="dialog" aria-label={t('{{name}}’s hosting chain', { name })} className="absolute right-0 top-full z-40 mt-2 w-[min(380px,calc(100vw-32px))] rounded-2xl border border-edge bg-surface px-3.5 py-3 text-left shadow-lift-1 animate-from-top lg:left-0 lg:right-auto">
        <strong className="block px-1.5 text-[15px] font-semibold text-ink">{t('How {{name}} became a Host, and whom {{name}} made', { name })}</strong>
        {failed && <p className="mt-2 px-1.5 text-sm text-danger">{t('Couldn’t load the chain.')}</p>}
        {chain && (
          <div className="mt-2">
            {chain.upCut && <p className="px-1.5 pb-1 text-[13px] text-muted">{t('More above: the chain stops {{depth}} up.', { depth: t(CHAIN_DEPTH_WORDS) })}</p>}
            {chain.up.map((u, i) => <div key={u.id}>{node(u, i === chain.up.length - 1 && chain.me.at ? t('{{rank}} · made a host invite, {{day}}', { rank: u.rank, day: dayWord(chain.me.at) }) : t('{{rank}} · made a host invite', { rank: u.rank }))}</div>)}
            <div className={chain.up.length ? 'ml-5 border-l border-line pl-2.5' : ''}>
              {node(chain.me, t('Host · {{how}}', { how: account.hosting ? madeByWords(account.hosting) : '' }), true)}
              <div className="ml-5 border-l border-line pl-2.5">
                {chain.down.map((d) => <div key={d.id} style={{ marginLeft: (d.depth - 1) * 20 }}>{node(d, d.at ? t('Host · {{name}}’s invite, {{day}}', { name: first(d.by), day: dayWord(d.at) }) : t('Host · {{name}}’s invite', { name: first(d.by) }))}</div>)}
              </div>
            </div>
            <p className="mt-2 px-1.5 text-[13px] leading-normal text-muted">
              {/* Whole sentences side by side. (English says "left" for any number: one form, the translations their own) */}
              {[
                chain.down.length > 0 && chain.oneGeneration && deepest === 1 && t('{{names}} can’t make host invites (one generation only).', { names: andList(chain.down.map((d) => first(d.name))) }),
                chain.left !== null && t('{{name}} has {{count}} left this month.', { name, count: chain.left }),
                chain.downCut && t('More below: the list stops {{depth}} down.', { depth: t(CHAIN_DEPTH_WORDS) }),
              ].filter(Boolean).join(' ')}
            </p>
          </div>
        )}
      </div>
    </>
  )
}

/** Taking Host away from someone whose invites made Hosts: they keep it (the default), or become Users too, each listed. */
export function TakeHostDialog({ account, role, onConfirm, onClose }: { account: Person; role: { name: string }; onConfirm: (madeHosts: 'keep' | 'demote') => void; onClose: () => void }) {
  const { t } = useTranslation()
  const [choice, setChoice] = useState<'keep' | 'demote'>('keep')
  // Whom the take reaches, from the list the server's take uses (one generation only: their own Hosts; off: everyone below)
  const [reach, setReach] = useState<{ people: HostChainView['takeReaches']; cut: boolean } | null>(null)
  useEffect(() => { api.get<HostChainView>(`/api/instance/users/${account.id}/hosting-chain`).then((c) => setReach({ people: c.takeReaches, cut: c.takeCut })).catch(() => setReach({ people: [], cut: false })) }, [account.id])
  const below = reach?.people ?? null
  const name = first(account.name)
  const rank = role.name
  const an = anRank(rank)
  const owns = account.owns
  const names = (below ?? []).map((b) => first(b.name))
  const made = (below ?? []).every((b) => b.depth === 1)
  const count = names.length
  const listed = andList(names)
  const option = (value: 'keep' | 'demote', title: string, sub: string) => (
    <button type="button" role="radio" aria-checked={choice === value} onClick={() => setChoice(value)}
      className={`mt-2.5 flex w-full items-start gap-3 rounded-14 border px-4 py-3 text-left ${choice === value ? 'border-accent bg-accent-soft' : 'border-edge hover:bg-hover'}`}>
      <span className="mt-0.5"><ChoiceDot on={choice === value} /></span>
      <span><span className="block text-[15px] font-semibold">{title}</span><span className="block text-[13px] text-muted">{sub}</span></span>
    </button>
  )
  return (
    <Modal title={an ? t('Make {{name}} an {{rank}}?', { name, rank }) : t('Make {{name}} a {{rank}}?', { name, rank })} onClose={onClose} width={580}>
      <p className="text-[15px] leading-relaxed text-ink-soft">
        {/* Whole sentences side by side */}
        {[
          t('{{name}} won’t be able to make servers or host invites.', { name }),
          owns.length > 0 && t('{{servers}} stay {{name}}’s.', { servers: andList(owns), name, count: owns.length, defaultValue_one: '{{servers}} stays {{name}}’s.' }),
          t('{{name}}’s unused host invites stop making Hosts.', { name }),
        ].filter(Boolean).join(' ')}
      </p>
      <p className="mt-4 text-[15px] font-semibold">{made
        ? t('The {{count}} Hosts {{name}} made: {{names}}', { count, name, names: listed, defaultValue_one: 'The {{count}} Host {{name}} made: {{names}}' })
        : t('The {{count}} Hosts below {{name}}: {{names}}', { count, name, names: listed, defaultValue_one: 'The {{count}} Host below {{name}}: {{names}}' })}</p>
      {reach?.cut && <p className="mt-1 text-[13px] text-muted">{t('The list stops {{depth}} down: Hosts further down keep Host either way.', { depth: t(CHAIN_DEPTH_WORDS) })}</p>}
      <div role="radiogroup" aria-label={t('The Hosts they made')}>
        {option('keep', t('They keep Host'), t('Nothing changes for them. This is the default.'))}
        {option('demote', t('They become Users too'), t('Their servers stay theirs; they can’t make more.'))}
      </div>
      <div className="mt-6 flex flex-wrap justify-end gap-3">
        <button type="button" className={secondaryButton} onClick={onClose}>{t('Cancel')}</button>
        <button type="button" className={primaryButton} disabled={!below} onClick={() => onConfirm(choice)}>{an ? t('Make {{name}} an {{rank}}', { name, rank }) : t('Make {{name}} a {{rank}}', { name, rank })}</button>
      </div>
    </Modal>
  )
}
