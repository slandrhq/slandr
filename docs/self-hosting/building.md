# Building Slandr from source

Slandr's images are built from this repository, with every optional plugin off: a build that names none has none. This page is how to build them yourself, how to check a build has no plugin in it, and how to add one.

## What a plain build is

- **Slandr's own images never include a plugin.** `slandr-server`, `slandr-web`, `slandr-backup` and `slandr-video`, and the copies `deploy/setup.sh` and `deploy/slandr update` build on your machine, are built with nothing named. The server starts with `SLANDR_PLUGINS` unset, and the client in the web image is built with `SLANDR_CLIENT_PLUGINS` unset.
- **Nothing of Candr's is in this repository.** Slandr Enterprise is built separately, as images of its own made FROM Slandr's released ones, with their plugins added there. CI checks that no file of Slandr's names Candr's code (`@candr/…`, or a path into a `candr/` folder).
- **CI proves it on every push:** it starts the production server image with no plugin and checks that the health check passes, that `/api/plugins/…` answers 404, and that `GET /api/instance/interface` (the [Public Interface's manifest](../api/index.md)) answers.

## Building the images

You need Docker with Buildx (Docker Desktop, or Docker Engine 23 or later; running Slandr needs 28) and a copy of the repository. From its root:

```bash
docker build --target server -t slandr-server .   # the API, migrating its database on start
docker build --target web -t slandr-web .         # nginx with the built client, in front of the API
docker build --target backup -t slandr-backup .   # the backup service
docker build --target video -t slandr-video .     # the video service (0.10.0): ffmpeg and ffprobe for the server
docker build -t slandr-livekit docker/livekit         # LiveKit for calls (0.10.0), with Slandr's change for the video meter
```

Slandr's LiveKit is built from LiveKit's published source (its Go module, checked against Go's checksum database) with
`docker/livekit/meter.patch` applied; the build stops if the change doesn't apply (`docker/livekit/PATCHES.md`).
`deploy/compose.yml` builds the same targets, which is what `deploy/setup.sh` and `deploy/slandr update` do. The images build for x86-64 and ARM64 (a Raspberry Pi 5) alike, on the machine they're for. The first build takes 15 to 20 minutes on a small machine (ffmpeg is compiled from its pinned source); later ones reuse what hasn't changed.

## Building without Docker

The same steps the Dockerfile runs, with Node 24 and pnpm 10:

```bash
pnpm install --frozen-lockfile
pnpm --filter @slandr/shared build
pnpm --filter @slandr/client build      # apps/client/dist: the web app, to serve as static files
pnpm --filter @slandr/server build      # apps/server/dist
node apps/server/scripts/fetch-lists.mjs   # the ready-made filter lists, fetched and checked
cd apps/server && node dist/db/migrate.js && node dist/app.js
```

Videos need `ffmpeg` and `ffprobe`: the video image builds its own from FFmpeg's pinned source and runs them for the server image, which carries none (0.10.0; the two share the `video_work` volume, and the server image's `VIDEO_SERVICE_DIR` names it), and a build from source runs the ones on `PATH`, or those `FFMPEG_PATH` and `FFPROBE_PATH` name, itself. Without them, every video is refused ([Storage](../admins/storage.md)). The server reads its settings from the environment, or from a `.env` file in the folder it runs from or the nearest one above it. The `.env.example` at the repository's root lists them, set for working on Slandr: for an instance people use, take out its `NODE_ENV=development` line (unset is production) or set `NODE_ENV=production`. In development every test hook is on and the named limits are off, and the server says so in its log at start. Set `DATABASE_URL`, `REDIS_URL` (with the password, for a Redis that has one: `redis://:password@host:6379`) and `BETTER_AUTH_SECRET` at the least, and `CLIENT_URL` and `BETTER_AUTH_URL` to your instance's address. (`deploy/.env.example` is Docker Compose's, which turns its settings into the server's: not for this.) In production, serve `apps/client/dist` and pass `/api/`, `/media/` and `/socket.io/` to the server, as `docker/nginx/nginx.conf` does, with your proxy setting `X-Forwarded-For` to the visitor's address, and set `TRUST_PROXY` to the proxy's address (`127.0.0.1` when it's on the same machine; a range or a name works too). Unset, the server believes no one: every visitor counts as the proxy for sign-in and connection limits, and sessions and ban evasion keep the proxy's address ([Troubleshooting](troubleshooting.md)). The server says so in its log, once, when the first request with that header comes. `TRUST_PROXY=true` believes anyone who reaches the server's port: only where nothing but your proxy can.

## Checking a build has no plugin

On a running server:

- `curl -i https://your.domain/api/plugins/anything` answers **404**: no plugin's routes are there;
- the server's log has no line `Plugin <name> is on`;
- `curl https://your.domain/api/instance/interface` answers the manifest of the release it runs.

A plain client build has no plugin's code in `apps/client/dist`: nothing is imported where `SLANDR_CLIENT_PLUGINS` is empty.

Every client build since 0.10.0 also writes `apps/client/dist/client.json`, served at `https://your.domain/client.json` like the other files at the root (`Cache-Control: no-cache`): `{"version":"0.10.0","plugins":false}` for a plain build, `"plugins": true` when `SLANDR_CLIENT_PLUGINS` named at least one. It carries no plugin's name and no count. The desktop app reads it to tell an instance whose client has pages of its own from one whose pages it can show from its own copy of Slandr, so a web image with your own client build in it should keep the file that build wrote. `curl https://your.domain/client.json` shows what yours says; an instance from before 0.10.0 answers with the app's page instead, which the desktop app reads as no plugins.

## Adding a plugin

A plugin is code of its own, under its own terms, written against [the Plugin API](../api/plugins.md). It runs in Slandr's own process with the server's privileges, so it's trusted code an Admin chooses to install: install only one you trust.

- **The server side:** name it in `SLANDR_PLUGINS` (comma-separated paths from the server's folder, or package names) where the server runs. A package name is whatever is installed under that name in the server's `node_modules`, so install a plugin only from a registry you trust; Slandr publishes nothing to npm, and a package there named `@slandr/…` isn't Slandr's. With Docker, put its files in the server's container (an image of your own `FROM slandr-server`, or a volume) and set the variable in `deploy/.env`. A plugin that fails a check stops the server from starting, with a line saying which and why.
- **The browser side:** a plugin's pages are compiled into the client, so the client is built again with it named: `SLANDR_CLIENT_PLUGINS=<path> pnpm --filter @slandr/client build` (a path from `apps/client`; a package name is looked up in the client's `node_modules`, as on the server side). The build stops if the plugin imports anything of Slandr's other than `@slandr/plugin/client` and `@slandr/interface`. Serve that `dist`, or put it into an image of your own `FROM slandr-web` in place of the client there.

Leaving the variables unset builds and runs Slandr exactly as released.
