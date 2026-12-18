# Link previews

A link to a site Slandr knows gets a card under the message: its title, who made it, and often a picture. Your instance fetches the card and its picture itself, so your browser contacts nobody when a card appears. It keeps each card for a week before asking the site again, and from 0.10.0 removes a card, with its picture, that nobody has had fetched in 30 days (the next look fetches it again). A video, a song, a map or a design loads from its site only when you press **Play**, **Open** or **Show map**, and the card says where it loads from.

## The trusted sites

Cards for these sites show their picture:

- **Video and streams:** YouTube, Vimeo, Twitch (channels, live or offline, clips and past broadcasts), TikTok, Dailymotion, Loom
- **Music and podcasts:** Spotify, SoundCloud, Apple Music, Apple Podcasts, Mixcloud
- **Code:** GitHub, GitLab and Codeberg (a repository, an issue, a pull or merge request)
- **Games and communities:** Steam (a game's store page), Discord invites (the server's name and how many are in it)
- **Everything else:** Wikipedia, Figma, Pinterest, the Internet Archive, OpenStreetMap (a map with its pin)

Twitch cards appear only if your instance's Admins have set Twitch up. A Discord invite to a server marked not safe for work, a game Steam asks your age for, a Dailymotion video marked explicit, and a Twitch stream for mature audiences (or a channel Twitch labels with adult content) get their card without the picture, and so does a card whose site didn't say. Dailymotion's player shows Dailymotion's ads.

## More sites, pictures held back

If your instance's Admins turn it on, links to Reddit, X, Bluesky, Tumblr, Flickr, Imgur, Streamable and Giphy get a card too. Anyone can post on these sites, so the card shows the title, who posted it and the post's own words, and any picture or player waits: press **Show picture** to see it. In a channel marked 18 and over, the picture shows at once (you've said you're 18 or older to open it; see [Age-restricted channels](age-restricted-channels.md)).

## Where there are no cards

- Links to any other site stay plain links.
- A conversation [encrypted](encrypted-messages.md) in an earlier version never shows cards, not even for messages from before it was encrypted: asking your instance for one would tell it the link. While a link is in the message box there, a line under it says so. Cards show there again once it has continued without encryption.
- **Appearance → Link previews** turns cards off for you; others still see them.
- A server can have previews turned off by an instance Admin.
- If a site doesn't answer, or refuses to answer servers, its link is a plain link, and your instance tries again an hour later.
- From 0.10.0 your instance fetches a card only for a link in a message you can read (its first three links to these sites), and fetches at most 30 cards for one account in each 10-minute window and 600 for the whole instance. A card someone has already had fetched costs nothing to show, and one past its week is shown as it was kept; a link past those counts that was never fetched is a plain link until the app reloads.

The sender of a message can take its cards away with the **×** on a card. It asks first, and takes them off for everyone; the links stay.
