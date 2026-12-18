// Image scanning (0.9.12): a place to plug in, and nothing more. Slandr
// ships no scanner. A module (modules/index.ts) adds one with
// `images.scan(...)`: it is shown each picture uploaded to a server channel
// before the picture can be posted, and answers pass, hold or refuse. A video
// (0.9.18) is shown by its cover frame alone, marked videoCover: the rest of
// the video is never shown to it.
//   pass:   as if no scanner were there
//   hold:   the message that carries it waits for a moderator, like one a filter holds
//   refuse: the upload is turned away
// Encrypted conversations are never shown to a scanner: the server can't read them.

export type ImageVerdict = 'pass' | 'hold' | 'refuse'

export interface ScannedImage {
  /** The picture as stored: re-encoded, with no location or camera data */
  data: Buffer
  contentType: string
  width: number | null
  height: number | null
  /** A video's cover frame (0.9.18), WebP, standing for the whole video: the rest of it isn't scanned */
  videoCover?: boolean
  uploaderId: string
  channelId: string
  serverId: string
}

export type ImageScanner = (image: ScannedImage) => Promise<ImageVerdict> | ImageVerdict

const scanners: { name: string; scan: ImageScanner }[] = []

/** Add a scanner (a module's). Returns a function that removes it. */
export function scanImagesWith(name: string, scan: ImageScanner) {
  const entry = { name, scan }
  scanners.push(entry)
  return () => {
    const i = scanners.indexOf(entry)
    if (i >= 0) scanners.splice(i, 1)
  }
}

/** The scanners installed, by name: Instance admin says whether one is there. */
export const imageScanners = () => scanners.map((s) => s.name)

const STRICT: Record<ImageVerdict, number> = { pass: 0, hold: 1, refuse: 2 }

/**
 * What the scanners make of a picture: the strictest answer. A scanner that
 * fails is passed over and logged, so a broken scanner doesn't stop every
 * upload; an instance that would rather stop them makes its scanner answer
 * 'refuse' when it can't decide.
 */
export async function scanImage(image: ScannedImage, log?: { warn: (o: object, m: string) => void }): Promise<ImageVerdict> {
  let worst: ImageVerdict = 'pass'
  for (const s of scanners) {
    try {
      const v = await s.scan(image)
      if (v in STRICT && STRICT[v] > STRICT[worst]) worst = v
    } catch (err) {
      log?.warn({ err, scanner: s.name }, 'an image scanner failed; the picture passes')
    }
  }
  return worst
}
