# Encrypted direct messages

**Encrypted messages aren't in Slandr 1.0.0.** They come back in a later version. Versions 0.9.2 to 0.10.2 could encrypt a direct message or a group DM (an Experimental feature); this page says what happens to those conversations in 1.0.0, and what to keep for when encrypted messages come back.

In short:

- **1.0.0 deletes none of it on its own.** The encrypted messages, files and polls stay stored as they were sent, and so do the keys your browsers and the desktop app keep for them.
- **This version doesn't open them or send new ones.** Each shows as a placeholder, and the conversation's message box is replaced by a notice.
- **To talk there now, continue without encryption.** New messages then go as in any other DM.
- **Keep your recovery key.** It opens your earlier encrypted messages when they come back.

No conversation can be encrypted in 1.0.0: there's no **Encrypt…** in a conversation, and calls aren't end-to-end encrypted.

## In a conversation that was encrypted

- **It stays in your list**, with a lock beside its name, and its newest message reads **Encrypted message** when that one was encrypted.
- **Each encrypted message, file and poll is a placeholder:** "Encrypted. This version of Slandr can't open it.", with **Why?** leading here. Messages sent there before it was encrypted, and after someone continued without encryption, show as usual.
- **The message box is replaced by a notice:** **This conversation is encrypted**, saying this version can't open or send encrypted messages there, and that the messages sent before stay stored until a later version. Its button is **Continue without encryption…** (below).
- **Until someone continues,** nothing new goes there: no messages, files, reactions or calls. An edit of a message sent there before it was encrypted, and a vote in a poll sent then, still go. Something already on its way is refused with words that say why ([When you can't post](cant-post.md#in-a-conversation-that-was-encrypted)).
- **What doesn't work on an encrypted message:** editing it, reacting to it, forwarding it, and reporting it: it has no **Report**, and you can report the person who sent it. Search doesn't look inside encrypted messages.

## Continue without encryption

**Continue without encryption…** in the notice asks first, then turns the conversation into an ordinary DM or group.

- **Who can:** either person in a direct message. In a group, whoever owns it: who started it, or whoever took it over when they left. Everyone else sees who that is instead of the button ("Mara started this group, so they can continue it without encryption."). When that person has deactivated their account, or it's being deleted or has been deleted, anyone still in the group can continue it.
- **What the question says:** new messages and files won't be end-to-end encrypted and are stored readable by your instance like any other DM, and calls won't be end-to-end encrypted either; the encrypted messages sent before stay stored as they are, for a later version of Slandr to open. **This version of Slandr can't turn encryption back on.**
- **Everyone in the conversation sees a line:** "Mara continued without encryption, since this version of Slandr doesn't encrypt. New messages are stored readable by this instance; any encrypted ones above stay encrypted."
- **That line is written by your instance, not by anyone's device.** In earlier versions, turning encryption off was sealed by the device of the person who did it, so the other devices could check it. Nothing in 1.0.0 seals, so the line is the instance's word about who continued, like the other lines it writes.
- **Afterwards** messages, files, reactions, polls and calls work as in any other DM, and the encrypted messages above stay placeholders. A call that was running encrypted there (between older apps) ends.
- If two people press it at the same moment, the conversation gets one line.

## A conversation that was waiting to encrypt

A conversation where someone asked to encrypt it, and which was still **Waiting to encrypt** when your instance updated, never starts encrypting in 1.0.0. Messages go as before, and its line now reads "Mara asked to encrypt this conversation. This version of Slandr doesn't encrypt, so messages go as before."

## Your recovery key

**Keep it.** It's the 32 characters you saved from **Settings → Security** in an earlier version. When encrypted messages come back, it opens your earlier ones on a device that doesn't hold your keys. If you lose it and every device that holds your keys, you won't be able to open those messages when they come back.

**Settings → Security** shows a note when you have a recovery key or this device holds keys: "Encrypted messages aren't in this version of Slandr. Keep your recovery key: it opens your earlier encrypted messages when they come back."

If you never saved your recovery key, the browser or app that made it may keep the only copy. **Settings → Security** says so ("This browser keeps the only copy of a recovery key that was never saved."). This version can't show it to you: don't clear that browser's data or remove your instance from the desktop app, and a later version shows the key there, to save.

## Another device

This version doesn't add devices to encrypted conversations, approve them or remove them, so the keys each of your browsers and desktop apps already keep stay as they are. A browser you sign in on for the first time in 1.0.0 holds none of them.

In the [desktop app](desktop-app.md), the keys are kept in the app's own folder, sealed with your system's keychain where the app has one to use (on a Linux desktop with no keyring they're in the instance's page storage instead, as in a browser), and this version leaves them as they are. Removing your instance from the app deletes them from that computer.

## Signing out

When this device keeps keys for your encrypted messages, **Sign out** offers **Also remove this device's encryption keys**. Tick it on a shared or public computer: the keys this browser keeps for your account are deleted from it. Left unticked, they stay for when encrypted messages come back. Either way, another account's keys on the same device aren't touched.

When this device keeps the only copy of a recovery key you never saved, the dialog says that removing its keys deletes that key too.

## Leaving a group

Leaving a group that holds encrypted messages gives up your copy of them for when they come back. The last person to leave deletes the group and its encrypted messages for good, and the question before you leave says so. A group with none (one that was only ever waiting to be encrypted, say) asks nothing more than any other.

## An older app

An app from before 1.0.0 (a desktop app that hasn't updated yet, or a tab left open) is told "Encryption is turned off on this instance" when it tries anything encrypted, and what it tries to send encrypted is refused. Reload the tab, or let the desktop app update.

## How it works, briefly

Encrypted messages are stored as the devices sealed them, and this version of Slandr has none of the code that seals or opens them. It reads only what any version needs to show the conversation: who sent each message and when, and that it's encrypted. The keys stay where they were kept: in each browser's storage, in the desktop app's folder, and (wrapped with your recovery key) on your instance. What each earlier version did is in its [release notes](../releases/0.10.0.md).

### Signed by the device that sends it (0.10.0)

In 0.10.0 to 0.10.2 each encrypted message carried a signature from the device that sent it, for the other devices to check. This version doesn't check them; the messages stay stored with them.

### When a device can't go on in a conversation

In earlier versions, a device that fell out of step with a conversation's keys said so there and offered **Restart encryption here**. This version has no restart: a conversation that was encrypted shows the notice instead, and [Continue without encryption](#continue-without-encryption) is the way to talk there now.
