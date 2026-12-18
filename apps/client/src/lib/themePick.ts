import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { create } from 'zustand'
import type { Accent, Theme, ThemeFile } from '@slandr/shared'
import { api } from './api'
import { authClient } from './auth-client'
import { canDrawTheme, saveAppearanceOnDevice, tooNewTheme, tryTheme, useAppearance, wearInstanceThemeOnDevice } from './appearance'
import { onDevice } from './devicePrefs'
import { useAuthStore } from '../stores/authStore'
import { useInstanceStore } from '../stores/instanceStore'

/** A theme an Admin installed for everyone here (0.9.2). */
export interface OfferedTheme { id: string; name: string; author: string | null; theme: ThemeFile }

// The instance's themes, kept (0.9.13): Home's card and Appearance read the same list, so a visit to either
// doesn't draw the card short and then grow it when the answer lands. Asked for again on every visit, as each
// did before, with the last list on screen meanwhile: a theme an Admin installed or removed since is there, or
// gone, without a reload. In the order the Admin set (0.9.14), which the server answers in.
const useOffered = create<{ themes: OfferedTheme[] | null }>(() => ({ themes: null }))
let asking = false
let askAgain = false
// How many places show the list now, and the tries since the last answer (0.9.18)
let showing = 0
let tries = 0
function ask() {
  if (asking) { askAgain = true; return }
  asking = true
  api.get<{ themes: OfferedTheme[] }>('/api/themes')
    .then((r) => { tries = 0; useOffered.setState({ themes: r.themes }) })
    .catch(() => {
      if (!useOffered.getState().themes) useOffered.setState({ themes: [] })
      // A request cut off (WebKit's "access control checks") or a moment's outage isn't "none installed": asked
      // again 1, 2 and 4 s later while something shows the list (it was asked again only on the next visit)
      if (tries < 3) setTimeout(() => { if (showing > 0) ask() }, 1000 * 2 ** tries++)
    })
    .finally(() => { asking = false; if (askAgain) { askAgain = false; ask() } })
}
export function useOfferedThemes(): OfferedTheme[] | null {
  const themes = useOffered((s) => s.themes)
  useEffect(() => {
    showing++
    // A new visit tries again from the start, whatever an earlier one ran out of
    tries = 0
    ask()
    return () => { showing-- }
  }, [])
  return themes
}
/** What the instance offers changed (themes:changed, 0.9.14), or the socket is back: asked again if anything shows it. */
export function refreshOfferedThemes() {
  if (useOffered.getState().themes) ask()
}

/**
 * Putting a theme on (0.9.13: one place for what Home's theme switch and
 * Appearance each did). A built-in theme or your own file is saved to the
 * account with the rest of Appearance; one of the instance's is worn through
 * its own request. Either applies at once and comes back if saving fails.
 * In the desktop app the look is kept on this computer (0.9.7), not on the
 * account. Picking a theme ends a theme file's trial, the one already on included.
 */
export function useThemePick() {
  // (its words drawn again when the language changes)
  const { t } = useTranslation()
  const appearance = useAppearance()
  const user = useAuthStore((s) => s.user)!
  const updateUser = useAuthStore((s) => s.updateUser)
  const instanceName = useInstanceStore((s) => s.info?.name) ?? t('this instance')
  const offered = useOfferedThemes()
  const [error, setError] = useState('')

  const choose = async (change: { theme?: Theme; accent?: Accent; accentOverTheme?: boolean }) => {
    if ('theme' in change) tryTheme(null)
    if (onDevice) { await saveAppearanceOnDevice(change); return }
    const before = { theme: appearance.theme, accent: appearance.accent, accentOverTheme: appearance.accentOverTheme }
    updateUser(change) // applies it right away
    setError('')
    const res = await authClient.updateUser(change as Parameters<typeof authClient.updateUser>[0])
    if (res.error) {
      updateUser(before)
      setError(t("That didn't save. Try again."))
    }
  }
  const wear = async (id: string, theme: ThemeFile) => {
    if (!canDrawTheme(theme)) return setError(tooNewTheme(theme.name))
    tryTheme(null)
    setError('')
    // In the desktop app it's kept for this instance alone: an instance's theme doesn't go with you to another.
    if (onDevice) { await wearInstanceThemeOnDevice(theme); return }
    const before = { theme: user.theme, customTheme: user.customTheme }
    updateUser({ theme: 'custom', customTheme: JSON.stringify(theme) })
    try {
      await api.put('/api/users/me/instance-theme', { id })
    } catch {
      updateUser(before)
      setError(t("That didn't save. Try again."))
    }
  }
  const list = offered ?? []
  // Your theme file, unless what you're wearing is one of the instance's.
  const ownFile = appearance.custom && !list.some((t) => t.id === appearance.custom?.package) ? appearance.custom : null
  const sharedAuthor = list.length > 0 && list.every((t) => t.author === list[0].author) ? list[0].author : null
  return {
    appearance, error, setError, choose, wear, ownFile,
    offered: list, offeredLoaded: offered !== null,
    /** "From kestrel.lan, by Mara": the heading over the instance's themes. */
    from: sharedAuthor ? t('From {{instance}}, by {{author}}', { instance: instanceName, author: sharedAuthor }) : t('From {{instance}}', { instance: instanceName }),
    /** The note under one of the instance's themes when they don't share an author. */
    noteFor: (theme: OfferedTheme) => (sharedAuthor ? '' : theme.author ? t('By {{author}}', { author: theme.author }) : t('Installed on {{instance}}', { instance: instanceName })),
    /** Whether this one of the instance's is on. */
    wearing: (t: OfferedTheme) => appearance.theme === 'custom' && appearance.custom?.package === t.id,
  }
}
