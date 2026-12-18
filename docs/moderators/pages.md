# Writing pages

A pages channel holds a server's writing that lasts: guides, rules, a wiki (see [Pages](../using-slandr/pages.md) for reading them). This page is for the people who write them.

## Who can write

- **Edit pages**, a role permission: the Principal and Provosts have it in every new server (and in servers made before 0.7.4, the Provost role was given it). Give it to another role in **Server settings → Roles**. It can't be on a role people pick for themselves.
- **For one pages channel:** allow **Edit pages** for a role or a person in that channel's **Permissions** (see [Channel permissions](channel-permissions.md)). A channel's moderators can write its pages too.

Everyone who can see the channel reads it. A private pages channel works like any private channel.

## Making a pages channel

**Create a channel** (the + beside Channels) and choose **Pages**. It goes in the Pages section, below Voice; drag it (or Alt+↑/↓) to reorder it there.

## Writing

- **New page**, under the list, asks for a title and opens the editor.
- **Edit** opens the editor: Markdown on the left and a preview on the right (on a phone, **Write** and **Preview**). Add a line in **What changed** if you like: it's shown in History.
- **Save** saves it as a new version, and everyone reading the page sees it at once.

### Pictures and files

**Picture** and **File**, above the text, upload to the page and write the Markdown for you where your cursor is. You can also paste a picture or drop files onto the text.

- A **picture** (JPG, PNG, GIF or WebP) is shown in the page: `![what it shows](…)`. The words in the square brackets are read out by screen readers, so say what the picture shows. Like pictures in messages, it's re-saved without its location and camera data.
- Any other **file** becomes a link that downloads it: `[cut list.pdf](…)`. Files are never opened in the browser, only downloaded.
- Each can be as large as a file in a message there, and a page holds up to 100.
- **Only uploads work as pictures.** A picture from another website isn't shown (it stays a link), so reading a page never contacts anyone but your instance.
- Whoever can see the channel can see its pages' pictures and files, and nobody else.
- Take a picture or file out of the text and it stays for the page's **History**, so an earlier version still shows it and can be restored. One you uploaded and never saved is removed. Deleting the page deletes them all.
- A server archive (**Server settings → Export**, with files included) carries each page's pictures and files as the page uses them now, and importing it brings them along.

Drag pages in the list (or Alt+↑/↓) to put them in order, or use **Move up** and **Move down** in the page's **⋯** menu.

## One editor at a time

While you're editing a page, nobody else can start: they see "*Your name* is editing this page", and **Edit** waits for you. Leaving the editor (saving, **Cancel**, or closing the tab) lets go. If your laptop closes or the connection drops, it lets go by itself after about 2 minutes.

If two people still end up editing (after a lock ran out, say), the second save doesn't overwrite the first. It says **This page changed while you were editing**, shows both texts with what each added, and lets you:

- **Keep editing mine, with theirs in view**: carry on, with their version beside yours, and save when you've combined them;
- **Save mine over theirs**: theirs stays in History;
- **Drop mine**.

## History and restoring

Every save is kept. In **History**, choose a version and **Restore this version**: it's saved again as a new version, so the current text stays in History too. Restoring waits while someone is editing.

## Deleting a page

**⋯ → Delete page** deletes it for everyone, with its versions and its discussion. Deleting the channel deletes all its pages.

Creating, editing, restoring and deleting pages are in the server's audit log.
