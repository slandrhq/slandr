// The app's i18next types (0.9.20). A <Trans> value written inside an element, <strong>Nothing answers at {{ host }}.</strong>,
// is an object among that element's children: allowed, as react-i18next documents (it widens every element's children
// to take a plain object too; React itself would refuse one at runtime, so a stray one still shows in development).
import 'i18next'

declare module 'i18next' {
  interface CustomTypeOptions {
    allowObjectInHTMLChildren: true
  }
}
