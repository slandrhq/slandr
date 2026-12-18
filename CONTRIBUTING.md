# Contributing to Slandr

Thanks for considering a contribution. One person makes Slandr, so this page says what helps most, where each kind of thing goes, and what you agree to when you send code.

**For now, Slandr takes contributions to documentation, translations, themes and plugins, not to Slandr's own code.** Pull requests that change files outside `docs/`, the translation files, and the paths named for themes and plugins are closed with a link to this page. That stays so until this page says otherwise. The paths, and the license for each:

- `docs/`, the documentation: the GNU AGPL version 3 only with the Slandr Extension Exception v1.4, as for Slandr's core, except the fonts in `docs/public/fonts/`, each under the SIL Open Font License 1.1 (its OFL file)
- `packages/shared/locales/`, the translation files: the GNU AGPL version 3 only with the Slandr Extension Exception v1.4, as for Slandr's core
- `packages/interface/`, the definitions that themes, bots and plugins build on: the MIT License (its `LICENSE` file)
- `packages/plugin/`, the Plugin API that plugins are written with: the MIT License (its `LICENSE` file)

## The short version

- **Bug fixes are welcome in the paths above.** Open a pull request. A bug in Slandr's own code goes in an issue.
- **Talk a feature over before you write it.** "No" is a normal answer, and hearing it first saves you the work.
- **Sign off every commit** with `git commit -s`. That's all there is to sign: Slandr has no contributor license agreement (CLA).
- **You keep your copyright.** You license your contribution to everyone who gets Slandr, on the terms for the part of Slandr it goes into.

## What you agree to

### The license

Slandr core contributions are licensed under GNU AGPL version 3 only with the Slandr Extension Exception v1.4 distributed in this release. Paths specifically identified as MIT are contributed under MIT. Existing grants continue under their stated terms.

The Slandr Extension Exception is an added permission that lets people build bots, integrations, plugins and themes for Slandr under any license they choose, when their work meets its definitions. Its text is in [EXTENSION-EXCEPTION.md](./EXTENSION-EXCEPTION.md), and the AGPL's in [LICENSE](./LICENSE).

The paths identified as MIT are `packages/interface` and `packages/plugin`, which hold the definitions that bots, plugins and themes build on. Each has its own `LICENSE` file.

By intentionally submitting a contribution and signing off, you license the rights you control in that contribution directly to every recipient on the terms identified for its destination. For core contributions this includes the attached v1.4 additional permission. A later expansion requires authority from the affected rights holders.

### The sign-off

Slandr has no contributor license agreement. Each commit you send carries one line instead, which says you certify the Developer Certificate of Origin, version 1.1. This is the certificate in full, as published at [developercertificate.org](https://developercertificate.org/):

```
Developer Certificate of Origin
Version 1.1

Copyright (C) 2004, 2006 The Linux Foundation and its contributors.

Everyone is permitted to copy and distribute verbatim copies of this
license document, but changing it is not allowed.

Developer's Certificate of Origin 1.1

By making a contribution to this project, I certify that:

(a) The contribution was created in whole or in part by me and I
    have the right to submit it under the open source license
    indicated in the file; or

(b) The contribution is based upon previous work that, to the best
    of my knowledge, is covered under an appropriate open source
    license and I have the right under that license to submit that
    work with modifications, whether created in whole or in part
    by me, under the same open source license (unless I am
    permitted to submit under a different license), as indicated
    in the file; or

(c) The contribution was provided directly to me by some other
    person who certified (a), (b) or (c) and I have not modified
    it.

(d) I understand and agree that this project and the contribution
    are public and that a record of the contribution (including all
    personal information I submit with it, including my sign-off) is
    maintained indefinitely and may be redistributed consistent with
    this project or the open source license(s) involved.
```

This project is Slandr, maintained by Candr Software LLC.

In plain words, you're saying the work is yours to contribute under the license for its path, and that you know the contribution and your sign-off are public and stay that way. The certificate's own words are the ones that count.

### How to sign off

Add `-s` when you commit:

```bash
git commit -s
```

Git adds this line to the end of the commit message, from the name and email in your git settings:

```
Signed-off-by: Your Name <you@example.com>
```

Sign each commit you are entitled to certify using your established name and a stable account-linked address. A persistent pseudonym and GitHub no-reply address are accepted. Keep a working contact route through your account. Your trailer becomes a public, enduring record.

- **Every commit in a pull request needs the line.** A check runs on each pull request and fails if any commit is missing it.
- **Sign off only your own commits.** Never add a sign-off to someone else's.
- **Forgot?** `git commit --amend -s` signs off your last commit, and `git rebase --signoff main` signs off every commit on your branch, if they're all yours. Then push again with `git push --force-with-lease`.

### What the sign-off doesn't do

The sign-off is not a copyright assignment: you keep the copyright in everything you contribute. There's no other agreement to sign, and nothing here asks you to support what you send.

Enterprise includes this same core under the same public terms. Eligible modules may use separate licenses. You retain your rights and grant no general power to relicense your core contribution or waive its conditions.

Slandr Enterprise is the edition Candr Software LLC plans to offer to organizations: Slandr with private modules loaded through the Plugin API. [The FAQ](https://docs.slandr.dev/faq#how-is-slandr-paid-for) says what it adds.

### If you write code for your job

If work belongs to an employer or client, confirm you are authorized to submit it under the applicable license and exception. Identify the rights holder and obtain written authorization when ownership or your authority is uncertain.

A work email address alone doesn't show that. A short written grant, tied to this project and the exact terms above and signed by someone authorized to give it, does.

### AI tools

You may use AI tools to write a contribution.

Disclose substantial AI-generated portions, the tool used, material human changes and any source or license concerns. Review and test the submission and be able to explain it. Sign only if one of DCO (a)–(c) truthfully applies and you accept (d).

Directing a tool, or having access to one, isn't the same as writing the code yourself. If none of (a) to (c) fits what you're sending, don't sign it off: say so in the pull request, and it's declined or its source is found first.

### Questions about any of this

<!-- help route: start -->
Write to the email address on the profile of Slandr's GitHub organization.
<!-- help route: end -->

## Where things go

Each kind of thing has one place, so the ones that matter get answered. [SUPPORT.md](./SUPPORT.md) says it in full.

<!-- help route: start -->
**A question.** The [docs](https://docs.slandr.dev) and the [FAQ](https://docs.slandr.dev/faq) first, then [Discussions](https://github.com/slandrhq/slandr/discussions), where questions and free help go ([SUPPORT.md](./SUPPORT.md)). Issues are for bugs.

**A feature idea.** [ROADMAP.md](./ROADMAP.md) says what's coming. Ideas go to [Discussions](https://github.com/slandrhq/slandr/discussions), not to an issue. A feature for organizations may belong in Slandr Enterprise, and you'll be told so openly.

**A feature, or anything beyond a small fix.** Talk it over first, on the bug's issue or, for a feature, in [Discussions](https://github.com/slandrhq/slandr/discussions), so the approach is agreed before you spend time on it. "No" is a normal answer.
<!-- help route: end -->

**A bug.** An issue, on the bug form: what happened and what you expected, the steps, the version shown in the Control panel, and the support report (**Control panel → Health → Save a support report**; read it before you share it). Issues are read once a week, on Friday.

**A security problem.** Privately, as [SECURITY.md](./SECURITY.md) says, never in an issue.

**A docs fix.** `docs/` has a page for each feature, and `docs/self-hosting/` is the self-hosting guide. Typos, unclear steps and missing explanations are all worth fixing. Docs commits need the sign-off like any other.

**A bug fix.** Welcome in the paths at the top of this page: open a pull request, and link the bug's issue if there is one. For now, a bug in Slandr's own code goes in an issue instead.

Slandr's day-to-day work happens in a private repository and arrives here as one commit for each release. Your pull request is reviewed and merged here as usual, and your commits keep your name and their sign-offs.

## Development setup

```bash
git clone https://github.com/slandrhq/slandr.git slandr
cd slandr
cp .env.example .env        # fill in the secrets
pnpm install
docker compose up -d        # Postgres, Redis, SeaweedFS (files), Mailpit (email), LiveKit (voice)
pnpm db:migrate
pnpm dev:server             # terminal 1 → http://localhost:3000
pnpm dev:client             # terminal 2 → http://localhost:5173
```

Requirements: Node.js 24 (`.nvmrc`), pnpm 10, Docker.

The dev stack runs LiveKit's own image; the video meter (`docker compose --profile meter up -d meter`) then watches calls of two or more. For Slandr's own LiveKit here too: `docker compose -f docker-compose.yml -f docker-compose.livekit.yml up -d livekit` (it builds `docker/livekit`).

`.env.example` sets `NODE_ENV=development`; keep it. Since 0.10.0 an unset `NODE_ENV` means production: rate limits on, the suites' test hooks off (whatever they're set to), logs as JSON. A server for the suites runs with `NODE_ENV=development` or `test`; to try the limits there, add `RATE_LIMITS=on`.

### What runs where

- **Client** → http://localhost:5173
- **API** → http://localhost:3000
- **SeaweedFS** (dev uploads, S3 API on :9000) → file browser at http://localhost:8888
- **LiveKit** (voice channels) → signaling through Vite at `/livekit`, audio on UDP 7882 / TCP 7881. Voice is on when `LIVEKIT_API_KEY` and `LIVEKIT_API_SECRET` are set in `.env` (the `livekit` service uses the same pair).
- **Mailpit** (dev mail catcher, optional) → http://localhost:8025, after `docker compose --profile dev up -d mailpit`. Point the instance's email settings (Control panel → Email) at `localhost`, port 1025, no encryption, to see everything it sends.

### First run

A fresh install has no accounts. Open http://localhost:5173 and it sends you to `/setup`: enter the setup code and create the first account. The server prints the code in its log when it starts (or run `pnpm --filter @slandr/server setup-code`); in production `deploy/setup.sh` shows it. That account is the **Creator**, who holds every instance permission and can't be demoted or reset by anyone else. The instance is named for its domain (the host in `CLIENT_URL`), so it can't present itself as another.

After setup, registration is invite-only. Under the **Control panel** (account menu) you can open registration, make instance invites, set up outgoing email, and manage users, roles and servers.

### Development notes

- **Restart `pnpm dev:server` after adding a route plugin.** `tsx watch` doesn't always notice new files registered in `apps/server/src/app.ts` (and occasionally misses other server edits). If a change seems to have no effect, restart it.
- **Rebuild the shared package after changing it:** `pnpm --filter @slandr/shared build`, or keep `pnpm --filter @slandr/shared dev` running. The server imports its built `dist/`; the client dev server reads its source directly.
- **Restart `pnpm dev:client` after editing `tailwind.config.js`.** Vite doesn't reload it.
- **After a schema change:** `pnpm db:generate` writes a migration into `apps/server/src/db/migrations/`, then `pnpm db:migrate` applies it.

### Database commands

```bash
pnpm db:generate  # Generate migration from schema changes
pnpm db:migrate   # Apply pending migrations
pnpm db:studio    # Open Drizzle Studio (visual DB browser)
pnpm db:seed      # Seed development data
```

### Locked out?

Without outgoing email, Admins answer forgotten-password requests with one-time links (Control panel → Reset requests). Nobody can reset the Creator that way. Whoever runs the server can print a one-time link (valid for an hour) for any account:

```bash
pnpm --filter @slandr/server reset-link you@example.com
```

In production, run it inside the server container:

```bash
docker compose -f deploy/compose.yml exec server node dist/scripts/reset-link.js you@example.com
```

### Checks and tests

- `pnpm lint` runs ESLint over every package; `pnpm typecheck` checks the types.
- `pnpm --filter shared test` runs the shared package's tests (chat Markdown, link matching).
- The API suites in `apps/server/test/integration/` run against your dev server, Postgres, Redis and Mailpit (`docker compose --profile dev up -d mailpit`): `node apps/server/test/integration/run.mjs` (all of them) or `node apps/server/test/integration/run.mjs chat invites` (a few). Add to a suite, or add one, for what you change. Each suite makes its own accounts and servers and deletes them afterwards. On a fresh instance, run `node apps/server/test/integration/first-run.mjs` first: the suites need a Creator. They use `API_URL` (default `http://localhost:3000`), and `DATABASE_URL` and `REDIS_URL` from the environment or `.env`. CI (`.github/workflows/ci.yml`) runs them against the production server image on every push and pull request to main, and cross-builds the ARM64 images.
- A route added, removed or guarded differently changes `apps/server/test/routes.json` (every route with its guards): rewrite it with `node apps/server/test/integration/route-guards.test.mjs --write` against your dev server, then `node apps/server/test/route-access.mjs --write` (the snapshot of each route's access guards, which only grows), and commit both with the change; a guard taken off a route or swapped for another fails until it goes on `GUARD_CHANGES` in `apps/server/test/route-access.mjs` with why; a route whose param is renamed keeps its guards (it's the same route); a route removed or moved to another path stops `--write` until it goes on `ROUTES_REMOVED` there with why (moved: where to, and that the new route keeps its guards); a route anyone may ask without signing in also goes on `apps/server/src/lib/openRoutes.ts`, with why.
- Every permission bit, server or instance, needs an API suite check each way: `// bit: server MANAGE_ROLES granted` directly above a check where someone holding it succeeds, and `… refused` above one where someone without it is refused, or an entry in the access matrix's `BIT_CASES` (`apps/server/test/integration/access-matrix.expect.mjs`). `pnpm check:bits` (after `pnpm --filter shared build`) fails on a bit with a side neither covers; CI runs it.
- The access matrix (`access-matrix.test.mjs`) asks every route as every member of its cast and holds each answer to the rule for each of the route's guards (`GUARD_RULES`) and to what its handler checks itself (`GATES` in `access-matrix.expect.mjs`, each line saying where in the code). Nothing is let through by default: a new guard needs its rule, and a route that takes a channel's, message's, poll's or page's id, or a server's route whose guards stop at `requireAuth` or `requireMember`, needs a `GATES` line (`anyone` or `guards` where nothing more is asked) before the suite passes. A path parameter it hasn't met needs a line in `PARAMS`; a write the allowed side would answer 400 needs a valid body (`BODIES`, or the gate's `body`) or a reason in `NO_BODY`; a difference by design goes in `EXCEPTIONS`, with why. The matrix takes its expectations from `test/routes.json`, so it can't see a guard made weaker when routes.json is rewritten with it: route-guards fails until the file is rewritten (the diff shows in review) and, rewritten, until the lost guard is on `GUARD_CHANGES`; a `BIT_CASES` refused entry, whose 403 must be for its bit, fails anyway, so keep one for each refusal only a guard makes. A `GATES` line naming the wrong bit is caught only as far as the cast tells bits apart (most of its people hold several), so a refusal a handler makes by a bit of its own needs a `BIT_CASES` refused entry too. A live event sent to a whole server or every connection fails `test/unit/socket-audiences.test.mjs` until it's in `apps/server/test/socket-audiences.json` with why it carries nothing of a channel (an emit through a `fetchSockets()` loop is read by that loop's room, and an `.emit(` on anything but a socket, `io` or one of its aliases needs listing); a request body read other than through a schema or one field at a time, or written to a table whole, fails `test/unit/body-schemas.test.mjs` until its line is listed there with why, and every Better Auth field in `lib/auth.ts` says whether it is input, each input one checked by `UpdateProfileSchema`.
- A new secret (a `deploy/.env` setting, a value sealed in the database, a token or key with a shape of its own) gets a planted line in `deploy/test/report.test.sh` (`PLANTED` and `KINDS`, and the planted log), so the support report is shown to keep it out; a new shape goes in both `packages/shared/src/logScrub.ts` and `deploy/lib.sh`'s `clean_secrets`, in the same order, with a line in `logScrub.test.mjs` and `helper.test.sh`'s planted log. A new value stored sealed is opened in `apps/server/src/lib/storedSecrets.ts`, so the server's cleaning knows it from its start.
- `node scripts/check-licenses.mjs` checks that every production dependency's license is permissive.
- `scripts/check-shell.sh` runs ShellCheck over every tracked shell script (a `.sh` file, or a `sh`/`bash` `#!` line), at warning level, as CI does. A warning is fixed, or disabled on its line with the reason beside it.
- Every image from elsewhere (in the Dockerfiles, `deploy/compose.yml`, the templates, `docker-compose.yml`, CI and the calls harness) is written `name:<exact version>@sha256:<digest>`. To move one by hand: take the new version's digest for its multi-platform list (`docker buildx imagetools inspect <name>:<version>`, the first `Digest:`, checking `linux/amd64` and `linux/arm64` are under it), then change the version and digest together in every file that names that image (`git grep '<name>:'`).
- `pnpm check:pins` (`scripts/check-pins.mjs`, CI's check job, no Docker needed) fails until they agree: every action by commit with its `# vX.Y.Z` (in workflows and `.github/actions/`), one commit and one release per action everywhere, every image from elsewhere by version and digest (a tag always beside the digest; a `container:`, a `COPY --from=` and an image a test names, builds or runs too, in a `test/` folder or a `*.test.mjs` beside what it tests) and none built from a variable, one version and digest per image wherever it's named (CI's services and LiveKit, the calls harness and the scanners with Compose's and the Dockerfiles', the backup stage's Postgres the database's, Caddy's builder and runtime images one version), Caddy's build naming no version of its own (xcaddy builds the builder image's), the release reading no CI cache, and wrangler, which deploys docs.slandr.dev and get.slandr.dev (1.0.0), at one exact version from `sites/package-lock.json`, every package there by its sha512, run in the workflows as that copy and never fetched by name, installed with `npm ci --ignore-scripts` (`sites/README.md`). `deploy/test/templates.test.sh` holds each template's services to `deploy/compose.yml`'s. It can't tell whether a `# vX.Y.Z` is the release its commit is (that needs the network): after moving a commit by hand, `git ls-remote https://github.com/<owner>/<repo> 'refs/tags/<tag>*'` shows the tag's commit (an annotated tag's `^{}` line).
- The docs (`docs/`, docs.slandr.dev's source; `docs/README.md`, "The site", has the rules): `pnpm docs:build && pnpm check:docs`, which `.github/workflows/docs.yml` runs on a pull request that changes the docs or anything that links to them (its tests: `node --test scripts/check-docs.test.mjs docs/.vitepress/slug.test.mjs`). The build fails on a link to a page that isn't there; `scripts/check-docs.mjs` then fails, naming the file and line, on a `docs.slandr.dev` link (in any text file git lists but those in `docs/`, `deploy/backups/` and the folders a checkout's `.private-paths` lists, tests and fixtures, `.env` files, lockfiles, binaries and en-XA's catalogs) to a page or anchor the site doesn't have. Write a docs link in code by the convention the check enforces: a string, or a string constant defined in the same file used as `${NAME}…`, `NAME + '…'`, `NAME + OTHER` (another string constant of the file) or `new URL('…', NAME)`; anything else joined to a docs link (`NAME + hash`, `NAME.concat(…)`, a helper that joins a path to the site's address), a link ending in `#`, an exported docs constant (export a function that returns the whole link instead), in JavaScript or TypeScript a docs link as an object's property (keep it in a constant and write `{ url: GUIDE }`) and a docs constant's name defined twice in one block with different values fail, naming the line, and a docs constant passed to a function or put in an array isn't followed, so don't. A constant is read in the block it's defined in (one at the file's top level in the whole file), and not where a parameter or variable of the same name hides it. Constants and joins are read in JavaScript, TypeScript, Go and shell scripts (`NAME=…`, `${NAME}`); in any other file (Markdown, YAML, JSON, the catalogs, Python) a link is read as written, so a sentence may go on after a quoted one; the check's header has the details. It also fails on a link between the pages (absolute, or to an anchor) that lands nowhere, a site older than a file under `docs/`, a link out of `docs/` to a file or heading that isn't there, a page missing from `docs/index.md`'s lists (the sidebar), `{{` in prose outside code, an id a page holds twice or a heading that makes one of VitePress's own (`app`, `local-search`), an inline script that the Content-Security-Policy in the output's `_headers` doesn't allow by its hash (the build writes `_headers`, so it fails only when something adds a script after it), an inline event handler or `javascript:` link, and a line of `docs/public/_redirects` that isn't a plain redirect or lands nowhere. The release builds and checks the site the same way at each tag (`release.yml`'s docs job) and keeps it as the run's artifact. The app's `releases/${version}` links are checked against the root `package.json`'s version, so the release commit that bumps it keeps the check passing by adding `docs/releases/x.y.z.md`; any other `${…}` in a docs link fails until the check is taught it. A link to the docs' old address, under the marketing site's `/docs/`, fails too.
- Advisories (0.10.0): CI fails on an advisory in `pnpm-lock.yaml` (OSV-Scanner, every chain; `pnpm audit --prod` for production ones), and the release on a fixable High or Critical in an image (Trivy, `scripts/scan-image.sh`). To triage one, read it, then fix it (a bump inside the semver range, a lockfile refresh, an override to the fixed version), or accept it: `osv-scanner.toml` gets an `[[IgnoredVulns]]` entry with its id, a `reason` (what it is in Slandr: who reaches it, why it doesn't matter yet, what ends it) and an `ignoreUntil` at most 90 days out; a production one also goes on `auditConfig.ignoreGhsas` in `pnpm-workspace.yaml`; an image's goes in `.trivyignore.yaml` with the paths it's at, a `statement` and an `expired_at`. The desktop app's own install isn't in `pnpm-lock.yaml`: `apps/desktop/scripts/scan-staged.sh` reads it against the same `osv-scanner.toml` after a package build (`release.yml` runs it). `pnpm check:advisories` holds those rules. When a date passes, the check fails again: read it again, then fix it or give it a new reason and date.
- Overrides (`pnpm.overrides` in the root `package.json`) hold a package past an advisory its parent's range doesn't reach yet. No updater moves one or takes it out, so each says here why it's there and when it goes; a floor (`^x.y.z`) where it can, so a newer parent that wants more still gets the newest of that line. Taking one out: delete it, `pnpm install`, then OSV-Scanner and the package's own users (the tests, or the desktop build) as CI runs them.
  - `vitepress>vite` (6.4.5): `docs/README.md`, "Why `vite` is overridden".
  - `socket.io>engine.io` (6.6.13, exact): GHSA-v775-f652-7rv6 (6.6.12) and the ws 8.23 it takes (6.6.13). socket.io 4.8.4 asks for `~6.6.0`. Goes when a socket.io release asks for 6.6.13 or later.
  - `engine.io-client>ws` (`^8.23.1`): GHSA-37g9-w4hg-h9qr, Pings that pile up unsent Pongs. engine.io-client 6.6.8 asks for `~8.21.0`; only the tests' connections use it. Goes when an engine.io-client release asks for 8.23.1 or later.
  - `app-builder-lib>minimatch` and `@electron/universal>minimatch` (`^11.0.10`): GHSA-c859-jr93-m5j4, in electron-builder (app-builder-lib 26.18.0 asks for `^10.2.5`, @electron/universal 2.0.3 for `^9.0.3`). Go when electron-builder's packages ask for 11.0.10 or later.
  - `i18next-cli>glob` (`^14.0.6`) and `i18next-cli>minimatch` (`^11.0.10`): GHSA-qxr8-q827-836c and GHSA-c859-jr93-m5j4. i18next-cli 1.75.3 asks for glob `^13.0.6` and minimatch `^10.2.6`; its newest, 1.96.1, asks for glob 14.0.6 and minimatch 11.0.9, exact. Go when the i18next-cli the repository takes asks for glob 14.0.6 and minimatch 11.0.10 or later.
  - `app-builder-lib>tar` (`^8.0.4`): 18 advisories against tar 7.5.22, 17 of them fixed only in tar 8. app-builder-lib 26.18.0 asks for `^7.5.7`; its two calls (making an archive from files, unpacking one from a file) work the same on tar 8. Goes when an electron-builder release asks for tar 8.
  - `@electron/rebuild>node-gyp` (`-`, left out): node-gyp 12 and 13 take tar 7 and pipe a download into its stream, which tar 8 doesn't have, and the desktop build never rebuilds native modules (`npmRebuild: false` and `nodeGypRebuild: false` in `apps/desktop/electron-builder.yml`, whose comment says so). Goes when a node-gyp release takes tar 8, or before either rebuild is turned on.
- Semgrep (0.10.0, `.github/workflows/security.yml`): on a pull request into `main` it fails only on findings the pull request adds; each Monday it reads the whole of the default branch (or the branch the `SCHEDULED_SCAN_REF` variable names), where any finding fails. A finding that's wrong in place gets `// nosemgrep: <rule-id> (<why>)` on the line above it; a new rule of Slandr's own goes in `.semgrep/slandr.yml`, with the cases it must report (`// ruleid: <id>`) and leave alone (`// ok: <id>`) in `.semgrep/slandr.ts`, which `semgrep --test --config .semgrep/slandr.yml .semgrep/slandr.ts` checks (the scans leave that file out).

### A server to look around in

`apps/server/scripts/seed-test-server.mjs` fills your dev instance with a public server called **Test Grounds**:
- about eight made-up people with avatars, roles and statuses
- one channel per feature: a busy #general, a 3,600-message channel, a forum, a gallery, pages, events, voice and a stage, an age-restricted channel and a private one
- DMs, friend requests, reports and a held message

It works through the API as those people, so everything follows the app's own rules. It takes your Creator's sign-in, for the invites they sign up with and to approve the public listing:

```bash
SEED_CREATOR_EMAIL=you@example.com SEED_CREATOR_PASSWORD='…' node apps/server/scripts/seed-test-server.mjs
```

- **Running it again** tops it up and never makes anything twice.
- **`--backdate`** spreads the messages over past days. It writes to the database in `.env`, after checking the server is there.
- **`--reset`** deletes the server and the `mock-*@test-grounds.example` accounts, and nothing else.
- **What it prints:** every account's address, the shared password and an invite link for your own account.
- **Video:** the gallery gets a video only when the server has ffmpeg.
- **More options:** `--help`.

CI runs the lint, the typecheck, the shared tests, the license check and every API suite against the production container images on a fresh instance, and on each pull request the sign-off check (`.github/workflows/dco.yml`, which runs `scripts/check-signoff.sh`). It has to be green before a pull request merges.

## Translating Slandr

Every phrase people read is written in English in the code, wrapped in `t('…')`, and `pnpm i18n` collects them into `packages/shared/locales/en/` (`app`, `admin`, `shared`, `server`), each keyed by its English. A language is a folder beside it with the same files, listed in `packages/shared/src/i18n/languages.ts` as `beta` until someone fluent has read it and `reviewed` after. `pnpm i18n:check` checks every catalog (placeholders and tags kept, each language's plural forms, nothing left in English, the house style, the glossary).

**Adding a language:** add it to `languages.ts` (`status: 'beta'`) and a section for it to `packages/shared/locales/STYLE.md` (its heading names the code: `## German (de)`); its glossary words come with `--glossary` below.

**Translating one** runs as Message Batches on an Anthropic API key, with Claude Sonnet 5.5. Nothing is sent without `--yes`, and each command prints what it would cost first. The key comes from `ANTHROPIC_API_KEY` alone, or a sign-in's token from `ANTHROPIC_AUTH_TOKEN` (`ant auth login`, then `export ANTHROPIC_AUTH_TOKEN="$(ant auth print-credentials --access-token)"`).

```bash
pnpm --filter shared build                     # the scripts read the shared package's language code
pnpm i18n:translate --estimate es              # what the glossary, the translation and the reading would cost (offline)
export ANTHROPIC_API_KEY=…                     # in this shell only
pnpm i18n:translate --glossary es --yes        # one request: a word for each of Slandr's terms, with a reason
#   read packages/shared/locales/review/es-glossary.md; change any word in glossary.json
pnpm i18n:translate --approve-glossary es      # the translation refuses to start until this
pnpm i18n:translate es --yes                   # the translation; waits for the batch (Ctrl-C is safe: run it again to fetch)
pnpm i18n:translate --read es --yes            # the second reader: its fixes and reasons in review/es-changes.md
pnpm i18n:translate --sheet es                 # review/es-sheet.md and .html, for whoever reviews it
pnpm i18n:translate --status                   # each language: translated, read, approved
```

- **What's sent:** only phrases missing from the language, or whose English changed since they were translated (`review/<lang>-state.json` keeps a hash of the English each one was made from), in requests of about 300, one namespace and its files at a time, each phrase with where it's drawn. `--ns app` sends one namespace, `--limit 1` only the first request (a trial).
- **What's written:** a translation goes into `<lang>/<namespace>.json` only after the same rules `pnpm i18n:check` runs pass. A phrase that breaks one is asked for again once, alone; if it breaks one again it's left out (English shows) and listed in `review/<lang>-left-out.md`. Warnings worth a look are in `review/<lang>-warnings.md`.
- **Resuming:** a batch's id and its answers are kept in `packages/shared/locales/.work/<lang>/` (not tracked), so running the same command again fetches what was sent instead of sending it again. `--no-wait` sends and comes back later.
- **Reviewing:** someone fluent marks up the sheet; the changes go into the catalog (by hand or by an agent), `pnpm i18n:check <lang>` runs again, and `pnpm i18n:translate --approve <lang>` records their sign-off. When all of a language is approved, its status in `languages.ts` becomes `reviewed` and the picker drops its Beta tag; check.mjs then wants every phrase.
- `pnpm i18n:test` runs the script's own tests with a made-up batch (no network).

## Conventions

**TypeScript.** No `any`; `unknown` with type guards instead. ESLint enforces it.

**Environment variables** are read and validated only in `apps/server/src/config.ts`.

**Validation.** Request and event payloads use Zod schemas from `packages/shared`, shared by client and server. Shapes that programs outside Slandr see belong in `packages/interface` (MIT).

**Database changes** come with a Drizzle migration in the same pull request (`pnpm db:generate`). Only additive changes to Better Auth's tables.

**Formatting.** Prettier: `pnpm format` before pushing.

**Writing.** Plain words, sentence case, saying what happens rather than what something is; the same in code comments, the docs and the CHANGELOG.

**Commits.** A short line saying what changed and why it matters, in plain words (`The phone composer's placeholder is "Write…", so it doesn't wrap into a clipped line`), not a type prefix. Each one signed off (`git commit -s`).

**Changelog and docs.** User-facing changes get an entry under the next version in `CHANGELOG.md` and, where people would look for it, a line in `docs/`.

## Pull request checklist

- [ ] Every commit signed off (`git commit -s`), and only your own
- [ ] Only the paths this page takes for now: `docs/`, the translation files, and the paths for themes and plugins
- [ ] Substantial AI-generated parts, the tool, your material changes and any source or license concerns said in the description
- [ ] An issue, or where it was talked over, linked for anything beyond a small fix
- [ ] `pnpm lint` and `pnpm typecheck` pass, and so do the suites for what you changed
- [ ] Tests added or extended for what you changed
- [ ] A migration, if the schema changed
- [ ] `CHANGELOG.md` and `docs/` updated for anything people will notice

## Release checklist

For a maintainer cutting a release (a `vX.Y.Z` tag, which `.github/workflows/release.yml` publishes):

- [ ] The version in every `package.json` (the root's, each app's and package's): the release workflow refuses a tag that doesn't match the root's
- [ ] The same version in the one-click templates: `deploy/templates/set-version.sh` (the image tags in `compose.yml` and each platform's `docker-compose.yml`, `umbrel/umbrel-app.yml`, CasaOS's `x-casaos` version and `dokploy/meta.json`); `deploy/test/templates.test.sh` fails in CI until they match `package.json`
- [ ] `CHANGELOG.md`'s Unreleased section becomes the version, and its page in `docs/releases/`
- [ ] The Public Interface's manifest (0.9.21): with the version and the CHANGELOG's dated heading in place, `node scripts/interface/manifest.mjs --archive` fills in the release's designation date in `interface/manifest.json` and keeps a copy as `interface/manifests/<version>.json`, both committed with the release (CI's `--check` fails until they are; the next releases are checked `--against` it). The release workflow attaches it to the GitHub release, and the server image carries it as `/app/PUBLIC-INTERFACE.json` (`GET /api/instance/interface`)
- [ ] The build cache (0.10.0): the images job builds from `ghcr.io/<owner>/slandr-buildcache` (one tag per image), which only it writes. The package must stay private; the first release after the cache is empty (or deleted) builds every image from nothing, the ffmpeg stage under arm64 emulation included
- [ ] A dry run before the tag (0.10.0): **Actions → Release images → Run workflow** on the branch to be tagged, with `dry_run` ticked (no tag) builds and scans every image for both platforms with the release's provenance and SBOM, and publishes nothing. A fixable High or Critical found there is fixed, or accepted in `.trivyignore.yaml` with its reason and date, before tagging; the tag's own run scans again before it pushes anything
- [ ] FFmpeg, dav1d and zlib (0.10.0): the server image builds them from source, so no scanner sees them. Check each one's releases and security notes against the Dockerfile's `FFMPEG_VERSION`, `DAV1D_VERSION` and `ZLIB_VERSION`, and move the version and its `SHA256` together when there's a fix
- [ ] After the release (0.10.0): `IMAGES-v<version>.txt` is attached, one `ghcr.io/<owner>/slandr-<image>:<version>@sha256:…` line per image (Slandr's LiveKit's under its own tag, `docker/livekit/TAG`, pushed only the first release that names it), and one image's provenance reads back (`docker buildx imagetools inspect ghcr.io/<owner>/slandr-server:<version> --format '{{json .Provenance}}'`)
- [ ] A new image's first release: it's named in `UNRELEASED` in `.github/workflows/security.yml`'s images job until then (a failed pull of it is a notice, not a failure); once it has a released `latest`, take it out, or it would hide a real failure. Empty since 0.10.0 (`slandr-livekit` and `slandr-meter` were the last).
- [ ] Slandr's LiveKit (0.10.0): `docker/livekit` builds LiveKit's source with `meter.patch`. Check LiveKit's releases and security advisories again before each release; to move it, `docker/livekit/repatch.sh vX.Y.Z`, then build the image and run `TestSlandrLiveKit` (CI's api job does both).

## Code of conduct

Be respectful and constructive. Harassment and personal attacks aren't tolerated in issues, pull requests or any project space.

## License

Slandr's core is distributed under the GNU AGPL version 3 only ([LICENSE](./LICENSE)) with the Slandr Extension Exception v1.4 ([EXTENSION-EXCEPTION.md](./EXTENSION-EXCEPTION.md)). Releases up to 0.10.2 were offered under version 3 "or any later version", and copies of those keep those terms. `packages/interface` and `packages/plugin` are under the MIT License. Your contributions are licensed on the terms for their path, as [What you agree to](#what-you-agree-to) says.

Building a bot, integration, plugin or theme rather than changing Slandr itself? Nothing on this page applies to your own work: there's nothing to sign off. The Extension Exception says when an extension may be licensed and sold however you like, and what it may not use.
