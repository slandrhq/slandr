# Bots in your server

A bot is a program with an account (see [Bots](../using-slandr/bots.md)). Once it's in your server it's a member like any other: roles, channel permissions, kicks and bans all work on it. Adding and removing one takes **Manage server**.

## Adding one

**Server settings → Bots → Add a bot**. Find it by its name, or paste the **add link** its maker gave you. From 0.10.0 you can add a bot only if its maker has made it **Public**, or it's yours, or you're an instance Admin who holds **Manage users**; a bot that isn't public doesn't come up when you search, and its link says so. Bots already in your server stay. Then pick the roles it starts with: only roles below your own, as when giving a role. It starts with @everyone whatever you choose.

Before adding, read its **About** and note who made it. A bot reads what its roles let it read, and its maker's program decides what happens to that. If the About doesn't say what it does with messages, ask.

A bot's maker can also add it to your server directly, if they hold Manage server there.

Adding a bot asks "Confirm it's you" (your password, and your code with 2FA on) when you haven't signed in or confirmed in the last 5 minutes (with 2FA on, a sign-in that skipped the code on a trusted device doesn't count): whoever holds its token acts in your server even after you sign out everywhere.

## What it can do

Exactly what its roles and the channel permissions allow. A bot that should only answer in #help gets **View channels** there and nothing elsewhere; one that posts announcements gets **Send messages** in that one channel. Give it **Read message history** where it needs to read earlier messages.

A bot skips your rules screen and new-member wait: whoever added it answered for it. Timeouts, slow mode, filters and link rules apply to it like to anyone, and so do reports.

## Changing its roles

From **Members**, like anyone's. The Bots page lists each bot's roles with a link there.

## Removing one

**Remove** on the Bots page, or kick or ban it from Members. A banned bot can't be added again until the ban is lifted.

## In the audit log

Adding a bot (`added the bot … as …`) and removing one are recorded under the server's entries.
