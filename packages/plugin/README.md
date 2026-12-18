# @slandr/plugin

Slandr's **Plugin API**, version 1, under the MIT License: the types a plugin is written against, a few small helpers,
and the Tailwind preset of the Theming Interface. Its version is the Plugin API's own (1.0.0), not Slandr's.

**It isn't on npm.** The `@slandr` name there is Slandr's own, but nothing is published under it yet. A plugin
outside this repository takes it from a Slandr checkout by path, with pnpm:
`"@slandr/plugin": "link:<checkout>/packages/plugin"`, after `pnpm install` and `pnpm --filter "@slandr/plugin..." build`
there ([The Plugin API](../../docs/api/plugins.md) says more).

**The documentation is [The Plugin API, version 1](../../docs/api/plugins.md)**: every entry of this package, what each
does, and the rules (its versioning, the checks at start, what's refused).

- **`@slandr/plugin/server`**: `definePlugin`, the `Plugin` a plugin exports and the `PluginContext` its `register(ctx)`
  is given: its routes (under `/api/plugins/<name>/`), its own tables (`plugin_<name>__…`), its own Redis keys and
  channels (`plugin:<name>:`), the event bus, and what it may ask of Slandr.
- **`@slandr/plugin/client`**: the browser entry's types. Inside a Slandr build the entry is Slandr's own; anywhere
  else importing it throws.
- **`@slandr/plugin/tailwind`**: the design tokens' colours, corner steps and fonts as a Tailwind preset.

**A plugin is trusted code an Admin chooses to install:** it runs in Slandr's own process (and its pages in Slandr's
client), with the server's privileges. Slandr's checks (the migration check, the Redis wrapper, the router, the client
build's import guard) are **guard rails, not a sandbox**: they catch a plugin's mistakes (tables, keys or channels
outside its own prefix), not a plugin written to get round them. **Credentials are stripped:** a plugin's request never
carries the `Cookie`, `Authorization` or `Proxy-Authorization` header, and its answer never sets or clears a cookie; it
knows who's asking from `request.viewer`.

Each Slandr release lists this package's entries in its manifest (`GET /api/instance/interface`), each with the release
it has been part of the interface since.
