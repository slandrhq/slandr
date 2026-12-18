import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ApiError } from '../../lib/api'
import { useGifStore } from '../../stores/gifStore'
import { AnimImg } from '../ui/AnimImg'

const KLIPY_MARK = 'GIF · KLIPY' // i18n-english: names (GIF, Klipy)
const GIF_MARK = 'GIF' // i18n-english: a name

/**
 * A GIF sent from the picker (0.7.7), shown as the GIF. One stored here can
 * be saved to your GIFs with its star; Klipy's can't (its terms), and load
 * from Klipy, only while Klipy is on here (gifOf), telling it no page address
 * (0.10.0, S96).
 */
export function MessageGif({ url, klipy }: { url: string; klipy: boolean }) {
  const { t } = useTranslation()
  const mine = useGifStore((s) => s.mine)
  const save = useGifStore((s) => s.save)
  const [note, setNote] = useState('')
  const saved = !!mine?.some((g) => g.source === url)
  const star = async () => {
    if (saved) return
    try { await save({ url }); setNote(t('Saved to your GIFs')) } catch (err) { setNote(err instanceof ApiError ? err.message : t('That didn’t save.')) }
    setTimeout(() => setNote(''), 2500)
  }
  return (
    <div className="group/gif relative mt-1 inline-block max-w-full">
      {/* referrerPolicy before src: WebKit starts the request when src is set, with the policy it has then */}
      {klipy
        ? <img referrerPolicy="no-referrer" src={url} alt={t('GIF from Klipy')} loading="lazy" className="block max-h-[300px] max-w-[min(100%,360px)] rounded-xl" />
        : <AnimImg src={url} alt={GIF_MARK} className="block max-h-[300px] max-w-[min(100%,360px)] rounded-xl" />}
      <span className="pointer-events-none absolute bottom-2 left-2 rounded-md bg-black/60 px-1.5 py-0.5 text-[11px] font-bold text-white">{klipy ? KLIPY_MARK : GIF_MARK}</span>
      {!klipy && (
        <button type="button" onClick={() => void star()} aria-pressed={saved} aria-label={saved ? t('Saved to your GIFs') : t('Save to your GIFs')} title={saved ? t('Saved to your GIFs') : t('Save to your GIFs')}
          className={`absolute right-2 top-2 h-10 w-10 items-center justify-center rounded-pill bg-black/60 ${saved ? 'flex text-warn' : 'hidden text-white group-hover/gif:flex focus-visible:flex'}`}>
          <svg width="20" height="20" viewBox="0 0 24 24" fill={saved ? 'currentColor' : 'none'} stroke="currentColor" strokeWidth="2" strokeLinejoin="round" aria-hidden="true"><path d="M12 3l2.6 5.6 6.1.7-4.5 4.2 1.2 6L12 16.6 6.6 19.5l1.2-6-4.5-4.2 6.1-.7z" /></svg>
        </button>
      )}
      {note && <span role="status" className="absolute right-2 top-14 whitespace-nowrap rounded-lg bg-ink px-2.5 py-1 text-[13px] font-semibold text-paper">{note}</span>}
    </div>
  )
}
