# Slandr's documentation

These pages are the source of **docs.slandr.dev**, built from this folder with VitePress. They're plain Markdown, readable here on GitHub too. Start at [index.md](index.md).

## How it's organized

One folder per reader:

| Folder | For | Covers |
|---|---|---|
| `using-slandr/` | Everyone | Your account, messages, DMs, voice, privacy |
| `moderators/` | Server owners and moderators | Server settings, roles, reports, safety |
| `admins/` | An instance's Admins | Control panel: people, access, sign-in, reports |
| `self-hosting/` | Whoever runs the server | Installing, HTTPS, voice, backups, updating, moving; [deploy/README.md](../deploy/README.md) points here |
| `api/` | Developers | The public API, once it's decided |
| `releases/` | Everyone | What changed in each version, with links to the pages that say how |
| `faq.md`, `help.md` | Everyone | Questions people ask, and where to get help. The FAQ's first half, "Before you try", will be shown alone on slandr.dev's `/faq`, and the help page on `/help` |

## Keeping it up to date

- **Before each release**, add or change the pages for what shipped, the same way the CHANGELOG is kept. A feature isn't done until its page is.
- **One page per thing someone wants to do**, titled the way they'd look for it ("Two-factor authentication", not "TOTP").
- **Use the words on screen.** Name buttons and pages exactly as the app does, in bold: **Security**, **Save and restart**.
- **Say who can do it** when it needs a permission, using the permission's name as the Roles page shows it.
- Links between pages are relative (`../moderators/reports.md`), so they work here and on the site.
- **The FAQ** (`faq.md`): each answer two to four sentences with one link to the page that says more. Nothing in "Before you try" leans on "Running it", since slandr.dev shows the first half alone. A question asked twice in Discussions becomes an entry, and the FAQ is looked over with each monthly progress post.

## The site

`pnpm docs:dev` serves the site as you edit, `pnpm docs:build` builds it into `docs/.vitepress/dist/` (a page link to a page that isn't there stops the build), and `pnpm docs:preview` serves that build. The site is VitePress's default theme in Slandr's colors and fonts (`docs/.vitepress/theme/`); its settings are `docs/.vitepress/config.mjs`. It adds a few rules to the ones above:

- **`index.md` is the sidebar.** Each `##` in it is a group, and each `- [Text](page.md)` under one is a page, in that order. A page that isn't listed there has no place in the sidebar, so add its line when you add a page.
- **Anchors are GitHub's.** A heading's id is made by GitHub's rule on the site too (`docs/.vitepress/slug.mjs`): lower case, punctuation dropped, spaces to hyphens, so `## What's kept` is `#whats-kept` and `BETTER_AUTH_SECRET` keeps its underscores. Write an anchor as GitHub shows it and it works in both places.
- **No `{{` in prose.** The site is built with Vue, which reads `{{ }}` in text as its own. Inside code (`` `{{max}}` ``, or a fenced block) it's shown as written.
- **A link out of `docs/`** (`../../packages/interface/README.md`) becomes a link to that file in the repository at the release's tag, on the site only. Here it stays relative.
- **HTML shows as text.** `<your instance>` in a sentence is shown just like that, and a tag never becomes part of the page.
- **Why `vite` is overridden.** The root `package.json` sets `vitepress>vite` to Vite 6.4 (`pnpm.overrides`): VitePress 1.6.4 brings Vite 5.4, whose advisories have no fix on its line. It builds the same. No updater moves an override, so it's moved by hand, within 6.4 while that line gets security releases, and VitePress 2 is the way on when it stops. The repository's other overrides, and when each goes, are in CONTRIBUTING.md, Checks and tests. `search-insights` is in `peerDependencyRules.ignoreMissing` because it's Algolia's, and the site's search is VitePress's local one.

`pnpm check:docs`, after a build, checks what the build doesn't: every link between the pages (anchors, and links written with the site's address), every `docs.slandr.dev` link in the repository's other text files, links out of `docs/`, that every page is in `index.md`, `{{` in prose, that the CSP allows every inline script, and that `_redirects` lands, naming the file and line of each it finds. A pull request that changes the docs, or anything linking to them, runs both (`.github/workflows/docs.yml`; CONTRIBUTING.md, Checks and tests, says more).

**The look** is slandr.dev's, which is the app's: paper and plum in light, charcoal and the pale plum in dark, following the system with the switch in the nav. The text is Public Sans, page titles and sections Newsreader, code IBM Plex Mono, all three served from `docs/public/fonts/` (copies of slandr.dev's files, each with its OFL license beside it), so a page asks nothing of another site. The nav's lockup, the favicons and the link preview's card (`og.png`) are copies from the brand kit. Code is colored with GitHub's high-contrast themes, whose every color reads at 4.5:1 or better on the code blocks of both modes.

**The output is plain files** in `docs/.vitepress/dist/`: any static host serves it. Two files there say what the host adds. `_redirects` (from `docs/public/_redirects`) sends `/releases` to the home page's list of releases. `_headers`, which the build writes itself, sets the security headers and how long the hashed files are kept; its Content-Security-Policy allows the site's own files and, for scripts, only the two inline ones VitePress writes, each by its hash, which changes when VitePress does. Cloudflare and Netlify read both files as they are. On nginx or Caddy they're a few lines. Each page is a `.html` file served without its `.html` (`/admins/storage` is `admins/storage.html`, and `/releases/0.10.0` is `releases/0.10.0.html`), and `404.html` answers the rest. For nginx:

```nginx
root /srv/slandr-docs;    # the build's docs/.vitepress/dist
error_page 404 /404.html;
include slandr-docs-headers.conf;    # _headers' /* lines, as add_header ... always;

location / {
    try_files $uri $uri.html $uri/ =404;
}
location /assets/ {
    include slandr-docs-headers.conf;    # a location with its own add_header drops the server's
    add_header Cache-Control "public, max-age=31536000, immutable" always;
}
location /fonts/ {
    include slandr-docs-headers.conf;
    add_header Cache-Control "public, max-age=2592000" always;
}
location = /releases  { return 302 /#what-changed; }
location = /releases/ { return 302 /#what-changed; }
```

where `slandr-docs-headers.conf` holds a line such as `add_header X-Frame-Options DENY always;` for each header of `_headers`' `/*`, the CSP copied from the build you serve. Caddy's is `try_files {path} {path}.html {path}/` before `file_server`, a `header` block, and `redir /releases /#what-changed 302`.

**docs.slandr.dev itself** is a Cloudflare Worker serving that folder as static assets, with `_headers`, `_redirects` and `404.html` read as above (`sites/docs/wrangler.jsonc`). The release run deploys it from the newest release's tag, from 1.0.0, beside get.slandr.dev: [sites/README.md](../sites/README.md) says how, and how to undo a deploy.

VitePress is in `docs/package.json`, a package of the workspace of its own, rather than in the root's: the images install only what their own packages need, so they never install it.
