# Plugins (the server side of the Plugin API)

**The Plugin API is documented in [docs/api/plugins.md](../../../../docs/api/plugins.md)** ("The Plugin API, version 1"):
what a plugin is, loading one (`SLANDR_PLUGINS`), the checks that stop the start, every part of `PluginContext`, the
events, the browser side and the Tailwind preset. Its types are `@slandr/plugin/server` (`packages/plugin/src/server.ts`,
MIT); each release's manifest (`interface/manifest.json`) lists them.

This folder is Slandr's implementation (AGPL), checked against those types with `satisfies`:

- `index.ts`: the loader (`SLANDR_PLUGINS`, and `SLANDR_MODULES` with a warning), the checks, the migrations' run, and
  the context each plugin's `register` gets, including the router's scope (credentials stripped, the cookie check on
  every answer);
- `migrations.ts`: the migration check, an allow-list read by one tokenizer as Postgres reads SQL;
  `postgresFunctions.ts`, the built-in functions a stored expression may call;
- `redis.ts`: a plugin's narrowed Redis connection, its keys and channels under its prefix;
- `ask.ts`: what a plugin may ask (access, the directory, people, counts).

A guard rail, not a sandbox: these checks catch a plugin's mistakes, and a plugin is trusted code an Admin chooses to
install.

## Testing

`test/plugin/index.mjs` is a plugin for the suites that uses every part of the context, and `test/plugin/fixtures/`
holds plugins Slandr must not start with; `test/integration/plugins.test.mjs` checks the test plugin loaded
(`SLANDR_PLUGINS`, which CI sets) and starts a server of its own for each fixture, which must stop saying why.
`test/plugin/typed.ts` is a plugin's typecheck against `@slandr/plugin/server` alone, where Slandr's internals must not
be found. `test/unit/plugin-api.test.mjs` covers the migration check and the reply's cookie check. On the client,
`apps/client/test/plugin/index.tsx` and `apps/client/test/plugin-fixtures/` are built by CI's client step, and the local
`browser-plugins` suite drives a client built with the test plugin.

In development the sign-in client (`apps/client/src/lib/auth-client.ts`) calls `http://localhost:3000` unless
`VITE_API_URL` names another, whatever Vite's proxy says: a second dev API started with a plugin on another port needs
its client started with `VITE_API_URL=http://localhost:<port>`, or signing in reaches the dev API on 3000.
