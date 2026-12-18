# Running a forum

A forum is a channel where each conversation is a post with a title. It suits questions, guides and showing work, where a busy text channel would bury them. What members see is on [Forums](../using-slandr/forums.md).

**Who can:** **Manage channels** makes a forum and changes its settings. **Manage threads** runs the posts in it.

## Making one

**Create a channel**, then **Forum**. Give it a name and, in its topic, the guidelines you want people to read before posting: the topic shows at the top of the forum.

**Gallery**, beside Forum in Create a channel (since 0.9.18), makes a forum with the Gallery layout: a forum for pictures, where every post starts with one. Underneath it's a forum like any other, with the same settings and permissions.

## Tags and posts

Channel settings, **Tags and posts**:

- **Layout** (since 0.9.18): **List**, each post as its title and first lines, for questions, guides and talk; or **Gallery**, each post as its first picture (or a video's cover) at its own shape, where every post carries a picture or a video. Switching keeps every post, its replies and its tags. A list switched to Gallery keeps the posts it had: those without a picture show as cards with their titles, and from then on a new post needs a picture. Switching back shows them all as a list again.
- **Gallery view**, for a gallery: where it starts, **Masonry** (the default), **Grid**, **Large** or **List**. Anyone can switch it for themselves, and their choice is remembered.
- **Tags** sort posts by what they're about, and people filter the list by them. **Add a tag** gives it a **Name** and a **Color**. A forum has up to 20, and a post up to 5.
- **Only moderators set it** makes a tag like Solved: people with Manage threads put it on a post, and its author can't take it off.
- **Every post needs a tag**: someone writing a post picks at least one before they can post. It only applies while the forum has tags.
- **Order**: **Latest activity**, **Newest** or **Most reactions** (since 0.9.18: the reactions on each post's first message, all time). It's how the posts start out; anyone can switch it for themselves.

Deleting a tag takes it off the posts that had it.

## Who posts and who replies

A forum's permissions, in its channel settings, are the text channel ones without Pin messages:

- **Send messages** starts a post.
- **Send messages in threads** replies to one.

Deny Send messages to @everyone and allow it for a role, and only that role starts posts while everyone can still answer. Slow mode, when it's on, applies to posts and replies alike.

## What Manage threads can do

From a post's **⋯** menu, on anyone's post:

- **Lock** stops replies. **Unlock** allows them again.
- **Close** takes it out of the open list. A reply reopens it; **Reopen** does too.
- **Pin to the top** keeps it first in the list. A forum has two pinned posts at most: unpin one to pin another.
- **Rename** and **Change tags**, including the moderators' tags.

The author can close, rename and retag their own post, and (since 0.10.2) change the order of its pictures, which changes its picture in a gallery; a moderator can't do that to someone else's post, as they can't edit its words or alt text. A picture that shouldn't be a post's first can be marked **Sensitive**. What a moderator does to someone else's post is in the audit log. Deleting a post's first message, with **Manage messages**, takes the post off the list.

A gallery has no Open and Closed tabs: it shows every post. **Close** is still in a post's menu, and a closed post stays in the gallery. A gallery's post may have no title; **Rename** with the box left empty takes one away, and its first line shows instead.

## Sensitive pictures

Since 0.9.18. Pictures and videos marked **Sensitive** are blurred, in chat, a gallery and the viewer, until someone presses **Show**. Whoever posts them can mark them when they post; afterwards anyone with **Manage threads** or **Manage messages** sets it or takes it off, on any message with pictures: **Mark sensitive** or **Not sensitive** in the message's menu, or in a post's **⋯**. A moderator's change to someone else's message is in the audit log.

Sensitive is beside an [age-restricted channel](age-restricted-channels.md), not instead of it: a channel for adults only is still marked 18 and over, and what belongs in your server is still its rules. Each member can choose to see sensitive pictures without the blur ([Pictures](../using-slandr/pictures.md#sensitive)).

## Webhooks and the import

An [incoming webhook](webhooks.md) can post into a forum; each message it sends becomes a post, titled by `thread_name` if the sender gives one and by its first line otherwise. A webhook sends no pictures, so a gallery refuses its messages. A Discord server's forum channels arrive as forums with their tags, and its media channels as galleries: see [Moving from Discord](moving-from-discord.md).

## What an image scanner sees

If your instance has an image scanner (its admins add one; Slandr ships none), it's shown each picture posted in your server's channels before it goes up, and **only the cover frame of a video**. The rest of a video isn't scanned: what it plays is up to you, your moderators and your members' reports ([Reports](reports.md)).
