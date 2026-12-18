import { useEffect, useState } from 'react'
import { desktop, type UpdateState } from './desktop'

/** The desktop app's update state (0.9.7), live. Null in a browser. */
export function useUpdateState(): UpdateState | null {
  const [state, setState] = useState<UpdateState | null>(null)
  useEffect(() => {
    if (!desktop) return
    void desktop.updates.get().then(setState)
    return desktop.updates.onState(setState)
  }, [])
  return state
}
