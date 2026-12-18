# Hosting: how people become Hosts

A Host can make servers of their own, up to their server slots. Everyone else on the instance is a User, who joins servers but can't make one. Since 0.9.20 an Admin doesn't have to make each Host by hand: **Control panel → Hosting** has four ways for the Host role to spread, and each is off until an Admin turns it on.

Hosting is after **Roles** in the Control panel's list (in **People** on a phone). It has two tabs: **How people become Hosts** (**Ways** on a phone) and **Requests**, with the number of requests waiting beside it and beside **Hosting** in the list.

- **Manage access** changes the ways.
- **Manage users** answers requests.
- Holding either opens the page; the other tab is there to read.

A line at the top counts the instance's Hosts by how they became one: "64 Hosts on slandr.app: 24 made by an Admin, 37 earned, 2 by a Host's invite, 1 by asking."

Every Host gets the default server slots, set on **Access**, unless they're given their own number on **Users**. The ways reach Users only: someone who holds another rank (a Moderator, an Admin) keeps it.

## Ask to host

With **Ask to host** on, a User sees **Ask to host a server** where they would make one (the dashboard's **+**, a first visit's ways in, the Your servers card, the server menu) and in **Your account → Profile**. They may write a note of up to 300 characters, which is optional ("Optional, but it helps"). One request at a time; while it waits, the **+** says "Asked to host · waiting" and Profile shows the note with **Withdraw the request**. There's no daily limit beyond that: one open request a person and the wait after a decline keep the queue in hand, and if requests come faster than you'd like, turn Ask off.

**Who can ask** is **Anyone** (every User) unless you choose **Who meets conditions**. Then you pick the conditions from the same kinds as Earned automatically's (an account's age, a confirmed email, two-step sign-in, no trouble lately, a while in a server), with their own ticks and numbers, so asking can open well before Earned would make anyone a Host. By default they're lighter: an account 7 days old, a confirmed email, nothing in 30 days, a member of a server for 7 days. The page says how many Users meet them now. Someone who doesn't yet sees the conditions with their own progress in Profile, where the button would be, and the **+** says how many are left ("Ask to host: 2 things to go"); the server refuses a request from them. You still answer every request.

Requests wait on **Hosting → Requests**, oldest first, each with its note and what Earned automatically would check of the person: how long they've been here, whether their email is confirmed and two-step sign-in is on, any ban, timeout or removed message lately, and how many servers they're in. **Approve** and **Decline** each open a reply under the request, optional, and the button says what it does ("Approve: make Wes a Host"). Approving makes them a Host at once.

- **They're told** on their dashboard, in the line under the greeting ("slandr.app's Admins said yes: you can host servers now", with **Create a server** and the reply), and by email when the instance sends email. A decline is kept in their Profile too, with the reply and when they can ask again.
- **The answer is signed "<instance>'s Admins".** Who answered is only in the Audit log.
- **After a decline they wait** before asking again: 30 days unless you set another number (0 for no wait). Withdrawing a request doesn't make anyone wait.
- Answered requests fold under one line, with who answered and when the person may ask again.
- **A request closes by itself** when the person becomes a Host another way while it waits (earned, a host invite, an Admin on Users) or stops being a User: it leaves the queue, the count goes down, and it's listed with the answered ones as **Closed**, saying why.

## Hosts invite Hosts

With **Hosts invite Hosts** on, a Host's invite dialog has **Let them host servers**, as an Admin's always has. Whoever opens such an invite becomes a Host: a new account, or a User who already has one.

- **A number each month,** 2 unless you set another. The dialog says how many are used and when more come: "1 of 2 host invites used this month · 1 left until Feb 1". The month is the calendar month, counted in UTC.
- **For one person.** Ticking it locks **Number of uses** to 1 person.
- **Counted when it's made.** One that expires, is revoked, or goes with its server before anyone used it is given back.
- **Used up,** the box stays in the dialog, not tickable, and says when more come.
- **One generation only** (ticked unless you untick it): a Host made by another Host's invite can't make host invites. Their dialog says why, in one line. Hosts made by an Admin, by asking or earned can.
- Admins with **Make host invites** aren't limited by any of this.

A Host's unused host invites stop making Hosts if this way is turned off, or if they stop being a Host.

## Earned automatically

With **Earned automatically** on, a User becomes a Host by themselves once every condition you tick holds:

- **Account at least 60 days old**
- **Email confirmed** (not shown while the instance sends no email)
- **Two-step sign-in on**
- **No ban, timeout or held message removed in the last 90 days,** in any server or by an instance Admin
- **A member of a server for at least 30 days,** any server on the instance

The numbers are yours to set. It's checked once a day, and when someone tries to make a server: a User who meets it then becomes a Host and the Create a server dialog opens straight away.

- **Turning it on says who it reaches now.** "36 people meet the five conditions today": they become Hosts at once, rather than at the next day's check. Changing the conditions while it's on so that more people meet them (a lower number, a condition unticked) asks the same way first ("4 people meet these conditions now") and makes them Hosts as it saves. They're told by email a few at a time.
- **People see what's left.** A User's Profile lists the conditions with their own progress ("Yours is 9 days old: Mar 4") and the soonest day they can; the **+** says how many are left.
- **They're told** on their dashboard ("you're a Host on slandr.app now", with **Create a server** and **Why?**, which lists the conditions they met and the day) and by email when the instance sends email.
- **Once a Host, they stay one** until an Admin changes it. A ban later doesn't take Host away; that's an Admin's call on **Users**.
- The Audit log has each one as **Automatic**, the instance's own doing.

## New accounts start as Hosts

For a small instance of friends: with it on, everyone who signs up can host servers at once. The page then says the other three ways have nobody new to reach; they keep their settings, dimmed, for the day you turn it off.

Turning it on offers, ticked, to make the Users already here Hosts too, naming them. Each is written in the Audit log.

## Who made whom

**Control panel → Users** shows, under each Host's rank, how they became one and when: "by Eric's invite", "by Aiko's invite", "by asking · Bram said yes", "earned", "by Bram" (an Admin on Users) or "at sign-up". Hosts from before 0.9.20 read "by an Admin", named when the Audit log had the change.

A Host whose invites made Hosts shows **made 2**, which opens their chain: up through whoever made them by invite to the Admin or Creator whose invite started it, and down to the Hosts their invites made who still hold Host. Each name finds that person on Users. The chain goes 20 levels each way; past that it says there are more.

## Taking Host away

Choosing a rank that can't own servers for a Host takes Host away. Their servers stay theirs (server slots only limit new ones), and their unused host invites stop making Hosts.

If their invites made Hosts, it asks first, naming them:

- **They keep Host** (the default): nothing changes for them.
- **They become Users too:** their servers stay theirs; they can't make more. With **One generation only** off, this reaches everyone below them, not only those they made, down to 20 levels (the dialog says so if there are more, and they keep Host). The list in the dialog is the list the change uses. Each one made a User has their own entry under **Roles** in the Audit log, beside the one **Hosting** entry for the take.

Then a toast says what happened, with **Undo** for a few seconds (ten minutes at most, and only for the Admin who did it). Undo puts back the rank they had before, as the take wrote it down, never another, and only while they still hold the rank the take gave them; it gives Host back to everyone it took it from who is still a User, each keeping how they became a Host, and each change is in the Audit log under **Roles** too. The row keeps the history: "Host until Jan 12 · by Eric's invite".

## The Roles warning

A role people get without an Admin choosing them (Host, by a host invite, asking or earning; and User, which every new account gets) shouldn't usually hold **Make host invites**: with it, every holder could make any number of Hosts, each of those more, with no monthly limit. **Control panel → Roles** says so under the permission whenever such a role holds it ("Hosts with this can make more Hosts: hosting spreads without you"), and marks the role in the list. Turning it on for one asks first, with **Open Hosting** as the other way. Use **Hosts invite Hosts** to let Hosts make Hosts with a limit.

## The Audit log

**Control panel → Audit log** has a **Hosting** filter. It lists every Host made and how (asked and approved, a Host's invite used, earned, at sign-up, by hand on Users), every decline, Host taken away with what the Hosts below chose, each host invite a Host made ("the 2nd of 2 this month"), and each change to the four ways, who can ask among them. Rank changes made by hand on Users are under **Roles** as well.
