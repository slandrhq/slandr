# Your server's own theme

Since 0.9.18. A server can wear a theme: while people are in it (its channels, the chat, calls, and its own pages: search, Media, events, Welcome and rules) Slandr takes the server's theme; on their dashboard, in direct messages and in settings, everyone keeps their own. **Server settings → Theme**, under Overview, for anyone with **Manage server**, as for the icon.

## Choosing one

The page starts on **Each member's own**: what every server looks like until you pick something, each member seeing it the way they have Slandr set. Under it are the instance's themes:

- **Slandr's own**: Light, Dark and Midnight. Picking one puts everyone in it here (a cinema server in Midnight, say).
- **Installed on <your instance>**: the themes its Admins installed, the same list people see in Appearance.

Each card is a small drawing of the theme with **Aa** in its heading face, and a sun or a moon: whether the theme is light or dark for everyone who sees it. Picking a card shows it at once in the **Preview** beside the list (on a phone or a tall screen, under what the server wears): your server's name, its channels and a few messages in the theme's colours, corners and type. Nothing changes for anyone until you save: a bar at the foot of the page says what will happen ("Pixel Pit will wear Arcade for its 214 members, unless they keep their own"), with **Save changes** and **Undo**.

The theme's own accent is the one used inside your server, whatever accent each member picked; theirs comes back when they leave. A theme that leaves the accent to each person (Light, Dark and Midnight do) shows each member's own.

### Light and dark

A theme is what it is for everyone: Arcade is dark for someone who uses Light, Papyrus light for someone on Midnight. If that matters for your server, pick a theme of the other kind beside it: with a light theme picked, **For members who use a dark theme** offers a switch and **Change…**; members whose own theme is dark (Dark, Midnight or a dark one of their own) see that one in your server, the rest see the first. It works the other way round too. Off, the theme is the same for everyone.

## A theme of your own

**This server's own**, at the foot of the page: **Upload a theme for this server…** takes a theme package (a `.zip` with `theme.json` and its fonts) or a theme file alone, up to 1 MB, with three font files at most (enough for every one of Candr's eighteen themes). It's checked as an Admin's install is, and nothing of it is kept unless every check passes:

- the format is one this version of Slandr reads (a newer one says so, and who can update Slandr: your instance's Admins)
- its colours pass the contrast checks Candr's theme packs pass: text on the page, the keyboard's focus ring, a destructive button's words, a switch's chosen option, text over a texture, code colours. There is no "use it anyway"; the refusal gives the numbers, so whoever made it knows what to change. Text over the theme's backdrop is measured too (0.10.0), and only warns: the theme uploads and can be worn, and the warning says which colour falls short, and where
- each font it names is in the package, a real WOFF2 font, and 600 KB or smaller (a refusal names a font's size), with a name of its own: not one of Slandr's own faces (Newsreader, Public Sans) or a kind of font (serif, monospace…)
- the package holds no more fonts than a theme carries, and doesn't unpack to more than twice its limit; only `theme.json` and its fonts are unpacked, and a file in it that unpacks to more than the package says is refused as damaged (0.10.0)
- each font comes through being decoded and encoded again: what your server's members download is the re-encoded font, not the file you uploaded (see [Themes](../admins/themes.md#installing-one) for what that does and doesn't check)
- nothing in it is code or points outside the instance

A theme that passes is listed under **This server's own** with its file, size, format, fonts and who uploaded it, and picked for you to save. Only your server can wear it: it never shows in anyone's Appearance or another server's list. It's served by your instance and counted in its storage. A server keeps three of its own at the most. **Replace…** uploads a new version in its place (whatever wore the old one wears the new one); **Remove** deletes it and its fonts, and if your server wore it, it goes back to each member's own.

If the instance's Admins have turned off themes uploaded by servers, the upload button is a note saying so: pick one of the instance's themes, or ask an Admin to install yours for everyone. A theme you uploaded before stays worn until you or an Admin remove it.

## What members can do

Members who'd rather keep their own theme can: **Use my theme here** in your server's menu keeps them in their own theme in your server, and **Use servers' themes** in their Appearance keeps them in their own everywhere ([Themes](../using-slandr/themes.md#a-servers-own-theme)). Nobody is told when your server's theme changes; it simply changes.

## When a theme can't be worn

A theme that fails one of the contrast checks can't be picked: its card is dimmed with **Fails a contrast check**, and pointing at it (or the keyboard reaching it) says which. That can happen to a theme installed before Slandr checked contrast (0.9.13). If your server already wears one, its members see their own themes until it's fixed, its menu's **Use my theme here** says why, and this page shows the checks' own words: pick another theme, or ask an Admin for a fixed one.

An Admin can remove a theme your server uploaded, with a reason; this page then says so, with their reason, until you pick another theme. An Admin can also lock the setting ([Locked by an instance Admin](locked-settings.md)). The public server page and invite page are the instance's and keep its look.

Choosing, uploading and removing a theme are in the server's audit trail. A theme your server uploaded goes with it in its archive (Server settings → **Export**) and is checked again where the archive is imported, if that instance allows servers' own themes; Light, Dark or Midnight goes with it too, and a theme the instance installed stays with that instance (the imported server starts on each member's own).
