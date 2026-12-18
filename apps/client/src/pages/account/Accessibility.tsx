import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { tk } from '@slandr/shared'
import type { MotionSetting } from '@slandr/shared'
import { onDevice } from '../../lib/devicePrefs'
import { authClient } from '../../lib/auth-client'
import { saveAppearanceOnDevice, useAppearance } from '../../lib/appearance'
import { useAuthStore } from '../../stores/authStore'
import { Switch } from '../../components/ui/Switch'
import { choiceInput } from '../../components/ui/Choice'
import { useMotion } from '../../lib/media'
import { PageHeader, sectionHeading } from '../../components/layout/SettingsPage'

// How much moves (0.9.13). Calm keeps fades and drops slides; Off is what a device's reduce-motion setting asks for
export const MOTIONS: { id: MotionSetting; label: string; note: string }[] = [
  { id: 'full', label: tk('Full'), note: tk('Things slide in and settle.') },
  { id: 'calm', label: tk('Calm'), note: tk('Things fade in and out; nothing slides across the screen.') },
  { id: 'off', label: tk('Off'), note: tk('Things appear and disappear. What a device’s reduce-motion setting asks for.') },
]

/**
 * Your account → Accessibility (0.9.13): how much the app moves, and what it
 * tells a screen reader. Motion came here from Appearance, as it was; it is
 * saved where the rest of your look is (the account, or this computer in the
 * desktop app). Spoken updates is always the account's.
 */
export function AccessibilitySettings() {
  const { t } = useTranslation()
  const appearance = useAppearance()
  const updateUser = useAuthStore((s) => s.updateUser)
  const [error, setError] = useState('')
  // What the page wears: the choice, or the device's setting while there is none (it can change while the page is open)
  const motion = useMotion()
  const chooseMotion = async (next: MotionSetting) => {
    // The desktop app keeps the look on this computer (0.9.7)
    if (onDevice) { await saveAppearanceOnDevice({ motion: next }); return }
    const before = appearance.motion
    updateUser({ motion: next }) // applies it right away
    setError('')
    const res = await authClient.updateUser({ motion: next } as Parameters<typeof authClient.updateUser>[0])
    if (res.error) {
      updateUser({ motion: before })
      setError(t("That didn't save. Try again."))
    }
  }
  // Spoken updates (0.9.13): a screen reader hears each new message in the channel being read
  const speaks = useAuthStore((s) => s.user?.speakMessages !== false)
  const setSpeaks = async (speakMessages: boolean) => {
    updateUser({ speakMessages })
    setError('')
    const res = await authClient.updateUser({ speakMessages } as Parameters<typeof authClient.updateUser>[0])
    if (res.error) { updateUser({ speakMessages: !speakMessages }); setError(t("That didn't save. Try again.")) }
  }

  return (
    <div className="flow-2">
      <PageHeader title={t('Accessibility')} sub={onDevice ? t('How much Slandr moves, kept on this computer, and what it tells a screen reader, saved to your account.') : t('How much Slandr moves and what it tells a screen reader. Saved to your account, so it follows you to every device.')} />
      {error && <p role="alert" className="mb-4 text-sm text-danger">{error}</p>}

      <section>
        <h2 id="motion-label" className={`mb-1 ${sectionHeading}`}>{t('Motion')}</h2>
        <p id="motion-about" className="mb-3 text-[13px] text-muted">{t('How much moves as things open, close and arrive.')}</p>
        <div role="radiogroup" aria-labelledby="motion-label" aria-describedby="motion-about" className="flex flex-col gap-2">
          {MOTIONS.map((m) => (
            <label key={m.id} className={`flex min-h-11 cursor-pointer items-start gap-3 rounded-xl border px-3.5 py-2.5 ${motion === m.id ? 'border-accent bg-accent-soft' : 'border-edge bg-panel hover:bg-hover'}`}>
              <input type="radio" name="motion" checked={motion === m.id} onChange={() => void chooseMotion(m.id)} className={`mt-px ${choiceInput}`} />
              <span className="min-w-0">
                <span className="block text-[15px] font-semibold">{t(m.label)}</span>
                <span className={`block text-[13px] leading-snug ${motion === m.id ? 'text-ink-soft' : 'text-muted'}`}>{t(m.note)}</span>
              </span>
            </label>
          ))}
        </div>
        <p className="mt-2.5 text-[13px] text-muted">
          {appearance.motion === null
            ? (motion === 'off'
              ? t('Following your device’s reduce-motion setting, which is on, until you choose here.')
              : t('Following your device’s reduce-motion setting, which is off, until you choose here.'))
            : t('Your choice here is used whatever your device’s reduce-motion setting says.')}
          {' '}{t('In a call, the ring around whoever is talking stays lit in every one of these; with Off it stops breathing.')}
        </p>
      </section>

      <section className="mt-7 flex items-start justify-between gap-5 border-t border-line pt-7">
        <div>
          <h2 id="spoken-label" className={sectionHeading}>{t('Spoken updates')}</h2>
          <p className="mt-1 text-[13px] text-muted">{t('A screen reader reads each new message in the channel you’re reading. Mentions, direct messages, who joins your call and notices are read either way.')}</p>
        </div>
        <Switch labelledBy="spoken-label" on={speaks} onChange={(on) => void setSpeaks(on)} />
      </section>
    </div>
  )
}
