# Link previews

**Control panel → Messages → Link previews** turns cards for links on or off for everyone. Your instance asks each site's own address for a card (an oEmbed address or the site's public API, never a page), only with what the link itself names, and keeps the answer for a week (an hour when the site didn't answer). A card's picture is taken only from that site's own image servers, re-encoded and served by your instance, so the people reading never contact the site until they press play; when a picture changes (a live channel's, every ten minutes) its address changes too, so nobody keeps seeing the old one. Redirects are followed only within the site's own servers, and one card gets five seconds in all, however many calls and redirects it takes. Nothing is asked about a link in an encrypted conversation.

What people see is in [Link previews](../using-slandr/link-previews.md).

## The trusted sites

On whenever link previews are on: YouTube, Vimeo, Spotify, SoundCloud, GitHub, Wikipedia, Discord invites, Steam, Twitch (with the app below), TikTok, GitLab, Codeberg, Apple Music, Apple Podcasts, Mixcloud, Dailymotion, Loom, Figma, Pinterest, the Internet Archive and OpenStreetMap. A Discord invite to a server marked not safe for work, a Steam game behind an age check or with adult-only content descriptors, a Dailymotion video flagged explicit, and a Twitch stream marked for mature audiences get no picture, and your instance never fetches one. So does anything on a Twitch channel labelled with sexual themes, graphic violence, drugs or intoxication, gambling, or a game rated for adults (its live picture, offline banner, clips and past broadcasts); Twitch's profanity and politics labels don't hide a picture. When a site's answer doesn't carry the flag it should (Discord's level, Steam's age or descriptors, Dailymotion's explicit flag, Twitch's mature flag or labels), the card comes without its picture: when unsure, Slandr hides it.

## More sites, pictures held back

**More sites, pictures held back** is off until you turn it on. It adds Reddit, X, Bluesky, Tumblr, Flickr, Imgur, Streamable and Giphy, sites where anyone can post anything. Their cards show the title, who posted it and the post's words as plain text; any picture or player waits until someone presses **Show picture**, except in a channel marked 18 and over, where the reader has said they're 18 or older. Some of these sites refuse to answer servers now and then; their links are then plain links, quietly. Turning it on or off is in the audit log.

While it's off, your instance asks these sites nothing and serves none of their pictures, not even ones it fetched while it was on. While it's on, holding a picture back is the app's courtesy, not a lock: **Show picture** and the 18-and-over rule decide what the app shows, but the picture itself is served to anyone signed in who asks your instance for its address, as the trusted sites' pictures are. They're the sites' own public pictures; if that's more than you want, leave the list off.

## Twitch

Twitch answers only its registered apps, so Twitch cards need one of your own. It's free:

1. Sign in at dev.twitch.tv with any Twitch account, open **Your Console → Applications** and register an application: any name, the category **Chat Bot** or **Other**, and `http://localhost` as the OAuth redirect (it's never used).
2. Copy its **Client ID**, press **New Secret** and copy the secret.
3. In **Control panel → Messages → Twitch previews**, paste both and press **Save**. Slandr asks Twitch for a token with them first and keeps them only if Twitch accepts; the secret is sealed and never shown again, not even to you.

Twitch's player plays only inside the address it's told, which is your instance's own address (`PUBLIC_URL` in deploy/.env). A channel's card is asked again every ten minutes, since it goes live and offline. **Turn off** removes the app; Twitch links are plain links again. Both are in the audit log.

If Twitch later refuses the saved app (say someone pressed **New Secret** at dev.twitch.tv), Twitch links become plain links and **Twitch previews** says *Not working* in place of *On*. Your instance remembers the refusal and doesn't ask Twitch again for every link; saving a new pair, or restarting the instance, asks again.

## Who can change these

The Creator and instance roles with **Manage access**. A server can be locked with link previews off; see [Locked settings](locked-settings.md).
