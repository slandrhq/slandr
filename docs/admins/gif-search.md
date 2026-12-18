# GIF search

Everyone can save GIFs and use their servers' GIFs without anything set up. **Control panel → Messages → Searching GIFs with Klipy** adds a **Search** tab to the GIF picker, for everyone on your instance.

1. Get a free API key at klipy.com for your instance.
2. Paste it in **Klipy API key** and press **Save key**. Slandr checks it with Klipy first.

What it means for privacy:

- Searches go from your instance to Klipy, with nothing about who's searching: Klipy sees your instance only.
- Klipy's terms don't let an instance keep its GIFs, so a GIF someone picks loads from Klipy for the people who see it, and can't be saved to Your GIFs. Each reader's browser asks Klipy for it with no `Referer`, so the request doesn't name your instance's address, but Klipy sees the reader's own address, as any site a picture loads from does.
- The picker shows Klipy's name, as its terms ask. There are no ads.

**Turn off** removes the key; the Search tab goes away. Klipy GIFs already sent then show as their links, and nothing loads from Klipy for anyone, even for a Klipy address someone types into a message themselves. Each person sees the change when they next open or reload the app; turning search on again shows those messages as GIFs again.

## GIF ratings

Under the key, **GIF ratings** sets how far search may go, as films are rated. Slandr sends it to Klipy with every search, as Klipy's content filter:

- **G**: for everyone, with no swearing, violence, kisses or nudity.
- **PG**: mild swearing, cartoon violence, kisses and partial nudity.
- **PG-13**, unless you choose another: strong swearing, realistic violence and suggestive GIFs.
- **R**: graphic violence and strong sexual content too.

In a channel marked 18 and over, people who have said they're 18 or older get R, whatever you chose; everywhere else, direct messages included, search uses your choice. Your instance decides which applies, never the app. A change is in the audit log. Klipy's Partner Panel can set filters for your key as well.
