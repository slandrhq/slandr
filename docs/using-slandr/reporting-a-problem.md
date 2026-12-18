# Reporting a problem

Since 0.9.19. When something in the app goes wrong (a page that won't load, a message stuck sending, a button that does nothing), tell your instance's Admins: open your account menu (your name, at the foot of the channel column or at the top of your dashboard; on a phone, your picture opens the account sheet) and choose **Report a problem**. In the desktop app it's also in the **Help** menu, while you're signed in. A problem in a call has its own report with what your device measured of the call: see [Reporting a call problem](getting-around.md#while-youre-in-a-call).

Write what happened (up to 2,000 characters), and press **Send to the Admins**.

## What's sent

Your words, your name, and a few details from this device, gathered as the dialog opens. **What will be sent** shows them, exactly as they'll be kept; press it to open it:

- Slandr's version, your browser or the desktop app and its system, the window's size, and the theme
- the page you're on, as its kind ("channel") and its route with every id taken out (`/channels/:id/:id`), never which server, channel or conversation
- the last five errors the app hit, if any, with anything like a password, a link's code, an email address, a site's address, an id or your network address taken out (a request the server turned down is named by its code alone, never what it said back)
- the last 20 things you did in the app, each a kind and the kind of page: opened a page, a channel, a conversation or settings, pressed Send, uploaded a file, joined or left a call, reacted

No screenshot, nothing you wrote in a message, and nobody's names. The errors and the actions are kept only in this tab's memory until you send them: a reload starts them afresh, and signing out clears them.

## Afterwards

Your instance's Admins read it in **Control panel → Problem reports**. It's kept for 30 days, and it's in [your data](your-data.md) when you download it. You can send up to ten an hour. An Admin may pass the technical details and the actions on to Slandr's developers as a GitHub issue; your words and name aren't in it unless they ask you and add them.
