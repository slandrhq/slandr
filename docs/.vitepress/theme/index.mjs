// docs.slandr.dev's look: VitePress's default theme in Slandr's colors and fonts (style.css). The theme without fonts,
// because the default one brings Inter from its own files; the site serves its three families from docs/public/fonts.
import { h } from 'vue'
import DefaultTheme from 'vitepress/theme-without-fonts'
import './style.css'

export default {
  extends: DefaultTheme,
  // "Docs" beside the lockup in the nav, so the page says which part of Slandr this is (the lockup itself is the
  // wordmark, never set in a font)
  Layout: () => h(DefaultTheme.Layout, null, {
    'nav-bar-title-after': () => h('span', { class: 'slandr-docs-tag' }, 'Docs'),
  }),
}
