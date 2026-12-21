# A showcase server

A showcase server shows people what Slandr does before they run their own: a server whose channels each show one
feature, through conversations written for the purpose and posted by **demo accounts**, labelled as such everywhere.
Slandr comes with one, **Slandr Tour** (slandr.app's), so any instance can build it with one command, add lines of
its own to it, or build its own from a seed of its own.

It takes three things, each covered below: [demo accounts](roles.md#demo-accounts) (the cast), a
[demo server](roles.md#demo-servers) (the tag, and the channel where a real person answers), and the seed tool, which
builds the server from a seed and keeps it as the seed says. A [tour video](../moderators/public-servers.md#a-tour-video) on
its public page is optional.

## Slandr Tour

The built-in seed is the **Quillmoor Esports Club**, a made-up student club at a made-up university, whose five
members (Mara, Theo, Priya, Jonas and Ines) are demo accounts:

- **Start here:** **#welcome**, where only you post (the tool pins your note saying who's real: the cast are demo
  accounts, and the real people are you, "who runs this instance", and the reader; and a second line saying the look
  may change and how to keep your own), and **#say-hi**, where visitors ask and a real person answers, with slow mode
  on. The tool never posts in #say-hi.
- **The club:** **#chat** and **#study-hall** (replies in threads, reactions, a poll, a forward, a pin, a link),
  **#strategy** (a forum with tags and a pinned post), **#highlights** (a gallery), **#handbook** (pages with a
  picture). Only the cast and you post there; everyone else reads, reacts and votes.
- **Voice:** **office-hours** (a stage, for live sessions of your own: nothing is said about them until you add
  lines with an overlay, below) and **try-a-call** (a call for up to four).
- **Events:** the club's scrim night, a league match and a study hall, at made-up places on the made-up campus, each
  description starting "A demo event of the tour's made-up club." They're dated from the day the tool runs, so run
  it again about once a week to keep them ahead (each run moves them on).

It wears **Papyrus**, with **Chalkboard** for people in dark mode, so the free theme packs need to be installed
([Themes](themes.md)); members keep their own look with **Use my theme here** in the server's menu.

## Building it

On the machine Slandr runs on:

```bash
deploy/slandr showcase                 # Slandr Tour: builds it, or tops it up
deploy/slandr showcase --check         # only checks the seed and says what's in it
deploy/slandr showcase --with mine.json   # with lines of your own (below)
```

One run at a time: a second one waits for nothing and stops, saying so.

It asks for your email (`SHOWCASE_EMAIL`, or `--email`) and password (`SHOWCASE_PASSWORD`, or typed at the prompt;
never on the command line), and signs in as you. You need **Manage users** (to make the demo accounts and their
tokens) and **Public servers** (to mark it a demo server); the Creator holds both. With two-factor on, sign in in a
browser and pass that session's cookie with `--cookie` within five minutes: making demo accounts and their tokens asks
**Confirm it's you**, as making a bot's token does.

What a run does, through the API like anyone, so every rule and limit of the instance applies:

1. Finds the cast's demo accounts **by name** (Control panel → Users) and makes the missing ones, puts back their
   About, and gives each a fresh token, held in memory only and revoked when the run ends.
2. Finds the server by its name among the servers you own that are marked Demo, or makes it, with you as its Principal,
   and marks it Demo at once (a server of yours by that name that isn't Demo is someone's real server: the tool stops
   and changes nothing). It sets the
   description, banner, icon, theme, roles and emoji, makes the categories and channels, their topics, slow mode and
   who may post, and puts the channels in the seed's order.
3. The cast join with an invite and post over the socket, as people do; you post the lines the seed gives the host.
   Reactions, poll votes, pins, forum tags, pages and events follow.
4. Gives the demo server the seed's help channel.
5. Checks that the bot the seed names is a member, and lists what's left for you to do by hand.

**A second run adds nothing twice,** and without `--rewrite` or `--reset` a run deletes no message: a post is matched by
its author and its words (a forum's by its title), and only what's missing is posted, at the end of its channel. So a
message, post or page whose words or title were changed in the app isn't the seed's any more, and the next run posts the
seed's beside it. The same goes for a reply that's gone from a thread or a post: it's posted again, unless a moderator has
locked that thread or post or turned its replies off, when the run leaves it out, says so and goes on. Events
move to the dates the seed gives them from today (an ended one of the tour's too: it's moved on, not made again); an
event at a fixed date that has passed is left out, and said. **What a rerun puts back as the seed has it:** the server's
description, icon, banner (when there's none) and theme, the cast's About, the roles' colours, each channel's category,
topic, slow mode and member limit, and the channels' order; in a channel where only the cast (or only you) post, the
"can't post" for everyone and the cast's "can post", added to whatever else a moderator set there. A change made in the
app to any of those lasts until the next run: make it in the seed instead. Nothing that isn't in the seed is changed
(only the starting channels of a server the tool has just made go, and an empty category the seed doesn't name).

**Real people's messages are never deleted** (except by `--reset`, which deletes the whole server), and the help channel
isn't touched. Real people are everyone but the cast: members, bots, and you, for whatever you wrote that isn't one of
the seed's lines. What `--rewrite` does where they've been is [below](#rewriting-a-channel).

Stopped part way (Ctrl-C, or the container stopped), it still revokes the cast's tokens and turns the server's spam
limits back on (they're off while it posts); a revoke that fails is said, with where to do it by hand. Killed outright,
it can do neither: run it again, which adds what's missing, makes and revokes new tokens, and says that the spam limits
are off, for you to turn back on (Server settings → Safety).

The instance's rate limits apply to the tool too. Where they're on, it waits as long as the instance asks, then tries
again, so a first run on a busy instance can take a few minutes.

### Options

| Option | What it does |
|---|---|
| `--check` | Checks the seed and lists what's in it and when its events fall; touches nothing |
| `--backdate` | Spreads the seed's posts over past days in each channel (`spread_days`), in order, with what hangs off them; the cast joined before all of it. Real people's messages keep their times, so a post made again lately can end up dated after a reply someone wrote under it days ago. Straight to the database, so only on the machine itself; the server is looked up there by its id first |
| `--rewrite <channel>` | Deletes the seed's own posts in that channel (the cast's, and yours in the seed's words), then posts them again: after editing them in the seed. A post a real person replied under, reacted to or voted in stays ([below](#rewriting-a-channel)). Not the help channel |
| `--reset` | Deletes the demo server of that name and the cast's demo accounts that were in it: for trying a seed out. Everyone's messages there go with the server, real people's too. A server that isn't marked Demo is never deleted, and with no demo server found nothing is; a demo account that's in another server too is kept, and said |
| `--with <file>` | Adds an overlay's lines to the seed (below) |
| `--keep-tokens` | Leaves the cast's tokens working at the end and prints them |
| `--email`, `--cookie` | Who runs it (above) |

A run from a checkout, while developing: `pnpm --filter @slandr/server showcase -- [folder] [options]` (with
`--api` and `--origin` for an instance other than the local one).

### Rewriting a channel

`--rewrite <channel>` is for putting in what you changed in the seed: new words, a new picture under the same words, a
poll open again. Where real people have been:

- **A post or message one of them replied under stays as it is,** with everything under it, and the run names it and
  who replied. The rest of the channel is posted again after it. To put the seed's in its place, delete it in the app
  and run the tool again: their replies then hang off a deleted post, where someone looking for the post won't find
  them. A reply of your own counts, unless it's one of the seed's lines, and so does one waiting for a moderator. While
  200 messages or more wait for a moderator on the server, the tool can't see whether a reply is among them, so it leaves
  every post where one might be, and says which.
- **If the seed's words for that post have changed,** the newer post is added and the older one stays beside it, named
  (in a forum, only a changed title counts: a post is known there by its title). If the words of the cast's replies under
  it have changed, the newer replies aren't added, and the run says so.
- **A line you posted for the seed, in words the seed no longer has, stays,** and the newer one is posted beside it, as
  the tool can't tell it from something you wrote yourself. Delete the older one by hand. In the channel itself, the run
  names every post of yours that isn't one of the seed's lines; a reply of yours is named with the post it keeps, and once
  you've deleted it, the same command puts the whole post right.
- **So does one they reacted to, or a poll they voted in,** as the tool can't react or vote for them. A reaction to one
  of the cast's replies keeps the whole thread. Deleting the post in the app, for the seed's to go in its place, takes
  their reactions and votes with it.
- **A page is changed in place:** its comments and their reactions stay, and the text before is in its History.
  Comments of the cast's that the seed no longer has are deleted, but for one a real person reacted to. A page that a
  member saved last, or that someone is editing, stays as it is, and one with no room for more pictures (it holds 100,
  its earlier versions' among them) keeps its text and its pictures; the run says so.

The tool looks again just before it deletes a post. A reply sent in the moment between that look and the delete isn't
seen: it stays, under a deleted post, and a reaction in that moment goes with the post.

### What's left by hand

- **A bot.** A seed can name a bot that belongs in its server (its `bot`; Slandr Tour's names one): add a bot of
  that name to the server (Server settings → Bots), let it post in #welcome, have it answer every message in #say-hi,
  and post its line in #welcome walking through the tour (the tool prints it). A run checks it's a member.
- **Going public.** The tool leaves the server private. Make it public when it's ready (Server settings → Overview →
  **Public**: as its Principal holding **Public servers**, turn on **Make … public** and it's public at once; otherwise
  **Ask to go public** and an Admin approves), then run the tool again to set its search title and description.
- **A tour video** goes on a public server's page: the seed can name one, which the tool uploads once it's public.
- **Office hours,** or any live session on the stage: add the event in Events when its date is set, and a line
  saying so with an overlay.

## Lines of your own: an overlay

The built-in tour says nothing about your instance beyond your name. To add your own lines to it (a note about who
you are, when your office hours are), write an **overlay**, a small JSON file of messages by channel, and pass it with
`--with`:

```json
{
  "format": 1,
  "channels": {
    "welcome": { "messages": [
      { "id": "welcome-note", "by": "host", "pin": true, "text": "Welcome! I run this instance for the Riverside makers…" }
    ] },
    "office-hours": { "messages": [
      { "id": "stage-note", "by": "host", "pin": true, "text": "Office hours here on the first Friday of each month, 6 PM." }
    ] }
  }
}
```

```bash
deploy/slandr showcase --with ~/showcase-lines.json
```

A message with the id of one of the seed's (the tour's welcome note is `welcome-note`, its theme line
`welcome-theme`) takes its place: already posted with the seed's words, it's edited to yours, keeping its pin. A new
id is added after the channel's own. Lines only: no pictures. The seed with the overlay is checked as any seed is.
Pass the same overlay every run: a run without it posts the seed's own lines again beside yours (it adds; it never
takes yours down). slandr.app's is kept in Slandr's own repository.

## Writing a seed

A seed is a folder: `seed.json` and a `media/` folder of pictures. Copy Slandr Tour's
(`apps/server/showcase/slandr-tour/` in Slandr's source, or `/app/showcase/slandr-tour` in the server's container),
change it, and run:

```bash
deploy/slandr showcase ./my-showcase --check
deploy/slandr showcase ./my-showcase
```

The folder is mounted read-only into a one-off container beside the server. A seed is **plain data**: nothing in it
runs, and the tool refuses anything it doesn't know (a server's id, a token, a script) along with the problems below,
before it makes anything.

```json
{
  "format": 1,
  "zone": "America/Denver",
  "server": { "name": "My Showcase", "description": "…", "banner": "media/banner.png",
              "theme": { "wears": "Papyrus", "partner": "Chalkboard" }, "help_channel": "say-hi" },
  "cast": [ { "key": "ada", "name": "Ada", "about": "A demo account of this showcase. …" } ],
  "roles": [ { "name": "Officers", "color": "#b4532a", "members": ["ada"] } ],
  "emoji": [ { "name": "owl", "file": "media/owl.svg" } ],
  "categories": [ { "name": "Talk", "channels": [
    { "name": "say-hi", "slow_mode": 30 },
    { "name": "chat", "posting": "cast", "messages": [
      { "id": "chat-01", "by": "ada", "text": "Morning, @host!", "reactions": { "👋": ["host"] } },
      { "id": "chat-02", "by": "host", "thread": "chat-01", "text": "Morning!" },
      { "id": "chat-03", "by": "ada", "poll": { "question": "Tea or coffee?", "answers": [ { "text": "Tea", "votes": ["ada"] }, { "text": "Coffee" } ] } }
    ] }
  ] } ],
  "events": [ { "name": "Meetup", "kind": "place", "place": "The lab", "starts": { "next": "thursday", "at": "19:00" } } ]
}
```

- **The cast** are demo accounts, found by `name` (so two of one name are refused). Their `key` is how the rest of
  the seed names them; `host` is whoever runs the tool. `about` is their About: say there that it's a demo account.
- **Channels** are `text` (the default), `forum`, `gallery` (a forum of pictures), `pages`, `stage` or `voice`.
  `posting` is `everyone` (the default), `cast` (the cast and you post; everyone else reads, reacts and votes) or
  `host`. `slow_mode` is in seconds, `member_limit` is a voice channel's, `spread_days` is for `--backdate`.
- **Messages** (a text channel or a stage's chat) have an `id` of the seed's own and an author `by`; `thread` puts one
  in an earlier message's thread; `@ada` in a text is a mention, `{host}` your name. A `poll`'s question is the
  message; `forward: { "of": "chat-01" }` forwards an earlier message here, its `text` the line with it. `files` are
  pictures from `media/` with their `alt` text; `pin` pins it. No `@everyone` or `@here`: a showcase pings nobody.
- **Posts** (a forum or a gallery) have a `title`, `tags` from the channel's `tags`, `files` (a gallery's first is
  its picture), `pin`, and `replies`.
- **Pages** have a `title` and Markdown `text`; a picture in it is written `![alt](media/name.svg)` and uploaded to
  the page.
- **Dates** (events only) are an ISO date with its offset, `{ "in_days": 3, "at": "19:00" }` from the day the tool
  runs (0 or more), or
  `{ "next": "thursday", "at": "19:00" }` (the next one after today; `"weeks": 1` for the one after), on the seed
  `zone`'s clock, across a change of the clocks too.
- **Pictures** are SVG, PNG, JPEG or WebP in `media/`; an SVG is turned into a PNG as it's uploaded (text in one is
  set in the fonts the server's image carries, DejaVu among them).
- **Only plain files inside the folder** are read: a symbolic link (to a file or a folder), anything whose real place
  is outside the folder, or anything too large (`seed.json` 2 MB, a picture 10 MB, a video 100 MB, an overlay 1 MB)
  is refused before anything is made, and a file's contents are never printed back. A file is read later through a
  handle that must be the very file checked, and never past its size: one swapped or grown in the meantime is refused.

The tool matches posts by their author and words, so the same person saying the same thing twice in one place is
refused. After changing posts that are already up, `--rewrite` their channel: a run without it leaves a post whose words
are the same as it is, so a new picture under the same words isn't put in.
