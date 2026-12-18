import { tk } from '@slandr/shared'
import { useE2eeStore } from '../../stores/e2eeStore'

/**
 * Whether an encrypted conversation's call is paused on this device (0.10.0 E3-4): its tree holds sends (`held`), or a
 * device the roster dropped is still in its group (`removing` from the moment a sync sees it, `rosterBehind` while its
 * removal can't go through). callKeys.ts mutes what the call sends meanwhile. Kept apart from callKeys.ts, so the call bar
 * can say so without loading the call's code.
 */
export const pauses = (c: { held?: boolean; rosterBehind?: boolean; removing?: boolean } | undefined) => !!(c?.held || c?.rosterBehind || c?.removing)

/** (fix round 2, R2-S3: the call says why while it's paused) Whether this device has paused the conversation's call */
export const useCallPaused = (channelId: string) => useE2eeStore((s) => pauses(s.conversations[channelId]))

/** The words a paused call shows, in the call bar and on the call page (fix round 2, R2-S3) */
export const CALL_PAUSED = tk('Your mic, camera and screen are paused while this device updates the conversation’s keys.')
