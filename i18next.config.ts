// The catalogs' extraction (0.9.20, i18next-cli): every phrase wrapped in t(), i18n.t(), req.t(), tk() or <Trans>,
// written to packages/shared/locales/en/<namespace>.json with its English as the key. Three areas, each its own run
// (scripts/i18n/extract.mjs runs them all: `pnpm i18n`), so a run writes only its own namespaces and leaves the
// others' files alone:
//   app     apps/client/src: `app`, and `admin` where a page asks for it (useTranslation('admin'))
//   shared  packages/shared/src and packages/interface/src: `shared`
//   server  apps/server/src: `server` (scripts/showcase.ts is the operator's, in a terminal: it stays English)
// Only English is written here. The other languages' files come from the translating, the pseudo-language's from
// scripts/i18n/pseudo.mjs, and scripts/i18n/check.mjs checks them all.
import { readFileSync } from 'node:fs'
import { defineConfig } from 'i18next-cli'

type Area = 'app' | 'shared' | 'server' | 'lint'
const area = (process.env.I18N_AREA ?? 'app') as Area

// The directories whose phrases have all been moved (scripts/i18n/moved.json; a batch adds its own): `i18next-cli lint`
// reads only these, and fails on text written into JSX there. Empty until the first batch.
const MOVED = (JSON.parse(readFileSync('scripts/i18n/moved.json', 'utf8')) as { moved: string[] }).moved

const common = {
  output: 'packages/shared/locales/{{language}}/{{namespace}}.json',
  // The English is the key: no nesting, no namespace prefix ("Note: this" is one key)
  keySeparator: false as const,
  nsSeparator: false as const,
  contextSeparator: '_',
  pluralSeparator: '_',
  functions: ['t', '*.t', 'tk'],
  transComponents: ['Trans'],
  transKeepBasicHtmlNodesFor: ['br', 'strong', 'em', 'kbd', 'code'],
  // Comments that show t('…') as an example aren't phrases
  extractFromComments: false,
  sort: true,
  indentation: 2,
  primaryLanguage: 'en',
  removeUnusedKeys: true,
  // One English phrase with two defaults (a count's singular said two ways): a warning, which scripts/i18n/extract.mjs
  // turns into a failure under --ci (i18next-cli's own 'error' is lost on a count's keys). Give one a context of its own.
  warnOnConflicts: true,
}

const areas = {
  app: { input: ['apps/client/src/**/*.{ts,tsx}'], defaultNS: 'app', ignoreNamespaces: ['shared', 'server'] },
  shared: { input: ['packages/shared/src/**/*.ts', 'packages/interface/src/**/*.ts'], defaultNS: 'shared', ignoreNamespaces: ['app', 'admin', 'server'] },
  server: { input: ['apps/server/src/**/*.ts'], ignore: ['apps/server/src/scripts/showcase.ts'], defaultNS: 'server', ignoreNamespaces: ['app', 'admin', 'shared'] },
  // (a directory's files, or a file named alone)
  lint: { input: MOVED.map((d) => (/\.tsx?$/.test(d) ? d : `${d}/**/*.{ts,tsx}`)), defaultNS: 'app', ignoreNamespaces: ['shared', 'server'] },
}

export default defineConfig({
  locales: ['en'],
  extract: { ...common, ...areas[area] },
  lint: {
    // What people never read: ids, classes, addresses, and the words people type themselves
    ignoredAttributes: ['className', 'style', 'href', 'to', 'id', 'key', 'type', 'role', 'src', 'htmlFor', 'name', 'value', 'lang', 'dir', 'data-own', 'data-testid', 'autoComplete', 'inputMode', 'pattern', 'accept', 'rel', 'target'],
    ignoredTags: ['code', 'kbd', 'pre'],
    checkInterpolationParams: true,
    checkConcatenation: 'error',
  },
})
