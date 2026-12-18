# Problem reports

Since 0.9.19. When something goes wrong in the app, anyone signed in can choose **Report a problem** in their account menu (on a phone, the account sheet; in the desktop app, also **Help → Report a problem…**). What they write comes to **Control panel → Problem reports**, with a few technical details from their device and the last things they did in the app, so "it broke" arrives with enough to look into. It's the sibling of [Call reports](call-reports.md), which stays as it is for calls.

**Who sees them:** the Creator, and any instance role with **Manage access** (Admins have it), as with call reports.

## Reading one

Reports are listed newest first. Each shows who sent it, the kind of page they were on, their browser or app and when, then their words:

> **Uma Reyes** · channel page · Firefox 145 on Linux · Oct 26, 3:53 PM
> The channel list went blank after I pressed Send.

**Details** opens what their device sent with it:

- **Slandr**, the version their app runs; **App**, their browser or the desktop app and its system; **Window**, its size and pixel ratio; **Theme**, the theme it was drawn in.
- **Page**, the kind of page and its route with every id taken out (`/channels/:id/:id`): never which server, channel or conversation.
- **Errors the app hit**, the last five: a page that failed to draw, an error the page didn't catch, a request the server failed or that got no answer (by its route). They're scrubbed as **Health → Recent errors** is, on their device and again by the server: tokens, codes in links, query strings, email addresses, and network addresses cut to their network; and from 0.9.19 an address's host (its path is kept as a route, ids taken out) and every id that's left. A request the server refused is named by its status and code only, never its message, which can repeat what someone typed.
- **What they did before**, the last 20 actions (each one's time kept to the minute), each a kind and the kind of page: opened a page, a channel, a conversation or settings, pressed Send, uploaded a file, joined or left a call, reacted. Never what they wrote, whom, or where.

A report carries no screenshot, nothing anyone wrote in a message, and no names or ids beyond the sender's own name. The sender saw all of it before sending (**What will be sent** in their dialog).

The count beside **Problem reports** and a row on the dashboard's **Instance health** card say how many no Admin has opened yet. Opening the page marks what it shows as read, for every Admin; they keep their **New** mark until you leave.

## Send to Slandr's developers

In Slandr's public images, each report has **Send to Slandr's developers** (an instance built from another copy of the code may not have it): it opens the bug form on GitHub in your browser, filled in with the technical details and the actions only: the version, the actions as its steps (in order, without their times), the errors the app hit under what happened, where it happened when the app's name says so for sure, and the rest of the details as its support report. When the link would be too long for GitHub, the errors are cut shorter and then the oldest left out. The person's words and anything naming them are left out; write what went wrong in your own words there, and add theirs only if they agree. Nothing is sent from your instance: the issue is GitHub's form in your browser, and nothing is filed until you press its button.

## Keeping and deleting

Reports are kept for **30 days**, then deleted by the daily sweep. **Delete** removes one at once, for every Admin; that's in the audit log. Each person finds their own reports in their [data download](../using-slandr/your-data.md), and they go with their account. Someone can send up to ten an hour.
