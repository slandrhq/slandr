# docs.slandr.dev and get.slandr.dev

Two Cloudflare Workers, deployed by the release run (`.github/workflows/release.yml`, the `sites` job) from 1.0.0:

| Folder | Worker | Address | What it serves |
|---|---|---|---|
| `docs/` | `slandr-docs` | docs.slandr.dev | The site built from the repository's `docs/` (`docs/.vitepress/dist`), as static assets |
| `get/` | `slandr-get` | get.slandr.dev | The tag's `deploy/get.sh`, for `curl -fsSL https://get.slandr.dev \| bash` |

`package.json` and `package-lock.json` hold wrangler, the tool that deploys them, at one exact version. They're this
folder's own (npm, not the pnpm workspace), so the app's install never fetches wrangler and wrangler's install never
fetches the app's packages.

## What each answers

**get.slandr.dev** (`get/answer.mjs`, tested by `get/answer.test.mjs`):

- `/`, by GET or HEAD: `deploy/get.sh` as it is at the tag, byte for byte (wrangler bundles the file's bytes, never
  its text read and written again), `200`, `Content-Type: text/plain; charset=utf-8`, kept five minutes
  (`Cache-Control: public, max-age=300`). A query string changes nothing.
- Any other path: `404`, one plain-text line saying the installer is get.slandr.dev itself and where its guide is.
- Plain `http://`: a `301` to the same address over https, so `curl -L` never runs a script that came in the clear.
- Any other method: `405`, `Allow: GET, HEAD`.

It's never behind Cloudflare Access: curl can't sign in.

**docs.slandr.dev**: the built site's files, each page without its `.html` (`/admins/storage` is
`admins/storage.html`; `/admins/storage.html` redirects there), `404.html` with a `404` for an address no page has,
and the build's `_headers` and `_redirects` read as Cloudflare reads them ([docs/README.md](../docs/README.md), "The
site").

Neither has a `workers.dev` address or preview addresses (`workers_dev` and `preview_urls` are off): each is served at
its own domain alone. Neither config names an account: wrangler takes it from `CLOUDFLARE_ACCOUNT_ID`.

## How they're deployed

The release run's `docs` job builds the site and checks it, then builds both Workers as wrangler would send them,
with `--dry-run` (no token in that job, on a dry run or a real one). The `sites` job then deploys them:

- **Only from Slandr's own repository**, the one its `if:` names. A fork's run, or a copy's anywhere else, builds and
  checks the site and deploys nothing.
- **Only the newest release.** Publishing an older tag again (the workflow's tag input), or a pre-release, deploys
  nothing and says so in a notice, so the sites never go back to an older release by themselves.
- **Only once the images are out**: the job waits for the `digests` job (every image pushed, their digests attached
  to the release), so a release the scan stopped deploys neither site.
- **Only from a tag.** The `docs` environment lets only tags deploy, so a run started from a branch skips the job, and
  the `docs` job's notice says how to run it. To mend a failed sites run, re-run it first: `gh run rerun <run-id> --failed`
  (or `--job <id>`). Only when that run can't be re-run, run the workflow from the tag itself:
  `gh workflow run release.yml --ref vX.Y.Z -f tag=vX.Y.Z`, which re-runs the whole release (scan, desktop builds,
  sources re-attached).
- **One deploy at a time.** GitHub keeps one waiting job per group: a third run queued behind two cancels the one
  waiting before it, which then shows as cancelled. Run that one again (for the newest tag; an older one would deploy
  nothing anyway).
- **Never on a dry run.**
- **From the `docs` environment**, which holds the secret `CLOUDFLARE_API_TOKEN` and the variable
  `CLOUDFLARE_ACCOUNT_ID`, and lets only tags starting with `v` deploy. The token is in the two deploy steps'
  environment alone; the install before them runs no install scripts (`npm ci --ignore-scripts`, which rule 7 below
  requires) and holds no token, and the job builds nothing.
- **wrangler from `package-lock.json`**, every package by its sha512 (`scripts/check-pins.mjs`, rule 7, fails a
  range, a lockfile out of step with `package.json`, a workflow that runs wrangler fetched by name, or an `npm ci` for
  this folder without `--ignore-scripts`).
- **Each site is fetched back**: get.slandr.dev's answer must have `deploy/get.sh`'s SHA-256 and
  `text/plain; charset=utf-8`. docs.slandr.dev's must be the build's `index.html` and its
  `/self-hosting/quick-path` page byte for byte, and that page must print `deploy/get.sh`'s SHA-256; or Cloudflare
  Access's sign-in while Access still closes it (a notice, and the pages can't be seen). The quick path's page holds
  `git@github.com` addresses, so a Cloudflare feature that rewrites HTML (below) fails the check. Each is tried for up
  to 10 minutes, since a new custom domain's certificate can take a few; then the job fails.

### The token

Cloudflare's "Edit Cloudflare Workers" template gives account-wide permissions: its account permissions (Workers
Scripts Edit, and others such as Workers KV Storage; the dashboard lists them) aren't limited by the zone you pick, so
a token from it can change or delete any Worker in the account, and whatever else those permissions reach. A narrower token is
recommended: **Account: Workers Scripts Edit** and **Zone (slandr.dev): Workers Routes Edit**, with nothing else. For
these two configs (custom domains, no routes, no `workers.dev`), wrangler 4.171.0 calls only the account's Workers
endpoints: the script's upload, its `workers.dev` setting, and its custom domains
(`/accounts/<id>/workers/scripts/<name>/domains/changeset` and `/domains/records`). Whether Cloudflare's custom-domain
endpoint also wants a zone permission (it makes the DNS record and the certificate) isn't in wrangler's code; the
first deploy shows it, and its error names the permission missing.

### Names already taken

Run with no terminal, as in CI, wrangler doesn't ask about a conflict: it replaces a DNS record already at
docs.slandr.dev or get.slandr.dev, and another Worker's custom domain there, without asking (it sets
`override_existing_dns_record` and `override_existing_origin`; at a terminal it asks first). Keep both names free of
any record that matters.

### Cloudflare features that rewrite pages

The docs site's pages are checked byte for byte, and their inline scripts are allowed by hash in `_headers`' CSP, so
nothing in Cloudflare may change their HTML. For docs.slandr.dev, turn off: **Email Address Obfuscation** (Scrape
Shield; on by default, it would turn `git@github.com` in the commands into `[email protected]` and add a script the
CSP blocks), **Rocket Loader**, **Web Analytics' automatic injection**, and **Zaraz**. A Configuration Rule for the
hostname docs.slandr.dev can turn each off for that name alone. Whether they reach a Worker's static assets hasn't
been tried here; with Access on, the release check can't see the pages, so after the first deploy look yourself,
signed in: the source of `/self-hosting/quick-path` should hold `git@github.com` and no `cdn-cgi/l/email-protection`
or `cloudflareinsights`.

Bot Fight Mode (and any challenge) must stay off for get.slandr.dev: `curl | bash` from a server can't pass a challenge.

Each deploy is tagged in Cloudflare with the release's tag (`wrangler deploy --tag`), so a Worker's versions list
which release each came from.

## Trying a change, offline

In this folder, after `pnpm docs:build` at the repository's root:

```bash
npm ci --ignore-scripts
node --test get/answer.test.mjs
npx --no-install wrangler deploy -c docs/wrangler.jsonc --dry-run --outdir ../../wrangler-docs   # sends nothing
npx --no-install wrangler deploy -c get/wrangler.jsonc --dry-run --outdir ../../wrangler-get
npx --no-install wrangler dev -c get/wrangler.jsonc --local-protocol https   # serves it at https://localhost:8787
```

`wrangler dev` runs the Worker in workerd on this machine, as Cloudflare would: `curl -sk https://localhost:8787/ |
sha256sum` gives `deploy/get.sh`'s SHA-256. It writes `.wrangler/` beside the config (ignored by git).

**Moving wrangler:** Dependabot opens a pull request for this folder each month. By hand, change the version in
`package.json`, run `npm install --package-lock-only --ignore-scripts` here, and `pnpm check:pins` at the root; try both
configs with `--dry-run` as above.

## Undoing a deploy

Publishing an older tag again doesn't move the sites back (above). Cloudflare keeps each Worker's earlier versions:
in its dashboard, **Workers & Pages → slandr-get** (or **slandr-docs**) **→ Deployments**, roll back to the version
tagged with the release you want. With wrangler and a token that may edit Workers:
`npx --no-install wrangler rollback --name slandr-get`, which offers the version before. `npx --no-install wrangler
delete slandr-docs` takes a site down altogether; the next release's run deploys it again.

## On your own domain

A fork's release run deploys nothing. To serve the docs or the installer at a domain of your own, copy the two
configs, change each `name` and `pattern`, and deploy them with your own token and account.
