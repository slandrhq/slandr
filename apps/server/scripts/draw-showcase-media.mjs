// Draws Slandr Tour's pictures (0.9.19) into apps/server/showcase/slandr-tour/media/ as SVG: the banner, the two
// server emoji and the #highlights and #handbook pictures of the made-up Quillmoor Esports Club. Drawn from a fixed
// seed in a fixed order, as seed-content.mjs draws Test Grounds' pictures, so a second run writes the same files.
// The seed tool (src/scripts/showcase.ts) turns each into a PNG with sharp as it uploads it; text is set in DejaVu,
// which the server's image carries.
//
//   node apps/server/scripts/draw-showcase-media.mjs        write them (the files are committed)
//   node apps/server/scripts/draw-showcase-media.mjs --png  also PNG copies beside them in a folder of your choice:
//                                                           --png <folder>, to look at them
import { mkdirSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const OUT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../showcase/slandr-tour/media')

let s = 20261026
const rnd = () => ((s = (s * 1103515245 + 12345) % 2147483648) / 2147483648)
const pick = (a) => a[Math.floor(rnd() * a.length)]
const f = (n) => Number(n.toFixed(1))
const svg = (w, h, body) => `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">\n${body}\n</svg>\n`
const sans = 'font-family="DejaVu Sans, Verdana, sans-serif"'
const serif = 'font-family="DejaVu Serif, Georgia, serif"'

// The club's colours: parchment, ink, Quillmoor blue, rust, moss
const C = { paper: '#efe6d2', paper2: '#e4d7bb', ink: '#2b2620', blue: '#1d5f86', blue2: '#2f7fae', rust: '#b4532a', moss: '#5d7a3a', gold: '#d9a441', cream: '#fbf6ea' }

/** The owl on the club's crest: a round body, two ear tufts, big eyes and a quill across it */
function owl(cx, cy, r, body = C.blue, face = C.cream) {
  return `<g>
  <path d="M${f(cx - r * 0.78)} ${f(cy - r * 0.55)} L${f(cx - r * 0.55)} ${f(cy - r * 1.05)} L${f(cx - r * 0.2)} ${f(cy - r * 0.72)} Z" fill="${body}"/>
  <path d="M${f(cx + r * 0.78)} ${f(cy - r * 0.55)} L${f(cx + r * 0.55)} ${f(cy - r * 1.05)} L${f(cx + r * 0.2)} ${f(cy - r * 0.72)} Z" fill="${body}"/>
  <ellipse cx="${cx}" cy="${cy}" rx="${f(r * 0.85)}" ry="${f(r)}" fill="${body}"/>
  <circle cx="${f(cx - r * 0.34)}" cy="${f(cy - r * 0.22)}" r="${f(r * 0.3)}" fill="${face}"/>
  <circle cx="${f(cx + r * 0.34)}" cy="${f(cy - r * 0.22)}" r="${f(r * 0.3)}" fill="${face}"/>
  <circle cx="${f(cx - r * 0.34)}" cy="${f(cy - r * 0.2)}" r="${f(r * 0.13)}" fill="${C.ink}"/>
  <circle cx="${f(cx + r * 0.34)}" cy="${f(cy - r * 0.2)}" r="${f(r * 0.13)}" fill="${C.ink}"/>
  <path d="M${cx} ${f(cy - r * 0.02)} L${f(cx - r * 0.1)} ${f(cy + r * 0.14)} L${f(cx + r * 0.1)} ${f(cy + r * 0.14)} Z" fill="${C.gold}"/>
  <ellipse cx="${f(cx + r * 0.08)}" cy="${f(cy + r * 0.55)}" rx="${f(r * 0.5)}" ry="${f(r * 0.13)}" fill="${face}" transform="rotate(-38 ${f(cx + r * 0.08)} ${f(cy + r * 0.55)})"/>
  <path d="M${f(cx - r * 0.38)} ${f(cy + r * 0.92)} L${f(cx + r * 0.46)} ${f(cy + r * 0.24)}" stroke="${C.gold}" stroke-width="${f(r * 0.05)}" stroke-linecap="round"/>
</g>`
}

function banner() {
  const w = 1500, h = 500
  let out = `<rect width="${w}" height="${h}" fill="${C.paper}"/>`
  // Faint ruled lines, like a page of the handbook
  for (let y = 40; y < h; y += 36) out += `<line x1="0" y1="${y}" x2="${w}" y2="${y}" stroke="${C.paper2}" stroke-width="2"/>`
  out += `<rect x="0" y="0" width="${w}" height="14" fill="${C.blue}"/><rect x="0" y="${h - 14}" width="${w}" height="14" fill="${C.rust}"/>`
  out += owl(250, 255, 130)
  out += `<text x="460" y="225" ${serif} font-weight="700" font-size="104" fill="${C.ink}">Slandr Tour</text>`
  out += `<text x="464" y="300" ${sans} font-size="38" fill="${C.blue}">A made-up esports club, a channel per feature</text>`
  out += `<text x="464" y="360" ${sans} font-size="28" fill="${C.rust}">The Quillmoor Esports Club · Quillmoor University (made up)</text>`
  return svg(w, h, out)
}

function emojiOwl() {
  return svg(128, 128, `<circle cx="64" cy="64" r="62" fill="${C.gold}"/>${owl(64, 70, 42)}`)
}

function emojiGg() {
  return svg(128, 128, `<rect x="4" y="4" width="120" height="120" rx="28" fill="${C.moss}"/>
<text x="64" y="66" dy=".35em" text-anchor="middle" ${sans} font-weight="700" font-size="60" fill="${C.cream}">gg</text>`)
}

/** A still from a match clip: the screen's frame, a top-down arena in flat colours, five dots and a timer */
function matchStill() {
  const w = 1280, h = 720
  let out = `<rect width="${w}" height="${h}" fill="#1c2430"/>`
  for (let i = 0; i < 14; i++) out += `<rect x="${f(rnd() * w)}" y="${f(rnd() * h)}" width="${f(60 + rnd() * 220)}" height="${f(40 + rnd() * 160)}" fill="${pick(['#273244', '#2e3b50', '#24303f'])}" rx="6"/>`
  out += `<path d="M0 ${h * 0.62} C ${w * 0.3} ${h * 0.5}, ${w * 0.6} ${h * 0.78}, ${w} ${h * 0.6}" stroke="#2f6f8f" stroke-width="54" fill="none" opacity=".8"/>`
  const team = [[0.62, 0.38], [0.7, 0.45], [0.58, 0.52]]
  for (const [x, y] of team) out += `<circle cx="${f(w * x)}" cy="${f(h * y)}" r="16" fill="#e06c4c" stroke="#fff" stroke-width="3"/>`
  out += `<circle cx="${f(w * 0.46)}" cy="${f(h * 0.44)}" r="18" fill="${C.gold}" stroke="#fff" stroke-width="4"/>`
  out += `<path d="M${f(w * 0.46)} ${f(h * 0.44)} L${f(w * 0.62)} ${f(h * 0.38)} M${f(w * 0.46)} ${f(h * 0.44)} L${f(w * 0.58)} ${f(h * 0.52)}" stroke="${C.gold}" stroke-width="3" stroke-dasharray="10 8"/>`
  out += `<rect x="${w / 2 - 110}" y="24" width="220" height="56" rx="12" fill="#0f141b" opacity=".85"/>`
  out += `<text x="${w / 2}" y="52" dy=".35em" text-anchor="middle" ${sans} font-weight="700" font-size="30" fill="#fff">0:07  ·  1 v 3</text>`
  out += `<rect x="0" y="${h - 60}" width="${w}" height="60" fill="#0f141b" opacity=".75"/>`
  out += `<text x="28" y="${h - 30}" dy=".35em" ${sans} font-size="24" fill="#cfd8e3">QUILLMOOR  12  ·  9  VISITORS   —   map 3, round 21</text>`
  return svg(w, h, out)
}

/** The club fair's table: a banner on the front, a screen, a controller and a stack of sign-up sheets */
function clubFair() {
  const w = 1200, h = 800
  let out = `<rect width="${w}" height="${h}" fill="#d9cdb4"/><rect y="${h * 0.62}" width="${w}" height="${h * 0.38}" fill="#b9a47f"/>`
  for (let i = 0; i < 9; i++) out += `<rect x="${i * 140 - 20}" y="40" width="110" height="${f(160 + rnd() * 120)}" rx="8" fill="${pick(['#c8b896', '#cdbf9f', '#c2b18c'])}"/>`
  out += `<rect x="200" y="300" width="800" height="40" fill="${C.ink}"/><rect x="230" y="340" width="740" height="250" fill="${C.blue}"/>`
  out += `<text x="600" y="430" text-anchor="middle" ${serif} font-weight="700" font-size="56" fill="${C.cream}">Quillmoor Esports</text>`
  out += `<text x="600" y="495" text-anchor="middle" ${sans} font-size="30" fill="${C.cream}">Join the club · all levels</text>`
  out += `<rect x="470" y="150" width="260" height="150" rx="10" fill="#1c2430"/><rect x="484" y="164" width="232" height="122" fill="#2f6f8f"/>`
  out += owl(600, 228, 40, C.cream, C.blue)
  out += `<rect x="280" y="262" width="120" height="38" rx="19" fill="#3b3f46"/><circle cx="305" cy="281" r="9" fill="#e06c4c"/><circle cx="375" cy="281" r="9" fill="#8fbf5a"/>`
  for (let i = 0; i < 4; i++) out += `<rect x="${800 + i * 3}" y="${246 - i * 6}" width="140" height="54" fill="${C.cream}" stroke="#bfb08e"/>`
  out += `<text x="872" y="230" text-anchor="middle" ${sans} font-size="18" fill="${C.ink}">SIGN-UPS</text>`
  return svg(w, h, out)
}

/** The river map from above: water, the north and south bridges, the mill and the yard, with the call names */
function riverMap() {
  const w = 1200, h = 900
  let out = `<rect width="${w}" height="${h}" fill="#e8dfc8"/>`
  for (let x = 0; x < w; x += 60) out += `<line x1="${x}" y1="0" x2="${x}" y2="${h}" stroke="#ddd2b6" stroke-width="2"/>`
  for (let y = 0; y < h; y += 60) out += `<line x1="0" y1="${y}" x2="${w}" y2="${y}" stroke="#ddd2b6" stroke-width="2"/>`
  out += `<path d="M560 0 C 520 200, 700 330, 610 470 S 520 760, 640 900" stroke="${C.blue2}" stroke-width="110" fill="none" opacity=".85"/>`
  const label = (x, y, t, fill = C.ink) => `<text x="${x}" y="${y}" text-anchor="middle" ${sans} font-weight="700" font-size="30" fill="${fill}">${t}</text>`
  out += `<rect x="470" y="205" width="240" height="44" fill="#8a6a45" transform="rotate(-8 590 227)"/>` + label(590, 190, 'North bridge')
  out += `<rect x="470" y="640" width="240" height="44" fill="#8a6a45" transform="rotate(6 590 662)"/>` + label(590, 740, 'South bridge')
  out += `<rect x="170" y="330" width="230" height="170" fill="${C.rust}"/>` + label(285, 425, 'Mill', C.cream)
  out += `<rect x="820" y="420" width="260" height="230" fill="none" stroke="${C.moss}" stroke-width="10" stroke-dasharray="18 12"/>` + label(950, 545, 'Yard', C.moss)
  out += `<path d="M180 640 h40 v30 h40 v30 h40 v30 h40" stroke="${C.ink}" stroke-width="10" fill="none"/>` + label(270, 790, 'Long stairs')
  out += `<path d="M880 170 h36 v28 h36 v28" stroke="${C.ink}" stroke-width="10" fill="none"/>` + label(930, 270, 'Short stairs')
  out += `<circle cx="120" cy="120" r="48" fill="${C.cream}" stroke="${C.ink}" stroke-width="4"/><text x="120" y="120" dy=".35em" text-anchor="middle" ${serif} font-weight="700" font-size="40" fill="${C.ink}">N</text>`
  return svg(w, h, out)
}

/** The library's third floor at night: tall windows, a row of desks under lamps */
function studyHall() {
  const w = 1200, h = 800
  let out = `<rect width="${w}" height="${h}" fill="#3a3328"/><rect y="${h * 0.66}" width="${w}" height="${h * 0.34}" fill="#5a4630"/>`
  for (let i = 0; i < 4; i++) {
    const x = 90 + i * 280
    out += `<rect x="${x}" y="70" width="180" height="330" rx="90" fill="#1c2638"/><rect x="${x + 86}" y="70" width="8" height="330" fill="#3a3328"/><rect x="${x}" y="230" width="180" height="8" fill="#3a3328"/>`
    for (let k = 0; k < 6; k++) out += `<circle cx="${f(x + 20 + rnd() * 140)}" cy="${f(100 + rnd() * 120)}" r="${f(1.5 + rnd() * 2)}" fill="#fff" opacity=".7"/>`
  }
  for (let i = 0; i < 5; i++) {
    const x = 80 + i * 220
    out += `<ellipse cx="${x + 80}" cy="520" rx="150" ry="70" fill="#f6d27a" opacity=".16"/>`
    out += `<rect x="${x}" y="520" width="170" height="20" fill="#7a5a36"/><rect x="${x + 10}" y="540" width="12" height="90" fill="#6a4c2c"/><rect x="${x + 148}" y="540" width="12" height="90" fill="#6a4c2c"/>`
    out += `<path d="M${x + 120} 520 v-60 l-30 -20" stroke="#2a2a2a" stroke-width="6" fill="none"/><path d="M${x + 70} 452 l40 -16 l12 26 Z" fill="${C.moss}"/>`
    out += `<rect x="${x + 30}" y="498" width="${f(50 + rnd() * 20)}" height="22" fill="${pick([C.cream, '#d8e6f0', '#f0d8cc'])}"/>`
  }
  return svg(w, h, out)
}

/** The winter league's poster: big type on Quillmoor blue */
function leaguePoster() {
  const w = 800, h = 1100
  let out = `<rect width="${w}" height="${h}" fill="${C.blue}"/>`
  for (let i = 0; i < 40; i++) out += `<circle cx="${f(rnd() * w)}" cy="${f(rnd() * h * 0.55)}" r="${f(2 + rnd() * 5)}" fill="#fff" opacity="${f(0.3 + rnd() * 0.5)}"/>`
  out += owl(400, 250, 120, C.cream, C.blue)
  out += `<text x="64" y="560" ${serif} font-weight="700" font-size="112" fill="${C.cream}">WINTER</text>`
  out += `<text x="64" y="690" ${serif} font-weight="700" font-size="112" fill="${C.gold}">LEAGUE</text>`
  out += `<text x="68" y="800" ${sans} font-size="40" fill="${C.cream}">Week 6 · home match</text>`
  out += `<text x="68" y="860" ${sans} font-size="40" fill="${C.cream}">Watch party in Hall 2</text>`
  out += `<text x="68" y="1010" ${sans} font-size="26" fill="#bcd6e6">Quillmoor Esports Club · a made-up club</text>`
  return svg(w, h, out)
}

/** Five jerseys on a rail, numbered */
function jerseys() {
  const w = 1200, h = 760
  let out = `<rect width="${w}" height="${h}" fill="#e9e1cf"/><rect x="60" y="110" width="${w - 120}" height="14" rx="7" fill="#8a8f96"/>`
  const numbers = [7, 11, 3, 22, 9]
  numbers.forEach((n, i) => {
    const x = 150 + i * 220
    out += `<path d="M${x} 117 v40" stroke="#8a8f96" stroke-width="5"/>`
    out += `<path d="M${x - 90} 190 L${x - 40} 150 Q${x} 175 ${x + 40} 150 L${x + 90} 190 L${x + 70} 250 L${x + 55} 240 L${x + 55} 560 L${x - 55} 560 L${x - 55} 240 L${x - 70} 250 Z" fill="${C.blue}" stroke="#16486a" stroke-width="3"/>`
    out += `<path d="M${x - 55} 300 h110" stroke="${C.gold}" stroke-width="10"/>`
    out += `<text x="${x}" y="420" dy=".35em" text-anchor="middle" ${sans} font-weight="700" font-size="${n > 9 ? 72 : 96}" fill="${C.cream}">${n}</text>`
  })
  return svg(w, h, out)
}

const FILES = {
  'banner.svg': banner,
  'emoji-owl.svg': emojiOwl,
  'emoji-gg.svg': emojiGg,
  'match-still.svg': matchStill,
  'club-fair.svg': clubFair,
  'river-map.svg': riverMap,
  'study-hall.svg': studyHall,
  'league-poster.svg': leaguePoster,
  'jerseys.svg': jerseys,
}

mkdirSync(OUT, { recursive: true })
s = 20261026
const drawn = {}
for (const [name, draw] of Object.entries(FILES)) {
  drawn[name] = draw()
  writeFileSync(path.join(OUT, name), drawn[name])
}
console.log(`${Object.keys(FILES).length} pictures in ${OUT}`)
const i = process.argv.indexOf('--png')
if (i !== -1) {
  const dir = process.argv[i + 1]
  if (!dir) throw new Error('--png <folder>')
  const sharp = createRequire(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../package.json'))('sharp')
  mkdirSync(dir, { recursive: true })
  for (const [name, text] of Object.entries(drawn)) await sharp(Buffer.from(text)).png().toFile(path.join(dir, name.replace(/\.svg$/, '.png')))
  console.log(`and PNG copies in ${dir}`)
}
