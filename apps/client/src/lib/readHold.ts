// Mark unread (0.9.18): a channel or conversation you marked unread while it's on screen stays unread until you
// open it again. Kept apart from readState so the stores can ask without importing it (it imports them).
const held = new Set<string>()

/** Marked unread here: what arrives, and the tab coming back into view, don't read it. */
export const hold = (channelId: string) => { held.add(channelId) }
export const isHeld = (channelId: string) => held.has(channelId)
/** Gone from the screen (or opened afresh): reading counts again. */
export const release = (channelId: string) => { held.delete(channelId) }
export const releaseAll = () => held.clear()
