# Your own theme

Besides Light, Dark and Midnight, Slandr can wear a theme file: a small file of colors and fonts that someone made, on top of one of those three. Load it in **Your account → Appearance → Your own theme**, and it follows you to every device like the rest of Appearance.

## Loading one

**Load a theme file…** and pick the file, or drop it anywhere on the Appearance page. You see it first: the page wears the theme, and nothing is saved yet.

- **Keep it** saves it. It appears as a card under **Theme**, so you can switch between it and the built-in themes; the card says which theme it's based on and who made it.
- **Put it back** takes it off again. So does leaving the page, or picking another theme.

While you're trying a file you can change the accent to see the theme with each, and load the file again after editing it, as often as you like. A file can't bring fonts (only a theme an Admin installs as a package can): when the face it names for its headings or its text isn't on your device, the page says so, and that text shows in the next face the file names. In the desktop app, **Keep it** keeps the theme on that computer, like the rest of Appearance there.

If the file isn't a theme, you're told why: a theme is only values for the app's colors and fonts, never code or anything the app would fetch, so it can change how things look and nothing else.

## Making one

**Save the current look as a file** writes what's on screen right now as a theme file: the colors and fonts, and a theme's corners, backdrop, glow and heading style when one is on. Open it in a text editor, change some values, load it back to try it. A file you're trying is saved the same way. [Themes](../api/themes.md) explains every value.

While one of your instance's own themes is on (the ones under "From <your instance>"), the look isn't saved as a file: that theme is the instance's. Pick another theme to save yours.

## Your instance's themes

A theme your instance's Admins installed is worn on that instance only. In a browser it's kept with your account there. In [the desktop app](desktop-app.md) it's kept for that instance, apart from the look you chose for the computer: switch to another instance and you see your own look; switch back and the theme is on again. If the instance stops offering the theme, your own look comes back and you're told.

## Your accent with a theme

A theme that comes with its own accent shows a switch under **Accent** on the Appearance page, and under the accents on your dashboard's **Themes** card: **Use my accent with <the theme>**. Until it's on, an accent you press is kept (for your profile card and the built-in themes) and the theme keeps its own. On, the theme keeps its colors and its buttons, links and glow take the accent you picked. The theme's author chose its accent to go with its colors, so not every accent will look as good; it's your call, and off again is one click. While it's on, the pictures of such themes on Appearance and your dashboard show your accent, as they'll be worn. It counts only for a theme that sets its whole accent: one that sets part of it keeps what it sets. Some themes draw an accent a shade lighter or darker, where it wouldn't read as links on their colors (since 0.10.0): your settings still show the accent you picked, and Appearance says so under it ("Vice draws Violet a shade lighter, so links read on it.").

## A server's own theme

Since 0.9.18 a server can wear a theme its moderators picked ([Your server's own theme](../moderators/server-theme.md)). While you're in it (its channels, the chat, calls and its own pages) you see the server's theme, with its own accent; on your dashboard, in direct messages and in settings you're in yours again, your accent too. The change is a short cross-fade, or instant with **Motion** on **Off** (Accessibility). Reduced motion and your other Accessibility settings hold in any theme.

To keep your own:

- **Use my theme here**, in the server's menu (the server's name at the top right, or a right click on it in your dashboard's rail; on a phone, the server's menu), keeps that one server in your theme. **Undo** turns it back for a few seconds after. Reopened, the menu says which theme the server wears.
- **Use servers' themes**, in **Appearance**, right under Theme: on to start; off, every server looks like your own theme. Under it, the servers where you chose Use my theme here, each with **Use theirs**. Turning it off and on again leaves that list as it was.

Both are kept on your account, so every device, the desktop app included, shows the same, and your other open tabs follow at once. A server's theme that doesn't pass Slandr's contrast checks isn't shown to anyone: the server is in your own theme, and its menu says why.

## Taking it off

**Remove** on the Appearance page. You're back on System; the file stays on your computer.
