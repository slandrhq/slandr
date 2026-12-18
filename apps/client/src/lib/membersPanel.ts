import { create } from 'zustand'

/**
 * Whether the members column is open beside a channel (0.9.12): remembered
 * on this device, across channels, servers and reloads. It opened again
 * every time a channel was arrived at, because each channel's view starts
 * afresh; now it's as it was last left. Closed until someone opens it
 * (0.9.13: it was open until closed; a device that never chose has nothing
 * stored, and that now means closed. A stored "open" is still open).
 *
 * A window too narrow for the column shows members as a sheet over the
 * chat instead: that one is opened for the moment and isn't remembered.
 */
const KEY = 'slandr.membersPanel'
const read = () => { try { return localStorage.getItem(KEY) === 'open' } catch { return false } }

export const useMembersPanel = create<{ open: boolean; set: (open: boolean) => void }>((set) => ({
  open: read(),
  set: (open) => {
    set({ open })
    try { localStorage.setItem(KEY, open ? 'open' : 'closed') } catch { /* private mode: for this visit only */ }
  },
}))

// Another tab on this device changed it.
if (typeof window !== 'undefined') window.addEventListener('storage', (e) => { if (e.key === KEY) useMembersPanel.setState({ open: read() }) })
