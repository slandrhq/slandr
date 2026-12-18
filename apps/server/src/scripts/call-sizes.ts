/**
 * node dist/scripts/call-sizes.js
 *
 * Puts the environment's call sizes (CALL_*, CAMERA_QUALITY, SCREEN_QUALITY, VOICE_QUALITY,
 * from deploy/.env) on the instance's settings, set up or not: what
 * deploy/voice.sh size runs after working out a new size. Prints what it set.
 *
 * node dist/scripts/call-sizes.js --swap CALL_CAMERAS_PER_SERVER=5:3 CALL_CAMERAS=25:15
 *
 * Moves each named limit from the first number to the second only where the instance still has the first (what the
 * scripts last set), and leaves one an Admin has set by hand (0.10.0 k11f: deploy/voice.sh meter on and off, which
 * make room for the video meter). Prints a line for each: `<KEY> set <n>`, `<KEY> already <n>` (there before, moved by
 * nothing) or `<KEY> kept <the instance's n>`.
 */
import { getDb } from '../db/index.js'
import { applyCallSizes, swapCallLimits } from '../lib/callSizes.js'

const args = process.argv.slice(2)
if (args[0] === '--swap') {
  try {
    const lines = await swapCallLimits(getDb(), args.slice(1))
    console.log(lines.join('\n'))
    process.exit(0)
  } catch (e) {
    console.error(e instanceof Error ? e.message : String(e))
    process.exit(2)
  }
}
const set = await applyCallSizes(getDb(), true)
const keys = Object.keys(set)
if (keys.length === 0) {
  console.error('No call sizes in the environment (CALL_PEOPLE_PER_SERVER and the rest): nothing changed.')
  process.exit(1)
}
console.log(keys.map((k) => `${k}=${(set as Record<string, unknown>)[k]}`).join(' '))
process.exit(0)
