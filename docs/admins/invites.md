# Invites and host invites

An invite is a link: `<your address>/i/<code>`. A **server invite** brings someone into a server (and makes them an account first if they have none); an **instance invite**, made on **Control panel → Access** by whoever holds **Manage access**, only makes an account. Instance invites are how people sign up while **Open registration** is off.

Both kinds have **Expires after** (never, an hour, 6 hours, a day or 7 days) and **Number of uses** (no limit, or 1 to 100 people; a [group invite](#group-invites) 25 to 1,000). Expired and used-up instance invites fold under one line on Access.

## What invite-only means

While **Open registration** is off, registration is invite-only: an account is made with an invite. That's an instance invite, and, while **Server invites can create accounts** is on (Access), any server's invite or a public server's **Join** link too. Any member who can make invites in any server hands those out, so on an instance with servers, invite-only reaches as far as its members' invites do.

Since 0.10.0, Access decides it:

- **Server invites can create accounts:** on (as every instance was before 0.10.0), or off: then only instance invites and host invites make accounts, and a server's invite or Join link only brings in people who already have an account here. Its page says so to someone signed out, and signing in still joins. The server's **Invite people** dialog says which before the link is made: "Someone new can make an account with it" (with Access's number for each link, when there is one), or that it takes an account on the instance and an Admin's invite can make one (with a link to **Access** for whoever holds **Manage access**). A host invite isn't held back by this switch while it still makes a Host: it's the Admins' own way to new Hosts, and Hosts' are limited by [Hosting's allowance](hosting.md#hosts-invite-hosts). One whose maker no longer may make Hosts is an ordinary server invite.
- **Accounts each server invite can create:** no limit (as before), or 1, 5, 10, 25 or 100. Counted for each server invite, Join link and host invite in a server since the update to 0.10.0; past it, the invite still lets people with an account join, and its page says new accounts can't be made with it.

With **Open registration** on, neither applies: anyone can make an account, invite or not.

How fast accounts can be made from one address (0.10.0 and later): through a [group invite](#group-invites), the invite's uses count the accounts, so the people behind one address (a lecture hall, an office) can use all of it in an hour, at once or one by one; that address is counted only for the sign-ups through group invites that fail, 500 an hour. Through anything else (Open registration, an invite nobody ticked "for a group" whatever its uses, a vanity link, a public server's Join link), one address makes 10 accounts an hour, failed tries included, so ten typing mistakes there use the hour up for everyone behind it; more with the sign-up check on and `API_REQUESTS_PER_ADDRESS` raised ([Troubleshooting](../self-hosting/troubleshooting.md#behind-a-proxy-you-run)). The per-minute counts still apply to everyone: a whole hall at once needs the troubleshooting page's row for its size.

## Group invites

Tick **For a group signing up together** when you make an invite for many people on one network: a lecture, a class, an office, an event. Its sign-ups count against the invite's uses instead of the network's 10 an hour. Ticked, **Number of uses** offers 25, 50, 100, 250, 500 or 1,000 people (a group invite always has a number; there's no "no limit"), 100 to start with. The link's note says how many people from one network it lets in an hour; on a server's group invite, where Access's **Accounts each server invite can create** is lower than the group, the note and the box's hint say that number instead (a group link makes no more accounts than any server invite), and lists of invites say **for a group** beside it. Invites made before 0.10.0 aren't group invites.

- **Instance invites:** whoever can make them on Access (Manage access) can tick it.
- **A server's invites:** only while **Servers can make group invites** is on (Access, under **Server invites can create accounts**; off by default; hidden, and off whatever it was left at, while server invites make no accounts), and only someone holding **Manage server** in that server sees the box. That's every server's Host, anyone a Host gives Manage server, and the Hosts their host invites make, so turn it on only if you trust all of them with it. A bot or a demo account is refused. A server's group invite still counts under **Accounts each server invite can create**, except with Open registration on, when that limit doesn't apply. Each server group invite is in the server's audit log and the instance's ("made a group invite for 250 people").

A group invite lifts the count only while it's ticked, sized, and its maker is still here and still holds what made it: **Manage access** for an instance invite, **Manage server** (with Access still allowing it) for a server's. Take the role away, deactivate the account, or turn **Servers can make group invites** off (or **Server invites can create accounts**, which turns it off with it), and its next sign-ups count 10 an hour from one address again. Whoever holds a group invite can spend all of it from one address: that's what its maker allowed, so size it to the people it's for.

## Host invites

An invite with **Let them host servers** ticked is a host invite: whoever opens it becomes a Host, able to make servers of their own (the dialog says it in those words). Since 0.9.20 that's a new account or a User who already has one (it was only new accounts before). Host invites made before 0.9.20 keep the meaning they had when they were made: they make only a new account a Host, and someone signed in sees an ordinary invite. Someone with an account sees "<name>'s invite also makes you a Host" on the invite's page, and its button says **Join and become a Host**; someone who holds another rank keeps it.

- **Admins with Make host invites** can make host invites of any kind, with any number of uses, server or instance.
- **Hosts** can make them in their servers' invite dialogs while **Hosts invite Hosts** is on: one person an invite, a number each month (one that goes unused, with its server too, is given back). [Hosting](hosting.md#hosts-invite-hosts) says how that's counted and what one generation only means.

A host invite makes a Host only while whoever made it still may: an Admin who loses **Make host invites**, or a Host who stops being one, leaves their unused host invites making Users. Lists of invites say **makes a Host** beside them. Each Host made by one is in the Audit log, under **Hosting**, as their own doing through that invite.
