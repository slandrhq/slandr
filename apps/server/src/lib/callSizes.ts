import { eq, isNull, and } from 'drizzle-orm'
import { CALL_CHANNEL_PEOPLE_MAX, CALL_CHANNEL_PEOPLE_MIN, CALL_LIMIT_MAX, CALL_TALKING_MAX, CAMERA_STEPS, SCREEN_STEPS, VOICE_STEPS } from '@slandr/shared'
import { instanceSettings, type getDb } from '../db/index.js'

type Db = ReturnType<typeof getDb>

/**
 * The call sizes setup worked out for this machine (0.9.0), from deploy/.env
 * through the environment: the limits on one server's calls, on the whole
 * instance's, and the video and voice quality sent. They become the instance's
 * settings until first-run setup is done (so the Creator starts with the
 * right size), and again when deploy/voice.sh size applies a new one
 * (dist/scripts/call-sizes.js, with force). Admins change them any time in
 * Instance admin → Voice and video. Anything unset or not a number is left
 * as it is. People talking at once in one channel (0.9.18, part seven):
 * CALL_TALKING, with the cores it was worked out for (CALL_SIZED_CORES) and
 * the moment it's applied, which Instance admin shows. People in one call
 * (0.9.18, slice 7b): CALL_CHANNEL_PEOPLE, sized with it.
 */
export function callSizesFromEnv(env: NodeJS.ProcessEnv = process.env) {
  const limit = (key: string, min = 1, max = CALL_LIMIT_MAX) => {
    const n = Number(env[key])
    return env[key] && Number.isInteger(n) && n >= min && n <= max ? n : undefined
  }
  const camera = CAMERA_STEPS.find((s) => s.id === env.CAMERA_QUALITY)?.id
  const screen = SCREEN_STEPS.find((s) => s.id === env.SCREEN_QUALITY)?.id
  const voice = VOICE_STEPS.find((s) => s.id === env.VOICE_QUALITY)?.id
  const sizes = {
    callPeoplePerServer: limit('CALL_PEOPLE_PER_SERVER'),
    callCamerasPerServer: limit('CALL_CAMERAS_PER_SERVER'),
    callScreensPerServer: limit('CALL_SCREENS_PER_SERVER'),
    callPeople: limit('CALL_PEOPLE'),
    callCameras: limit('CALL_CAMERAS'),
    callScreens: limit('CALL_SCREENS'),
    cameraQuality: camera,
    screenQuality: screen,
    voiceQuality: voice,
    callTalking: limit('CALL_TALKING', 1, CALL_TALKING_MAX),
    callChannelPeople: limit('CALL_CHANNEL_PEOPLE', CALL_CHANNEL_PEOPLE_MIN, CALL_CHANNEL_PEOPLE_MAX),
    callTalkingSizedCores: env.CALL_SIZED_CORES && Number.isInteger(Number(env.CALL_SIZED_CORES)) && Number(env.CALL_SIZED_CORES) >= 1 ? Number(env.CALL_SIZED_CORES) : undefined,
  }
  return Object.fromEntries(Object.entries(sizes).filter(([, v]) => v !== undefined)) as Partial<typeof sizes>
}

/**
 * Put the environment's call sizes on the instance: before first-run setup
 * is done, or any time with `force`. Returns what was set.
 */
export async function applyCallSizes(db: Db, force = false) {
  const sizes = callSizesFromEnv()
  if (Object.keys(sizes).length === 0) return sizes
  const where = force ? eq(instanceSettings.id, 1) : and(eq(instanceSettings.id, 1), isNull(instanceSettings.setupCompletedAt))
  const [row] = await db.update(instanceSettings).set({ ...sizes, ...((sizes.callTalking !== undefined || sizes.callChannelPeople !== undefined) && { callTalkingSizedAt: new Date() }), updatedAt: new Date() }).where(where).returning({ id: instanceSettings.id })
  return row ? sizes : {}
}

/** The limits deploy/voice.sh meter on and off move (0.10.0 k11f): deploy/.env's names, the instance's columns */
export const SWAPPABLE = {
  CALL_CAMERAS_PER_SERVER: 'callCamerasPerServer',
  CALL_CAMERAS: 'callCameras',
  CALL_SCREENS_PER_SERVER: 'callScreensPerServer',
  CALL_SCREENS: 'callScreens',
} as const

/** `KEY=from:to` → { key, from, to }, or an error naming what's wrong */
export function parseSwap(arg: string): { key: keyof typeof SWAPPABLE; from: number; to: number } {
  const m = /^([A-Z_]+)=(\d{1,5}):(\d{1,5})$/.exec(arg)
  if (!m || !(m[1]! in SWAPPABLE)) throw new Error(`Not a limit to swap: ${arg} (${Object.keys(SWAPPABLE).join(', ')}, as KEY=from:to)`)
  const from = Number(m[2]), to = Number(m[3])
  if (from < 1 || to < 1 || from > CALL_LIMIT_MAX || to > CALL_LIMIT_MAX) throw new Error(`Out of range: ${arg} (1 to ${CALL_LIMIT_MAX})`)
  return { key: m[1] as keyof typeof SWAPPABLE, from, to }
}

/**
 * Each limit moved from `from` to `to` where the instance still has `from` (one statement each, so an Admin's change
 * between the read and the write is never overwritten): `<KEY> set <to>`; one already at `to`, `<KEY> already <to>`
 * (moved by nothing here, so deploy/voice.sh doesn't take it as its own); else `<KEY> kept <the instance's>`. `from`
 * and `to` the same only asks. Before first-run setup is done, the server's own start puts deploy/.env's numbers on the
 * instance (applyCallSizes) and nobody can have set one by hand, so one already at `to` there was the scripts' move:
 * `set`.
 */
export async function swapCallLimits(db: Db, args: readonly string[]): Promise<string[]> {
  const swaps = args.map(parseSwap)
  const lines: string[] = []
  for (const { key, from, to } of swaps) {
    const col = instanceSettings[SWAPPABLE[key]]
    if (from !== to) {
      const [moved] = await db.update(instanceSettings).set({ [SWAPPABLE[key]]: to, updatedAt: new Date() }).where(and(eq(instanceSettings.id, 1), eq(col, from))).returning({ id: instanceSettings.id })
      if (moved) { lines.push(`${key} set ${to}`); continue }
    }
    const [row] = await db.select({ n: col, setupDone: instanceSettings.setupCompletedAt }).from(instanceSettings).where(eq(instanceSettings.id, 1)).limit(1)
    if (row?.n === to) lines.push(`${key} ${from !== to && !row.setupDone ? 'set' : 'already'} ${to}`)
    else lines.push(`${key} kept ${row?.n ?? 'none'}`)
  }
  return lines
}
