# Badges

Since 0.9.19. A badge is a small round picture on someone's profile card: one of 48 icons in one of the nine colours, or a picture you upload. Your instance's badges show wherever someone's card opens, and a server's own badges only inside that server (see [a server's badges](../moderators/badges.md)). They're on the card and in **Control panel → Users**, never beside names in messages or the members list.

**Control panel → Badges** is for whoever holds **Manage users**: it's in their Control panel, and there's no permission of its own. (Other instance Admins don't see the page; they can read the list through the API.)

## The four built in

Every Slandr has these, and they can't be deleted or renamed:

- **Founder** (a seedling, ochre) and **Bug hunter** (a bug, pine) are given by hand. Give Founder to the people who were there before you opened; Bug hunter to someone who found a bug in Slandr that got fixed.
- **Staff** (a lanyard, iris) is automatic: the Creator, and everyone whose role opens the Control panel. It comes and goes with the role, and while someone holds it they can't keep it off their card.
- **Years here** (a ring with the number, ocean) is automatic, from the day the account was made: 1 after a year, 2 after two, and so on.

Only a built-in badge's description can change: **Edit the description** on its page, and **Use its own words again** to undo that. Each has a switch: turned off, it leaves every card and every list to give, and nobody loses it; turned on again, it's back where it was.

## Making a badge

**Make a badge** (up to 50) has two tabs:

- **Pick an icon**: search the 48 by name, pick one and one of the nine colours, and see it at the sizes it shows (28 px on a card, 40 in its description, 20 in Users). The colours hold their contrast on Light, Dark and Midnight, whoever looks.
- **Upload a picture**: a PNG, GIF or WebP up to 1 MB. Your instance cuts it to a circle and keeps it still (a moving picture keeps its first frame); it's stored as a 160 px WebP, never served as you uploaded it.

Then a **name** (up to 32 characters) and a **description** (up to 100), which people read when they point at the badge or tap it. Names are unique in the list whatever their case, and can't be a built-in badge's or read as one ("Staff.", "S t a f f"). A badge made here can be edited (its name, words, icon and colour, or a new picture) and deleted, which takes it from everyone who holds it.

## Giving and taking

- **From the badge's page**: **Give to…** picks many people at once; the chosen gather above the list, and **Give to 12 people** gives it to each. The page lists who holds it, with when and by whom it was given, a search, and **Take away**.
- **From Users**: each person's badges show under their address at 20 px (one they keep off their card is dimmed). **Give a badge…** in a row's menu (in its sheet on a phone) lists the hand-given badges with a tick on those they hold: a tick gives, an untick takes away.
- **From a profile card**: the **Instance** section has the same **Give a badge…**.

Nothing asks first: each change happens at once, the toast at the bottom offers **Undo** for a few seconds, and each person given or taken is one line in the [Audit log](#the-audit-log). Undo after taking a badge away gives it back as it was, with its first date and giver.

Giving follows the rank rule of the Users page's other actions: people whose role is below yours, and yourself. Nobody but the Creator gives the Creator a badge. Bots, webhooks and demo accounts hold no badges.

People aren't sent a notification. The next time they open their dashboard, its line says "slandr.app gave you the Founder badge", with **See your card**.

## How many a server may make

Under **Servers' own badges**, **Each server may make up to** sets how many badges each server may make for itself (10 to start, up to 100). Lowering it takes nothing away: it only stops new ones. A module can raise it for one server (the `server.badges` entitlement).

## The audit log

**Control panel → Audit log** has a **Badges** filter, and each entry a **Badge** tag: made, changed, a new picture, deleted (with how many held it), a built-in switched off and on, the servers' number changed, and one entry for each person given or taken one. A server's badges are written here too, with the server under Where.

## In the API

- `/api/instance/badges`: `GET` the list (any instance Admin), `POST` to make one (JSON with an icon and colour, or a form with the picture), `GET`, `PATCH` and `DELETE /:id`, `PUT /:id/picture`, `POST /:id/give` and `/:id/take` (`{ userIds }`, up to 500; give takes `restore`, what take answered, for Undo), and `PUT /settings` (`{ serverLimit }`). Changes need **Manage users**.
- `GET /api/users/:userId/badges`: someone's badges as their card shows them outside a server.
- `GET /api/users/me/badges`, `PUT /api/users/me/badges/:id/hidden`, `GET /api/users/me/badges/news` and `POST /api/users/me/badges/seen` (`{ ids }`: only those, so one given meanwhile is still news): your own.
- `GET /api/servers/:serverId/badges/members/:userId/all`: a member's badges of that server, the ones they keep off their card marked, for whoever holds **Manage roles** there (what Give a badge… ticks).
- The socket sends `badges:changed` with which list changed and whose badges, never a name.

Badge pictures count with avatars, icons and banners in [Storage](storage.md), and are in backups with the other uploads.
