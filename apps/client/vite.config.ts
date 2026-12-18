import { defineConfig, searchForWorkspaceRoot, type Plugin } from 'vite'
import react from '@vitejs/plugin-react'
import path from 'path'
import { createHash } from 'crypto'
import { readFileSync, readdirSync, realpathSync, writeFileSync } from 'fs'
import { clientMarker, clientPlugins, forbiddenImport, pluginFacts } from './client-plugins.mjs'
import { cutLiveKitE2ee } from './livekit-e2ee-cuts.mjs'

const sharedSrc = path.resolve(__dirname, '../../packages/shared/src')
const interfaceSrc = path.resolve(__dirname, '../../packages/interface/src')
const swSource = path.resolve(__dirname, 'sw/service-worker.js')

// The service worker (0.7.1) with its release and the files to cache filled
// in. Its text changes with every release, which is how browsers notice one.
// …and the offline page's one script's hash (0.10.0 K6), for the policy it's served under: from the worker's own text
const fillServiceWorker = (version: string, precache: string[]) => {
  const source = readFileSync(swSource, 'utf8')
  const scripts = [...source.matchAll(/<script>([^<]*)<\/script>/g)]
  if (scripts.length !== 1) throw new Error(`sw/service-worker.js: the offline page should have one script, not ${scripts.length}`)
  const hash = `sha256-${createHash('sha256').update(scripts[0][1]).digest('base64')}`
  return source
    .replace("'__SLANDR_VERSION__'", JSON.stringify(version))
    .replace("'__SLANDR_PRECACHE__'", JSON.stringify(precache))
    .replace("'__SLANDR_OFFLINE_SCRIPT_HASH__'", JSON.stringify(hash))
}

function serviceWorker(): Plugin {
  let outDir = ''
  return {
    name: 'service-worker',
    configResolved(config) { outDir = path.resolve(config.root, config.build.outDir) },
    // In development: push notifications, but nothing cached.
    configureServer(server) {
      server.middlewares.use('/sw.js', (_req, res) => {
        res.setHeader('Content-Type', 'text/javascript')
        res.setHeader('Cache-Control', 'no-cache')
        res.end(fillServiceWorker('dev', []))
      })
    },
    // After the build: every file it wrote, but not source maps, the
    // install sheet's screenshots, which only the browser's install prompt
    // reads, a theme's texture tiles (0.9.15), which only a theme that
    // names them loads, or the highlighter's chunks (0.9.15, Prism's core
    // and a grammar each), which load when a block in that language is on
    // screen; offline, a block whose grammar never came stays plain. Nor
    // the sign-up check's frame page (0.10.0 k4d): a 404 on an instance
    // that allows no outside provider, which would stop the worker from
    // installing, and a sandboxed frame no worker serves anyway.
    closeBundle() {
      const files = (readdirSync(outDir, { recursive: true, withFileTypes: true }))
        .filter((f) => f.isFile())
        .map((f) => path.relative(outDir, path.join(f.parentPath, f.name)).split(path.sep).join('/'))
        .filter((f) => f !== 'sw.js' && !f.endsWith('.map') && !f.startsWith('screenshots/') && !f.startsWith('textures/') && !/^assets\/prism-/.test(f) && !f.endsWith('.txt') && f !== 'manifest.webmanifest' && f !== 'client.json' && !f.startsWith('sign-up-check.'))
        .sort()
      const hash = createHash('sha256')
      for (const f of files) hash.update(f).update(readFileSync(path.join(outDir, f)))
      writeFileSync(path.join(outDir, 'sw.js'), fillServiceWorker(hash.digest('hex').slice(0, 12), files.map((f) => `/${f}`)))
    },
  }
}

// Client plugins (0.9.21, client-plugins.mjs; client modules since 0.9.19): `import 'virtual:slandr-client-plugins'` in
// main.tsx is one import per plugin SLANDR_CLIENT_PLUGINS names, in its order, before the app renders; nothing at all
// when it names none.
const plugins = clientPlugins()
const VIRTUAL = 'virtual:slandr-client-plugins'
const pluginApi = path.resolve(__dirname, 'src/pluginApi/index.tsx')
function slandrClientPlugins(): Plugin {
  return {
    name: 'slandr-client-plugins',
    resolveId(source) { return source === VIRTUAL ? `\0${VIRTUAL}` : undefined },
    load(id) {
      if (id !== `\0${VIRTUAL}`) return undefined
      return plugins.length ? plugins.map((m) => `import ${JSON.stringify(m.import)}`).join('\n') + '\n' : 'export {}\n'
    },
  }
}

// The marker (0.10.0 P1, client-plugins.mjs's clientMarker): /client.json says this build's version and whether it
// carries plugins, for the desktop app. Written into every build (served like the other files at the root), and
// answered by the dev server too. Not in the service worker's list: nothing in the page reads it.
function slandrClientMarker(): Plugin {
  const body = () => JSON.stringify(clientMarker(plugins, version)) + '\n'
  return {
    name: 'slandr-client-marker',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        if (req.url?.split('?')[0] !== '/client.json') return next()
        res.setHeader('Content-Type', 'application/json')
        res.setHeader('Cache-Control', 'no-cache')
        res.end(body())
      })
    },
    generateBundle() { this.emitFile({ type: 'asset', fileName: 'client.json', source: body() }) },
  }
}

// The licence's text (1.0.0): the repository's LICENSE, served as /LICENSE.txt beside the page that names it (/source),
// in every build and by the dev server. Not in the service worker's list (.txt files aren't).
const licenceFile = path.resolve(__dirname, '../../LICENSE')
function slandrLicence(): Plugin {
  return {
    name: 'slandr-licence',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        if (req.url?.split('?')[0] !== '/LICENSE.txt') return next()
        res.setHeader('Content-Type', 'text/plain; charset=utf-8')
        res.setHeader('Cache-Control', 'no-cache')
        res.end(readFileSync(licenceFile))
      })
    },
    generateBundle() { this.emitFile({ type: 'asset', fileName: 'LICENSE.txt', source: readFileSync(licenceFile) }) },
  }
}

// The guard (0.9.21, the Plugin API): a plugin's files reach Slandr only through @slandr/plugin/client. A plugin's file
// is one in its folder, or any file one of them imports that isn't a package (node_modules), the app's own (src), or
// @slandr/interface's or @slandr/plugin's: a plugin's other folders (`shared/` beside `client/`) are its files too.
// Importing the app's own files (@/…, or a path into src outside pluginApi/) or @slandr/shared from one stops the
// build, naming the file and the import. A guard rail for a plugin's mistakes, not a sandbox: it reads imports, so
// a plugin written to get round it (import.meta.glob, new URL(…), what's on window) isn't stopped.
const real = (file: string) => { try { return realpathSync(file) } catch { return file } }
function slandrPluginGuard(): Plugin {
  const folders = plugins.map((m) => m.folder)
  const notNodeModules = (file: string, dir: string) => !file.slice(dir.length).includes(`${path.sep}node_modules${path.sep}`)
  const inPlugin = (file: string) => folders.some((dir) => file.startsWith(dir + path.sep) && notNodeModules(file, dir))
  // Every other file a plugin's file reached, found as the build goes
  const reached = new Set<string>()
  const theirs = (file: string) => !file.split(path.sep).includes('node_modules')
    && ![path.join(__dirname, 'src'), path.resolve(__dirname, '../../packages/interface'), path.resolve(__dirname, '../../packages/plugin')].some((dir) => file === dir || file.startsWith(dir + path.sep))
  return {
    name: 'slandr-plugin-guard',
    enforce: 'pre',
    async resolveId(source, importer, options) {
      if (!folders.length || !importer || importer.startsWith('\0')) return null
      const from = real(importer.split('?')[0])
      if (!inPlugin(from) && !reached.has(from)) return null
      const resolution = await this.resolve(source, importer, { ...options, skipSelf: true })
      const to = resolution && !resolution.external && !resolution.id.startsWith('\0') ? real(resolution.id.split('?')[0]) : null
      const why = forbiddenImport(source, null) ?? forbiddenImport(source, to)
      // An alias already turned into its path (@/lib/api → src/lib/api) is named from apps/client
      const named = path.isAbsolute(source) ? path.relative(__dirname, source) : source
      if (why) this.error(`A plugin's file imports ${why}: ${path.relative(process.cwd(), from)} imports "${named}". A plugin reaches Slandr only through @slandr/plugin/client (with @slandr/interface, React, React Router and its own files).`)
      if (to && theirs(to)) reached.add(to)
      return resolution
    },
  }
}

// English's catalogs as the app carries them (0.9.20, lib/i18n.ts imports them with ?slim): only the phrases whose
// English differs from their key (a count's forms, a word with two senses), since a phrase with no entry is drawn as
// its key. The rest of the file is for the translators and the checks.
function slimEnglish(): Plugin {
  return {
    name: 'slandr-slim-english',
    enforce: 'pre',
    load(id) {
      const [file, query] = id.split('?')
      if (query !== 'slim' || !/[\\/]locales[\\/]en[\\/][^\\/]+\.json$/.test(file)) return undefined
      this.addWatchFile(file)
      const all = JSON.parse(readFileSync(file, 'utf8')) as Record<string, string>
      return JSON.stringify(Object.fromEntries(Object.entries(all).filter(([key, value]) => key !== value)))
    },
  }
}

// LiveKit's own end-to-end encryption, cut from its module in a build (1.0.0, batch 100-no-e2ee, critic M1): why, and
// the cuts, in livekit-e2ee-cuts.mjs. If livekit-client changes so a cut isn't found, the build fails here.
function noLiveKitE2ee(): Plugin {
  return {
    name: 'slandr-no-livekit-e2ee',
    apply: 'build',
    transform(code, id) {
      if (!/[\\/]livekit-client[\\/]dist[\\/]livekit-client\.esm\.mjs$/.test(id.split('?')[0])) return undefined
      const { code: out, missing } = cutLiveKitE2ee(code)
      if (missing.length) this.error(`livekit-client changed: ${missing.join(', ')} isn't in ${id}, so its E2EE code would be built in. Update livekit-e2ee-cuts.mjs.`)
      return { code: out, map: null }
    },
  }
}

// This build's version (every package carries the release's), for the page to tell when the machine runs a newer one
const version = (JSON.parse(readFileSync(path.resolve(__dirname, 'package.json'), 'utf8')) as { version: string }).version

export default defineConfig({
  // This build's version, and (1.0.0) the plugins compiled into it as /source lists them: names and package fields only
  define: { __SLANDR_CLIENT_VERSION__: JSON.stringify(version), __SLANDR_CLIENT_PLUGINS__: JSON.stringify(pluginFacts(plugins)) },
  plugins: [
    react(),
    slimEnglish(),
    serviceWorker(),
    slandrClientPlugins(),
    slandrClientMarker(),
    slandrLicence(),
    slandrPluginGuard(),
    noLiveKitE2ee(),
    // @slandr/shared is aliased to its source, which sits outside this app's
    // root, so Vite doesn't watch it: edits there were never picked up and the
    // browser kept an old copy (new socket event names came through as
    // undefined). Watch it explicitly.
    {
      name: 'watch-shared',
      configureServer(server) {
        server.watcher.add(sharedSrc)
        server.watcher.add(interfaceSrc)
      },
    },
  ],
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src'),
      '@slandr/shared': path.join(sharedSrc, 'index.ts'),
      '@slandr/interface': path.join(interfaceSrc, 'index.ts'),
      // The Plugin API's browser entry (0.9.21): inside Slandr's build, Slandr's own implementation of it
      '@slandr/plugin/client': pluginApi,
    },
    // One copy of each, whoever imports it: a plugin's own folder may have its own node_modules (pnpm doesn't hoist),
    // and a second React or router would break hooks and the routes it registers
    dedupe: ['react', 'react-dom', 'react-router-dom'],
  },
  server: {
    // On IPv4 (0.9.4), not wherever "localhost" resolves first: where that is
    // ::1, Firefox looks for its own address for a call over IPv6, and on a
    // machine with no IPv6 route finds none, so no call connects in
    // development. http://localhost:5173 still opens it. (vite preview
    // follows this too.)
    host: '127.0.0.1',
    port: 5173,
    // A client plugin's folder may sit outside this repository (a sibling checkout): the dev server may serve it too
    ...(plugins.length > 0 && { fs: { allow: [searchForWorkspaceRoot(__dirname), ...plugins.map((m) => m.folder)] } }),
    proxy: {
      '/auth': 'http://localhost:3000',
      '/api': 'http://localhost:3000',
      // Uploaded avatars and server icons
      '/media': 'http://localhost:3000',
      '/socket.io': { target: 'http://localhost:3000', ws: true },
      // Voice: LiveKit's signaling (docker compose up -d livekit), as nginx
      // does in production
      '/livekit': { target: 'http://localhost:7880', ws: true, rewrite: (p) => p.replace(/^\/livekit/, '') },
    },
  },
})
