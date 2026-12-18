import { create } from 'zustand'
import type { Onboarding, OnboardingMe } from '@slandr/shared'
import { api } from '../lib/api'

// Server onboarding (0.7.3): each server's welcome, rules, roles to pick and
// channels to start in, and where you stand with it, loaded per server.

export interface ServerOnboarding { onboarding: Onboarding; me: OnboardingMe }

interface OnboardingState {
  byServer: Record<string, ServerOnboarding>
  load: (serverId: string) => Promise<ServerOnboarding | null>
  set: (serverId: string, value: ServerOnboarding) => void
  setMe: (serverId: string, me: OnboardingMe) => void
}

export const useOnboardingStore = create<OnboardingState>((set, get) => ({
  byServer: {},
  load: async (serverId) => {
    const res = await api.get<ServerOnboarding>(`/api/servers/${serverId}/onboarding`).catch(() => null)
    if (res) get().set(serverId, res)
    return res
  },
  set: (serverId, value) => set((s) => ({ byServer: { ...s.byServer, [serverId]: value } })),
  setMe: (serverId, me) => set((s) => (s.byServer[serverId] ? { byServer: { ...s.byServer, [serverId]: { ...s.byServer[serverId], me } } } : s)),
}))

/** Whether a server's onboarding has anything in it to show. */
export const hasContent = (o: Onboarding) => !!(o.welcome.trim() || o.rules.trim() || o.roles.length || o.channels.length)

/** Welcome and rules has news for you (a dot): a change editors let everyone know about, unread. */
export const rulesUpdated = (v: ServerOnboarding | undefined) =>
  !!v && v.onboarding.enabled && !!v.onboarding.rulesNewsAt && (!v.me.rulesSeenAt || new Date(v.me.rulesSeenAt) < new Date(v.onboarding.rulesNewsAt))

export const showsWelcome = (v: ServerOnboarding | undefined) => !!v && v.onboarding.enabled && hasContent(v.onboarding)
