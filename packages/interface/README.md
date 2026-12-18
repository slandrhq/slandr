# @slandr/interface

Slandr's **Interface Definitions**: the types and validation schemas of its Public Interface, published under the MIT License so that bots, integrations and themes can use them under any license of their own. The rest of Slandr is AGPL-3.0; this package is the one the Extension Exception's section 6 promises.

It isn't on npm yet: the `@slandr` name there is Slandr's own, with nothing published under it. A plugin outside this repository takes it, through
`@slandr/plugin`, from a Slandr checkout ([The Plugin API](../../docs/api/plugins.md)).

What's in it, each documented in [`docs/api/`](../../docs/api/):

- **The API** (`api.ts`): the shapes a program sees over the HTTP routes and Socket.IO events documented as public, and the names of those events.
- **Webhooks** (`webhooks.ts`): what an incoming webhook accepts; an outgoing webhook's events, payload and headers, and `verifyWebhook()` to check a call's signature.
- **Themes** (`themes.ts`): the theme file format, every design token, and the schema that checks a file.
- **Permissions** (`permissions.ts`, 0.9.21): the server permission bits (`Permissions`, 64-bit) and the instance ones (`InstancePermissions`), with Slandr's own checks on them (`hasPermission`, `hasInstanceAccess`) and the instance access they read (`InstanceAccess`). Slandr's own code uses these very objects.

It depends on `zod` only, and holds no application code. A type or schema here follows its documentation page: new fields may be added; removals and changes of meaning are announced in Slandr's CHANGELOG under **API** a release ahead.
