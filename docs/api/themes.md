# Themes

A theme is a small file of values: the colors and fonts Slandr draws with, on top of one of its built-in themes (Light, Dark or Midnight). Anyone loads one from **Your account → Appearance → Your own theme**, and it follows them to every device. A theme is data only: no style rules, no code, no addresses to fetch from. It can change how the app looks and nothing else.

> Themes are part of Slandr's Public Interface, the Theming Interface in the Extension Exception. This page is its documentation: format 1 (0.8.0), format 2 (0.9.2), which adds corner shapes, a backdrop, a glow, display type and bundled fonts, [format 3](#format-3) (0.9.10), the number for what 0.9.8 added to backdrops and display type, [format 4](#format-4) (0.9.13), the number for what 0.9.13 added: the `on-danger` token and `depth`, and [format 5](#format-5) (0.9.15): a texture of Slandr's own tiles, a `lines` layer, a layer for the chat window only, a grid's `weight` and [code colors](#code-colors). A file in an older format still loads. The tokens below are kept stable; new ones may be added, and changes are announced in the CHANGELOG.

## The file

JSON, up to 16 KB, usually named `something.slandr-theme.json`:

```json
{
  "slandrTheme": 1,
  "name": "Forest",
  "author": "Ava",
  "base": "dark",
  "tokens": {
    "paper": "20 28 22",
    "sidebar": "16 22 18",
    "accent": "90 160 120",
    "on-accent": "7 12 9",
    "font-sans": "'Atkinson Hyperlegible', system-ui, sans-serif"
  }
}
```

| Field | What it is |
|---|---|
| `slandrTheme` | The format's version: `1`, `2` for a file that uses anything under [Format 2](#format-2), `3` for one that uses anything listed under [Format 3](#format-3), `4` for one that uses anything listed under [Format 4](#format-4), `5` for one that uses anything under [Format 5](#format-5), or `6` for one that names [shades of readers' accents](#format-6). [What each number loads on](#what-each-number-loads-on) |
| `name` | Up to 64 characters; shown on the Appearance page |
| `author` | Optional, up to 64 characters |
| `base` | `light`, `dark` or `midnight`: the built-in theme it starts from. Whatever the tokens don't set comes from it, and so do the things computed in code (role colors on dark backgrounds) |
| `tokens` | Values for the tokens below; only names from the list. At least one, unless a file of format 2 or later sets something else |
| `accents` | [Format 6](#format-6): the theme's own shade of a reader's accent, for an accent that doesn't read on it as Slandr draws it |

A color is `"R G B"`, three numbers from 0 to 255 separated by spaces (the app adds transparency itself, which is why it isn't `#rrggbb`). A font is a font-family list as CSS writes it: names, quotes and commas, nothing else. The font must be installed on the reader's device; the file can't bring one along yet.

**Start from the current look:** **Save the current look as a file** on the Appearance page writes every token of what's on screen, so you can edit from there. With a theme file on, it also writes that theme's corners, backdrop, glow, display type, depth, texture, code's type and its shades of readers' accents (which make the file [format 6](#format-6)), so the file is the theme that was on. While one of the instance's own themes is on, the button is off and the page says why. Tokens a later format brought are left out when they are only what the base gives by itself: `on-danger`, which would make the file [format 4](#format-4) for nothing, and the six [code colors](#code-colors) (format 5), which are also left out when the theme on sets none of them. A font that came in an instance's package stays with the instance: the file still names it, and the page tells you.

## The tokens

Surfaces, back to front:

| Token | What it colors |
|---|---|
| `paper` | The page behind everything, and the chat |
| `sidebar` | The channel list and server menu; on a `dark` base the panels beside the chat too (members, a thread, pinned messages) |
| `panel` | Dialogs, and the panels beside the chat on a `light` or `midnight` base |
| `surface` | Cards, inputs and menus |

Text:

| Token | What it colors |
|---|---|
| `ink` | Text |
| `ink-soft` | Quieter text |
| `muted` | Secondary text: times, hints, labels |

Lines and states:

| Token | What it colors |
|---|---|
| `line` | Dividers |
| `edge` | Borders of inputs and buttons |
| `faint` | The lightest borders and dashed outlines |
| `selected` | The selected channel or row; the box a segmented switch sits in; with `hover`, the bones a list shows while it loads |
| `hover` | A row or button under the pointer; the light that crosses a loading bone |
| `track` | An on/off switch's track, sliders and progress bars, small tags, and a server's icon that has no picture or color |

The accent. Without these, the accent the reader picked applies; set all six to fix one. (A reader can still choose their own accent over a theme that fixes one, with a switch under Accent on the Appearance page and on the dashboard's Themes card: the six are then left out, and a glow takes their accent.)

| Token | What it colors |
|---|---|
| `accent` | Buttons, links, the selected state |
| `accent-dark` | The accent under the pointer |
| `accent-soft` | A tint of the accent, behind highlighted rows |
| `accent-ink` | Text in the accent on light surfaces |
| `on-accent` | Text on the accent |
| `wordmark` | The Slandr wordmark |

Meaningful colors:

| Token | What it colors |
|---|---|
| `danger` | Destructive buttons and errors |
| `danger-soft` | Behind a warning |
| `danger-ink` | Warning text |
| `danger-line` | A warning's border |
| `danger-muted` | Quieter warning text |
| `on-danger` | Text on a destructive button. [Format 4](#format-4): a file that sets it says `"slandrTheme": 4`, and loads on Slandr 0.9.13 and later. White on a `light` or `dark` base, near-black on `midnight`: set it when your `danger` needs the other (4.5 to 1 is checked when a package is installed) |
| `leave` | Leaving a call. The words on it are white on a `light` or `dark` base and near-black on `midnight`, so pick a red that carries them: 4.5 to 1 is checked when a package is installed (since 0.9.13) |
| `pin` | The Pinned tag |
| `mark` | A search match, and the message you jumped to. On a `dark` or `midnight` base it comes from the reader's accent (the accent laid thin over the page) unless the file sets it |
| `ok` | Connected, confirmed |
| `warn` | A weak connection |

Code (format 5): the words of a fenced code block, as Slandr's highlighter sorts them ([Code colors](#code-colors)). A block sits on `panel`; inline code stays one color, the message's own. A file that sets one says `"slandrTheme": 5`.

| Token | What it sets |
|---|---|
| `code-keyword` | Keywords (`if`, `return`, `const`), a tag in HTML, a heading in Markdown |
| `code-string` | Strings, an attribute's value, what a diff adds |
| `code-number` | Numbers, `true` and `false`, constants, what a diff takes away |
| `code-comment` | Comments, and the lines that say where a diff is |
| `code-function` | Function and class names, properties, keys, attribute names |
| `code-punctuation` | Brackets, operators and other punctuation |

A call's name labels are drawn from these, so a file has no token for them: on a `light` base they are `accent-ink` darkened, with white words; on a `dark` base `sidebar` with `ink`; on `midnight` `paper` with `ink`. Keep `accent-ink` dark on a light theme.

Red words (an error, "Delete" in a menu) are `danger` itself on a `light` or `midnight` base; on a `dark` base they are the app's own lighter red (224 150 142; 217 137 129 before 0.9.19), since a red deep enough to carry white words is too deep to read on charcoal. A file cannot set it.

A channel's unread dot is `ink` on a `light` base and `accent` on a `dark` or `midnight` one, where everything else unread is already the accent.

Behind a share's picture, before it arrives and around it in full screen, is the base's own near-black (#211f22, #111111, #000000); a theme file cannot set it. Who is talking is marked there in the accent: as it is on a `dark` or `midnight` base, and lifted toward white on a `light` one, where the accent itself would be too dark to see.

Type:

| Token | What it sets |
|---|---|
| `font-display` | Headings and the wordmark |
| `font-sans` | Everything else |

## How it's applied

The file is checked against this list when loaded (anything else is refused with the reason) and tried on the Appearance page first: drawn there, with nothing saved or sent until the reader chooses **Keep it**. Kept, it's on the account as the reader's theme (in the desktop app, on that computer), and put on the page as the base theme plus the tokens as CSS custom properties on the document. It goes on before the page first draws, so there's no flash of the base theme. **Remove** takes it off and goes back to System.

## What a theme can't do

Set anything but what's on this page, bring icons or images (a [texture](#texture) names one of Slandr's own tiles), load anything from another address, or target the app's elements and class names, which are internal and change between releases. A file that tries is refused. Fonts come only inside a package an Admin installs.

## Format 2

Since 0.9.2. Everything here is optional, and still only values: numbers, colors and names from short lists. Slandr draws the backdrop and the glow itself from what the theme says; a theme never supplies CSS.

```json
{
  "slandrTheme": 2,
  "name": "Arcade",
  "base": "midnight",
  "tokens": { "accent": "182 255 60", "on-accent": "7 11 26", "font-display": "'Arcade Display', monospace" },
  "corners": { "control": 3, "card": 4, "pill": 3, "avatar": 12 },
  "backdrop": {
    "layers": [
      { "type": "grid", "color": "80 200 255", "strength": 14, "size": 20 },
      { "type": "radial", "color": "182 255 60", "strength": 18, "at": [70, 0], "size": 60 }
    ],
    "paper": 80, "sidebar": 75, "panel": 75
  },
  "glow": { "color": "182 255 60", "strength": 60 },
  "display": { "case": "upper", "tracking": 8, "weight": 700 },
  "fonts": [{ "family": "Arcade Display", "file": "fonts/display.woff2", "weight": "400 700" }]
}
```

### Corners

Every rounded corner in Slandr is one of four steps. Leave one out and it keeps its usual size.

| Field | What it rounds | Range |
|---|---|---|
| `control` | Buttons, inputs, rows, menus | 0 to 24 px (usually about 10) |
| `card` | Cards, dialogs, sheets | 0 to 40 px (usually about 14) |
| `pill` | The fully round buttons and tags | 0 to 999 px: `0` squares them, `999` keeps them round |
| `avatar` | People's pictures, and servers' icons (since 0.9.13) | 0 to 50 percent: `50` is a circle, `0` a square. Left out, a person's picture is a circle and a server's icon keeps its rounded square (32 percent) |

Dots, switches and progress bars stay round whatever a theme says.

### Backdrop

One picture behind the whole window, made of up to three layers, the first on top. Each layer is a wash of one color at a `strength` from 0 to 100:

| `type` | What it draws | Its own fields |
|---|---|---|
| `linear` | The color fading to nothing along a line | `angle`, 0 to 360 degrees (180 is top to bottom) |
| `radial` | A light of the color around a point | `at`, `[across, down]` in percent of the window, from -50 to 150 so a light can sit past an edge (`[50, 110]` is a glow rising from below the bottom); `size`, 10 to 150 percent |
| `grid` | Thin lines of the color, both ways | `size`, 8 to 200 px apart; `angle`, 0 to 90 degrees, turns the whole grid (0 unless you say; 45 stands the squares on their corners); `weight` (format 5), the lines' width |
| `lines` (format 5) | Lines one way | [Lines](#lines) |

Any layer can say `"where": "chat"` (format 5) to be drawn behind the chat window only: [where a layer is drawn](#where-a-layer-is-drawn).

`paper`, `sidebar` and `panel` say how solid three kinds of surface stay over it, 60 to 100 percent (100 hides the backdrop there; the defaults are 100, 85 and 85):

| Field | What it covers |
|---|---|
| `sidebar` | The channel list, and the list of sections on settings pages |
| `panel` | The members list and the other panels at the side (on a `dark` base they sit back with the channel list and take `sidebar`'s strength) |
| `paper` | The bar across the top of the window, settings and admin pages, and the small paper-colored boxes inside cards |

The bar across the top casts a shadow down over the page, and a page casts one onto the list at its left (the channel list, the conversations, a settings section) (0.9.13). They are drawn over whatever shows there, so a see-through `sidebar` or `paper` keeps them, and a theme sets nothing for them but their kind: black on a `light` or `dark` base, a glow of the theme's `accent` on a `midnight` one unless it says [`depth`](#format-4) `"shadow"`. Where `sidebar` and `paper` are so close that the shadow between them would not be seen, Slandr draws it a step deeper by itself. A glow is light, so it comes from the brighter side (0.9.14): Slandr measures the two sides of each edge as they're worn (a see-through one with the backdrop under it, each layer counted as its color at its strength) and lights the darker side from the brighter one. A `sidebar` brighter than the page glows onto the page beside it; a page brighter than the bar (a backdrop under a thinner `paper`) glows up into the bar and onto the list. The bar across the top is lit from the page below unless the bar is the brighter side, so a bar the same colour as its page glows from beneath. Between a list and the page, where the two sides are too alike to tell (under about 1.02 to 1), nothing glows there and a 1 px line in `line` is drawn instead. A plain shadow is cast by whatever is on top, whatever its color.

**Messages, the dashboard and the Guide have no surface of their own:** they sit straight on the page, so the backdrop shows behind them at its full strength, whatever `paper` says. That is where a backdrop is seen, and it is also where it can make text hard to read. Check your text there yourself: where the layers are strongest, `ink`, `ink-soft`, `muted` and `accent` (links are drawn in it) each want a contrast of 4.5 to 1 with what's behind them. A light wash under dark text and a bright light under pale text are the ones to watch; lower the layer's `strength`, or move the text colors apart from it. Since 0.10.0 the check an instance runs when a package is installed [measures this too](#fonts-and-packages), and warns where the backdrop takes one of the four under 4.5 to 1.

`header` (format 3) is the bar at the top of a channel or conversation, the one with its name and topic: 0 to 100 percent, and 0 unless you set it, which leaves the backdrop showing behind it as it does behind the messages. `100` covers it, for a busy backdrop (a grid) or a display font that needs a plain ground.

#### Motion

A layer can move (format 3; Slandr 0.9.8 and later). It says how, from a short list, and how long one loop takes; Slandr does the moving. A theme never supplies keyframes or CSS.

```json
{ "type": "radial", "color": "255 120 150", "strength": 50, "at": [51, 104], "size": 36,
  "motion": { "type": "breathe", "speed": 40 } }
```

| `motion.type` | What the layer does |
|---|---|
| `drift` | Moves toward the middle of the window and back. A `linear` layer slides along its own line |
| `breathe` | Ebbs, a little smaller and fainter, and swells back |
| `sway` | Moves side to side |
| `scroll` | A `grid` only: moves steadily down, one step of the pattern a loop, so it never seems to jump. That step is a cell for an upright grid and a cell's diagonal for one on its corners |

`speed` is the seconds one loop takes, 20 to 600, and 60 unless you say. Twenty is the quickest there is: a backdrop sits behind text all day.

What to know when you design with it:

- **The layer as you wrote it is the most it ever shows.** Motion only takes away from that (a `breathe` ebbs to about two thirds of its strength), so the contrast you checked still holds.
- **It's still for anyone who hasn't asked for motion.** Two of the reader's settings decide, and a backdrop moves only when both allow it: **Animated images** on **Always** (Your account → Appearance), and **Motion** on **Full** (Your account → Accessibility). With Animated images on **When pointed at** or **Never**, or Motion on **Calm** or **Off** (since 0.9.13; before it Motion had no say), they see the layers at rest, exactly as a theme without `motion` draws them. On a device that asks for less motion both start on the still side (When pointed at, and Off), so nothing moves there until the reader chooses it.
- **It costs the reader very little.** A moving layer is drawn once on a sheet of its own behind the app, and that sheet is only moved, scaled or faded, which a graphics card does without drawing anything again. A browser stops it while the window is hidden.
- A backdrop with no `motion` anywhere is drawn as it always was.
- **A scrolling grid's cell may be drawn a hair off the size you gave** (under a pixel), so that its travel is a whole number of pixels and the loop begins again without a flicker: a 64 px grid at 45 degrees is drawn at 64.35. A grid that doesn't scroll is drawn exactly as written.

### Glow

`{ "color": "R G B", "strength": 0 to 100 }`: a soft light around main buttons and unread badges; never on text.

### Display type

How headings are set, on top of the `font-display` token: `size` (50 to 130 percent of their usual size; under 80 is format 3, and a pixel face wants about 60), `weight` (300 to 900), `case` (`"none"` or `"upper"`), `tracking` (letter spacing, -5 to 20 hundredths of an em).

### Fonts, and packages

A theme can bring its own fonts, as a **package**: a zip (any name) holding `theme.json` and the fonts under `fonts/`.

```
arcade.zip
├── theme.json
└── fonts/
    └── display.woff2
```

Each font is named in `fonts`: its `family` (used in a `font-display` or `font-sans` token), its `file` (`fonts/<name>.woff2`, lowercase), a `weight` (one number, or a range like `"400 700"` for a variable font) and a `style` (`normal` or `italic`). WOFF2 only, up to 600 KB each, six at most, 2 MB for the whole package. Make sure the font's license allows it to be redistributed this way.

A package is installed by an Admin, in **Control panel → Themes**, for everyone on the instance: it is checked first (the format, contrast, that every named font is in the package and is a font, that nothing points outside the instance), and the checks are shown before anything is kept. The instance then serves the fonts itself. Since 0.9.18 a server's moderators can also upload a package for their server alone (**Server settings → Theme**, where the instance allows it), checked the same way at a server's limits: 1 MB for the package and three fonts at the most. A theme for a server should pass every contrast check: one that fails can't be worn, and its readers include everyone in the server, whatever accent each picked (the theme's own accent wins there). A theme file someone loads for themselves in Appearance can use everything in format 2 except fonts.

**What the contrast check measures** (since 0.9.13; before it, `ink` on `paper` alone, and only when a file set both). Each pair is measured on the colors the page will really have, the file's tokens over its base's own, so a pair is measured when the file sets either side of it (or names it in a [shade](#format-6) of a reader's accent). A pair the file sets no token of is the base's own, and isn't listed.

| What | The pair | The least |
|---|---|---|
| Text on the page | `ink` on `paper` | 4.5 to 1 |
| The keyboard's focus ring | `accent` at 90 percent, on `paper` and on `surface` | 3 to 1 |
| The words on a destructive button | `on-danger` on `danger` | 4.5 to 1 |
| The words on Leave, in a call | the words the base draws on it (white on a `light` or `dark` base, near-black on `midnight`), on `leave` | 4.5 to 1 |
| A segmented switch's chosen segment, on its track | `accent` (its ring) on `selected` (the track) | 3 to 1 |
| The chosen segment's words | `accent-ink` on `accent-soft` | 4.5 to 1 |
| The other segments' words | `ink` on `selected` | 4.5 to 1 |
| Text over the backdrop (0.10.0; a warning only) | `ink`, `ink-soft`, `muted` and `accent` (links) on every ground the backdrop makes at one point: in the chat window every layer and each margin, on the other pages the layers behind the whole window. Without a backdrop, `ink-soft`, `muted` and `accent` on `paper` | 4.5 to 1 |
| Text over a [texture](#texture) (format 5) | `ink`, `ink-soft`, `muted`, `accent-ink`, `ok` and `warn` (and `pin` on the page) on each ground the texture lies on, at the texture's darkest and its lightest | 4.5 to 1 |
| [Code](#code-colors) (format 5) | each of the six code colors on `panel` (a block) and on `surface` (inline code's card) | 4.5 to 1 |
| A reader's accent in the theme's own [shade](#format-6) of it (format 6) | every pair above that reads the accent, with the shade's tokens in place of the accent's | as that pair's |

**A pair of the theme's own colors that falls short refuses the package.** It isn't installed, and the dialog names the pair and its contrast. That includes the accent wherever the file sets the accent tokens the pair reads.

**A reader's accent that falls short is a warning, and the package installs.** Where a file leaves the accent to the reader, each of the nine built-in accents is measured on the file's colors, and the same for a theme that fixes all six accent tokens, since a reader can put their own accent over it. The dialog lists which accents draw a faint ring or a weak switch on this theme, so the Admin knows before installing: readers who pick those will see it (for a theme that fixes all six, only readers who also turn on **Use my accent** over it). A file that sets one of `accent-ink` and `accent-soft` and not the other is measured against every accent's other half: short with all nine, it's the file's own color and is refused, with a note to set the two together; short with some, it warns as above. To be rid of the warning, set the accent, name a [shade](#format-6) of each of those accents that reads, or move `paper`, `surface` or `selected` away from those accents.

**A shade the theme names for a reader's accent is the theme's own color** (format 6). Each pair that reads that accent is measured with the shade in its place, and held as the file's colors are: short on the focus ring, a switch or a texture, the package is refused, and the dialog says which accent's shade it is ("That is the theme's own shade of violet (accents.violet), which readers who pick violet see."); short over the backdrop, it warns as the file's own colors do ("its shade of violet falls to contrast …"). So a shade can't be used to hide an accent behind the page, and a server's upload is held the same way. An accent the file names no shade of is measured as Slandr draws it, and warns as above.

**Text over the backdrop only ever warns** (0.10.0). The backdrop is sampled point by point over eight window shapes, from a phone to an ultrawide display, each layer at its strength at that point as the app draws it (a radial's fall-off, a linear's run along its angle, a lines layer's line there or not, and a grid's two sets of lines, both where they cross) and at the most its motion brings there; the page's own color with nothing over it is one of the grounds. So two lights in opposite corners aren't added together, and two around one center are. Where the file has its own texture, `ink`, `ink-soft` and `muted` there are the [texture check's](#texture), which refuses; `accent` is held everywhere. The warning names the color that falls furthest, where, and its contrast; for the readers' accents, which of the nine fall short as links (an accent the theme names a [shade](#format-6) of is measured in that shade, as the theme's own color). A theme without a backdrop gets a line only when `ink-soft`, `muted` or links fall short on its own page (`ink` there is the first row's, and refuses). Lower the layers' strength, or move the text colors further from them.

**Code colors a theme doesn't set** are its base's own, and they are measured when the theme moves `panel` or `surface`. Where they fall short there the theme installs with a warning ("Code shows in one color on this theme: …"), and its code is drawn in its `ink`, one readable color; set the six code colors to color it. A theme that sets any code color has chosen to color code, so all six are held to the line (the base's beside its own too) and one falling short refuses it, by name.

The backdrop isn't looked at ([check that yourself](#backdrop)) except under a texture, and neither is a theme file someone loads for themselves in Appearance, which they see before they keep it.

### The instance's order

People see the instance's themes in the order the Admin sets in **Control panel → Themes** (0.9.14), after Light, Dark and Midnight: in Appearance, under "From <instance>", and on the dashboard's Themes card. `GET /api/themes` (the themes offered, for anyone signed in) and `GET /api/instance/themes` (every installed theme, the ones turned off too, for **Manage access**) both answer in that order. A theme installed goes last; themes installed before 0.9.14 keep the order they were installed in.

`PUT /api/instance/themes/order { ids }`, for **Manage access**, sets it: the id of every installed theme, each once, first to last (one that's off keeps its place). `200` with `{ ids }`; `400` if the list misses one, names one twice or names an id that isn't installed here. A change is in the audit log once, as "reordered the themes", with the names in their new order. Everyone connected hears `themes:changed`, with nothing in it, whenever the themes offered change (one installed, turned on or off, removed, or the order changed), and asks `GET /api/themes` again.

## Format 3

Format 3 adds nothing of its own: it is the number for what Slandr 0.9.8 added to format 2 without changing the number. A file says `"slandrTheme": 3` when it uses any of these:

- a layer's [`motion`](#motion);
- a `grid` layer's `angle`, other than 0;
- the backdrop's `header`, above 0;
- a `radial` layer's `at` past the window's edge (under 0 or over 100);
- a display `size` under 80.

A file that says `2` and uses them still loads, since 0.9.8 and 0.9.9 wrote them that way: [what each number loads on](#what-each-number-loads-on) is below.

## Format 4

Format 4 is the number for what Slandr 0.9.13 added to a theme file. A file says `"slandrTheme": 4` when it uses any of these:

- the [`on-danger`](#the-tokens) token, the text on a destructive button;
- `depth`, how a theme on a `midnight` base draws its depth: `"glow"` or `"shadow"`.

`depth` decides what lies under something else and what stands over it is drawn with: the list under the page, the page under the bar across the top, the server rail, and the dashboard's cards, menus, dialogs and the column at the right over the page. On black a shadow can't be seen, so a `midnight` base draws all of it as a glow of the accent, which is `"glow"` and what a `midnight` theme gets when it leaves the field out; a theme whose ground is a colour a shadow shows on says `"shadow"` and gets plain black shadows, a step darker than a `dark` base's. The shadows are Slandr's own, and a theme picks only their kind. A `light` or `dark` base always draws plain shadows, so a file on one that sets `depth` is refused.

That is all of it so far. Anything else 0.9.13 adds to a theme file is listed here, under the same number.

This list is enforced, where format 3's is not: a file that says `1`, `2` or `3` and sets `on-danger` or `depth` is refused, and told which number it needs ("The on-danger token needs "slandrTheme": 4", "Depth needs "slandrTheme": 4"). No released Slandr ever read either under an older number, so no theme that loaded stops loading. And a Slandr older than 0.9.13 that meets a file saying `4` answers that the file is newer than it reads; a file saying `3` with the token in it would be refused there for a key it doesn't know.

A format 4 file can say everything a format 1, 2 or 3 file can. A theme that doesn't need its own `on-danger` should leave it out and say `3` or less: it then loads on older instances too, with the base's own words on its red (white on a `light` or `dark` base, near-black on `midnight`).

## Format 5

Format 5 is the number for what Slandr 0.9.15 added to a theme file, for paper you can feel and a page with rules. A file says `"slandrTheme": 5` when it uses any of these:

- a [`texture`](#texture);
- a [`lines`](#lines) layer in its backdrop, and its [feed holes](#feed-holes);
- a layer that says [`where`](#where-a-layer-is-drawn);
- a `grid` layer's `weight`;
- a [code color](#code-colors) token, or `code`, code's type.

As with format 4, the list is enforced: a file that says `1` to `4` and uses one is refused, and told which number it needs ("Texture needs "slandrTheme": 5", "A lines layer needs "slandrTheme": 5"). A Slandr before 0.9.15 that meets a file saying `5` answers that the file is newer than it reads.

```json
{
  "slandrTheme": 5,
  "name": "Notebook",
  "base": "light",
  "tokens": { "paper": "253 252 247", "ink": "28 34 52" },
  "backdrop": {
    "layers": [
      { "type": "lines", "color": "120 170 230", "strength": 18, "size": 26,
        "margin": { "color": "224 90 90", "strength": 18, "at": "gutter", "weight": 1.5 }, "where": "chat" }
    ],
    "header": 100
  },
  "texture": {
    "columns": [{ "tile": "tooth", "blend": "soft-light", "strength": 35, "soften": 0.8 }],
    "home": [{ "tile": "tooth", "blend": "soft-light", "strength": 60 }]
  }
}
```

### Texture

Slandr ships a short list of grey tiles and blends them into the ground under them, so a page can have paper's tooth, a slate its grit or newsprint its dot screen. A theme names tiles from the list; it never brings an image, and a name not on the list is refused.

| `tile` | What it is | Size |
|---|---|---|
| `grain` | Fine grain, a pixel or so | 256 px |
| `tooth` | Paper's surface lit from the top left: small bumps | 256 px |
| `mottle` | Clouds of a few sizes: uneven pulp, a cyanotype's exposure | 512 px |
| `haze`, `haze-xl` | The light half of the mottle: the film on a used chalkboard (`haze-xl` is larger, so its repeat doesn't show on a wide page) | 512, 1024 px |
| `dust-light`, `dust-dark` | Sparse specks, light (chalk dust) or dark (inclusions in reed paper) | 256 px |
| `fiber-across`, `fiber-cross` | Reed paper's strips, one way or laid across each other | 512 px |
| `smear` | An eraser's long soft strokes, lighter only | 512 px |
| `halftone` | A newspaper's dot screen at 45 degrees, darker only | 252 px |
| `punch` | A punched card held up to a light: holes brighter than the card, each with a dark rim | 240 px |
| `grain-d`, `tooth-d`, `mottle-d` | The dark halves of grain, tooth and mottle: they only darken, for a dark theme | as theirs |

Each tile is grey around the middle (128), where a soft-light or overlay blend changes nothing: lighter than that lightens the ground, darker darkens it. The tiles are made by a script kept with Slandr's own packs, and are drawn at their own size, repeating.

`texture` has up to three places, each a list of one or two tiles, the first on top:

| Place | Where it lies |
|---|---|
| `chat` | The chat window: a channel, a conversation, a forum, pages |
| `columns` | The two columns beside it: the channel or conversation list, and the column at the right (members, a thread, pinned messages, a stage's chat). On a phone the channel list's drawer and those panels carry it too |
| `home` | The dashboard (Home until 0.9.19; the key keeps the name) and calls (a voice channel, a stage), their wide open ground |

| Field | What it is |
|---|---|
| `tile` | A name from the list above |
| `blend` | `soft-light` (unless you say), `overlay` (stronger, and reaches white and black) or `multiply` (only darkens; its middle grey halves the ground at full strength) |
| `strength` | 0 to 100: how much of the blend shows |
| `soften` | On `columns` only: a blur of 0 to 4 px on the tile before it's blended, so the texture softens and the words over it stay sharp. The chat window, the dashboard and calls keep a texture sharp (a blur there reads as a low-resolution picture), and a `soften` there is refused |

A texture never moves: under a backdrop that moves it holds still, and the reader's Motion setting changes nothing in it. With forced colours (Windows High Contrast and the like) none is drawn. Over the chat window and the dashboard a texture lies on the page and its backdrop together, under a lines layer's `margin`; on a column, on the column's own color, and where the column is see-through over a backdrop (its `sidebar` or `panel` under 100), the tile's own grey shows through with the column's color, the page and its texture under both: a tile darker than 128 still lightens a dark column it shows through, the `-d` tiles too.

**Keeping text readable.** A texture should move the ground away from the text: on a dark theme use tiles that only darken (the `-d` tiles, `dust-dark`, `halftone`), and give anything that lightens only a little strength; on a light theme, the other way round. A texture on the columns is safest on solid columns. When a package is installed the check measures it: each text color (`ink`, `ink-soft`, `muted`, `accent-ink`, `ok`, `warn`, and `pin` on the page) against each ground the texture lies on, with each tile at its darkest and at its lightest (its 1st and 99th percentile grey) through its blend at its strength, the area's tiles laid as they're drawn. The grounds:

- **the page under the chat window and under the dashboard**, with the backdrop that shows there taken every way its layers can lie at one point: each layer (and, in the chat window, each `margin`) at its full strength or not at all, so a dark layer stacked over a light one can't hide the light one where they don't overlap. A radial whose center is outside the window counts with the most of it that reaches inside, in the window shape that brings it furthest in;
- **both columns**, each its color with its tiles blended over it as the browser composites them: at the column's solidity, over the page under it (the backdrop every way it can lie, and the chat window's or the dashboard's texture), so a see-through column counts the tile's own grey that shows through.

Under 4.5 to 1 refuses the theme, with a sentence naming the tile ("…the smear tile lightens it until muted text falls to contrast 4.00…"), or the backdrop where it falls short with no tile at all, or the theme's own colors where they fall short before any texture. Where the file leaves the accent to the reader, an accent whose words fall short over the texture is a warning, and the theme installs.

### Lines

A `lines` layer draws lines one way across the backdrop, as a ruled page or a printer's fanfold paper has:

| Field | What it is |
|---|---|
| `color`, `strength` | As every layer's |
| `size` | 4 to 200 px from one line to the next (24 unless you say) |
| `angle` | 0 to 180 degrees: `0` runs them across the window, from its top edge, `90` down it, from its left (0 unless you say) |
| `weight` | Each line's width, 0.5 to 100 px and less than `size` (1 unless you say): half the size makes even bands |
| `margin` | Optional: one more line down the chat window, with its own `color` and `strength` and a `weight` (1 unless you say). `at` says where: `"gutter"` puts it between the messages' avatars and their names and words, as a notebook's margin has the avatars in it and the writing to its right, and it follows the list wherever its layout moves them (Compact, where the times stand in the margin, a phone's narrower padding, a conversation's bubbles); a number puts it that many px (0 to 400) from the chat window's left edge. A margin is drawn in the chat window only, wherever its layer is |
| `feed` | Optional: [feed holes](#feed-holes) down each side of the chat window |

A `lines` layer never moves; beside layers that do, it stays still.

```json
{ "type": "lines", "color": "170 212 170", "strength": 25, "size": 88, "weight": 44 }
```

#### Feed holes

A `lines` layer's `feed` puts a strip down each side of the chat window, with a round hole every so often and a perforation along the strip's inner edge, as the tractor-feed paper of an old printer has. Slandr draws them in the theme's own colors, never from an image: each hole in `selected`, with a faint ring of `edge`, and the perforation in `edge`.

| Field | What it is |
|---|---|
| `width` | Each strip's width, 12 to 28 px (22 unless you say) |
| `hole` | The hole's radius, 1.5 to 10 px (4 unless you say: a hole 8 px across), at most half the strip less 2 px, so the hole and its ring stay clear of the perforation |
| `spacing` | 6 to 64 px from one hole to the next (24 unless you say), and at least twice the hole and 4 px, so the holes never touch |
| `perforation` | The line along each strip's inner edge: `true` or `"dashed"` (the default), `"dotted"`, `"solid"`, or `false` for none |

They are the chat window's: a channel, a conversation and a forum, and a thread or a page's discussion where it is the whole page (on a phone, and in a window too narrow for the column beside the chat). They never show on the dashboard, in a call or in settings. The left strip lies in the room the message list leaves before the avatars, so nothing moves; the messages give up the right strip's width, so a long line never runs under the holes, and with a panel open (Members, a thread) the right strip runs down the panel's edge. The holes hold still with the backdrop as the messages scroll. On a phone (under 768 px wide) the strips are smaller: the width at six elevenths, the hole and the spacing at three quarters (22, 4 and 24 are 12, 3 and 18). With forced colours (Windows High Contrast and the like) none are drawn. Should two `lines` layers have a feed, the first one's is drawn.

```json
{ "type": "lines", "color": "170 212 170", "strength": 25, "size": 88, "weight": 44,
  "feed": { "width": 22, "hole": 4, "spacing": 24, "perforation": "dashed" } }
```

A file that says `1` to `4` and has one is refused: "A lines layer with feed holes needs "slandrTheme": 5".

### Code colors

A fenced block with a language tag is colored by Slandr's highlighter in six colors a theme sets as [tokens](#the-tokens) (`code-keyword` … `code-punctuation`). A theme that sets none gets its base's own palette, so every theme colors code; each base's six pass 4.5 to 1 on its `panel` and `surface` (Light at 5.55 or better, Dark 5.26, Midnight 5.82). Inline code stays one color.

Beside each color, `code` gives its type: a `weight` (300 to 900, in hundreds), `italic` and `underline` (true or false), keyed by the color's kind without `code-`. A theme in one ink can still tell a keyword from a name:

```json
{
  "slandrTheme": 5,
  "name": "Greenbar",
  "base": "light",
  "tokens": { "code-keyword": "30 36 32", "code-string": "12 92 68", "code-comment": "86 98 88", "code-function": "30 36 32" },
  "code": { "keyword": { "weight": 700 }, "function": { "underline": true }, "comment": { "italic": true } }
}
```

The highlighter reads the fence's tag (any case): `javascript` (`js`, `jsx`, `mjs`, `cjs`, `node`), `typescript` (`ts`, `tsx`, `mts`, `cts`), `json` (`jsonc`, `json5`, `webmanifest`), `python` (`py`, `python3`, `py3`), `bash` (`sh`, `shell`, `zsh`, `shellscript`), `css`, `html` (`htm`, `xhtml`, `xml`, `svg`, `markup`), `sql` (`mysql`, `postgres`, `postgresql`, `psql`, `sqlite`), `rust` (`rs`), `go` (`golang`), `c` (`h`), `cpp` (`c++`, `cc`, `cxx`, `hpp`, `hh`, `hxx`, `h++`), `csharp` (`cs`, `c#`, `dotnet`), `java`, `yaml` (`yml`), `markdown` (`md`), `diff` (`patch`). Any other tag, or none, leaves the block plain, as does a block over 20,000 characters or 1,000 lines. It is [Prism](https://prismjs.com) (MIT), loaded a language at a time when a block in it first comes on screen; only its tokenizer is used, and Slandr draws the words itself, so a block is only ever text. An encrypted conversation is colored on your device from what it decrypted. How Prism's token types become the six:

| Color | Prism's types (or a grammar's alias for one) |
|---|---|
| `code-keyword` | `keyword`, `atrule`, `rule`, `important`, `tag`, `title`, `directive`, `macro` |
| `code-string` | `string`, `char`, `attr-value`, `template-string`, `regex`, `url`, `inserted` |
| `code-number` | `number`, `boolean`, `constant`, `symbol`, `hexcode`, `color`, `unit`, `entity`, `deleted` |
| `code-comment` | `comment`, `prolog`, `doctype`, `cdata`, `shebang`, `coord` |
| `code-function` | `function`, `class-name`, `builtin`, `property`, `key`, `attr-name`, `selector`, `annotation`, `decorator` |
| `code-punctuation` | `punctuation`, `operator` |

A token's type is looked up first, then its aliases; one in none of these takes the color of the token around it, and text in none is the block's own. These names are Prism's and may grow with a new grammar; the six tokens are the stable part.

### Where a layer is drawn

Left out, a layer is behind the whole window, as layers always were. `"where": "chat"` draws it behind the chat window only (a channel, a conversation, a forum or pages) and not on the dashboard, in a call or on a settings page: a drafting grid or a ruled page belongs to the page you write on. Where a chat window is open the page wears every layer in the file's order; elsewhere, only those without `where`. A layer for the chat window can't move (`motion` with it is refused), and beside layers that do move it lies under them, whatever the file's order: they're drawn on sheets over the page, and it is the page's own still picture. If every layer says `chat`, the dashboard and calls have the plain `paper`.

### A grid's weight

A `grid` layer's `weight` is its lines' width, 0.5 to 10 px and less than its `size` (1 unless you say): `{ "type": "grid", "color": "206 228 255", "strength": 15, "size": 80, "weight": 1.5 }`. A grid that scrolls has its cell nudged by under a pixel so each loop ends where it began; its lines are drawn under that cell, keeping the gap you wrote (up to a pixel), so they never close into one color.

## Format 6

Format 6 is the number for what Slandr 0.10.0 added to a theme file. A file says `"slandrTheme": 6` when it uses this:

- [`accents`](#shades-of-readers-accents), its own shades of readers' accents.

That is all of it so far. Anything else 0.10.0 adds to a theme file is listed here, under the same number. The list is enforced: a file that says `5` or less and names `accents` is refused ("Shades of readers' accents need "slandrTheme": 6"), and a Slandr older than 0.10.0 that meets a file saying `6` answers that the file is newer than it reads.

### Shades of readers' accents

A theme that leaves the accent to the reader (or fixes all six accent tokens, which a reader can put their own accent over with **Use my accent**) is worn in every one of the nine accents. On a strong backdrop or an unusual page color some of them may not read as links, or draw a faint ring, and the [install check](#fonts-and-packages) warns about those. `accents` lets the theme draw such an accent a shade lighter or darker:

```json
"accents": {
  "violet": { "accent": "188 161 255", "accent-dark": "205 183 255", "accent-ink": "209 188 255" },
  "pine": { "accent": "22 90 74", "accent-dark": "13 64 52" }
}
```

- The keys are the nine accents' names: `plum`, `violet`, `iris`, `ocean`, `pine`, `moss`, `ochre`, `amber` and `slate`. Each names one or more of the six accent tokens (`accent`, `accent-dark`, `accent-soft`, `accent-ink`, `on-accent` and `wordmark`), colors only. Anything else is refused, with where in the file: an accent or a token that isn't one of these, a value that isn't `"R G B"`, a shade with nothing in it.
- A shade shows wherever that reader's accent would show on the theme, and nowhere else: the tokens the theme leaves to the reader, and with **Use my accent** over a theme that fixes all six, every one. So a token the theme sets itself, in a theme that doesn't fix all six, never shows a reader's accent, and a shade for it is refused ("The theme sets accent itself, so a reader's violet never shows there").
- A reader who picked violet still sees violet in their settings, on the accent swatches and in the tab's icon; the page draws the theme's shade of it. Appearance says so, under **Use my accent** for a theme that fixes all six, or under the accent swatches for one that leaves the accent open ("Vice draws Violet a shade lighter, so links read on it."): "lighter" or "darker" as the shade's `accent` is against the accent as Slandr draws it on the theme's base, and only for a shade that names `accent` (one that names only, say, `accent-ink` goes on without a line).
- The shade is the theme's own color in the [install check](#fonts-and-packages): refused where the file's own colors are refused, and warned of over the backdrop as they are.

Keep a shade to the least move that reads, in lightness only, so a reader's violet still looks like violet: Slandr's own packs keep each accent's hue and move it a step at a time until it reads (a script kept with the packs writes them).

## What each number loads on

| The file says | It loads on |
|---|---|
| `1` | Slandr 0.8.0 and later |
| `2` | 0.9.2 and later |
| `3` | 0.9.10 and later |
| `4` | 0.9.13 and later |
| `5` | 0.9.15 and later |
| `6` | 0.10.0 and later |
| `2`, and uses something from [format 3's list](#format-3) | 0.9.8 and later. Slandr 0.9.8 and 0.9.9 read these only in a file that says `2`, and refuse one that says `3` |

So say the lowest number that covers what the theme uses: `6` if it names shades of readers' accents, `5` if it has a texture, a `lines` layer, a layer that says `where`, a grid's `weight` or code colors, `4` if it sets `on-danger` or `depth`, otherwise `3` for a new theme, and `2` only if it has to load on an instance still on 0.9.8 or 0.9.9. A Slandr that meets a format newer than it reads says so ("format 7, newer than this version of Slandr reads") and changes nothing. **Save the current look as a file** writes the lowest number that carries the look.
