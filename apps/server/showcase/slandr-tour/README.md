# Slandr Tour

The seed of **Slandr Tour**, the showcase server Slandr comes with (0.9.19), slandr.app's among others: the **Quillmoor Esports Club**, a made-up student
club at the made-up **Quillmoor University**, whose members are five demo accounts (Mara, Theo, Priya, Jonas and Ines).
Their conversations are written to show the features, a channel each: replies and threads, reactions, a poll and a
forward in **#chat** and **#study-hall**, a forum (**#strategy**), a gallery (**#highlights**), pages (**#handbook**),
the club's events, a stage (**office-hours**) and a call for up to four (**try-a-call**). **#say-hi** is where real
people ask and a real person answers; the tool never posts there.

It's true on any instance: the host's pinned note in #welcome names whoever runs the tool ("{host}, who runs this
instance"), and nothing in it is slandr.app's own. slandr.app adds its maker's note, the monthly theme and the
office-hours pin with an overlay (`--with`, a file of slandr.app's own, not part of a
release); an instance can add lines of its own the same way.

`deploy/slandr showcase` builds it with no folder named; [docs/admins/showcase.md](../../../../docs/admins/showcase.md)
says how, and how to write a seed of your own (copy this folder and change it).

- `seed.json`: the server, its cast, roles, emoji, channels and every post, and the events, in the format
  `ShowcaseSeedSchema` checks (`packages/shared/src/schemas/showcase.ts`). Plain data: nothing in this folder runs.
- `media/`: the banner, the two emoji (`:qm_owl:`, `:qm_gg:`) and the pictures in #strategy, #highlights and the
  handbook, as SVG. They're drawn by `apps/server/scripts/draw-showcase-media.mjs` from a fixed seed (run it again
  after changing it; `--png <folder>` writes PNG copies to look at), and the tool makes a PNG of each as it uploads it.

**Made up, all of it:** the club, the university, its campus places (the esports lab, Hall 2, the library's third
floor), the league, the matches and the people. No real university and no real game is named: the club plays "the
river map" and "ranked", nothing more. Each event's description starts "A demo event of the tour's made-up club."

**Keeping it current:**
- **The theme:** Papyrus with Chalkboard as its dark partner first. Change `server.theme` here and run the tool again
  (a run puts the seed's theme back, so a change made only in Server settings → Theme lasts until the next run). The
  second pinned line in #welcome says the look may change; it's the seed's (or an overlay's), so change it there and
  `--rewrite welcome`: an edit made in the app is posted over by the next run.
- **Office hours** aren't in the built-in seed. slandr.app's overlay pins a line in the stage's chat saying when they
  start; once the date is set, add the event in Events (a seed of your own can carry it: `"kind": "stage"`,
  `"channel": "office-hours"`, an absolute date such as `"2027-01-15T18:00:00-07:00"`).
- **Events** are dated from the day the tool runs: run it again about once a week so the club's stay ahead.
- **The poll** in #chat runs a week from when it's posted; `--rewrite chat` posts the channel again with it open.
  One a real person has voted in or replied under stays as it is: delete it in the app first.
- **The bot** (the seed's `bot`) is added by hand: the tool checks it's a member and says what's left (its answers in #say-hi,
  posting in #welcome, and its line there walking through the tour).
