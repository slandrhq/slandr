import { useEffect } from 'react'
import { create } from 'zustand'

/**
 * Whether the page on screen has a header Media button (0.9.20): a channel's header has one (or has it in its More),
 * and then the server menu on a computer leaves Media out; on a page without one (a voice channel, a stage, Events,
 * Media itself, a server with only voice channels) the menu has it, so there is always a way there, never two.
 */
const useHeadMedia = create<{ shown: number }>(() => ({ shown: 0 }))

/** Said by a header while it draws a Media button (components/layout/SidePanel's HeadTools) */
export function useHeadMediaShown(on: boolean) {
  useEffect(() => {
    if (!on) return
    useHeadMedia.setState((s) => ({ shown: s.shown + 1 }))
    return () => useHeadMedia.setState((s) => ({ shown: s.shown - 1 }))
  }, [on])
}

/** Whether a header on screen has Media now */
export const useHeadHasMedia = () => useHeadMedia((s) => s.shown > 0)
