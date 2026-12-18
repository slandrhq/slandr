# Accessibility

**Your account → Accessibility** has two settings, and the rest of this page is how Slandr works with a keyboard, a screen reader and a high-contrast display.

## Motion

**Motion** is how much moves as things open, close and arrive.

- **Full** plays everything below.
- **Calm** fades things in and out and slides nothing across the screen.
- **Off** makes things appear and disappear.

Until you choose, it follows your device's reduce-motion setting: Off while that is on, Full otherwise. Motion is saved to your account, so it follows you to every device ([the desktop app](desktop-app.md) keeps it on the computer with the rest of your look). It is apart from **Animated images** in [Appearance](making-it-yours.md), which is about pictures that play.

What it covers:

- **What comes and goes:** the column at the right of a chat, dialogs, a phone's sheets and its channel list, menus and pickers, a person's card, notices and banners, and the tiles and the bar of a call. Each goes back the way it came.
- **The column changing what it shows.** Going from Members to the pinned messages, or opening a thread while Members is open, brings no second column in: the one that is there eases to its new width, wider or narrower, and what it shows fades in.
- **A page you go to** comes in from the left as it fades in, while the page you leave fades out under it. Going back (the browser's Back, a back arrow, the logo) it comes from the right, so the direction says which way you moved. The top bar holds still, and so does the channel list while you stay in one server. Inside a server (from one channel to another, or to its Media, Events, Search or Welcome and rules, and back), what you go to comes in beside the list from the right, going there or coming back; on a phone, where you pick it in the channel list that slides away, it is simply there. Moving between conversations or settings sections moves nothing, and messages never animate. The dashboard's cards come in one after another from the same side as the page.
- **What's loading** shows its shape when the wait is longer than a blink, and the rows that replace it settle in from the left, one after another. A row that comes a moment later just appears.
- **A page beside its discussion.** Where the window has no room for the list of pages, the page and the discussion side by side, the discussion's column pushes the page and the list to the left as it arrives, and they come back as it leaves.
- **Small moments:** an unread dot breathes once when something new arrives while you watch, **Send** tightens when there is something to send, the reaction you add pops in, and a server's icon in your dashboard's rail leans toward the page under the pointer or the keyboard.
- **A theme's moving backdrop** moves only with Motion on **Full** and **Animated images** on **Always**. With Calm or Off it is still.

**What isn't movement** is the same in Full and Calm: the glow a button takes under the pointer, the bar beside a row, and the shimmer of a shape that is loading. With Off the glow and the bar are simply there and the shimmer holds still. In a call the ring around whoever is talking stays lit in all three; with Off it stops breathing.

## Spoken updates

A screen reader is told, without your asking: a new message in the channel or conversation you are reading (a stage's chat too, while it's showing), or a reply in the thread you have open (who wrote it and what it says), a mention or a direct message somewhere else (who and where, never the words), someone joining or leaving your call, your microphone picking up nothing in a call, and every notice. Several messages at once are read as one: up to three are read whole; four or more as the first two, then how many more. A message from someone you blocked isn't read, and an [encrypted](encrypted-messages.md) one is announced without its words, nor one that arrives while you're reading further back after a jump to an old message (the list doesn't show it until you come back to the present).

**Spoken updates** turns the first of these off, for a busy channel; the others are read either way. It is saved to your account. Opening a channel does not read its history aloud: move through it with the keys below.

## The keyboard in a channel

Opening a channel or a conversation puts the keyboard in the message box, so you can type at once. Every other page puts it on the page's heading; a link to a message puts it on that message, and a link to a thread in the thread's reply box (on the thread's heading where you can't reply). On a phone a channel opens on its heading too, whether you followed a link or chose it in the channel list (a pages channel's list of pages has a heading for this, read by a screen reader), and a link to a thread on the thread's heading, so the on-screen keyboard stays down until you ask for it. A message box you can't use for now (a time-out, rules to accept) hands the keyboard to the heading after a second.

Leaving a call from the voice bar or the call's banner puts the keyboard on **Join** when the call's page is open, else on the page's heading. Saving or undoing with the save bar from the keyboard puts it back in the field you were in (not after a tap or a click, so a phone's keyboard doesn't come up). A message someone else deletes while you're on it hands the keyboard to the one now in its place.

The message list is one stop for **Tab**. In it:

- **Up** and **Down** move from message to message; **Home** goes to the first that's loaded and **End** to the newest, fetching the newest first when you're far back in the past (as **Jump to present** does); **Page Up** and **Page Down** move by a screen. The list draws only the messages around where you are (a long channel would be slow otherwise): the keys go on past them, and what comes next is drawn as you reach it.
- The message you are on shows its tools. **Tab** goes into them (and into the message's links and reactions first), and on to the message box.
- **Enter** opens the full list of what you can do with the message; on a phone or tablet with a keyboard it opens the same sheet a tap does.
- **Escape** comes back to the message.

A screen reader is told each message's place among those loaded so far (its position, and that the total isn't known while there are more to load), not its place in the whole channel, and the list says it's busy while a page of messages loads. Only some messages are in the page at a time: a screen reader's own reading keys and its search of the page, like the browser's **Find in page**, reach only the messages drawn around where you are, while the list's keys above go on past them. **Search** finds the rest.

Tab into the list lands where you are reading: the newest message when the list is at its end, the first message in view when you have scrolled up or the channel opened at its **New** line. The list does not move.

Two links come first on a channel or conversation page and show when they have the keyboard: **Skip to messages** and **Skip to the message box**. A channel you can only read has the first alone.

## High contrast

With Windows High Contrast, or any forced-colors mode, switches, dialogs and sheets have an edge, the line a column's resize handle shows is in the highlight color, what is on, chosen or current is marked in the system's highlight color, and color swatches (a role's color, the accents, a theme's picture) keep their own colors.
