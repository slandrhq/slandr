# Pictures and videos: the viewer, Media, alt text and Sensitive

Since 0.9.18. A picture in a message, or a post in a [gallery](forums.md#galleries), opens full screen in the viewer; a video plays in the page; and **Media** shows every picture and video in a server at once. Each picture can carry **alt text**, words for someone who can't see it, and a message's pictures can be marked **Sensitive**, blurred until someone chooses to see them.

## The viewer

Press a picture to open it. The viewer is always dark, whatever your theme, and shows the picture as large as it fits, with its alt text under it.

- **←** and **→** go to the message's other pictures. In a gallery they go through a post's pictures and then on to the next post in the gallery's order (its filter and sort kept); a note at the top names the post you've stepped into, and **←** goes back the same way.
- **Escape** closes it, and so does pressing beside the picture.
- On a phone, swipe left or right for the next or the one before, and down to close.
- **Download** saves the picture as it's kept here, and **Open the original** shows it in a new tab. **⋯** holds them too, with **Copy link to the post** (in chat, **Copy link to message**), **Show alt text** or **Hide alt text**, and **Report post…** (**Report message…**).
- Long alt text shows two lines; **More** shows the rest and **Less** folds it again.
- A picture larger than 1,280 pixels on its long side is kept with a 1,280-pixel copy beside it, the one chat, a gallery's grid and Media show. From 0.10.2 the viewer opens on that copy, so the picture is there at once, and the picture as it's kept takes its place only when your screen shows it larger than the copy can fill (more than about 1,600 of your screen's pixels on its long side, as on a large window on a high-density laptop screen). On a phone, and on most windows, you see the copy. The copy is a compressed one, even for a picture kept lossless (a PNG, say): **Open the original** and **Download** always give the picture as it's kept.

In a gallery the post is beside the picture, or under it when the window is taller than it is wide: who posted it, its title (or its words when it has none), its tags, its reactions (add yours there), its replies and a box to reply in. **Open the post and its replies** takes you to the post itself. From 0.10.2 a step doesn't wait for the post's replies: the picture and the post's name change together as soon as the picture is ready, and its words, reactions and replies come in beside it. While you look, the viewer fetches the pictures either side of the one on screen and the next post's first, one at a time and six at most kept, so a step onto one of those needs nothing new. The viewer goes on past the posts the gallery has shown so far: at the last one, **→** reads the gallery's next posts and steps into them (from 0.10.2; it stopped there before). Beside the picture are the post's newest 30 replies; **Show earlier replies** above them brings 30 more each time, and **Open the post** shows them all.

## Location and camera details

A picture you send is never kept with the location, camera details and dates your camera or phone wrote into it.

- **JPEG, PNG, GIF and WebP,** and from 0.9.19 **AVIF** and **TIFF**, are drawn again as WebP, which leaves all of that behind (a PNG and a TIFF without losing any detail).
- **HEIC** (an iPhone's photos, which your instance can't draw) is kept as a download with its location, camera details and dates blanked where they lie; the picture itself is untouched (from 0.9.19, where it was kept as it came).
- **A DNG** is kept as a download with its location, dates, serial numbers, owner, maker notes and camera's make and model blanked, and its built-in preview's own details taken out (from 0.9.19). What reading it needs stays; a raw editor may choose a generic colour profile for it, having no camera to go by.
- **JPEG XL and JPEG 2000** aren't taken (from 0.9.19): Slandr's server can't read them, so their location and camera details couldn't be taken out. Export a JPEG or PNG. (A server built with an image library that reads them draws them again instead.) **A HEIF burst or image sequence** is refused: its frames may each carry a location.
- **Other raw camera files** (`.nef`, `.cr2`, `.cr3`, `.arw`, `.raf`, older `.crw`, `.x3f` and `.mrw` and the like) aren't taken from 0.9.19: they need their maker notes to be read at all, so they can't be cleaned. Send a DNG, or export a JPEG or PNG.
- **A Photoshop `.psd`** is a file, with the location, camera, people and address Photoshop keeps in it (its Exif, XMP and IPTC) blanked where they lie; the layers and the picture are untouched (from 0.9.19). One that holds placed photos (smart objects) carrying their own location or camera data isn't taken: flatten it, or export it as a picture, first. Other documents, a PDF say, are kept exactly as they came: what's inside them is theirs.
- **Videos** lose their location, camera and dates the same way, and an H.264 video (most phones and camcorders) also everything written in its stream's SEI messages: the date, time and GPS a camcorder writes there, and with them any captions carried that way and its HDR mastering data. An H.265 video's stream keeps that part, since its HDR colour information lives there too.

## Videos

An MP4 or a WebM plays in the page: in chat it shows its cover frame at its own shape, with a play button and its length, and nothing more loads until you press play. Slandr knows a video by what's in the file, not by its name.

- **Playing:** press it and it plays where it is, with a small bar over its foot: play and pause, the time, a bar to skip ahead (point at it to see the time there; skipping doesn't wait for the whole file), sound on and off, and full screen, where your browser's own controls take over.
- **Sending:** the tray shows the upload, then where your video stands while it waits its turn: **Waiting its turn · 2 ahead**, then **Preparing**, while your instance copies it without the container's metadata (the location, camera details and dates a phone writes around the video) and takes one frame for its cover. You don't have to wait (from 0.9.19): press Send whenever you like. Your message goes at once with a **Preparing video…** box at the video's size, and the box becomes the player for everyone as soon as it's ready, usually within a minute. If it can't be prepared (the file is damaged, say), the message says **This video couldn't be prepared**, with **Try sending it again** for you alone, and a notification tells you; nothing of it is kept. A forwarded message waits until its video is ready. Nothing is re-encoded, so it looks exactly as you sent it; inside the video stream itself only an H.264 video's SEI messages are taken out (from 0.9.19: a camcorder's date, time and place, and with them captions carried there and HDR mastering data). An H.264 video that starts without a full picture (cut from a broadcast, say) becomes a download, since without those messages a browser would show it blank. When your instance can't take a video now (ten of yours are waiting already, too many videos are waiting on the server, or it can't copy videos at all), the tray says so and asks you to try again in a moment: a video is never kept with that metadata (from 0.9.19; before, it was sent as a file instead).
- **Which ones play:** an MP4 with H.264 or H.265 video and AAC sound, or a WebM with VP8, VP9 or AV1 and Opus or Vorbis: what a phone or a screen recorder usually makes. Any other video (a QuickTime `.mov`, an `.mkv`, an `.avi`, another codec) is a file card with a download, saying it plays after you download it, as any file is. From 0.9.19 every other video is copied without its metadata first too, location included: a `.mov` (an iPhone's), a `.3gp`, another camera's MP4 (a Sony XAVC, a Canon), an `.mkv`, an `.avi` (its title, comment and author), a camcorder's `.mts` or `.m2ts`, a `.wmv`, an `.flv`, and an MP4 or WebM of another codec. When it can't go into its own kind of file it's copied into an `.mkv` or a `.mov`, and its name says so. One your instance can't read that way isn't taken, and the tray says why; it's never kept with its metadata. A browser that can't play one kind (H.265, say) still shows its cover.
- **In a gallery,** a video can be a post's first file: its card shows the cover with a play mark and its length, and it plays in the viewer, never in the grid. A post whose video is still waiting its turn shows **Preparing video…** on its card until it's ready.
- **In the viewer,** it plays as large as fits, with the same bar. **Space** plays and pauses; **←** and **→** still step to the next picture or post. **Download** gives the copy your instance keeps (the one without the container's metadata).
- **Sensitive** works for a video as for a picture: blurred, and its cover isn't even loaded until someone presses **Show**.
- A video has no alt text: say what's in it in the words you send with it.

## Media

**Media** is every picture and video in a server's channels that you can read, newest first, on a page of its own beside the channel list. Open it from the **Media** button at the end of a channel's header, beside search, or from the server's menu (the server's name), under **Welcome and rules**. On a phone it's in the server's menu.

- **Day groups:** **Today**, **Yesterday**, **Earlier this week**, then a heading for each month, by the clock where you are.
- **Filters:** **All channels** narrows it to one channel, **From** to one person (search for them by name), and **Pictures and videos** to one of the two. **Clear** takes them off. The filters are in the page's address, so a link to Media keeps them.
- **Masonry or Grid:** the switch at the end of the filters (at the start on a phone). Masonry shows each picture whole, at its own shape; Grid crops them square. Your choice is saved to your account and is the same in every server.
- **Point at a picture,** or reach it with the keyboard, to see who sent it, where and when.
- **Press one** to open it in the viewer. **←** and **→** step through Media in its order, filters kept, and on into older pictures. Beside the picture are who sent it, when and where, the message's words and its reactions (add yours there), and **Jump to message**, which closes the viewer and opens the channel at the message (in its thread, for a reply in one). A picture from a [gallery](forums.md#galleries) post has the post's title and **Open the post** instead, with how many replies it has.

What's never in Media: a channel you can't see or can't read back in (a private channel you're not in, or one closed to you or your role), an [age-restricted channel](age-restricted-channels.md) until you've said you're 18 or older, a deleted message, one held for a moderator until it's posted, a picture on a [page](pages.md), and anything from your conversations. A sensitive picture or video stays blurred until you press **Show**. A video shows its cover with a play mark and its length, and plays in the viewer. A forwarded picture says whose message it came from. A GIF from the picker is a link, not a picture sent, so it isn't in Media.

## Alt text

Alt text says what's in a picture, for someone who can't see it: a screen reader reads it in place of the picture's file name, and the viewer shows it under the picture. It's up to 1,000 characters, and never required.

- **In chat:** each picture waiting to be sent has an **Alt text** button under its name. It opens a small box: write what's in the picture and press **Save** (or Enter; Escape leaves it as it was). The button turns green with a tick, and pressing it again changes the words. Other files have no button.
- **In a gallery's post:** each picture has its own box under it, **Describe this picture**, and the foot of the form counts how many are described.
- **Once sent,** a described picture carries a small **ALT** mark; point at it, or reach it with the keyboard, to read the words.
- **Changing it later:** **Edit** on your own message has a box for each picture's alt text, under the words (on a card for each picture when there are two or more: see [Changing the order](#changing-the-order)). Only the picture's sender changes it.

## Changing the order

Since 0.10.2. **Edit** on your own message with two or more pictures or videos shows them as cards in their order, each picture with its alt text box, the same cards as a new gallery post: in chat, a forum, a gallery's post and a conversation that isn't encrypted. The first is marked **First**; in a gallery, the first is the post's picture in the gallery.

- **With a mouse:** drag a card where you want it. The other cards stay still, and a bar shows where it will land.
- **From the keyboard:** Tab to a card's handle (**First**, or ⠿) and press **←** or **→** (or Alt+↑ and Alt+↓). A screen reader hears each move, such as "Picture moved to 1 of 4. It's first now: the post's picture in the gallery." Enter saves and Escape cancels there too.
- **On a phone or tablet:** tap a picture to pick it up, then use **Move earlier**, **Move later** or **Make first** in the bar at the bottom; tap it again to put it down.
- **Save** saves the new order first, then the words if you changed them, then any alt text you changed; **Cancel**, or Escape, puts it back. If the order is saved and the rest isn't, it says why when the server gave a reason (a server's filter refusing an alt text, slow mode), and otherwise "The new order was saved, but the rest of the edit wasn't. Try again.": either way the order stays, and Save again sends only what's left, while Cancel keeps the new order and puts the words and alt text back. A message whose order alone changed isn't marked edited.
- Everyone else sees the new order as soon as it's saved, without reloading: a gallery's card shows the new first picture, and someone with the viewer open on the post keeps the picture they're looking at.
- In chat, a video still shows under the pictures wherever it sits in the order (its card says so), and a file that isn't a picture or a video keeps its place among the files.
- A picture [removed to make room](../admins/storage.md) keeps its place and can still be moved, and so can a video still being prepared.
- **Rearrange pictures**, in a gallery post's **⋯** and in the viewer's **⋯**, opens the same Edit with the keyboard on the first picture. Only the post's author sees it, and only on a post with two or more pictures or videos. In chat the viewer's **⋯** has it for your own message.
- Only whoever sent the message changes its order; moderators don't. Pictures in a conversation that's still [encrypted](encrypted-messages.md) from an earlier version keep the order they were sent in.
- The desktop app offers rearranging on an instance running Slandr 0.10.2 or later; on an older one, Edit shows each picture's alt text as before.

## Sensitive

A message's pictures can be marked **Sensitive**: they're blurred, in chat, a gallery's grid and the viewer, until someone presses **Show**. The post's title and words are not hidden. It's for injuries, gore, spoilers or flashing.

- **Show** reveals them where they are, for this visit (until the app is closed or the page loaded again), and **Hide** puts the blur back. Stepping onto a sensitive picture in the viewer doesn't reveal it.
- **Marking your own:** in chat, the **Sensitive** button at the end of the files waiting to be sent; in a gallery's post, the **Sensitive** switch. It's for the whole message.
- **Afterwards,** anyone with **Manage threads** or **Manage messages** can mark a message's pictures sensitive, or take it off, from the message's menu (**Mark sensitive**, **Not sensitive**) or a post's **⋯**. See [Running a forum](../moderators/forums.md#sensitive-pictures).
- **Always show sensitive pictures**, in **Your account → Appearance**, turns the blur off for you. It's off to start.

Sensitive doesn't replace an [age-restricted channel](age-restricted-channels.md): a channel marked 18 and over still asks first, and what belongs in a server is still its rules.
