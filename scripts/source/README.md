# Source archives

What a Slandr server hands out is the web client (every browser that opens an instance gets it) and the desktop
app. These tools make the source of one version as an archive anyone can download and build: its files exactly as
they are at the version's tag, and nothing else.

## Making one

```sh
node scripts/source/archive.mjs --ref v0.10.2 --out ../source-archives
```

writes `slandr-0.10.2-source.tar.gz` and its `.sha256`. The tool reads the tag's commit through read-only git
commands, so uncommitted changes never reach an archive. The output folder must be outside the repository.

- **What goes in** is listed in `paths.json`: `apps/client`, `apps/desktop`, `packages/`, `interface/`, the
  lockfile and the root build files. The `package.json` of every other workspace member goes in too, without its code,
  so that `pnpm install --frozen-lockfile` accepts the lockfile. `leaveOutManifests` names a member whose
  `package.json` the lockfile install doesn't need. A path a tag doesn't have is skipped and named in
  `SOURCE-INFO.txt`.
- **It stops** at a symbolic link or a submodule under a listed path, a listed path that escapes (`..`, an absolute
  path, an empty part), or a listed path under `never`.
- **The same tag gives the same bytes**: entries in byte order, modes from git, owner 0, every time the commit's,
  and gzip with no name or time. The compressed bytes come from Node's zlib, so another Node version may compress
  them differently. The `.tar` inside is the same either way.
- **`SOURCE-INFO.txt`** comes first in the archive. It gives the version, tag, commit, tree, date, licence, the Node
  and pnpm versions, what each build is made of, and how to build it.

## The desktop app's dependencies

`apps/desktop/scripts/package.mjs` installs the desktop app's dependencies with npm in a staging copy when it
packages. For versions whose lockfile wasn't kept, the distributed package itself is the record:

```sh
node scripts/source/desktop-deps.mjs slandr-0.10.2-x86_64.AppImage --out desktop-dependencies.json
node scripts/source/archive.mjs --ref v0.10.2 --out ../source-archives --deps desktop-dependencies.json
```

`desktop-deps.mjs` opens a `.deb` (with `dpkg-deb`), an AppImage (with `unsquashfs`) or a Windows installer (with
`7z`), runs nothing in it, and reads `resources/app.asar`. The list names every package under `node_modules` with
its version and licence, the Electron version, and the package it came from with its SHA-256. `--lock` adds a
staged `package-lock.json` instead, as `apps/desktop/desktop-lock.json`.

## The folder people download from

```sh
node scripts/source/archive.mjs --index ../source-archives
```

writes `index.json`, `index.html` (a plain page with no scripts) and `SHA256SUMS` for every archive in the folder.
Where each version went comes from `ledger.json` in the same folder, which is kept by hand. The tool reads the
ledger and never adds to it, and its `sources` and `artifactsExpire` fields stay in the ledger. `otherArchives` names
a second archive for a version, such as a plugin compiled into that version's client.

On an instance, the folder is `deploy/desktop/source/`, served at `/desktop/source/` to anyone (1.0.0). A release's
`apps/desktop/scripts/upload.mjs` adds its own archive there with the same code (`lib/index.mjs`'s `readIndex`,
`versionEntry` and `indexFiles`). It keeps the entries already in `index.json` as they are and has no ledger, so
publish a folder made here with `--index` first, and its ledger's words stay on the page.

## Tests

```sh
SOURCE_TEST_DIR=<an existing folder outside any repository> node --test scripts/source/test/*.test.mjs
```
