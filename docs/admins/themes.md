# Themes

Slandr comes with Light, Dark and Midnight. In **Control panel → Themes** you can install more for everyone on your instance; people pick them in **Appearance**, under "From <your instance>".

## What a theme is

A package of values: colors, corner shapes, a backdrop behind the window, a glow, how headings are set, a texture from Slandr's own tiles and code colors (since 0.9.15), and optionally its own fonts. It is never code, and it can't load anything from another address. [Themes](../api/themes.md) describes the format, for anyone who wants to make one.

## Installing one

**Install a theme…** takes a `.zip` package (a `theme.json` and its fonts) or a theme file alone, up to 2 MB. It is checked before anything is kept, and you see the checks:

- the format is one this version of Slandr understands (a theme made for a newer Slandr says so: update Slandr, then install it)
- its colors pass contrast: text on the page, the keyboard's focus ring, the words on a destructive button and on Leave, and a switch's chosen option and its words (each is measured when the theme sets one of the colors it takes; [Themes](../api/themes.md#fonts-and-packages) lists the pairs), and, for a theme with a texture (0.9.15), text over the texture at its darkest and its lightest (a refusal names the tile), text over its backdrop (0.10.0: `ink`, `ink-soft`, `muted` and links where the layers are strongest; a warning, never a refusal), and its code colors (0.9.15) in a code block and inline (a refusal names the color; a theme that sets none, but whose own panel its base's code colors don't read on, installs with a warning and shows code in one color)
- every font it names is inside the package, really is a font, and is 600 KB or smaller (a font too large is named with its size); six at most, none named like Slandr's own faces (Newsreader, Public Sans) or a kind of font (serif, monospace…), and the package unpacks to no more than twice its limit. Only `theme.json` and the fonts it names are unpacked, each no further than the size the package's own list gives it (0.10.0): a file that unpacks to more than that is refused as damaged ("The package can't be opened", or "The package's fonts can't be opened"), as are files packed any way but stored or deflated, and encrypted ones
- nothing in it points outside your instance
- each font survives being decoded and encoded again (0.9.18): what your instance keeps and serves is the re-encoded font, never the uploaded file, and one that doesn't come through is refused ("isn't a usable WOFF2 font")

Re-encoding means a font reaches people only as font tables Google's WOFF2 decoder could read and its encoder wrote again: a broken or disguised file, or anything tucked around the tables, stops here, and browsers' own font checks see a cleanly made file. It doesn't look inside the tables (glyph shapes, hinting, layout rules), which pass through as they are; a full check of those is planned for 0.10.0's security review. Themes installed before 0.9.18 keep the font files they were stored with: install a theme again to have its fonts re-encoded.

If a check fails, the theme isn't installed and the dialog says which one. Ask whoever made it for a package that passes.

A line with a warning sign is not a failure, and the theme can be installed. It means some of the nine accents draw a faint focus ring or a weak switch on the theme's colors: the theme leaves the accent to each person, or it has an accent of its own that a person can put theirs over. The line names those accents: people who use one will see it, and can choose another accent or theme. A theme can name its own shade of an accent, a little lighter or darker so it reads (format 6, since 0.10.0; [Themes](../api/themes.md#format-6)): that accent isn't named in the line, and the shade is checked as the theme's own color, so one that falls short on the focus ring or a switch refuses the theme. The line also lists "Shades of readers' accents: values only" among what the theme sets.

## Slandr's own themes

With no theme installed, the page says so, and once Slandr's release notes name the deployers' server (with **Check for a newer Slandr** on, [Health](health.md#slandr-here-the-version-and-a-newer-one)), it points there: new themes come there first, and deployers share their own (0.9.18).

Slandr's own eighteen themes are free for everyone, as packages you install the same way: the Original Set (Arcade, Vice, Grid, Abyss, Sorbet and Daybreak), the Stationery Set (Papyrus, Blueprint, Chalkboard, Architect, Newsprint and Notebook) and the Developer Set (Log, Phosphor, Manpage, Syntax, Greenbar and Punchcard). The packages will be on [slandr.dev's themes page](https://slandr.dev/themes) when slandr.dev opens with Slandr 1.0.0, one `.zip` each with a line about it and its fonts; download the ones you want and install each with **Install a theme…**. A new theme comes to the deployers' server first and to slandr.dev a release later. The two sets use theme format 5, so they need Slandr 0.9.15 or later, and since 0.10.0 Abyss, Vice, Chalkboard and Papyrus use format 6 (their own shades of the accents a person can choose), so those four need Slandr 0.10.0 or later; on an older Slandr the check says the theme is made for a newer one. Installing one with the same name as a theme you already have adds it beside the old one: remove the old one first (the people using it go back to their device's theme and can pick the new one).

Each package carries its licenses: the theme itself is under the MIT License (`LICENSE`, copyright Candr Software LLC), so you may use, change and share it freely, keeping the notice; its fonts are each under the SIL Open Font License, in `licenses/`. Every one of the eighteen passes the install check. Blueprint shows two warning lines, kept on purpose: links over its drafting grid in the chat window are faint, in its own amber and in every accent a person can choose (a warning line, as above, not a failure). Abyss, Vice, Chalkboard and Papyrus draw some of the accents a shade lighter (Papyrus darker) so links, the focus ring and a switch's words read on them, and show no warning (since 0.10.0).

## The order people see them in

People see your instance's themes in the order of the list, after Light, Dark and Midnight: in Appearance, under "From <your instance>", and on the dashboard's Themes card. A theme you install goes last. **Move up** and **Move down** beside each theme move it one place, by keyboard too; on a computer you can also drag a theme by the handle at its left. Each change is saved at once and is in the audit log, and people with Appearance or their dashboard open see the new order without reloading. A theme that's turned off keeps its place, so it comes back where it was.

## Offering, and removing

Each installed theme has a switch: off keeps it installed but hides it from Appearance, and takes it off the people using it, who go back to their device's theme. Turn it on again and they can pick it again.

A theme you install is worn on your instance only. The desktop app keeps it for your instance and doesn't show it on any other, and while it's on, **Save the current look as a file** isn't offered. Bear in mind what a theme is, though: colors and other values the page draws, which anyone can read from the page with their browser's own tools. Its fonts are served only by your instance. So the app won't carry your theme elsewhere, but a theme can't be made impossible to copy.

**Remove** deletes it and its fonts. Anyone using it goes back to their device's theme. The list shows how many people use each theme, so you know before you remove one.

Installing, removing and reordering are in the audit log. Fonts in a package are served from your instance to anyone who asks for them by address, so only install fonts whose license allows that.

## Servers' own themes

Since 0.9.18 a server's moderators can give it a theme of its own in **Server settings → Theme** (anyone with **Manage server**): one of the themes you installed, Light, Dark or Midnight, or a package they upload for that server alone ([Your server's own theme](../moderators/server-theme.md)). Picking one of yours needs nothing from you. An install's row here says which servers wear it; turning it off or removing it puts those servers back on each member's own.

A server's upload goes through the checks above, at a server's limits: 1 MB a package, three fonts of 600 KB at the most (every one of Candr's eighteen fits), three themes kept per server. It's worn in that server alone and never offered in Appearance or to another server, its fonts are served by your instance like an install's, and it counts under **Themes** in [Storage](storage.md). A theme that fails a contrast check can't be worn by any server; one of your installs from before the checks says so on its row here.

**Servers may upload their own**, under **Servers' own themes**, is on to start. Off, no server can upload a new theme or replace one; those already uploaded stay worn until you or the server remove them. Below it, every server's upload: who uploaded it and when, its size and fonts, which server and how many members see it (for those who hold **View servers**; anyone else who manages themes sees "a server"), **Look at it** (a preview in its colours) and **Remove**. Removing one asks first and offers a reason, which the server's moderators see in Server settings → Theme; the server goes back to each member's own at once and the theme's fonts are deleted. It's in the audit log (`instance.server-theme.remove`) and the server's (`server.theme.removed`); turning uploads on or off is too.

Bear in mind what an upload is: a file from any server's moderators, drawn for every member there. It's values only, checked as your installs are, and its fonts must be WOFF2; still, a server whose theme bothers people (flashing colours, say) is yours to remove. You can also lock a server's theme ([Locked settings](locked-settings.md)).

## Themes people load for themselves

Anyone can also load a theme file of their own in Appearance. It affects only them, and it can't bring fonts.
