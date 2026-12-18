# Your server's title for its Principal

Since 0.9.20. Every server has one owner, its Principal: every permission, no role can limit them, and only they can delete the server or hand it on. The Principal isn't a role, so until now it was the one rank a server couldn't rename. Now the Principal can give it the server's own word: "President" for a university club, "Captain" for a team.

**Server settings → Roles**, the Principal's entry at the top of the list, **Title**. Only the Principal sees the field; it's saved when you leave it or press Enter. Leave it empty (or type "Principal") for the default, which everyone reads in their own language. A title you choose shows exactly as you typed it, like a role's name.

**What the names mean, where you read them.** **Server settings → Roles** says what each is under its name: the Principal "Owns <server>", the Provost "Manages the server", the Proctor "Moderates", and Members "Everyone" (at every width: in the list from 1280 pixels wide and on a phone, and between 1024 and 1279 pixels on each role's button above the page, where a long server name is cut short with "…"). The Provost's and the Proctor's pages say what Slandr made them for, and what they can do while their permissions are still the ones they started with: the Provost channels, roles below it, invites and bans; the Proctor deleting and pinning messages, timeouts and removing people, and keeping order in voice, with banning left to the Provosts. A seeded role you renamed is yours, and gets no line; one whose permissions you changed keeps its name but not its line, and its page says only what Slandr made it for. The Proctor's page leaves banning to the Provosts only while the Provost keeps its name and **Ban members**. Server settings' heading reads "<server> · you own it, as its Principal" (or as its title), and beside the owner's name on their messages the tag ("Principal", or the title) is a button: click it, tap it on a phone, or reach it with Tab and press Enter, and "· Owns <server>" shows beside it until you press it again. A screen reader reads it as "Principal, owns <server>".

**Since 0.9.21 the default is Principal** (it was Master), and the two roles every server starts with are the **Provost** (it was the Ministrator) and the **Proctor** (the Moderator). A server that kept those roles as they were made, with the same name and colour, has them renamed by the update; one you renamed or recoloured keeps what you chose. A server that wants "Master" back types it as its title, and it's kept as typed.

It shows wherever the server names its owner: the Roles page ("President since October 2026"), the members list and **Server settings → Members**, profile cards ("President of Robotics Club"), beside the owner's name on their messages and in the mention and people pickers, the server menu and the server's tooltip in the rail, and a transfer's dialog and notices ("Become President of Robotics Club?"). Elsewhere, where Slandr explains how servers work, it still says "the Principal": your server may call them something else.

## What a title can be

The same rules as a role's name:

- up to 32 characters, on one line, with no characters nobody sees (zero-width ones, the soft hyphen, the Hangul fillers and the like; an emoji's own presentation is fine);
- your server's [word filter](safety.md) reads it, like a nickname or an event's name; a filter that holds a word refuses it, since a title can't wait for a moderator;
- nothing that reads as one of the instance's ranks: **Creator**, **Admin**, **Host** or **User**, in any language the instance offers, or the name of one of its own roles. It's read as it looks, not as it's spelled: spacing, case, full-width and styled letters, accents, letters from another alphabet that look the same (a Cyrillic "А"), digits or symbols for letters ("Adm1n", "H0st", "@dmin"), a plural or a number after it ("Admins", "Admin2") and characters nobody sees don't get around it. Creator and Admin aren't allowed even as one word of a title ("Server Admin", "SuperAdmin"), so nobody in your server takes your title for the instance's staff. A real longer word is fine: "Administrator", "Hostess".

## When an instance Admin puts it back

An instance Admin who holds **Lock server settings**, or who is looking in to moderate, can put a server's title back to Principal (**Reset to Principal** on the Principal's entry in Roles), never give it one of their own. The Principal is told in a notice, and it's in the Audit log as a reset by an instance Admin.

## A transfer, an export

The title belongs to the server, not to the person: when the Principal hands the server on (**Transfer ownership…**, on the same entry), the new Principal has the same title until they change it.

**The role you keep.** Handing the server on, you choose the role you'll have once it's accepted: the **Provost** to begin with (the role the server was set up with, found by what it is even if you renamed it, or the highest role if it's gone), any other role, or **None** to step back entirely and keep only what Members have. Either way you end with exactly that: any other role you hold in the server goes when it's accepted (the Audit log names them). The new Principal can change it later, as for anyone. Until it's accepted, the pending request on the Roles page says which you chose, and the person you asked sees it too ("Aiko keeps the Provost role.", and whether that role holds Administrator). If someone deletes that role before it's accepted, you get no role there, and the notice that it was accepted says so. A server's export carries it, and importing it gives the new server that title if it passes the rules above on the instance it moves to (otherwise it starts as Principal).

Every change is in the Audit log, under **Roles**: "renamed the owner's title to "President"", "renamed the owner's title "President" to "Captain"", or "set the owner's title back to Principal".
