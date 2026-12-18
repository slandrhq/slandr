// @slandr/plugin/tailwind: the Theming Interface as a Tailwind preset (the Plugin API, version 1; MIT).
//
// The design tokens' colours, the four corner steps and the two fonts, as Tailwind names them in Slandr: bg-surface,
// text-ink-soft, border-line, rounded-14, font-display and the rest. Each is a CSS variable a theme sets (the Theming
// Interface, docs/api/themes.md), so a plugin's pages follow every theme, light or dark, and its accent. Slandr's own
// Tailwind config uses this preset, so the names here are the ones the app's own pages use. Plain Tailwind utilities
// (flex, gap-2, text-sm) are Tailwind's own.
//
//   // a plugin's tailwind.config.js, or Slandr's
//   import slandr from '@slandr/plugin/tailwind'
//   export default { presets: [slandr], content: [...] }

// Colors are CSS variables holding "R G B", set per theme and accent in
// Slandr's index.css, so opacity modifiers like bg-hover/60 keep working.
const v = (name) => `rgb(var(--${name}) / <alpha-value>)`
const see = (name) => `rgb(var(--${name}) / calc(<alpha-value> * var(--${name}-solid, 1)))`

// Corners (theme format 2): every rounding is one of four named steps a
// theme can set, falling back to the size it has always had here. Controls
// are the small ones (buttons, inputs, rows, menus), cards the large
// (cards, dialogs, sheets), pills the fully round buttons and tags, and
// avatars people's pictures. `rounded-full` stays for what is round by
// nature: dots, switches, progress bars.
const corner = (step, size) => `var(--corner-${step}, ${size})`
const px = (step, sizes) => Object.fromEntries(sizes.map((n) => [n, corner(step, `${n}px`)]))

/** @type {{ theme: { extend: Record<string, unknown> } }} */
const preset = {
  theme: {
    extend: {
      colors: {
        // These three thin out over a theme's backdrop (format 2): solid unless one is set.
        paper: see('paper'),     // page background
        sidebar: see('sidebar'), // channel list, settings nav
        panel: see('panel'),     // dialogs, and cards a step above the page
        aside: see('aside'),     // right-hand panels (0.9.13): panel in Light and Midnight, the channel list's color on Dark
        surface: v('surface'),   // inputs, cards
        ink: v('ink'),           // body text
        'ink-soft': v('ink-soft'), // strong secondary text
        muted: v('muted'),       // secondary text
        line: v('line'),         // dividers
        edge: v('edge'),         // input borders
        faint: v('faint'),       // dashed "add" buttons (not 'dashed': border-dashed is a style)
        selected: v('selected'), // selected rows
        hover: v('hover'),
        track: v('track'),       // switches when off, empty tiles
        ok: v('ok'),             // voice connected
        warn: v('warn'),         // a weak connection
        accent: { DEFAULT: v('accent'), dark: v('accent-dark'), soft: v('accent-soft'), ink: v('accent-ink') },
        'on-accent': v('on-accent'), // text on an accent background
        danger: { DEFAULT: v('danger'), soft: v('danger-soft'), ink: v('danger-ink'), line: v('danger-line'), muted: v('danger-muted') },
        'on-danger': v('on-danger'), // text on a danger fill (0.9.13)
        leave: v('leave'),       // the Leave call buttons: danger, calmer
        'on-leave': v('on-leave'), // text on a Leave button
        // A call's name pill (0.9.13). --pill is a whole color (Light mixes it from the accent), so its
        // opacity is mixed in: bg-pill/80 works as the others do. Its edge has no opacity of its own.
        pill: { DEFAULT: 'color-mix(in srgb, var(--pill) calc(<alpha-value> * 100%), transparent)', line: 'var(--pill-line)', danger: v('pill-danger') },
        'on-pill': v('on-pill'),   // text on the name pill
        stage: v('stage'),         // behind a share's picture (0.9.13); text on it is on-pill
        say: 'var(--say)',         // who is talking, on the stage's color (0.9.13): a whole color with no opacity of its own
      },
      // Red words (0.9.13): text-danger has a token of its own, since Dark's red is too deep to read on charcoal.
      // It is `danger` itself in Light and Midnight. The other danger shades are as above.
      textColor: { danger: { DEFAULT: v('danger-text'), soft: v('danger-soft'), ink: v('danger-ink'), line: v('danger-line'), muted: v('danger-muted') } },
      borderRadius: {
        sm: corner('control', '0.125rem'), DEFAULT: corner('control', '0.25rem'), md: corner('control', '0.375rem'),
        lg: corner('control', '0.5rem'), xl: corner('control', '0.75rem'),
        '2xl': corner('card', '1rem'), '3xl': corner('card', '1.5rem'),
        ...px('control', [3, 5, 7, 9, 10, 11, 12, 13]),
        ...px('card', [14, 18, 20, 22]),
        pill: corner('pill', '9999px'),
        avatar: corner('avatar', '9999px'),
      },
      fontFamily: {
        display: ['var(--font-display)'],
        sans: ['var(--font-sans)'],
      },
    },
  },
}

export default preset
