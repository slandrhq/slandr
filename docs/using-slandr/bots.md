# Bots

A bot is an account for a program: a reminder that posts every morning, something that answers questions, a bridge to another tool. It never signs in. Instead it connects with a **token**, and in each server it does only what its roles allow, like anyone else. You make bots from **Your account → Bots**, and you answer for what yours do.

## Making a bot

1. Open **Your account → Bots** and choose **New bot**.
2. Give it a name and an **About**. The About shows on its card and to whoever adds it to a server, so say what it does, and what it sends anywhere outside the instance (if it does).
3. Its first **token** appears, once. Copy it into wherever your program keeps its secrets. If you lose it, revoke it and make another.

Making bots takes the **Make bots** instance permission, which Hosts and Admins have unless the instance changed its roles; without it the page says so and offers no **New bot**, and the bots you already have keep working. The instance's Admins also set how many bots each account may make; the page says how many you have of that. Click its picture to give it one.

## Getting it into a server

A bot isn't invited: someone with **Manage server** adds it, from its **add link** (copy it from the Bots page) or by searching its name in **Server settings → Bots**. A new bot isn't **Public**: only you can add it, to servers you manage, or an instance Admin who holds **Manage users**. Turn on **Public** on the Bots page and anyone who manages a server can add it (0.10.0; bots made earlier start with it off too). They choose the roles it starts with. The bot then sees and does what those roles and the channel permissions allow. If you run a server yourself, open the add link and pick the server.

## Tokens

A token stands for the whole bot: whoever has it is the bot. There are no narrower tokens; the bot's roles are its limits.

- A bot can have **up to five** tokens, so you can hand one to each place it runs, or swap one out without a gap.
- **Making a bot, and making another token, ask "Confirm it's you"** (your password, and your code with 2FA on) when you haven't signed in or confirmed in the last 5 minutes (with 2FA on, a sign-in that skipped the code on a trusted device doesn't count); with no password, sign in again first. A token outlasts signing out everywhere and a new password, so a session someone else got hold of mustn't be able to make one.
- **Revoke** a token the moment you think it leaked. Anything connected with it is disconnected at once.
- The page shows each token's first characters and when it was last used, never the token itself.

## What a bot can't do

- Make servers or bots, ask to be friends, accept invites, or ask for its data.
- Message someone first. It can answer anyone who messages it.
- Hold an instance rank: every bot is a User. Its roles live in the servers it's in.

A bot keeps the same manners as a person: timeouts, slow mode and word filters apply to it, and it can be reported, kicked and banned. It skips a server's rules screen and new-member wait, since whoever added it already answered for it.

## Everywhere it appears

A bot's name carries a **Bot** tag: in messages, member lists, profile cards and conversations.

## Deleting, and your account

**Delete** on the Bots page removes the bot from every server and kills its tokens. What it posted stays, from a deleted account. If you deactivate your account, your bots go quiet with it and come back when you do; if you delete your account, your bots are deleted too.

To connect a program to a bot, see [the API](../api/index.md).
