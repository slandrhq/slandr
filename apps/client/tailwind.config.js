/** @type {import('tailwindcss').Config} */
import plugin from 'tailwindcss/plugin'
import { clientPlugins } from './client-plugins.mjs'
// The Theming Interface's colours, corner steps and fonts (0.9.21): the Plugin API's Tailwind preset, which a plugin's
// own pages may use too (packages/plugin/tailwind.js)
import slandr from '@slandr/plugin/tailwind'

export default {
  presets: [slandr],
  // …and each client plugin's folder (SLANDR_CLIENT_PLUGINS, 0.9.21; client modules since 0.9.19), so the class names it uses are kept
  content: ['./index.html', './src/**/*.{ts,tsx}', ...clientPlugins().flatMap((m) => [`${m.folder}/**/*.{ts,tsx,js,jsx,mjs}`, `!${m.folder}/**/node_modules/**`])],
  theme: {
    extend: {
      // The whole window, less the notch and the home bar when the installed
      // app reaches under them (0.7.1; #root is padded by as much).
      height: { screen: 'calc(100vh - env(safe-area-inset-top) - env(safe-area-inset-bottom))' },
      minHeight: { screen: 'calc(100vh - env(safe-area-inset-top) - env(safe-area-inset-bottom))' },
      // Motion (0.9.13): the vocabulary's lengths and its easings by role (index.css), as duration-quick,
      // ease-arrive and so on. A transition that names no length is the quick one (150 ms, as it always was),
      // so it stops with everything else when Motion is off.
      // Depth (0.9.13, board 15.6): what sits over the page casts one of two shadows, whose values are each theme's (index.css).
      // shadow-lift-1 is near (a menu, a popover, a card, a toast, a tooltip), shadow-lift-2 far (a dialog, a sheet, the drawer).
      boxShadow: { 'lift-1': 'var(--lift-1)', 'lift-2': 'var(--lift-2)' },
      transitionDuration: { DEFAULT: 'var(--quick)', quick: 'var(--quick)', normal: 'var(--normal)', slow: 'var(--slow)', exit: 'var(--exit)' },
      transitionTimingFunction: { arrive: 'var(--ease-out)', leave: 'var(--ease-in)', move: 'var(--ease-in-out)' },
    },
  },
  plugins: [
    // Motion (0.9.13): still: applies when the person's Motion choice is Off and calm: when it is Calm (<html data-motion>,
    // which follows the device's reduce-motion setting until they choose). Use these, not motion-reduce:, which asks the device alone.
    plugin(({ addVariant }) => {
      addVariant('still', "html[data-motion='off'] &")
      addVariant('calm', "html[data-motion='calm'] &")
    }),
    // The composer lays itself out by its own width (a thread column can be
    // narrow in a wide window): composer-room makes the container, roomy:
    // applies when it has room for the full toolbar.
    plugin(({ addUtilities, addVariant }) => {
      addUtilities({ '.composer-room': { container: 'composer / inline-size' } })
      addVariant('roomy', '@container composer (min-width: 36rem)')
    }),
    // A call's button bar (0.9.13): every control is a slot of one width, so
    // the bar is as wide as its number of controls and nothing else. With room
    // for that many pills (140 px, 8 px apart) each is a pill with its word;
    // without it (a narrow or portrait window, a phone) a round button with
    // the word under it. The widths are four to seven slots of 148 px.
    plugin(({ addUtilities, addVariant }) => {
      addUtilities({ '.call-bar': { container: 'callbar / inline-size' } })
      addVariant('bar-wide-4', '@container callbar (min-width: 592px)')
      addVariant('bar-wide-5', '@container callbar (min-width: 740px)')
      addVariant('bar-wide-6', '@container callbar (min-width: 888px)')
      addVariant('bar-wide-7', '@container callbar (min-width: 1036px)')
    }),
    // Settings pages at wide windows (0.9.16): a page's column (and an editor's pane in it) is a container,
    // settings-col, and col-wide: applies when it is wider than any column a window of 1,440 px gives
    // (1,080 px), col-2: when it has room for two columns of rows (index.css: .flow-2, .list-2). Below
    // that every page is drawn as it was.
    plugin(({ addUtilities, addVariant }) => {
      addUtilities({ '.settings-col': { container: 'settings / inline-size' } })
      addVariant('col-wide', '@container settings (min-width: 1081px)')
      addVariant('col-2', '@container settings (min-width: 1120px)')
      // A page with a preview beside its choices (0.9.18, part ten: Server settings → Theme): from 1,000 px of column
      addVariant('col-panes', '@container settings (min-width: 1000px)')
    }),
    // A phone's top bar whose name has run out of room (0.9.16, components/ui/FitText.tsx): compact: applies to the
    // bar (.fit-bar) and everything in it while its fitted name says data-fit-compact, below 768 px only.
    // The channel column's account row and the server switcher's current server do the same at every width
    // (fit-compact:): the row is the .fit-bar, its picture or icon and its line under the name read it.
    plugin(({ addVariant }) => {
      addVariant('compact', ['@media (max-width: 767px) { .fit-bar:has([data-fit-compact]) & }', '@media (max-width: 767px) { &.fit-bar:has([data-fit-compact]) }'])
      addVariant('fit-compact', ['.fit-bar:has([data-fit-compact]) &', '&.fit-bar:has([data-fit-compact])'])
    }),
    // A call's tile (0.9.13): its avatar and letter take their size from the tile's own width and
    // height (cqw and cqh), whatever the grid gives it, and tile-wide: is a tile with room for a
    // note beside the name. A size container: whatever lays tiles out gives each a width and a height.
    plugin(({ addUtilities, addVariant }) => {
      addUtilities({ '.call-tile': { container: 'calltile / size' } })
      addVariant('tile-wide', '@container calltile (min-width: 200px)')
    }),
  ],
}
