# Locked by an instance Admin

If a control in Server settings is greyed out with a lock and **Locked by an instance Admin**, the people who run this Slandr have set that setting for your server (or for every server) and it can't be changed here. The note carries their reason when they wrote one.

Since 0.9.21 an instance Admin can also lock the server's **chat**:

- **Pause posting**: nobody here posts, reacts, votes, edits or makes anything until it's unpaused, the Principal and moderators included; each channel's message box says so, with the Admin's reason. It can still be read, and voice stays open.
- **A slow mode floor**: every text channel and forum waits at least so long between one person's messages; a channel's own slow mode can be longer, never shorter (Channel settings shows the floor).
- **Mentions of everyone**: nobody may mention @everyone, @here or a role, and a role anyone may mention notifies nobody meanwhile.
- **Safety settings kept on**: the filters, link rules, raid protection and new-member wait can be made stricter here, not looser; Server settings → Safety marks each with a lock.

What else can be locked: the server's name and icon; who may make invites and how long one lasts; whether cameras and screen shares are allowed and how many people a voice channel takes; whether files can be attached and links get previews; that onboarding stays on, with the rules to accept; and the server's theme ([Your server's own theme](server-theme.md)).

A locked permission can't be held by any role, nor by the Principal, so it won't appear in anyone's abilities while the lock stands. The Principal is told when a lock is set or removed, and it's in the server's **Audit log** as `lock.set` and `lock.clear`. To ask about one, talk to an instance Admin.
