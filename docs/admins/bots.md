# Bots

Whoever's instance role holds **Make bots** can make them (see [Bots](../using-slandr/bots.md)), up to a number you set.

## Who may

**Make bots** is an instance permission (0.9.0), under **Hosting** on each role's page in **Control panel → Roles**. The seeded **Host** and **Admin** roles hold it; **User** doesn't, so a new account can't make bots until it's a Host or its role is given the permission. Taking it away stops new bots only: the ones someone already made keep working, and their maker still manages them from **Your account → Bots**, which says why there's no **New bot**.

The count isn't what protects an instance (a bot does nothing until someone with **Manage server** adds it), so who may make them at all is the sharper control once registration opens or strangers hold the User role.

## How many

**Control panel → Access → Bots** sets how many bots each account may make. The default is 5. Set it to **0** to stop new ones: the bots that exist keep working, and their makers can still manage them.

## What a bot is, to the instance

- A bot is an account that holds the **User** rank, always. Its rank can't be changed from the Users page; it's given roles inside servers instead.
- It never signs in. It has no password, passkey or connected account, and its email is a made-up address that nothing is ever sent to.
- Its requests count against tighter rate limits than a person's (half).
- It belongs to the account that made it. **Deactivating** that account deactivates its bots; **deleting** it deletes them. A bot can also be deactivated on its own from the Users page, like any account.

## Reports and bans

A bot can be reported, timed out, kicked and banned like anyone. Its maker is the one to talk to: the bot's card says who that is.

## In the audit log

Making or deleting a bot, and making or revoking a token, are recorded against the maker (`made the bot …`, `made a token for the bot …`). Adding one to a server is recorded under that server.
