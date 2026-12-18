# Public servers

Since 0.9.10. A public server is listed where anyone on the instance can find it, and joined without an invite. Off by default; your server stays invite-only until you ask.

## Going public

**Server settings → Overview → Public.** You ask, and an instance Admin approves or declines; the Admin's answer reaches you as a notice. Only a server whose Principal asked can be approved. An Admin who is a server's Principal can list it directly; anyone else who manages it asks. **Withdraw** takes the request back; **Off** takes a listed server off the list at once.

What's shown: the server's icon, [banner](banner.md), name and description (write a good one: it's what someone finds), and, if you choose, the **member count**.

An instance Admin can take a server off the list, with a reason, and mark one as age-restricted; a public server can be reported like a message or a person.

An age-restricted (18+) server is listed only for people signed in. Since 0.10.0 its page shows someone signed out only its name, that it's for people 18 and older, and **Sign in**, which comes back to the page: no description, icon, banner, tour or member count (an invite to it, its own word included, shows its name only too, without who made the invite), the instance's icon in shared links, and no **Join** until they sign in or make an account (**Create an account** stays in the top bar). Someone signed in who hasn't said they're 18 or older sees its name and description only on Find a server, its name only in its invites, and on its page the same question as at an 18+ channel's door: a yes shows the whole page with **Join**. Until then every way in is refused and asks the same question where it was refused: **Join**, an invite's page (a private 18+ server's too), Discord's list; signing up through its invite makes the account without joining and holds its place, for that account alone: once it says it's 18 or older, the same invite joins it, even if the invite is used up or has expired since (within 30 days). Someone who said they're under 18 sees that it stays closed. A member who never answered sees their own server whole.

## Where it shows

- **Find a server**, from the dashboard's **+** → Find a server: every public server, with Join.
- **The front page's words** at `/about` (since 0.9.19), under the welcome, rules and terms: **Servers you can join**, for anyone signed in, whether or not the front page is shown to visitors.
- A server's own page at `/s/<its vanity word>` (or its id), which anyone on the instance can open.
- **The instance's front page**, when the instance has one on: what a signed-out visitor sees at the instance's address is its name and welcome, and its public servers as cards, each leading to that server's page with **Join**. Signing up or in from there lands the person in the server they picked. The page is plain HTML, so search engines and link previews read it, and a sitemap lists the servers. The Admin turns it on and off in **Control panel → Front page** (it was in Control panel → Servers until 0.9.18).

Its card and page show its [banner](banner.md), or a band of its own colour without one.

## Search and sharing

Since 0.9.18. **Server settings → Overview → Search and sharing**, after Public: how the server's page shows in search results and when someone shares its link. On a server that isn't public, the section only says what it's for: nothing about a private server is shown to search engines or shared links, and an invite link shows only "You're invited to a server on …".

Every field starts empty, and an empty field is made for you; its placeholder shows what goes out. A preview under the fields shows a search result and a chat app's card as you type. Saved with the page's **Save changes**, by anyone with **Manage server**.

- **Title**: up to 70 characters (search results cut at about 60, and the field says so past that). Empty, it's "your server on the instance".
- **Description**: up to 160 characters. Empty, it's the server's description.
- **Preview image**: empty, it's the card your server draws itself: its icon and name on its colour, 1200 × 630, or with a banner, the banner across the top and the icon and name in a strip of that colour under it. It's made again whenever the name, icon, colour or banner changes, and has no member count (apps keep a card for days). **Upload an image…** uses a picture of your own instead, cropped at 1.91 : 1 (at least 600 × 315; 1200 × 630 shows large), in shared links only.
- **Keep … out of search engines**: its page asks search engines not to list it (`noindex`) and is left out of the sitemap. It stays on Find a server and the front page, anyone on the instance can still join, and shared links still show their preview. It's on, and can't be turned off, for a server an Admin marked age-restricted (18+ servers stay out of search engines), and for every server while the instance's Admins keep the whole instance out.

## A tour video

Since 0.9.19. **Server settings → Overview → Search and sharing → Tour video**, for a public server: a minute or two that walks through its channels, shown on its page under **Join**, headed "See inside first", so a visitor can look inside before making an account. Anyone with **Manage server** adds it, and it's saved as soon as it's ready, like the banner, not with **Save changes**.

- **What it takes:** an MP4 or a WebM, up to 2 minutes and 100 MB. H.265 (HEVC) is refused, since it plays only in Safari and Edge: export as H.264 (often called "Most compatible"). A QuickTime `.mov`, an MKV or anything else is refused too, saying what to export instead, and so is a clip over 2 minutes ("It's 4:12 long"). Nothing refused is kept, and a tour video it has stays.
- **Getting it ready:** once it has gone up (keep the page open until then), it waits its turn behind other videos and the field says **Waiting its turn · 2 ahead**, then **Preparing**, while the server copies it without its location, camera, dates and other details (nothing is re-encoded) and takes a poster frame (from 0.9.19). That usually takes under a minute. You can leave the page; **Cancel** stops it. Its page shows nothing new until it's ready, and a tour video it had stays until then. If it can't be prepared, the field says why until you dismiss it, and you're told in a notification: one with no key frame at its start (cut from a broadcast, say) can't be played in a browser as it is, so export it again with keyframes.
- **Its poster** is the frame shown before anyone presses play. **Choose its poster…** shows six frames across its length and a scrubber for any other: **Use this frame** keeps the one picked. **Upload a picture instead…** uses a picture of your own; it's all there is in a browser that can't show the video's frames.
- **On its page** the video loads nothing until someone presses play, never plays by itself, and plays only from your instance (no outside player, nothing that tracks). Its card on Find a server and the front page wears a **Tour · 1:48** mark that opens the page.
- **Replace…** puts another in its place and **Remove** takes it away; both are in the Audit log. It's shown only while the server is public, and kept while it isn't.

## Joining

Joining a public server is what an invite does: lockdown, bans and the server's onboarding (rules to accept, roles to pick) apply the same way. Someone who arrives from the front page signs up or in first.

## What it isn't

- Channels readable without an account: a public server's messages are still for its members.
- Found outside the instance: the list is this instance's own. (The front page is where the open web finds you.)
