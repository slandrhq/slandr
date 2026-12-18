// The Windows installer's pictures (0.9.18), from the brand kit: the header
// on the installer's pages (150 × 57) and the sidebar of its last page
// (164 × 314), as the 24-bit bitmaps NSIS takes. The mark and wordmark are
// the brand kit's (the S turned a quarter turn), in Plum, the default accent.
//
//   node apps/desktop/scripts/installer-art.mjs
//
// Writes apps/desktop/installer/installerHeader.bmp and installerSidebar.bmp
// (electron-builder.yml's nsis section names them). sharp comes from
// apps/server.
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const REPO = path.resolve(here, '../../..')
const BRAND = path.join(REPO, 'brand')
const OUT = path.resolve(here, '../installer')
const sharp = createRequire(path.join(REPO, 'apps/server/package.json'))('sharp')

const PLUM = '#7B1B4E'
// The page behind the installer's header is the system's window color: white
const WINDOW = '#FFFFFF'
const svg = (file) => readFileSync(path.join(BRAND, file), 'utf8')

/** An SVG drawn at a size, as a PNG buffer to lay onto a picture. */
const render = (source, width, height) => sharp(Buffer.from(source), { density: 600 }).resize(width, height, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } }).png().toBuffer()

/** 24-bit bitmap (bottom-up rows, BGR, each row padded to four bytes), from raw RGB. */
function bmp({ data, info }) {
  const { width, height, channels } = info
  const row = Math.ceil((width * 3) / 4) * 4
  const size = 54 + row * height
  const out = Buffer.alloc(size)
  out.write('BM', 0)
  out.writeUInt32LE(size, 2)
  out.writeUInt32LE(54, 10)
  out.writeUInt32LE(40, 14)
  out.writeInt32LE(width, 18)
  out.writeInt32LE(height, 22)
  out.writeUInt16LE(1, 26)
  out.writeUInt16LE(24, 28)
  out.writeUInt32LE(row * height, 34)
  out.writeInt32LE(2835, 38)
  out.writeInt32LE(2835, 42)
  for (let y = 0; y < height; y++) {
    const dst = 54 + (height - 1 - y) * row
    for (let x = 0; x < width; x++) {
      const src = (y * width + x) * channels
      out[dst + x * 3] = data[src + 2]
      out[dst + x * 3 + 1] = data[src + 1]
      out[dst + x * 3 + 2] = data[src]
    }
  }
  return out
}

async function picture(width, height, background, layers, file) {
  const raw = await sharp({ create: { width, height, channels: 3, background } })
    .composite(await Promise.all(layers.map(async (l) => ({ input: await render(l.svg, l.width, l.height), left: l.left, top: l.top }))))
    .removeAlpha().raw().toBuffer({ resolveWithObject: true })
  writeFileSync(path.join(OUT, file), bmp(raw))
  // --preview <folder>: a PNG of each, to look at
  const at = process.argv.indexOf('--preview')
  if (at > 0 && process.argv[at + 1]) await sharp(raw.data, { raw: raw.info }).png().toFile(path.join(process.argv[at + 1], file.replace(/\.bmp$/, '.png')))
  console.log('wrote', path.join(OUT, file))
}

mkdirSync(OUT, { recursive: true })

// The header: the lockup in Plum at the right, as the installer's pages put it (MUI_HEADERIMAGE_RIGHT)
const lockup = svg('plum/slandr-lockup-plum-light.svg')
const lockupHeight = 30
const lockupWidth = Math.round((lockupHeight * 618) / 180)
await picture(150, 57, WINDOW, [{ svg: lockup, width: lockupWidth, height: lockupHeight, left: 150 - lockupWidth - 10, top: Math.round((57 - lockupHeight) / 2) + 2 }], 'installerHeader.bmp')

// The sidebar: Plum, the mark in white with its S cut out, the wordmark under it
const mark = svg('mono/slandr-mark-white.svg')
const word = svg('mono/slandr-wordmark-white.svg')
const markSize = 72
const wordWidth = 104
const wordHeight = Math.round((wordWidth * 108) / 416.8)
await picture(164, 314, PLUM, [
  { svg: mark, width: markSize, height: markSize, left: Math.round((164 - markSize) / 2), top: 86 },
  { svg: word, width: wordWidth, height: wordHeight, left: Math.round((164 - wordWidth) / 2), top: 86 + markSize + 18 },
], 'installerSidebar.bmp')
