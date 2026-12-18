# Encryption

**Encrypted messages aren't in Slandr 1.0.0.** They come back in a later version. Versions 0.9.2 to 0.10.2 let people encrypt their direct messages and group DMs (an Experimental feature); 1.0.0 doesn't end-to-end encrypt anything, and doesn't open what was encrypted before. [Encrypted direct messages](../using-slandr/encrypted-messages.md) says what the people on your instance see.

**Control panel → Encryption is gone,** with its switch and its counts. The switch's last setting stays stored, unused; your instance tells every app that encryption is off.

## What stays

Everything earlier versions stored for encrypted conversations stays as it was: the encrypted messages, files and polls, and the encryption's own records (people's devices, their keys wrapped with their recovery keys, each conversation's keys, wrapped for its people). They're in the database, in your uploads and in every backup, and 1.0.0 neither opens them nor deletes them on its own. They go only as anything else does: a group whose last person leaves, an account that's deleted.

**Keep them.** Don't delete the encryption's tables or the encrypted files to save space: the later version that brings encrypted messages back opens them from there, and what's deleted can't be brought back. Backups and restores keep them like any other data ([Backups](../self-hosting/backups.md)).

## What people see

- **A conversation that was encrypted** stays in their list. Each encrypted message, file and poll is a placeholder, and the message box is replaced by a notice. Nothing can be sent there, reacted to or called in until someone continues without encryption.
- **Continue without encryption** turns it into an ordinary DM: either person in a direct message, or whoever owns a group (who started it, or whoever took it over when they left). From then on its messages, files and calls are stored and handled like any other DM's; the encrypted messages above stay as they were.
- **The line it leaves is your instance's word.** "Mara continued without encryption…" is written by your instance when Mara presses the button; no device seals it, as earlier versions sealed a turn-off. Treat it as you would any line your instance writes.
- **A conversation still waiting to encrypt** never starts: messages go as before.
- **Their Settings → Security** asks them to keep their recovery key.

## Old apps

An app from before 1.0.0 (a desktop app that hasn't updated yet, a tab left open) is answered "Encryption is turned off on this instance" by every encryption request, and anything encrypted it sends is refused. If people on your instance use the desktop app, ask them to let it update.

## Reports, calls and exports

- **An encrypted message can't be reported** in 1.0.0: the app has no **Report** on it, and people can report the person who sent it. An older app or the API asking to report one is answered "This message is encrypted, and this version of Slandr can't report it. You can report the person who sent it." Reports made from encrypted conversations in earlier versions stay in **Reports** as they were made.
- **No call is end-to-end encrypted.** A call can't start in a conversation that is still encrypted; once someone continues without encryption, its calls are like any other DM call. A call that was running encrypted there ends when they do.
- **A person's data export** lists their encrypted messages with who sent them and when, marked `"encrypted": true`, and their files as stored ([Your data](../using-slandr/your-data.md)).

## Someone who can't get back in

As before, a [password reset](locked-out.md) gets someone back into their account, not into their encrypted messages. When encrypted messages come back, those open with a device that already holds their keys, or with their recovery key. Tell your people to keep their recovery keys.
