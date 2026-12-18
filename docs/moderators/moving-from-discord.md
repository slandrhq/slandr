# Moving from Discord

Since 0.9.10. A Discord server's structure comes across in an evening: categories, channels (forums and stages among them, since 0.9.11), roles, emoji, the soundboard's sounds and the events still to come. The messages stay behind (why is [below](#what-stays-behind)). Your members find their way over with **Sign in with Discord**, and their roles follow them.

**Only while your instance offers Sign in with Discord.** It's the instance's to turn on (**Control panel → Sign-in**). While it's off, **Import from Discord** says so above the steps: your members' roles don't follow them, each makes an account, and you give roles here. An Admin sees the way to **Control panel → Sign-in**; anyone else is asked to ask an Admin before telling their members. The post in step 4 then asks people to make an account, and promises nothing about roles.

**Bans don't come across.** The bans list stays on Discord: ban here again anyone you need to. The first step says so too.

**AutoMod, verification and the rules screen don't come across.** Discord's AutoMod, its verification level and its rules screen stay there too; the first step says so, and the report links the new server's **Safety** and **Onboarding**. Here each has a counterpart: most of them to set up before you tell your members, the account-age gate once they're in ([Moving day](#moving-day)):

- **AutoMod's keyword and spam rules:** Safety's [filters](safety.md#filters), [links](safety.md#links) and [spam limits](safety.md#spam-limits).
- **The verification level**, by its parts. An account's age: [Turn away accounts newer than](safety.md#raids). Here an account's age is counted from the day it was made on your instance, not on Discord, so every account your members make to join is new: leave it on **Never** until they're in. Time on the server: [the wait for new members](safety.md#new-members), where **10 minutes** is the short one. The wait holds everyone who joins, whatever roles they're given, your moderators too: with **1 day**, nobody who moves over posts or talks for a day. A confirmed email: the same wait's **And until they've confirmed their email**, offered only while your instance sends email.
- **The rules screen:** [Onboarding's rules](onboarding.md#rules), which new members accept before they post.

## The evening

1. **A bot of your own, once.** In the [Discord Developer Portal](https://discord.com/developers/applications), make an application (or use the one your instance's Admin made for Sign in with Discord: one application can carry both), add a **Bot** to it and copy its token. Invite the bot to your Discord server; it needs nothing beyond reading the server. **Create a server → Import from Discord** says how to make the invite link with the right permission, and gives an Admin the link for the instance's own application.
2. **Paste the token.** Slandr lists the servers the bot is in; pick yours. The preview says what comes across: channels, categories, roles, emoji, sounds and events, and what changes on the way (announcement channels come as text channels; forums come with their tags and no posts; media channels come as galleries).
3. **Import.** A minute or two. The report says what was made, what **came along as something else** (media channels as galleries, announcement channels as text channels) and **what couldn't come along**: permissions that Discord has and Slandr doesn't are listed there, so you can look at each role once.
4. **Tell your members.** First set up **Safety** and **Onboarding** (above): they didn't come from Discord, and the report links both. Read [Moving day](#moving-day) before you post: until your members are in, **Turn away accounts newer than** stays on **Never**, and the number that makes a raid goes above what your post can bring in a minute. The report gives you a post for your Discord server: the address, a word on signing in with Discord, and that their roles come with them (with Sign in with Discord off: the address, and that they make an account). **Copy** it, post it there, pin it.
5. **Take the bot out** the same evening if you like. The token was kept, encrypted, only for the import and is deleted when it ends.

## Moving day

Your post brings your members in together, and to Slandr that looks like a raid: 10 people joining within 60 seconds, unless you change the numbers. Two of Safety's settings, three ways, then turn your own members away:

- **Lock down by itself** pauses every invite and new join the moment the raid is spotted, and keeps everyone who joined from the burst on from posting or joining voice, until the lockdown lifts.
- **Turn away accounts newer than**, for an hour after a raid, then refuses every account newer than its length for up to an hour from the latest alert (it ends sooner when the alert is put away with **Not a raid**, or when a lockdown lifts). An account's age is counted on your instance, so that's everyone who makes an account to move over, and nobody new can sign up through your invite meanwhile.
- **Turn away accounts newer than**, always, refuses them from the start: every account your members make to join is new, so nobody can sign up through your invite at all.

**Before the post**, in **Server settings → Safety → Spam, raids and new members**:

- **A raid is**: raise the number above what your post can bring in a minute (up to 200 people within 60 seconds), and keep **Lock down by itself** if you like: a flood well past your own members still locks the server. For a community bigger than that, turn **Lock down by itself** off for the day.
- **Turn away accounts newer than**: **Never**.
- **New members**: **No wait** or **10 minutes**. The wait holds everyone who joins for that long, whatever roles they're given, your moderators included; they read and listen meanwhile.
- **And until they've confirmed their email** holds each newcomer until they click the link in an email (someone who signs in with Discord, with an address Discord has confirmed, arrives confirmed already), so tick it only if your instance sends email and your members expect it. Without email on the instance it holds nobody back. The instance can ask for a confirmed email too, whatever Safety says, while it sends email: **Control panel → Access**, under Email verification, **Required everywhere**, or **Servers may require it** with your server's **Require a verified email to post here** on (Server settings → Overview).
- Filters, links, spam limits and Onboarding's rules as you like: they stop nobody from arriving.
- **Your link**: its **Number of uses** and **Expires after** must cover everyone (an instance Admin's lock on invites can cap how long one lasts: ask). While your instance is invite-only, **Control panel → Access** decides whether a server's invite makes accounts at all, and how many each one makes (no limit, or 1, 5, 10, 25 or 100): past that, someone without an account here can't make one with your link ([invites](../admins/invites.md#what-invite-only-means)). Ask your instance's Admin before you post.
- **Raid protection kept on by an instance Admin** (Safety settings kept on, for every server or for yours): your server locks down by itself after a raid whatever its own **Lock down by itself** says, at its own number (10 within 60 seconds unless it was changed before the lock), and while it holds raid protection only gets stricter: no bigger number or fewer seconds, no shorter lockdown, no weaker age gate (a server set to turn new accounts away after a raid can't go back to **Never**). Only an instance Admin can lift it (whoever's instance role has **Lock server settings**), by turning the lock off ([locked settings](../admins/locked-settings.md)). Ask before you post.
- **Many members on one network** (a campus, an office, a LAN event): through anything but a group invite, one address makes 10 accounts an hour, failed tries included (more with the sign-up check on and `API_REQUESTS_PER_ADDRESS` raised). A [group invite](../admins/invites.md#group-invites) counts its own uses instead, where your instance lets servers make them. Signing in with Discord is counted apart: one address can start 18 a minute. The per-minute counts still apply to everyone, group invites included (one address opens the invite's page 60 times a minute): a whole hall at once needs [the troubleshooting page's row for its size](../self-hosting/troubleshooting.md#behind-a-proxy-you-run), so ask your instance's Admin.

**When they arrive:**

- **Tell moderators** is always on. If a raid alert comes while they arrive, it's most likely your members: **See who joined** shows each account's age and the invite it used. Leave it up while they arrive: it holds nobody unless the server locks down, or **Turn away accounts newer than** is set to after a raid: set that to **Never** for moving day, since **Not a raid** lets them in only until the alert comes back. Press **Not a raid** once they're in. While people keep arriving fast it comes back: put away, with the next join while the raid's window already holds a raid's number; left up, about every ten minutes, each time with a notice to the moderators.
- **Lock down** is still there for a real raid. Pressed with the alert up, it also holds everyone who joined from the burst on (the raid's window before the alert included), your members among them: they can't post or join voice until it lifts. **Not a raid** first, then **Lock down**, holds nobody already in.

**After**, once the people you expect are in (a few days, say): set **Turn away accounts newer than**, **Lock down by itself**, the raid's number and the wait as you want them from then on. Nothing reminds you.

## What comes across

- **Categories and channels** with their topics, order and permission overwrites. Text and announcement channels become text channels, and voice channels become voice channels.
- **Forum and media channels** become [forums](forums.md), each with its tags (the moderators-only ones marked, a plain emoji kept in front of the name), whether a post needs a tag, its order, its slow mode, and its guidelines as the topic. A media channel becomes a gallery (since 0.9.18): a forum with the Gallery layout, where each post needs a picture, as on Discord. A forum arrives with no posts: posts are messages, and messages stay on Discord.
- **Stage channels** become [stages](stages.md). Discord has no permission for running a stage; its stage moderators are the people who can both mute and move members, so a role or a channel that gives both there gives **Manage stage** here.
- **Roles** in Discord's order, with their colors and permissions translated as far as they go. Since 0.9.11 that includes Add Reactions, Send Messages in Threads, Manage Threads, Time Out Members, Request to Speak, Create Events, Manage Events and Use Soundboard, so a Helper who could time people out and not kick them is the same here. What has no counterpart in Slandr is listed in the report; what Slandr has and Discord doesn't is off. Since 0.9.19 a role of yours named **Members** comes as **Members (Discord)**, so it doesn't stand beside the base role Slandr shows as Members under the same name; rename it once it's here if you like.
- **Custom emoji**, as the server's own emoji here.
- **The soundboard's sounds**, as the server's own [sounds](emoji-and-gifs.md#sounds). Discord's are MP3 or Ogg, half a megabyte and 5.2 seconds at most, which all fit here.
- **Scheduled events that haven't happened yet**, as [events](../using-slandr/events.md) in the stage or voice channel they were in, or at their place, on the same dates. A repeating event comes as its next date: an event here is one date, and **Duplicate** makes the one after. Who was interested isn't moved; people mark it again.

Sounds and events need the bot to be allowed to read them. If Discord refuses it, the import brings everything else and the preview shows none.
- **The server's icon.**

Each imported role and channel keeps the Discord id it came from, and the server keeps its Discord server's. That is structure, not anything about people: nobody's name, id or message is copied.

## Roles that follow people

When someone **signs in with Discord** and joins your server (by invite, from the public list, or from **Find my communities**), Discord is asked, with their own sign-in and their consent, which roles they hold in the Discord server this one came from. The matching roles here are granted, and the welcome page says which. Roles are only ever granted this way, never taken away, and nothing is checked in the background: a promotion on Discord since comes over with **Check my Discord roles again** in **Settings → Security**, under Discord.

Nothing is stored about anyone who never comes. It works while the person is still a member of the Discord server, and only with their own sign-in: the bot plays no part.

Members who connected Discord to their account before this release are asked to connect it again once, so Discord can share their membership.

## Find my communities from Discord

The dashboard asks newcomers "Did you come from Discord?" when a server on the instance came from Discord and theirs is connected. **Find my communities** sends them to Discord for one more permission, the list of servers they're in, and comes back with the servers here that came from them, public or not, each with **Join**. Discord's list is compared and never kept. The same button is in Security, under Discord.

Someone who arrives by one server's invite link is never asked for the list.

## Webhooks and bots

A service that posted to a Discord webhook is moved by changing one address: Slandr's [incoming webhooks](webhooks.md) take Discord's shape, embeds included. Bots are different programs on each side; see [Bots in your server](bots.md) and [the API](../api/index.md).

## Being found

A server can be [public](public-servers.md): listed on the instance, joined without an invite, and shown off on the instance's front page. For a community moving over, that is how the second wave finds you.

## What stays behind

- **Messages, forum posts, pins, threads, files and bans.** Discord's developer terms ask that data taken through its API is deleted when the application's access ends, which a kept copy of a community's history conflicts with as written. Whether a history import can be offered is a question for a lawyer; until it's answered, nothing of the kind is built. A community that wants its history keeps the Discord server up as an archive.
- **Members.** Nobody is created here from the import; each person makes their own account, with Discord or any other way the instance allows.
- **The parts of permissions Slandr doesn't have**, named in the report.

## What the import can't do

- Import twice into the same server: run it again into a new server. A server imported before 0.9.11 keeps what it got (its forums are text channels and it has no stage); nothing is converted.
- Bring in a server the bot isn't in.
- Anything on Discord's side is left as it was: the import reads and nothing more.
