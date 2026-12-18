// docs.slandr.dev, built from docs/ (pnpm docs:dev, pnpm docs:build). docs/README.md, "The site", says what the site
// adds to the Markdown's rules.
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vitepress'
import { slugify } from './slug.mjs'

// Where a link out of docs/ goes on the site: the file in the repository, at this release's tag. The one place the
// address is written.
const REPO = 'https://github.com/slandrhq/slandr'
// Where the site is served: its sitemap and the link previews' absolute addresses
const SITE = 'https://docs.slandr.dev'

const docs = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const VERSION = JSON.parse(fs.readFileSync(path.join(docs, '..', 'package.json'), 'utf8')).version
const TAG = `v${VERSION}`
const index = fs.readFileSync(path.join(docs, 'index.md'), 'utf8')

// index.md is the one list of pages and their order: each "## " a group of the sidebar, each "- [Text](page.md)" in it
// an item (a folder's index.md is the folder). The group holding the open page is opened; the rest start closed.
function sidebar() {
  const groups = []
  for (const line of index.split('\n')) {
    const heading = /^## (.+)$/.exec(line)
    if (heading) {
      groups.push({ text: heading[1].trim(), collapsed: true, items: [] })
      continue
    }
    const item = /^- \[([^\]]+)\]\(([^)#\s]+\.md)\)/.exec(line)
    if (item && groups.length) groups.at(-1).items.push({ text: item[1], link: '/' + item[2].replace(/(^|\/)index\.md$/, '$1').replace(/\.md$/, '') })
  }
  return groups
}

// The description: index.md's first paragraph
const description = index.split(/\n\s*\n/).map((p) => p.trim()).find((p) => p && !p.startsWith('#'))

// The output's response headers, in the _headers format Cloudflare and Netlify read (docs/README.md, "The site", says
// how nginx or Caddy set them). The CSP allows the site's own files and, for scripts, only the inline ones the build
// wrote (VitePress's check-dark-mode and check-mac-os today), each by its hash, which changes with VitePress: so the
// file is written after each build, not kept in public/. Shiki colors code with style attributes, hence
// style-src 'unsafe-inline'.
function writeHeaders(outDir) {
  const hashes = new Set()
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const file = path.join(dir, e.name)
      if (e.isDirectory()) walk(file)
      else if (e.name.endsWith('.html')) {
        for (const m of fs.readFileSync(file, 'utf8').matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)) {
          if (!/\ssrc\s*=/i.test(m[1])) hashes.add(`'sha256-${crypto.createHash('sha256').update(m[2], 'utf8').digest('base64')}'`)
        }
      }
    }
  }
  walk(outDir)
  const csp = [
    "default-src 'self'",
    ['script-src', "'self'", ...[...hashes].sort()].join(' '),
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data:",
    "font-src 'self'",
    "object-src 'none'",
    "connect-src 'self'",
    "frame-ancestors 'none'",
    "base-uri 'self'",
    "form-action 'self'",
  ].join('; ')
  const lines = [
    '# Written by docs/.vitepress/config.mjs at each build: the script hashes are the inline scripts this build wrote.',
    '/*',
    '  X-Content-Type-Options: nosniff',
    '  Referrer-Policy: strict-origin-when-cross-origin',
    '  Permissions-Policy: camera=(), microphone=(), geolocation=()',
    '  X-Frame-Options: DENY',
    `  Content-Security-Policy: ${csp}`,
    '',
    "# Vite's built files have a hash in their names: keep them for a year.",
    '/assets/*',
    '  Cache-Control: public, max-age=31536000, immutable',
    '',
    '/fonts/*',
    '  Cache-Control: public, max-age=2592000',
    '',
  ]
  fs.writeFileSync(path.join(outDir, '_headers'), lines.join('\n'))
}

// "What changed" opens this version's page, or the home page's list when the page isn't written yet
const releasePage = fs.existsSync(path.join(docs, 'releases', `${VERSION}.md`)) ? `/releases/${VERSION}` : '/#what-changed'

export default defineConfig({
  title: 'Slandr docs',
  description,
  lang: 'en',
  srcExclude: ['README.md'],
  cleanUrls: true,
  metaChunk: true,
  sitemap: { hostname: SITE },
  // The local search's index is one chunk of about 1 MB (119 pages, 2026-11), fetched only when search opens: Vite's
  // warning comes at 1.5 MB, not 500 kB
  vite: { build: { chunkSizeWarningLimit: 1500 } },
  // Light or dark as the system is, with the switch in the nav (theme/style.css holds both)
  appearance: true,
  buildEnd: (site) => writeHeaders(site.outDir),
  head: [
    ['link', { rel: 'icon', href: '/slandr-favicon.svg', type: 'image/svg+xml' }],
    ['link', { rel: 'icon', href: '/favicon.ico', sizes: '32x32' }],
    ['meta', { name: 'theme-color', content: '#f6f3ec', media: '(prefers-color-scheme: light)' }],
    ['meta', { name: 'theme-color', content: '#1f1f1f', media: '(prefers-color-scheme: dark)' }],
    ['meta', { property: 'og:type', content: 'website' }],
    ['meta', { property: 'og:site_name', content: 'Slandr docs' }],
    ['meta', { property: 'og:image', content: `${SITE}/og.png` }],
    ['meta', { property: 'og:image:width', content: '1200' }],
    ['meta', { property: 'og:image:height', content: '630' }],
    ['meta', { property: 'og:image:alt', content: 'Slandr docs' }],
    ['meta', { name: 'twitter:card', content: 'summary_large_image' }],
  ],
  // A link's preview names the page it opens
  transformHead({ pageData, title, description: pageDescription }) {
    const page = pageData.relativePath.replace(/(^|\/)index\.md$/, '$1').replace(/\.md$/, '')
    return [
      ['meta', { property: 'og:title', content: title }],
      ['meta', { property: 'og:description', content: pageDescription }],
      ['meta', { property: 'og:url', content: `${SITE}/${page}` }],
    ]
  },
  markdown: {
    // GitHub's high-contrast code colors: every token reads at 4.5:1 or better on the code blocks' paper and charcoal
    theme: { light: 'github-light-high-contrast', dark: 'github-dark-high-contrast' },
    // HTML in a page shows as text (a <placeholder> in prose stays readable), as it does nowhere else on the site
    html: false,
    anchor: { slugify },
    config(md) {
      // Inline code is shown as written: {{ }} in it isn't Vue's. Fenced blocks already are (VitePress marks them v-pre).
      const codeInline = md.renderer.rules.code_inline
      md.renderer.rules.code_inline = (tokens, idx, options, env, self) =>
        codeInline(tokens, idx, options, env, self).replace(/^<code/, '<code v-pre')
      // A relative link that leaves docs/ (../../packages/interface/README.md) goes to that file in the repository at
      // this release's tag. Only on the site: the sources stay relative, as GitHub reads them.
      md.core.ruler.push('slandr_repo_links', (state) => {
        const from = path.posix.dirname(state.env.relativePath ?? '')
        for (const token of state.tokens) {
          for (const child of token.children ?? []) {
            if (child.type !== 'link_open') continue
            const href = child.attrGet('href')
            if (!href || /^[a-z][a-z0-9+.-]*:|^#|^\//i.test(href)) continue
            const hash = href.indexOf('#')
            const file = hash < 0 ? href : href.slice(0, hash)
            const target = path.posix.normalize(path.posix.join(from, file))
            if (target.startsWith('../')) child.attrSet('href', `${REPO}/blob/${TAG}/${target.slice(3)}${hash < 0 ? '' : href.slice(hash)}`)
          }
        }
      })
    },
  },
  themeConfig: {
    // The bubble lockup, never the name set in a font
    logo: { light: '/slandr-lockup-plum-light.svg', dark: '/slandr-lockup-plum-dark.svg', alt: 'Slandr' },
    siteTitle: false,
    nav: [
      { text: 'Using Slandr', link: '/#using-slandr' },
      { text: 'Moderators', link: '/#running-a-server' },
      { text: 'Admins', link: '/#running-an-instance' },
      { text: 'Self-hosting', link: '/self-hosting/' },
      { text: 'API', link: '/api/' },
      { text: 'What changed', link: releasePage },
    ],
    sidebar: sidebar(),
    outline: [2, 3],
    search: { provider: 'local' },
  },
})
