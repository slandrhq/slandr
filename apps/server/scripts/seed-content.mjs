// The second round of Test Grounds content (2026-10-25, approved on a preview page before it was seeded):
// thirteen #gallery posts (twelve pictures and a short pixel-art video) and eight #handbook pages, five with pictures.
// The pictures are drawn as SVG through sharp with a fixed seed and in a fixed order, so every run draws the same ones
// the preview showed. seed-test-server.mjs posts them; the video is seed-media/pixel-forest-night.mp4, made the same way
// (frames from SVG, H.264), so seeding never needs ffmpeg.

// A fixed seed, so the preview and the seed draw the same pictures
let s = 20261025
const rnd = () => ((s = (s * 1103515245 + 12345) % 2147483648) / 2147483648)
const pick = (a) => a[Math.floor(rnd() * a.length)]
const svg = (w, h, body) => Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}">${body}</svg>`)
const grad = (id, a, b, v = true) => `<defs><linearGradient id="${id}" x1="0" y1="0" x2="${v ? 0 : 1}" y2="1"><stop offset="0" stop-color="${a}"/><stop offset="1" stop-color="${b}"/></linearGradient></defs>`
const sans = 'font-family="DejaVu Sans, Verdana, sans-serif"'
let sharp
const jpg = (w, h, body) => sharp(svg(w, h, body)).jpeg({ quality: 82 }).toBuffer()

// ---------------------------------------------------------------- the drawings
/** Pixel art: a scene on a coarse grid, each cell one flat colour. */
function pixelArt(w, h, kind) {
  const cell = 20, cols = Math.ceil(w / cell), rows = Math.ceil(h / cell)
  const P = kind === 'forest'
    ? { sky: ['#1b2a4a', '#24365e', '#2f4778'], ground: '#1f3d2b', trees: ['#2d6a3e', '#3b8a4f', '#4fa862'], trunk: '#5b3a1f', moon: '#f4e9c1' }
    : { sky: ['#f6c177', '#ea9a97', '#c4a7e7'], ground: '#3e2f5b', trees: ['#6e4b8a', '#8a63a8', '#a77fc4'], trunk: '#2a1e3d', moon: '#fff4d6' }
  let out = ''
  for (let r = 0; r < rows; r++) {
    const band = P.sky[Math.min(P.sky.length - 1, Math.floor((r / rows) * P.sky.length * 1.4))]
    out += `<rect x="0" y="${r * cell}" width="${w}" height="${cell}" fill="${band}"/>`
  }
  for (let i = 0; i < 40; i++) out += `<rect x="${Math.floor(rnd() * cols) * cell}" y="${Math.floor(rnd() * rows * 0.4) * cell}" width="${cell / 2}" height="${cell / 2}" fill="#fff" opacity=".8"/>`
  const mx = Math.floor(cols * 0.72), my = Math.floor(rows * 0.18)
  for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) if (dx * dx + dy * dy <= 5) out += `<rect x="${(mx + dx) * cell}" y="${(my + dy) * cell}" width="${cell}" height="${cell}" fill="${P.moon}"/>`
  const groundRow = Math.floor(rows * 0.78)
  out += `<rect x="0" y="${groundRow * cell}" width="${w}" height="${h}" fill="${P.ground}"/>`
  for (let c = 1; c < cols; c += 3 + Math.floor(rnd() * 3)) {
    const t = 5 + Math.floor(rnd() * 6), col = pick(P.trees)
    for (let k = 0; k < t; k++) { const half = Math.max(0, Math.floor((t - k) / 2)); for (let dx = -half; dx <= half; dx++) out += `<rect x="${(c + dx) * cell}" y="${(groundRow - 2 - k) * cell}" width="${cell}" height="${cell}" fill="${col}"/>` }
    out += `<rect x="${c * cell}" y="${(groundRow - 2) * cell}" width="${cell}" height="${cell * 2}" fill="${P.trunk}"/>`
  }
  return jpg(w, h, out)
}
/** An abstract study: overlapping circles, arcs and blocks in a small palette. */
function abstract(w, h, palette) {
  const [bg, ...cs] = palette
  let out = `<rect width="${w}" height="${h}" fill="${bg}"/>`
  for (let i = 0; i < 9; i++) {
    const c = pick(cs), x = rnd() * w, y = rnd() * h, r = (0.08 + rnd() * 0.22) * Math.min(w, h)
    const kind = i % 3
    if (kind === 0) out += `<circle cx="${x.toFixed(0)}" cy="${y.toFixed(0)}" r="${r.toFixed(0)}" fill="${c}" opacity=".88"/>`
    else if (kind === 1) out += `<rect x="${(x - r).toFixed(0)}" y="${(y - r / 2).toFixed(0)}" width="${(r * 2).toFixed(0)}" height="${r.toFixed(0)}" fill="${c}" opacity=".9"/>`
    else out += `<path d="M${(x - r).toFixed(0)} ${y.toFixed(0)} A ${r.toFixed(0)} ${r.toFixed(0)} 0 0 1 ${(x + r).toFixed(0)} ${y.toFixed(0)}" fill="none" stroke="${c}" stroke-width="${(r / 4).toFixed(0)}"/>`
  }
  return jpg(w, h, out)
}
/** A city skyline at night: buildings with lit windows under a gradient sky. */
function skyline(w, h) {
  let out = `${grad('n', '#0b1026', '#3a2a5e')}<rect width="${w}" height="${h}" fill="url(#n)"/>`
  for (let i = 0; i < 60; i++) out += `<circle cx="${(rnd() * w).toFixed(0)}" cy="${(rnd() * h * 0.45).toFixed(0)}" r="${(0.8 + rnd() * 1.6).toFixed(1)}" fill="#fff" opacity="${(0.4 + rnd() * 0.5).toFixed(2)}"/>`
  out += `<circle cx="${(w * 0.18).toFixed(0)}" cy="${(h * 0.2).toFixed(0)}" r="${(h * 0.06).toFixed(0)}" fill="#f5f1e3"/>`
  let x = 0
  while (x < w) {
    const bw = 50 + rnd() * 110, bh = h * (0.25 + rnd() * 0.5), shade = pick(['#141a33', '#1b2242', '#222a52'])
    out += `<rect x="${x.toFixed(0)}" y="${(h - bh).toFixed(0)}" width="${bw.toFixed(0)}" height="${bh.toFixed(0)}" fill="${shade}"/>`
    for (let wy = h - bh + 14; wy < h - 12; wy += 22) for (let wx = x + 10; wx < x + bw - 12; wx += 18) if (rnd() < 0.42) out += `<rect x="${wx.toFixed(0)}" y="${wy.toFixed(0)}" width="8" height="11" fill="${pick(['#ffd479', '#ffe9a8', '#f7b267'])}" opacity="${(0.65 + rnd() * 0.35).toFixed(2)}"/>`
    x += bw + 4
  }
  return jpg(w, h, out)
}
/** The sea: a low sun, layered water, a lighthouse or a boat. */
function seascape(w, h, withLighthouse) {
  let out = `${grad('k', '#ffd6a5', '#fdffb6')}<rect width="${w}" height="${h * 0.55}" fill="url(#k)"/>`
  out += `<circle cx="${(w * 0.62).toFixed(0)}" cy="${(h * 0.5).toFixed(0)}" r="${(h * 0.1).toFixed(0)}" fill="#ff9f68"/>`
  const seas = ['#4f86c6', '#3b6fa8', '#2c5788', '#1f3f66']
  seas.forEach((c, i) => { const y = h * (0.52 + i * 0.12); let d = `M0 ${y.toFixed(0)}`; for (let xx = 0; xx <= w; xx += w / 10) d += ` Q${(xx + w / 20).toFixed(0)} ${(y - 8 - rnd() * 10).toFixed(0)} ${(xx + w / 10).toFixed(0)} ${y.toFixed(0)}`; out += `<path d="${d} L${w} ${h} L0 ${h} Z" fill="${c}"/>` })
  if (withLighthouse) {
    const bx = w * 0.18, by = h * 0.56
    out += `<path d="M${bx - 60} ${by + 40} L${bx + 80} ${by + 40} L${bx + 50} ${by} L${bx - 30} ${by} Z" fill="#3d3a37"/>`
    out += `<path d="M${bx - 14} ${by} L${bx + 22} ${by} L${bx + 14} ${by - h * 0.3} L${bx - 6} ${by - h * 0.3} Z" fill="#f4f1ea"/>`
    for (let i = 1; i < 4; i++) out += `<rect x="${bx - 12 + i}" y="${by - h * 0.3 * (i / 4) - 10}" width="${32 - i * 2}" height="14" fill="#c0392b"/>`
    out += `<rect x="${bx - 10}" y="${by - h * 0.3 - 24}" width="28" height="24" fill="#ffe08a"/><path d="M${bx - 14} ${by - h * 0.3 - 24} L${bx + 4} ${by - h * 0.3 - 44} L${bx + 22} ${by - h * 0.3 - 24} Z" fill="#c0392b"/>`
  } else {
    const bx = w * 0.3, by = h * 0.66
    out += `<path d="M${bx - 50} ${by} L${bx + 50} ${by} L${bx + 34} ${by + 18} L${bx - 34} ${by + 18} Z" fill="#5a3e2b"/><path d="M${bx} ${by - 90} L${bx} ${by} L${bx + 44} ${by - 6} Z" fill="#f4f1ea"/><path d="M${bx - 4} ${by - 80} L${bx - 4} ${by - 6} L${bx - 40} ${by - 8} Z" fill="#e8e2d4"/>`
  }
  return jpg(w, h, out)
}
/** A mechanical keyboard on a desk mat, seen from above. */
function keyboard(w, h) {
  let out = `<rect width="${w}" height="${h}" fill="#2b2f36"/><rect x="${w * 0.06}" y="${h * 0.12}" width="${w * 0.88}" height="${h * 0.76}" rx="22" fill="#3d5a80"/>`
  const kx = w * 0.12, ky = h * 0.25, kw = w * 0.76, kh = h * 0.5
  out += `<rect x="${kx - 14}" y="${ky - 14}" width="${kw + 28}" height="${kh + 28}" rx="16" fill="#e8e2d4"/>`
  const rows = 5, cols = 15, gap = 6, uw = (kw - gap * (cols - 1)) / cols, uh = (kh - gap * (rows - 1)) / rows
  const accent = ['#e07a5f', '#81b29a', '#f2cc8f']
  for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
    if (r === 4 && c > 3 && c < 10) { if (c === 4) out += `<rect x="${kx + c * (uw + gap)}" y="${ky + r * (uh + gap)}" width="${uw * 6 + gap * 5}" height="${uh}" rx="5" fill="#fbf8f1" stroke="#c9c2b2"/>`; continue }
    const isAccent = (r === 0 && c === 0) || (r === 2 && c === 14) || (r === 4 && c === 14)
    out += `<rect x="${(kx + c * (uw + gap)).toFixed(1)}" y="${(ky + r * (uh + gap)).toFixed(1)}" width="${uw.toFixed(1)}" height="${uh.toFixed(1)}" rx="5" fill="${isAccent ? pick(accent) : '#fbf8f1'}" stroke="#c9c2b2"/>`
  }
  out += `<path d="M${w * 0.5} ${ky - 14} C ${w * 0.5} ${h * 0.05}, ${w * 0.7} ${h * 0.02}, ${w * 0.78} 0" stroke="#e07a5f" stroke-width="7" fill="none"/>`
  return jpg(w, h, out)
}
/** An event poster: big type on a colour field, with the details below. */
function poster(w, h, lines, sub, colours) {
  const [bg, fg, accent] = colours
  let out = `<rect width="${w}" height="${h}" fill="${bg}"/>`
  for (let i = 0; i < 7; i++) out += `<circle cx="${(rnd() * w).toFixed(0)}" cy="${(rnd() * h).toFixed(0)}" r="${(w * (0.05 + rnd() * 0.12)).toFixed(0)}" fill="${accent}" opacity=".35"/>`
  lines.forEach((l, i) => { out += `<text x="${w * 0.08}" y="${h * (0.3 + i * 0.14)}" ${sans} font-weight="700" font-size="${Math.round(w * 0.13)}" fill="${fg}">${l}</text>` })
  sub.forEach((l, i) => { out += `<text x="${w * 0.08}" y="${h * (0.72 + i * 0.065)}" ${sans} font-size="${Math.round(w * 0.045)}" fill="${fg}">${l}</text>` })
  return jpg(w, h, out)
}
/** Botanical sketch: leaves and stems on paper, in two greens. */
function botanical(w, h) {
  let out = `<rect width="${w}" height="${h}" fill="#f3efe4"/>`
  for (let p = 0; p < 4; p++) {
    const x0 = w * (0.15 + p * 0.23), y0 = h * 0.92
    out += `<rect x="${x0 - 34}" y="${y0 - 10}" width="68" height="46" rx="6" fill="#b5734a"/>`
    let d = `M${x0} ${y0 - 10}`, x = x0, y = y0 - 10
    for (let k = 0; k < 6; k++) { x += (rnd() - 0.5) * 30; y -= h * 0.09; d += ` L${x.toFixed(0)} ${y.toFixed(0)}`
      const side = k % 2 ? 1 : -1, lw = 30 + rnd() * 24
      out += `<path d="M${x.toFixed(0)} ${y.toFixed(0)} q ${side * lw} ${-lw * 0.6} ${side * lw * 1.6} ${-lw * 0.1} q ${-side * lw * 0.8} ${lw * 0.5} ${-side * lw * 1.6} ${lw * 0.1} Z" fill="${pick(['#5f8d4e', '#3e6b48', '#7aa95c'])}"/>` }
    out += `<path d="${d}" stroke="#3e6b48" stroke-width="4" fill="none"/>`
  }
  return jpg(w, h, out)
}
/** A loaf of bread on a board (for the recipes page). */
function bread(w, h) {
  return jpg(w, h, `<rect width="${w}" height="${h}" fill="#e9dcc7"/><rect x="${w * 0.1}" y="${h * 0.55}" width="${w * 0.8}" height="${h * 0.3}" rx="20" fill="#8b5a2b"/>
    <ellipse cx="${w / 2}" cy="${h * 0.52}" rx="${w * 0.32}" ry="${h * 0.22}" fill="#c8833a"/><ellipse cx="${w / 2}" cy="${h * 0.46}" rx="${w * 0.26}" ry="${h * 0.12}" fill="#d99a52"/>
    ${[0, 1, 2].map((i) => `<path d="M${w * (0.36 + i * 0.1)} ${h * 0.4} q ${w * 0.04} ${h * 0.05} ${w * 0.02} ${h * 0.12}" stroke="#a8682a" stroke-width="6" fill="none"/>`).join('')}`)
}
/** A soldering kit laid out flat (for the gear library). */
function solderKit(w, h) {
  return jpg(w, h, `<rect width="${w}" height="${h}" fill="#1f2a24"/><rect x="${w * 0.08}" y="${h * 0.15}" width="${w * 0.84}" height="${h * 0.7}" rx="14" fill="#2e3d34"/>
    <rect x="${w * 0.15}" y="${h * 0.3}" width="${w * 0.45}" height="${h * 0.08}" rx="${h * 0.04}" fill="#d9822b"/><rect x="${w * 0.6}" y="${h * 0.32}" width="${w * 0.12}" height="${h * 0.04}" fill="#c0c5c1"/>
    <circle cx="${w * 0.76}" cy="${h * 0.62}" r="${h * 0.12}" fill="#9aa39e"/><circle cx="${w * 0.76}" cy="${h * 0.62}" r="${h * 0.05}" fill="#2e3d34"/>
    <rect x="${w * 0.18}" y="${h * 0.55}" width="${w * 0.3}" height="${h * 0.18}" rx="8" fill="#3a6ea5"/>${[0, 1, 2, 3, 4].map((i) => `<rect x="${w * (0.2 + i * 0.055)}" y="${h * 0.58}" width="${w * 0.04}" height="${h * 0.12}" fill="#e8e2d4"/>`).join('')}`)
}

// ---------------------------------------------------------------- the content
// Gallery posts: [who, title, words, [w, h], alt, maker] (who: the mock person's first name)
const GALLERY = [
  ['oskar', 'Pixel forest, night 3', 'Day three of a pixel a night. Trees are hard.', [960, 640], 'A pixel-art forest under a pale moon', () => pixelArt(960, 640, 'forest')],
  ['oskar', 'Same forest, at dusk', 'Swapped the palette. Which one do you like?', [960, 640], 'The same pixel forest in pink and violet dusk light', () => pixelArt(960, 640, 'dusk')],
  ['nadia', 'Art challenge, week 2: warm vs cool', 'Kept it to five colours.', [900, 1100], 'Overlapping circles and blocks in warm oranges against cool blues', () => abstract(900, 1100, ['#f3efe4', '#e07a5f', '#3d5a80', '#f2cc8f', '#81b29a'])],
  ['priya', 'Circles in plum', 'Practising arcs. Ignore the wobbly one.', [1000, 1000], 'Plum and pink arcs and circles on cream', () => abstract(1000, 1000, ['#fbf6f0', '#7b1b4e', '#e3a8cb', '#2f2a3a', '#c98fb1'])],
  ['jonas', 'Rooftops at night', 'The view from the workshop window after build night.', [1200, 760], 'A city skyline at night with lit windows and a full moon', () => skyline(1200, 760)],
  ['ines', 'Low tide', 'Waited an hour for the boat to line up.', [1200, 800], 'A small sailboat on layered blue water under a peach sky', () => seascape(1200, 800, false)],
  ['ines', 'The lighthouse on the point', null, [800, 1100], 'A red-and-white lighthouse on rocks by the sea at sunset', () => seascape(800, 1100, true)],
  ['jonas', 'Keyboard build: done', 'Hand-wired, cream keycaps, three accent keys. Typing this on it.', [1200, 800], 'A cream mechanical keyboard on a blue desk mat, seen from above', () => keyboard(1200, 800)],
  ['priya', 'Build night poster', 'For the board in the community room. Feedback welcome!', [800, 1100], 'A poster reading BUILD NIGHT, Friday 7 pm, the community room', () => poster(800, 1100, ['BUILD', 'NIGHT'], ['Friday · 7 pm', 'The community room', 'Bring what you’re making'], ['#1f3d2b', '#f3efe4', '#81b29a'])],
  ['mara', 'Seedlings, week 4', 'The windowsill garden is winning.', [1100, 800], 'A sketch of four seedlings in clay pots on paper', () => botanical(1100, 800)],
  ['nadia', 'Art challenge, week 2: second try', 'Fewer shapes this time.', [900, 900], 'Large teal and coral shapes on a dark ground', () => abstract(900, 900, ['#23211d', '#2a9d8f', '#e76f51', '#e9c46a'])],
  ['oskar', 'Speedrun route map', 'The new skip, drawn out. Probably wrong.', [1000, 700], 'A colourful abstract map of routes and loops', () => abstract(1000, 700, ['#0f172a', '#f472b6', '#38bdf8', '#facc15', '#a3e635'])],
]

// Pages: [title, author, markdown (with {img:name} where a picture goes), pictures used]
const PAGES = [
  ['Getting started', 'mara', `# Getting started\n\nWelcome to Test Grounds! A few things to know before you dive in.\n\n## Find your way around\n\n- **#general** is the main room: say hi there.\n- **#gallery** is for anything you've made.\n- **#help-desk** is a forum: one post per question, tagged.\n- **Voice → #lounge** is open every evening.\n\n## Pick your roles\n\nOpen the server menu → **Onboarding** to pick roles like *Builders*, *Artists* or *Night Owls*. They decide which pings you get.\n\n## Be kind\n\nRead the **Code of conduct** page. It's short.`, []],
  ['Meetup schedule', 'ines', `# Meetup schedule\n\nWe meet in the community room, and online in #lounge for anyone who can't make it.\n\n| Date | What | Host |\n|---|---|---|\n| Fri, Nov 6 | Build night | Jonas |\n| Sat, Nov 14 | Photo walk: the point | Ines |\n| Fri, Nov 20 | Build night | Theo |\n| Sat, Nov 28 | Art challenge show-and-tell | Nadia |\n| Fri, Dec 4 | Build night + bread | Priya |\n\n{img:poster}\n\n_The poster is Priya's, from #gallery._`, ['poster']],
  ['Build night checklist', 'jonas', `# Build night checklist\n\nWhat to bring, and who brings the shared kit.\n\n## Shared kit\n\n- [x] Soldering irons (2) and the fume fan, Jonas\n- [x] Spare keyboards and switches, Jonas\n- [ ] Extension leads, Theo\n- [ ] Snacks, Priya\n\n{img:solder}\n\n## Bring your own\n\n- Your project, and the parts it's missing\n- Safety glasses if you're soldering\n- A mug (we have tea)\n\n## Before you leave\n\n1. Irons off and in their stands\n2. Tables wiped\n3. Lost-and-found in the blue box`, ['solder']],
  ['Art challenge rules', 'nadia', `# The monthly art challenge\n\nA theme on the first of each month, posts in **#gallery**, and a poll at the end.\n\n## This month: warm vs cool\n\nUse **five colours or fewer**. Mix warm and cool on purpose.\n\n{img:warmcool}\n\n## How it works\n\n1. Post in #gallery with "Art challenge" in the title.\n2. One post per week, any medium: paint, pixels, photos.\n3. The poll opens on the last Saturday.\n\n## Last month's winner\n\nOskar's pixel forest, by four votes.\n\n{img:pixel}`, ['warmcool', 'pixel']],
  ['Gear library', 'theo', `# Gear library\n\nThings members lend out. Ask in #general and arrange a hand-off.\n\n| Item | Owner | Notes |\n|---|---|---|\n| Soldering station | Jonas | Comes with tips and the fan |\n| Keyboard tester | Jonas | Hot-swap, 60% |\n| 50 mm lens | Ines | Canon mount |\n| Drawing tablet | Nadia | Small, USB-C |\n| Bread proofing basket | Priya | Wash before returning! |\n\n{img:keyboard}\n\n_Lost something? Check the blue box in the community room._`, ['keyboard']],
  ['Recipes', 'priya', `# Recipes\n\nThe bread from build nights, by popular demand.\n\n## Overnight loaf\n\n{img:bread}\n\n- 500 g strong white flour\n- 350 g water\n- 10 g salt\n- 2 g dried yeast\n\n1. Mix everything until there's no dry flour left.\n2. Cover and leave overnight (12 to 16 hours).\n3. Shape, rest for an hour, bake at 240 °C for 40 minutes.\n\n> Tip: a hot tray of water in the oven for the first 15 minutes gives a better crust.`, ['bread']],
  ['Code of conduct', 'mara', `# Code of conduct\n\nShort version: **be kind, be curious, be patient.**\n\n- Critique the work, not the person.\n- Ask before posting someone else's picture.\n- No spam, no selling in #general (there's a thread for that).\n- Mods can time out or remove messages; tell us if we get it wrong.\n\nQuestions? Ping a **Moderator** or open a post in #help-desk.`, []],
  ['FAQ', 'theo', `# FAQ\n\n**Can I invite friends?**\nYes: server menu → **Invite people**. Links last seven days.\n\n**Why can't I post in #town-square?**\nIt has slow mode on. Wait a few seconds between messages.\n\n**Where are the voice channels?**\nUnder **Voice** in the channel list. #lounge is open to all; #duo-room holds two.\n\n**Something looks broken.**\nPost in #help-desk with the **Bug** tag.`, []],
]
const PAGE_PICS = {
  poster: () => poster(800, 1100, ['BUILD', 'NIGHT'], ['Friday · 7 pm', 'The community room', 'Bring what you’re making'], ['#1f3d2b', '#f3efe4', '#81b29a']),
  solder: () => solderKit(1100, 700),
  warmcool: () => abstract(900, 1100, ['#f3efe4', '#e07a5f', '#3d5a80', '#f2cc8f', '#81b29a']),
  pixel: () => pixelArt(960, 640, 'forest'),
  keyboard: () => keyboard(1200, 800),
  bread: () => bread(1000, 700),
}

/** Every picture, drawn in the order the preview drew them, with the words that go with them. */
export async function secondRound(sharpModule) {
  sharp = sharpModule
  s = 20261025
  const gallery = []
  for (const [who, title, words, [w, h], alt, make] of GALLERY) gallery.push({ who, title, words, w, h, alt, bytes: await make() })
  const pagePics = {}
  for (const [name, make] of Object.entries(PAGE_PICS)) pagePics[name] = await make()
  const pages = PAGES.map(([title, who, md, pics]) => ({ title, who, md, pics }))
  return { gallery, pages, pagePics }
}
/** The video post: Oskar's pixel forest at night, 8 s, 960x640, from seed-media/. */
export const VIDEO_POST = { who: 'oskar', title: 'Pixel forest, all night', words: 'Eight hours of pixel night in eight seconds. It loops!', alt: 'An animated pixel-art forest at night: the moon crosses the sky, stars twinkle and fireflies drift between the trees', file: 'seed-media/pixel-forest-night.mp4' }
