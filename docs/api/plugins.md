# The Plugin API, version 1

A **plugin** is optional code an instance loads into Slandr: routes of its own under `/api/plugins/<name>/`, tables of its own, a feed of what happens, and pages in the app (a Control panel page, a Server settings section, a Home card). The **Plugin API** is what Slandr supports and permits a plugin to use of it. It's the MIT package [`@slandr/plugin`](../../packages/plugin/README.md) in Slandr's repository, with three entry points:

- **`@slandr/plugin/server`**: the `Plugin` a plugin exports and the `PluginContext` its `register(ctx)` is given;
- **`@slandr/plugin/client`**: what a plugin's pages in the browser are written against;
- **`@slandr/plugin/tailwind`**: the Theming Interface's design tokens as a Tailwind preset.

**It isn't on npm.** The `@slandr` and `@candr` names on npm are Slandr's and Candr's own, and nothing is published under either yet, so a package elsewhere on npm that says it's Slandr's isn't: don't install one. A plugin written outside Slandr's repository takes the package from a Slandr checkout, by path: run `pnpm install` and `pnpm --filter "@slandr/plugin..." build` in the checkout, then name it in the plugin's `package.json` as `"@slandr/plugin": "link:../slandr/packages/plugin"` (the path to your checkout) and install with pnpm. A `file:` copy doesn't install, since the package takes `@slandr/interface` from Slandr's workspace. A plugin kept inside the checkout (a folder of its own under `packages/`) names it `"workspace:*"`.

It's part of Slandr's Public Interface, with [the API](index.md), [incoming webhooks](webhooks.md) and [themes](themes.md), and it takes [`@slandr/interface`](../../packages/interface/README.md)'s types and permission bits as they are. Everything on this page is listed in each release's manifest (`GET /api/instance/interface`, `interface/manifest.json`), each item with the release it has been part of the interface since: all of it since 0.9.21.

## Its version

The Plugin API has a version of its own, separate from Slandr's: **1.0.0** in Slandr 0.9.21 (`API_VERSION`). A plugin says which major it was written for (`api: 1`, `API_MAJOR`), and Slandr refuses to load one written for another, saying so.

- An addition (a new operation, a new member of a type, a new event) raises the minor, and is tagged with the release it arrived in.
- A removal, or a change of what something means or takes (a parameter added to an operation, optional or not, counts), is announced in the CHANGELOG under **API** at least one minor release ahead and marked deprecated meanwhile. It lands with a new major.
- CI holds Slandr to this: the manifest is made from the code and compared with the last release's.

## What a plugin is, and what Slandr's checks are

**A plugin is trusted code an Admin chooses to install.** It runs in Slandr's own process (and its pages in Slandr's client), with the server's privileges. The Plugin API is what's supported and permitted, not a boundary.

**Slandr's checks are guard rails, not a sandbox.** The migration check, the Redis wrapper, the router and the client build's import guard catch a plugin's mistakes: tables, keys or channels outside its own prefix, an import of Slandr's own code. They don't stop a plugin written to get round them.

**Credentials are stripped.** A plugin's request never carries the `Cookie`, `Authorization` or `Proxy-Authorization` header, and its answer never sets or clears a cookie. A plugin knows who's asking from `request.viewer`. Lending a plugin more later would be an addition; taking it away would have been a breaking change.

**Slandr's own images never include a plugin.** They're built with nothing named, and Slandr Enterprise is separate images, built FROM Slandr's. [Building Slandr from source](../self-hosting/building.md) shows how to build with every plugin off, and how to add one.

## Loading a plugin

`SLANDR_PLUGINS` in the server's environment names its plugins, comma-separated: package names, or paths from the server's folder (`SLANDR_MODULES`, the name until 0.9.21, is read too in 0.9.21, with a warning). Slandr imports each at start, runs its migrations after Slandr's own, and calls its `register(ctx)` after Slandr's own routes and before the server listens.

**A plugin that fails a check stops the server from starting,** with one line naming it and why: "Plugin <name> (<spec>) can't be loaded: …". The checks are:

- **its name:** `PLUGIN_NAME` (lower-case letters and digits in words joined by single dashes, a letter first, 2 to 40 characters), and none of `RESERVED_PLUGIN_NAMES` (`plugin`, `plugins`, `slandr`, `core`, `api`, `instance`, `test`); `isPluginName(name)` says whether a name passes;
- **its `api`:** the major this Slandr offers;
- **its migrations:** below;
- and whether a migration fails as it runs, or `register()` throws.

A setup without a plugin someone named (a legal hold, an image scanner) is worse than none, so Slandr doesn't start without it.

## The server side: `@slandr/plugin/server`

### A plugin

```js
import { definePlugin } from '@slandr/plugin/server'

export default definePlugin({
  name: 'my-plugin',
  api: 1,
  // Drizzle-kit migrations, after Slandr's, in the journal table plugin_my_plugin__migrations
  migrations: { folder: new URL('./migrations', import.meta.url).pathname },
  async register(ctx) {
    await ctx.routes((router) => {                    // under /api/plugins/my-plugin
      router.get('/week', (request, reply) => (request.viewer ? { who: request.viewer.id } : reply.status(401).send({ error: 'Sign in' })))
    })
    ctx.events.on('member.joined', (joined) => { /* count it */ })
    ctx.lifecycle.onClose(() => { /* write what's pending */ })
  },
})
```

- **`Plugin`** is the default export: its `name`, its `api` major, its `migrations` (a Drizzle-kit folder, optional) and its `register(ctx)` (optional).
- **`definePlugin(plugin)`** gives it its type, and changes nothing.
- **`API_VERSION`** and **`API_MAJOR`** are the Plugin API's version and its major.
- **What its name gives it** is `prefixesOf(name)`, a **`PluginPrefixes`**:
  - `table`: `my-plugin` → `plugin_my_plugin__`, its tables, indexes, sequences and types;
  - `redis`: `plugin:my-plugin:`, its Redis keys and channels;
  - `routes`: `/api/plugins/my-plugin`;
  - `events`: `my-plugin:`, the events it emits.

  Slandr names none of its own tables `plugin_…`, and a name has no two dashes together, so no plugin's prefix covers another's.

### `ctx`: the `PluginContext`

What `register(ctx)` is given. **`ctx.name`** is the plugin's name, as it declared it. The rest is below, a section each. Slandr's raw Fastify server, its database layer, its settings, its socket server and its storage aren't part of it.

### Its routes: `ctx.routes(define)`

`ctx.routes(define)` gives `define` a **`PluginRouter`** (`get`, `post`, `put`, `patch`, `delete`, each a path and a handler), once, in `register`. Its routes are under `/api/plugins/<name>`: `/week` is `/api/plugins/my-plugin/week`, and `/servers/:serverId` names a part of the path.

- **`PluginHandler`** is `(request, reply) => value`. What it returns is the answer, as JSON (200, or 204 for nothing). A thrown error answers as Slandr's own routes' errors do.
- **`PluginRequest`** is what a handler is given:
  - `viewer`: who sent it, or null when nobody is signed in;
  - `params`, `query` and `body` (parsed from JSON);
  - `headers`, lower case;
  - `method` and `url`.

  Its headers never include **`CREDENTIAL_HEADERS`** (`cookie`, `authorization`, `proxy-authorization`).
- **`Viewer`** is `request.viewer`: the account's `id`, whether it's `deactivated`, a `demo` account or a `bot`, and its `instance` access (`@slandr/interface`'s `InstanceAccess`, checked with `ctx.access.instance`).
- **`PluginReply`** answers:
  - `status(code)`;
  - `header(name, value)`;
  - `send(payload)`, after which the handler returns the reply;
  - `sent`.

  A reply never sets or clears a cookie. `header('Set-Cookie', …)` throws, and so does a `Clear-Site-Data` naming `"cookies"` or `"*"`. A web `Response`, sent or returned, is refused (its headers would go out unread). An answer that would carry either anyway becomes an error. Slandr's own session renewal, set before the handler runs, goes out as always.

### Its tables: `ctx.postgres` and its migrations

**`ctx.postgres`** is a node-postgres pool's `query` and `connect`, for the plugin's own tables. Slandr's tables aren't part of the interface: their shape may change in any release, and what a plugin needs of them comes through `ctx` below.

**It's Slandr's own pool, with Slandr's own database role.** Nothing stands between a query sent through it and the database: it can read and change every table, Slandr's included (accounts, sessions, messages, settings), not only the plugin's. The checks below are for a plugin's migrations, read before they run, not for its queries. On an instance set up with `deploy/compose.yml` that role isn't Postgres's superuser (0.10.0): it owns Slandr's database, but can't run programs on the database's machine, read its files, change Postgres's settings or make roles. On the one-click templates it still is the superuser ([one-click.md](../self-hosting/one-click.md)). A plugin runs in Slandr's own process, too, with its settings and secrets in `process.env`. So load only plugins you'd trust as much as Slandr's own code.

**Its queries have Slandr's timeouts (0.10.0).** A statement is ended by Postgres after 30 seconds, a wait for a lock after 10, and a transaction left open with nothing sent for 60; an answer that hasn't come in 35 seconds is given up, with its connection. A query that needs longer gets its own time on a client from `ctx.postgres.connect()`, in a transaction: `SET LOCAL statement_timeout = '5min'`, then the query with its own `query_timeout` in milliseconds, longer than that (`client.query({ text, values, query_timeout: 310_000 })`). Its migrations run with none of these, as Slandr's do.

**Its migrations** are a Drizzle-kit folder: the files its `meta/_journal.json` names, each in the folder itself. They run after Slandr's, in a journal table of its own (`plugin_<name>__migrations`), its new ones in one transaction, so a failed one keeps nothing. Before any runs, Slandr reads what Drizzle would run, as Postgres would read it.

- **A migration may:**
  - create, change and drop its own tables, indexes, sequences and types (named with its prefix, in the public schema);
  - change the rows of its own tables (INSERT, UPDATE, DELETE, TRUNCATE), reading any table as it does (a copy from an old table).
- **Any other statement is refused,** named: a view, a function, a trigger, a rule, a policy, a schema, an extension, DO, SET, GRANT, COMMENT, a SELECT alone.
- **So is a tie to Slandr's objects:**
  - a foreign key to a table not its own;
  - inheriting from one, or being its partition;
  - copying its columns (`LIKE`);
  - a column of one of Slandr's types;
  - a constraint named outside its prefix;
  - a default, check, generated column, index or partition key calling anything but the Postgres built-in functions
    anyone may run (none that runs SQL given as text, like `query_to_xml` or `ts_rewrite`, reads files, writes large
    objects, or acts on the server or other sessions, like `set_config` or `pg_sleep`);
  - `nextval` (and any function taking a table or sequence by its name) on what isn't its own.
- **It doesn't read** function calls inside the values written to its rows.

### Its Redis: `ctx.redis`

**`ctx.redis`** is a **`PluginRedis`**: a connection of its own that runs only **`REDIS_COMMANDS`** (each a **`RedisCommand`**, with ioredis's own signatures). Each command names its keys, and Slandr puts them under `plugin:<name>:` by itself. Besides those it has:

- `keys(pattern)` and `scan(cursor, …)`, which look only under its prefix and give names without it;
- `publish(channel, message)` and `subscribe(channel, listener)` on its own channels. On the wire a channel also starts with the instance's `REDIS_PREFIX` (`slandr:<db>:plugin:<name>:<channel>`), since pub/sub ignores the database number, so two instances on one Redis don't hear each other's plugins. The plugin names a channel without either.
- `multi()` and `pipeline()`, a **`PluginPipeline`** of the same commands, then `exec()`.

**Its commands have Slandr's timeouts (0.10.0):** a command Redis hasn't answered in 2 seconds fails with an error (a connection is given 5 seconds), so a Redis that's stuck fails a plugin's call rather than holding it. Catch the error, as for any command.

These are refused with an error before anything is sent, in a transaction or a pipeline too: commands over the whole database (FLUSHDB, FLUSHALL, KEYS or SCAN over everything, SELECT, CONFIG, INFO), scripts (EVAL, EVALSHA, SCRIPT, FUNCTION), SORT, blocking reads, and another connection (`duplicate`, `quit`).

### What happens: `ctx.events`

**`ctx.events`** is the **`PluginEventBus`**:

- `events.on(event, listener)` and `events.off(event, listener)`, for the events below and for another plugin's
  (`<name>:<event>`);
- `events.emit(event, payload)`, for events of its own, `<its name>:<event>` (any other name is refused).

A **`Listener`** runs inline, as the event is told, so it must be quick; one that throws or rejects is logged, and the others still run. **`PluginEvents`** lists every event with what it carries:

| Event | Carries | When |
|---|---|---|
| `audit` | `AuditEvent` | an audit log entry, right after it's written |
| `deleting` | `Deletion` | something is about to be deleted (after every guard let it go) |
| `plugin:ready` | `{ name }` | a plugin finished registering |
| `page.served` | `PageServed` | the instance's front page or a public server's page was served |
| `page.pressed` | `PagePressed` | its Join or Register button was pressed |
| `account.created` | `AccountCreated` | an account was made |
| `account.gone` | `AccountGone` | an account was deleted or deactivated |
| `member.joined` | `MemberJoined` | someone joined a server |
| `member.left` | `MemberLeft` | someone left a server, or was removed or banned |
| `person.connected` | `PersonConnected` | someone connected (told again as their activity crosses each quarter hour) |
| `message.posted` | `TookPart` | a message in a server's channel |
| `reaction.added` | `TookPart` | a reaction there |
| `poll.voted` | `TookPart` | a vote there |
| `call.joined` | `TookPart` | someone joined a call there |

**What they carry:**

- **`AuditEvent`**: `id`, `category`, `action`, `actorId`, `serverId`, `targetId`, `details` and `at`. A listener gets a copy of the details.
- **`Deletion`**: its `kind` (a **`DeletionKind`**: a message, a channel, a server, a page, an attachment, an account, a bot, a group, an avatar, audit entries, a report or a held message), the `ids` going, `serverId`, `channelId`, `actorId`, and its `reason` (`deleted`, `deactivated`, `swept`, `left` or `cleanup`).
- **`PageServed`** and **`PagePressed`**: which page, the server's id, the button, and whether a crawler asked.
- **`AccountCreated`**: how the account was made (`via`), the invite it came by (an **`InviteKind`**), and which public page led to it (a **`SignUpFrom`**).
- **`AccountGone`**: `how` (`deleted` or `deactivated`).
- **`MemberJoined`**: how they joined (a **`JoinVia`**), and whether it was as they signed up (`atSignUp`).
- **`MemberLeft`**: `how` (`left`, `removed` or `banned`).
- **`PersonConnected`**: `lastActiveAt`.
- **`TookPart`**: `userId`, `serverId` and `channelId`, never a direct message or a group.

Every event about a person carries **`PersonFlags`** (`demo`, `bot`), so a listener that counts people can leave both out. **`PeopleEvents`** are the eleven from `page.served` down: ids, flags and kinds, never what was written, an address or a user agent, each told after what it tells of is saved. Days are the listener's to decide: Slandr gives instants.

### Asking Slandr: `ctx.access`, `ctx.permissions`, `ctx.directory`, `ctx.people`, `ctx.counts`, `ctx.instance`

A plugin never reads Slandr's tables. What it may know comes from these.

**`ctx.access`**, a **`PluginAccess`**:

- **`access.server(userId, serverId)`**: what someone may do in a server, a **`ServerAccess`** (`isOwner`, their `permissions`, their `rank`, `withheld` bits an instance Admin locked there, and `adminView` for an instance Admin looking in who isn't a member), or null when they can't see it.
- **`access.channels(userId, serverId)`**: the ids of the server's channels that person can see, `'all'` when they see every one (then check a channel's `serverId` before naming an id an event carried), `[]` when they can't see the server. It follows the channel list's rule, private channels included, and like the list it includes age-restricted channels the person can't open. **Name a channel to someone only when it's here:** a private channel's name is itself something only those let in may know.
- **`access.instance(instance, permission)`**: whether an instance access (`request.viewer.instance`) holds an instance permission, by Slandr's own check (an account still to set a password holds none).
- **`access.can(serverAccess, permission)`**: whether a server access holds a permission, less what an instance Admin has locked there.
- **`access.seesEveryChannel(serverAccess)`**: its Principal, an Admin looking in, or Manage channels.

**`ctx.permissions`**, a **`PluginPermissions`**: `permissions.instance` and `permissions.server` are `@slandr/interface`'s `InstancePermissions` and `Permissions`, the very objects, so a plugin copies no bits. For example, `ctx.access.instance(request.viewer?.instance, ctx.permissions.instance.VIEW_SERVERS)`.

**`ctx.directory`**, a **`PluginDirectory`**, gives names to show for the ids an event carried (an id that isn't one is left out):

- **`directory.serverNames(ids)`**: each a **`ServerName`**, with whether it's public and since when (`publicSince`), whether it's a demo server, and its icon (`iconUrl`, else `iconLabel` on `iconColor`, as Slandr draws it);
- **`directory.channelNames(ids)`**: each a **`ChannelName`**, with its `type` (`@slandr/interface`'s `ChannelType`) and `serverId`, its name null for a direct message or a group;
- **`directory.publicServers()`**: every public server now, newest first, each a **`PublicServer`** (`publicSince`, `ageRestricted`, `demo`), and none while the instance has public servers off. A page shown signed out leaves out the age-restricted ones, as Slandr's front page does.

**`ctx.people`**, a **`PluginPeople`**:

- **`people.isDemo(userId)`**;
- **`people.countedSql(alias)`**: the condition (SQL text) that leaves demo accounts and bots out, on a lower-case alias of the account table, for a plugin's own queries.

**`ctx.counts`**, a **`PluginCounts`**, demo accounts and bots always left out. They're numbers only, exact, read from what Slandr already keeps, so nothing new is stored about anyone:

- **`counts.accountsNow()`**: accounts now, not deactivated;
- **`counts.membersNow(serverId)`**: a server's members now;
- **`counts.activeSince(since)`**: people active since an instant;
- **`counts.senders({ since, serverId?, viewer? })`**: messages sent and different senders, per server, or per channel of one. With `viewer`, only the channels that person can see and may open (an age-restricted one only for an adult), so each can be named to them with its count.
- **`counts.tookPart({ since, serverId? })`**: different people who sent a message, reacted or voted.

Over a week on one server these take milliseconds; across the whole instance they read every message in the window, so ask for them as a page loads, not on every event. Calls leave nothing behind and aren't counted.

**`ctx.instance.info()`** is an **`InstanceInfo`**: the instance's `name`, its public `url`, the Slandr `version` running and the `pluginApi` version it offers.

### Writing to the audit log: `ctx.audit`

**`ctx.audit`**, a **`PluginAudit`**:

- **`audit.write(entry)`** writes an entry as Slandr does (with the actor's name as it is now), told on the bus as `audit`, and gives back its `AuditEvent`.
- **`audit.inServer(entry)`** writes one inside a server, keeping the server's name as it is now.

An entry is an **`AuditWrite`**: `actorId` (null for the plugin's own doing), `serverId`, `category` (one of Slandr's, an **`AuditCategory`**, or its own), `action`, `targetUserId` and `details`.

### Holding deletions: `ctx.deletions`

**`ctx.deletions`**, a **`PluginDeletions`**:

- **`deletions.guard(guard)`** adds a **`DeletionGuard`**, asked about each `Deletion` before it happens, and returns a function that takes it out. It answers nothing to let it go, or a reason (a string) to hold it; the person asking is answered 423 with the reason.
- **`deletions.heldFor(deletion)`** says why a deletion would be held, or null.

### Limits and extras: `ctx.entitlements`

Per-server limits and per-person extras, each read through one place a plugin can raise or grant. **`ctx.entitlements`**, a **`PluginEntitlements`**:

- **`entitlements.get(key, scope)`** and **`entitlements.getMany(keys, scope)`**: the value now;
- **`entitlements.provide(provider)`**: adds an **`EntitlementProvider`**, and returns a function that takes it out. A provider looks at the value so far and may give another (and when it ends), or nothing to leave it. Providers run in the order they were added.

The keys (each an **`EntitlementKey`**) and their values are **`EntitlementValues`**:

- a server's emoji, GIFs, sounds and badges;
- the largest file a message can carry, in MB;
- people, cameras and screens in a call;
- camera, screen and voice quality steps;
- a vanity invite;
- an account's bots and server slots.

The **`EntitlementScope`** is a `serverId` or a `userId`. Each answer is an **`Entitlement`**: its `value`, `until` (when a granted value stops applying; null for never) and its `source` (`instance`, `server`, `account`, or a plugin's name).

### Scanning pictures: `ctx.images`

**`ctx.images.scan(scanner)`** (a **`PluginImages`**) adds an **`ImageScanner`**, shown each picture uploaded to a server channel before it can be posted; it returns a function that takes the scanner out.

- The picture is a **`ScannedImage`**: its `data` as stored (re-encoded, with no location or camera data), `contentType`, `width`, `height`, `uploaderId`, `channelId` and `serverId`. For a video it is its cover frame (`videoCover`), standing for the whole video. Encrypted conversations are never shown to a scanner.
- The answer is an **`ImageVerdict`**:
  - `pass`: as if no scanner were there;
  - `hold`: the message waits for a moderator;
  - `refuse`: the upload is turned away.

### Signed events from outside: `ctx.eventSources`

**`ctx.eventSources.register(source, secret)`** (a **`PluginEventSources`**) takes signed events from an outside service at `POST /api/events/<source>`, and they arrive on the bus as `<plugin name>:<event>`.

- A source's name is lower-case letters, digits and hyphens.
- Its **`EventSourceSecret`** is a string, or a function when it's kept somewhere that changes.
- Events are signed as [outgoing webhooks](webhooks.md) are (`X-Slandr-Signature` and `X-Slandr-Timestamp`).
- Slandr registers no source itself, so without a plugin the route answers 404.

### Stopping, and its log: `ctx.lifecycle`, `ctx.log`

- **`ctx.lifecycle.onClose(fn)`** (a **`PluginLifecycle`**): run as the server stops, after the last request and before the database closes, to clear timers and write what's pending.
- **`ctx.log`** (a **`PluginLogger`**): `log.debug`, `log.info`, `log.warn` and `log.error`, the plugin's own lines in the server's log, marked with its name.

## The browser side: `@slandr/plugin/client`

A plugin's pages are compiled into Slandr's own client, since they share its navigation, React and router: `SLANDR_CLIENT_PLUGINS` names the plugins when the client is built (or its dev server started), comma-separated, as paths from `apps/client` or package names the client can find (`SLANDR_CLIENT_MODULES`, the name until 0.9.21, is read too in 0.9.21, with a warning).

```sh
SLANDR_CLIENT_PLUGINS=../../../my-plugin/client/index.tsx pnpm --filter @slandr/client build
```

**A plugin's browser code imports only `@slandr/plugin/client`** (and `@slandr/interface`, React, React Router and its own files and packages). In Slandr's build the entry is Slandr's own implementation. The build stops when a file of the plugin's imports the app's own files or `@slandr/shared`, naming the file and the import. A plugin's files are its entry's folder and every file one of them imports that isn't a package, so a `shared/` folder beside `client/` counts. This guard reads imports: it catches a mistake, not code written to get round it. Imported anywhere but a Slandr build, the entry throws.

Registrations are made once, as the plugin's entry is imported, before the app renders:

- **`registerAdminPage(page)`**: a page of the Control panel, an **`AdminPageEntry`**:
  - its route under `/admin` (`to`), its `label` and `icon`;
  - the instance `permission` that opens it, or null for anyone the Control panel opens for;
  - its `element`, drawn inside `AdminPage`;
  - the phone menu's `group` it joins.
- **`registerServerSettingsSection(section)`**: a section of Server settings, a **`ServerSettingsSectionEntry`**:
  - its `id` (in the address, none of Slandr's own), `label` and `icon`;
  - `visible(access)`;
  - `render({ serverId, serverName, access })`;
  - `wide`.

  It's told a **`ServerAccessView`**: `isOwner`, `permissions` and `withheld` (64-bit, as decimal strings), and `adminView` (null for a member). Someone who sees only a plugin's sections still finds Server settings, and lands on the first of them.
- **`registerHomeCard(card)`**: a card of Home, a **`HomeCardEntry`**:
  - its `id`;
  - its `title` (or a function giving it, read each time it's shown);
  - its `place` in Home's order (Slandr's own step by 10, so a plugin's can sit between two);
  - `reads`, `shows` (`always`, or `news` with its `useShowing` hook), `when`, `empty` and `foot`;
  - `for(viewer)`, told a **`HomeCardViewer`** (`instance`, `moderates`);
  - its `Card`, drawn with `HomeCardFrame`.

  A title is shown as it's given, never looked up in Slandr's catalog: a plugin translates its own words.

What a page may ask:

- **`api`**: Slandr's API as the app asks it (`get`, `post`, `put`, `patch`, `delete`), with the same session and JSON both ways. A request that comes back with an error throws an **`ApiError`**, with its `status`, its words and its whole `body`.
- **`useViewer()`**: the person signed in, a **`ViewerView`** (`id`, `name`, `instance`), or null. It draws again when they change.
- **`useInstance()`** and **`getInstance()`**: the instance, an **`InstanceView`** (`name`, `language`). The hook draws again when it changes, and the function reads it outside a component.
- **`useLanguage()`**: the app's language now.

The frames pass on only the props named here:

- **`AdminPage`**: a Control panel page's frame, its **`AdminPageProps`** being `title`, `subtitle`, `wide`, `action`, `count`, `noun` (a **`NounWords`**: a function of the count, or its two forms) and `children`;
- **`SectionHeader`**: a section's heading, its **`SectionHeaderProps`** being `title`, `sub` and `action`;
- **`HomeCardFrame`**: a Home card's frame, its **`HomeCardFrameProps`** being `id`, `title`, `count`, `aside`, `act`, `loading`, `loadingLabel`, `rows`, `empty`, `more` and `children`.

A plugin's styles use the preset below, the theme's CSS variables and `<html data-scheme="light|dark">`. The desktop app carries a client of its own, and doesn't show a plugin's pages.

## The Tailwind preset: `@slandr/plugin/tailwind`

Its `default` export is a Tailwind preset: the design tokens' colours and text colours, the corner steps and the fonts, as CSS variables the theme sets. Put it in a Tailwind config's `presets`, and a plugin's pages follow every theme as Slandr's do.
