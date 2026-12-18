# The front page

**Control panel → Front page** (called the About page until 0.9.18) is what a visitor to your instance's address sees before signing in: your welcome, its rules and terms, and your public servers; and how the page shows in search results and in links people share. Everyone reads its words as your instance's **front page**, and anyone can read them, even before signing up, at `/about` (the address keeps its old name, so links to it still work). See [This instance's front page](../using-slandr/about.md) for what they see.

Who can change what:

- **The words, the preview image and the verification codes**: anyone whose instance role has **Edit the front page** (called Edit the About page until 0.9.18; roles that had it keep it). Admins have it to start with; the Creator can give it to another role on **Roles**.
- **Show the front page to visitors** and **Keep this instance out of search engines**: anyone with **Manage access**, because they decide what strangers see at your address. Someone without it sees both switches greyed, with the reason.

Until the welcome is written there's nothing to accept, and the **Front page** card on the dashboard offers its editors **Write the front page** (nobody else sees the card until then). **Open the front page** at the top shows the page as a visitor gets it (signed in, your address takes you to the app instead), on a phone too since 0.9.19. Until a server is public there's no such page (age-restricted servers aren't on it, so with only those public there isn't one either; since 0.10.0 an age-restricted server's own page shows a signed-out visitor only its name and **Sign in**), and a line says so in the button's place.

## Showing it to visitors

**Show the front page to visitors** (it was in Control panel → Servers until 0.9.18) decides what a signed-out visitor gets at your address: on, your welcome and the public servers, each leading to its own page with **Join**, and **Sign in** one press away; off, the sign-in page. It acts at once. The page only exists while public servers are on (Control panel → Servers) and at least one server is public; until then the switch says so, and visitors get the sign-in page whatever it's set to.

## Saying who runs it

**Say who runs <instance>** (from 0.10.0, on by default) puts one line on the sign-in page (below the card), the front page and the Guide: "<instance> is run by the people who set it up. Slandr makes the app they use, and can't see or change anything here." Signed in, on the front page and in the Guide, it adds "For help with <instance>, report a problem: it goes to them", which opens Report a problem (it reaches whoever holds Manage access). Turn it off if you'd rather the pages didn't say it. Changing it needs Manage access, and it goes in the audit log.

## Source code

**Source code** (1.0.0) is where your instance's Admins publish the source of what runs at your address. Leave it empty if you run Slandr as released: `/source`, which the foot of the sign-in pages links as **Source code**, already names the version your instance runs and links that version's source archive. If you changed Slandr (your own code, or a fork), the GNU AGPL asks you to offer your source to everyone who uses it here: give the address where it's published, and `/source` shows it first, as "<instance>'s Admins publish the source of what runs here at <address>", above the official archive. It must be a web address starting with `https://` or `http://`, with a host name or address (no user name or password before it, and no `%` in it) and no invisible or direction-changing characters, 500 characters at most; anything else is refused. It's kept as a browser reads it (`https://ＧＩＴ.example.edu` as `https://git.example.edu/`), so the host `/source` shows is the one its link goes to, and the 500 characters count that form: a path in Japanese, say, is spelled out with nine characters for each of its own, and the page says so before you save. It's saved with the page's **Save**, changing it needs Manage access, and it goes in the audit log. **See the source page** opens `/source` as everyone sees it.

`/source` also lists the plugins built into the pages (`SLANDR_CLIENT_PLUGINS`) and the server's (`SLANDR_PLUGINS`), by name, with the version, licence and source their own `package.json` gives; a plugin named by a path with no `package.json` of its own (the nearest one whose `main` or `exports` is that file, or one in its file's folder when the file is that folder's `index.js`, `.mjs`, `.cjs`, `.ts`, `.mts` or `.cts`, and for the pages' also `.tsx` or `.jsx`; a file behind a link is read where the link leads) is listed by its name alone, whatever another `package.json` says: a one-file plugin beside a repository's own `package.json` takes nothing from it. A source address from a `package.json` follows the same rules as the Admins' own. On an instance that keeps the source archives at `/desktop/source/` (see [The desktop app](desktop-app.md)), it lists every earlier version too.

## Writing the welcome, rules and terms

Write in Markdown on the left; the preview on the right shows it as everyone will see it (on a phone: **Write**, then **Preview**). **See it signed in** opens `/about` as anyone signed in sees it: the words, and under them the public servers as cards to join (called See it as everyone does until 0.9.19; what a visitor sees is **Open the front page**'s).

| Write | For |
|---|---|
| `## Rules` | A heading (`#` to `####`) |
| `**bold**`, `*italic*`, `~~struck~~` | Emphasis |
| `1.` or `-` at the start of lines | Lists; `- [ ]` and `- [x]` for task lists |
| `> ` at the start of lines | A quote |
| `---` on its own line | A dividing line |
| `| A | B |` then `|---|---|` | A table (`:--:` centers a column) |
| `[the Guide](/guide)` | A link: a page in the app (starting with `/`), a website (`https://`) or an email address (`mailto:`) |

No HTML and no images: everything is drawn by the app, so the page can't run scripts. It can be up to 20,000 characters.

## Search and sharing

Last on the page, since 0.9.18: how the front page shows in search results and when someone shares your address. Every field starts empty, and an empty field is made for you as before; its placeholder shows what goes out. Beside the fields (under them on a narrower screen), a preview shows a search result and a chat app's card for the page as you type.

- **Title**: up to 70 characters. Empty, it's your instance's name. Past 60 the field warns you: search results cut titles at about that length.
- **Description**: up to 160 characters. Empty, it's the first lines of your welcome.
- **Preview image**: the picture a shared link shows. Empty, it's Slandr's icon, shown small beside the words. **Upload an image…** crops a picture at 1.91 : 1, the shape link previews use; 1200 × 630 pixels shows large in most apps, and anything under 600 × 315 is refused. JPG, PNG or WebP, up to 8 MB; it's kept as a 1200 × 630 JPEG, which every app reads.
- **Search engine verification**: for Google Search Console and Bing Webmaster Tools. Choose their **HTML tag** method and paste the tag, or only the code in it. Only the code is kept, and only if it's a plain code (letters, digits, `-` and `_`, up to 100); anything else, an address for instance, is refused in words and holds the save. Each goes on the front page as its own meta tag, and on the front page only, so it works while the front page is on.
- **Keep this instance out of search engines**: every public page here (the front page and each public server's) asks search engines not to list it (`noindex`), the sitemap is withheld, and `robots.txt` says so. Pages already listed drop out as search engines visit again, which can take weeks. The front page stays open to anyone with the address, links still work and shared links still show their preview. Each public server's own switch shows on and can't be turned off while this is.

**Structured data is added for you**: the front page tells search engines, as JSON-LD, that your instance is an organization and its public servers its communities, from the name, the welcome and each server's card. Nobody's name and no member counts are in it, and a server kept out of search engines is left out.

Apps keep a link's preview for a while, so where your address was shared already, a change can take a day to show.

## Saving it

A bar appears at the foot of the page once something is changed, with **Undo** beside **Save changes**; one save keeps the welcome and Search and sharing together. Leaving the page while the bar is showing asks first: **Keep editing** or **Leave without saving**. **Save changes** on its own changes the welcome quietly: right for fixing a typo. Two boxes say more:

- **Let everyone know**: the Front page card on everyone's dashboard says **Updated**, with who changed it and your note, until they've read it. **What changed** is a line shown at the top of the page, like "Rule 3 now asks for an email address you check."
- **Ask everyone to accept it again**: for changes to the rules or terms. Nobody can post, react, edit or attach files until they've read it and chosen **I accept** (they can still read everything). It lets everyone know too. You've accepted what you saved.

Once the page is written, everyone who creates an account accepts it as it is ("I've read and accept the rules and terms on … front page"). People who had accounts before the page was written only accept again when you ask them to.

Every save is in the **Audit log**: the welcome with whether you let everyone know or asked them to accept, and what changed; Search and sharing as "changed how the front page shows in search"; the two switches as settings; the privacy notice as "edited the privacy notice".

If a save lands while someone is reading the page (to sign up, or to accept a change), they're asked to read it again: "The rules changed while you were reading. Have a look at the new version." That's true of a quiet save too, from 1.0.0, and of a privacy notice changed, or first written, while someone reads the sign-up page: from 1.0.0's pages, what an account accepted is a text it was shown. An older copy of the pages (the 0.10.2 desktop app, or a tab or installed app opened before the update) sends no revision: its sign-up or accept is checked by the version only, as before 1.0.0, and recorded against the text in force when it's made, even if a quiet save landed while it was open. So is any sign-up while the text has no save in History (a change made by hand, below). Nobody who has already accepted is asked again by a quiet save.

## The privacy notice

From 1.0.0, under the welcome, **Privacy notice** is a second page in Markdown: how your instance handles people's information. It's empty, and off, until you write it; saving it with nothing in it takes it down again. It's saved with the page's one **Save changes**, by whoever holds **Edit the front page**.

Once it's written:

- anyone can read it at `/privacy`, signed in or not, and the foot of the sign-in pages links to it (**Privacy notice**, beside **Source code**), as does **Settings**' list of pages;
- the box on every way to create an account names it: "I've read and accept the rules and terms on … front page, and I've read its privacy notice.", with both pages as plain links under the box that open in a new tab;
- with a privacy notice and no front page written, there's nothing to accept: the line "By creating an account you confirm you've read its privacy notice." is shown above the button instead of the box.

People are shown the privacy notice, not asked to accept it, and saving it holds nobody back: nobody is stopped from posting, and the Front page card doesn't change. If people should hear about a change to it, say so with the welcome's **Let everyone know**.

## History

Every save of the welcome and of the privacy notice is kept, from 1.0.0, word for word: **History**, last on the page, lists them newest first (100 at a time, then **Show older**), with the date, who saved it, the welcome's version and whether that save asked everyone to accept it again. **Read** shows a save as it was. **In force** marks the one people see now. Nothing in History can be changed or deleted from the app; if the account that saved it is deleted, the save stays, saved by "an account since deleted".

On an instance that had a front page before 1.0.0, History starts with the page as it stood when you updated, marked "as it stood when the record began (earlier texts weren't kept)".

A change made outside the app (in the database, by hand) isn't a save and has no place in History: until the next save, accounts that accept or sign up are recorded with the version only, never against a save whose words differ.

Above the welcome's list, a line counts the accounts that have accepted the current version: "12 of 15 accounts have accepted the current version (3)." It counts people's accounts in use: not bots, webhooks, demo accounts or deactivated accounts. It counts as the Users page's line says: an account made while the front page was empty holds its version without having accepted anything, and isn't counted until it accepts a text.

Each account keeps which save of the welcome it accepted, and which save of the privacy notice was in force when it was made. **Control panel → Users**, and a member card's **Instance** section, say it in a line under the account's email address:

- "Accepted the front page's version 4 on December 10, 2026";
- "Accepted the front page's version 2 (the date wasn't kept before October 27, 2026)": the account accepted before 0.9.19, which kept the version only;
- "Hasn't accepted the current version of the front page";
- "Nothing to accept", for bots and demo accounts;
- "Holds version 0 without having accepted it: made while the front page was empty".

Nothing shows there while the welcome is empty. A person's [data download](../using-slandr/your-data.md) has the text they accepted and the privacy notice in force when they signed up.

## Slandr here

The version this instance runs, **What's new** and **Check for a newer Slandr** moved to the top of Control panel → [Health](health.md#slandr-here-the-version-and-a-newer-one) in 0.9.18, where the other things done to the machine are.
