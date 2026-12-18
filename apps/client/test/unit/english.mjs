// Before the unit tests (package.json's test script, --import): the app's i18next in English, as lib/i18n.ts starts it,
// with English's catalogs, so lib's words come out as the app draws them (0.9.20). A phrase has its English as its key;
// a count's English forms come from the catalog (pnpm i18n), and a phrase not extracted yet is still its key.
import { readFileSync } from 'node:fs'
import i18n from 'i18next'

const catalog = (ns) => JSON.parse(readFileSync(new URL(`../../../../packages/shared/locales/en/${ns}.json`, import.meta.url), 'utf8'))
await i18n.init({
  lng: 'en', fallbackLng: 'en', ns: ['app', 'shared'], defaultNS: 'app', fallbackNS: ['app', 'shared'],
  keySeparator: false, nsSeparator: false, returnEmptyString: false, interpolation: { escapeValue: false },
  resources: { en: { app: catalog('app'), admin: catalog('admin'), shared: catalog('shared') } },
})
