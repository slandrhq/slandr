# Emoji, GIFs, sounds and nicknames

## Emoji and GIFs

**Server settings → Emoji, GIFs and sounds** lists your server's emoji and GIFs, who added each, and how many more you can add (the instance sets the limit; 100 emoji and 50 GIFs to start).

- **Upload emoji**: a PNG, GIF or WebP up to 1 MB, and a name of letters, numbers and `_`. Animated ones can move for up to 5 seconds. People use it as `:its_name:`. Rename or remove one from its row; old messages keep a removed emoji as its `:name:`.
- **GIFs**: upload GIFs (up to 10 MB, 10 seconds) that everyone here finds in their GIF picker.

Both need **Manage emoji, GIFs and sounds**, which Provosts have to start with. Adding, renaming and removing are in the audit log. A removed emoji, GIF or sound stops being served within 10 minutes; someone who already had it on screen may still see it for up to a day ([When a removed picture stops showing](../admins/storage.md#when-a-removed-picture-stops-showing)).

## Sounds

Since 0.9.11. The **Sounds** tab on the same page holds the sounds of your server's [soundboard](../using-slandr/soundboard.md): what anyone with **Use soundboard** can play into a call.

- **Upload a sound**: an MP3, Ogg or WAV file, up to 5 seconds and 1 MB. The dialog plays it before you add it, and suggests a name from the file's; the **name on the soundboard** is up to 24 characters, and is what people see on the button and when someone plays it.
- The server checks each file as it arrives: that it really is audio, how long it runs, how big it is. One it refuses is named with the reason ("It's 11 seconds long, and a sound is 5 at most").
- Only the sound is kept (since 0.10.0): an MP3's tags (ID3, APE, Lyrics3), a WAV's other chunks (its `LIST` information, an `id3 ` or `bext` chunk), an Ogg file's comments and any other stream in it, and anything after the sound are left out. What you upload plays the same and runs as long; it's often a little smaller. Sounds added before 0.10.0 were cleaned the same way when the instance updated, at the same address.
- The play button on a row lets you hear a sound. **Rename** and **Delete** are beside it.
- A server keeps 48 sounds unless the instance says otherwise; when it's full, the page says so and Upload waits until you delete one.

It takes **Manage emoji, GIFs and sounds**, the same permission as emoji. Adding and deleting are in the audit log.

**Use soundboard** is in @everyone to start. Take it from @everyone, or deny it in one voice channel's Permissions, to keep that channel quiet. Someone muted for everyone by a moderator can't play sounds until they're unmuted, and each person can turn the soundboard down or off for themselves.

Only your server's own sounds play in it: none come from other servers, and Slandr ships none.

## Many at once: zip files

Each tab of **Emoji, GIFs and sounds** has **Many at once**, for a folder of emoji you already have, a soundboard you're moving, or a copy to keep.

- **Upload a zip.** Put the files in a zip and upload it on the tab for what they are. Each file is added as if you had uploaded it by itself (the same checks, the same sizes, the same limit), and its name comes from the file's: `Wood Glue.png` is `:wood_glue:`, `door_bell.ogg` is the sound **door bell**, and `thumbs-up.gif` is the GIF **thumbs up**. Folders inside the zip don't matter. A zip can be up to 100 MB. It has to be a zip: pick a RAR, 7z or tar file and the page tells you to extract it and zip the folder.
- **What the page says afterwards:** how many were added, and each file that wasn't, with why: not a picture or not audio, too big, too long, a name that can't be an emoji's, or one that's already here. When the server fills up partway, it says how many files weren't tried.
- **The same zip twice adds nothing twice** for emoji (by name) and sounds (by name and size). GIFs have no names to tell them apart by, so a zip of GIFs uploaded again adds them again.
- **Download all as a zip** gives you everything on that tab in one file: emoji and GIFs as WebP pictures, sounds as the files they were. That zip uploads as it is, here or on another server, so it's also how you copy a set from one server to another.

Both take **Manage emoji, GIFs and sounds**. A zip upload is one line in the audit log, with how many it added.

## Nicknames

Everyone can set their own nickname, avatar, banner and About for your server while they have **Change nickname** (in @everyone to start). Take it away from @everyone to keep account names.

With **Manage nicknames** (Proctors and Provosts to start), open someone's profile card and choose **Change nickname** to set it, reset it, or **clear their whole server profile**. As with roles, only for people whose roles are below yours. It's in the audit log.
