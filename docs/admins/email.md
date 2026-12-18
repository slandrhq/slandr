# Email

Outgoing email is optional. Without it, people who forget their password ask an Admin, nobody is asked to confirm their address, and nobody can change the address they sign in with. **Control panel → Email** sets it up; [Email](../self-hosting/email.md) in the self-hosting guide has the providers and the DNS records.

## What travels by email

Password reset links, links that confirm an address, and a few notices. A reset link lets whoever holds it choose a new password for that account, once, within an hour. It doesn't sign them in, and it doesn't get them past 2FA: an account with 2FA on still asks for its code. For an account without 2FA, the link is enough.

So whoever chooses the mail server can read the way into every account that has no 2FA. That is why the Creator and the Admins should turn 2FA on, and why a new mail server waits for the Creator. The Control panel asks them to: while 2FA is off, a strip across the top of every page says so, with **Turn on 2FA**.

## Who can change it

The page opens for the Creator and for anyone whose role holds **Manage email**.

- **The Creator's change takes effect at once.**
- **Anyone else's new server waits.** A different server, port, encryption, username, password or **Send as** address is checked (Slandr logs in to it), then kept as a proposal. The instance goes on sending through the server it has, or stays without email if it had none, until the Creator approves it.
- **The name in Send as** alone is saved at once: the mail still leaves through the same server, as the same address. A new **Send as** address waits like a new server: every mail's From and its envelope sender are that address, so bounces and replies, which can quote a reset link, go there.
- **Turning email off** is at once for anyone with the permission. The settings are kept, and saving the same server again turns it back on, except when the Creator turned it off: then anyone else's turning it back on waits for the Creator, even after the Creator has handed the role on.

Whoever makes a change is asked for their own password first, and their code if they use 2FA, unless they signed in within the last five minutes. Leaving the page with something typed and not saved asks first: **Keep editing** or **Leave without saving**. An account with no password signs in again the way it usually does and comes back within five minutes.

## A proposal

The page shows a proposal to everyone who can open it: who made it, when, and that it is waiting. Whoever made it can **Withdraw** it. Sending another replaces it. **Test the proposed server** sends a test email through it to your own address.

The Creator sees the server in use and the proposed one side by side, with what differs marked, and chooses **Approve** or **Refuse**. Approving logs in to the proposed server once more; if that fails, nothing changes and the proposal stays. The person who proposed it is told the answer.

A proposal nobody answers is dropped after 30 days.

## What the Creator is told

Before a server is proposed, changed, approved or turned off, a notice goes out through the server in use until then: to the Creator, to that server's **Send as** address, and to its username when the username is an address. It says who, when, and both servers, never a password. If that server no longer works, the change goes on without the email. Anyone but the Creator can make ten changes an hour; turning email off still goes on past that, since it is the safe direction, and then the Creator is told in the app only.

The Creator also gets a notice in the app, and a 1 beside **Email** in the Control panel for as long as a proposal waits. The **Audit log** records every one of these, with the old and the new server.

## While the Creator is away

The instance keeps the mail server it has. Nothing in a proposal is used for anything until the Creator approves it, and nobody else can approve it, whatever their role.

If the mail server stops working in that time, anyone with **Manage email** can turn email off. People who forget their password then ask an Admin, in **Control panel → Reset requests**, as on an instance without email.

## If you didn't expect a notice

Refuse the proposal on the Email page. Take **Manage email** away from whoever proposed it, in **Control panel → Users** or by changing their role on the **Roles** page. If a server was changed in your name, change your password, turn on 2FA, and read the Audit log. A Creator who can't sign in asks whoever runs the server for a link: `pnpm --filter @slandr/server reset-link <email>`.
