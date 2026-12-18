# Call reports

When a call goes wrong for someone, they can choose **Report a call problem** in the call's menu (or on the channel's page for five minutes after they leave it). Their device sends what it measured of the call, with their own words, to **Control panel → Call reports**. A tester's "it was bad" arrives as something you can act on. A problem anywhere else in the app has its own report: [Problem reports](problem-reports.md) (0.9.19).

**Who sees them:** the Creator, and any instance role with **Manage access** (Admins have it), the permission that already covers the instance's calls (Voice and video).

## Reading one

Reports are listed newest first. Each starts with a line of plain words, then who sent it, where, how long the call was (for a call still on when the report was sent, up to that moment), their browser or app, and when:

> **Relayed over TCP, 4.2% loss, 182 ms, reconnected once**
> Uma Reyes · lounge in Radio Club · a 20-minute call · Chrome 141 on Windows · Oct 16, 8:49 PM

- **Relayed** means the call went through TURN (the network didn't let it reach the instance directly); **Direct** means it didn't need to. **TCP** or **TLS** instead of UDP means UDP was blocked or failing, which costs delay and makes loss hurt more.
- **Loss** is the worse way's average (to them, or from them) over the call's last few minutes; the **ms** is the round trip to the instance.
- **Reconnected** counts the times the call dropped and came back.

Their words follow, and **Details** opens the rest (its **Call** row says “still on when it was sent” for a call that hadn't ended then, and “length unknown” when the report couldn't say when the call started): the worst moments as well as the averages, the jitter, the voice codec, their microphone's and speakers' names, their voice settings (voice activity or push to talk, automatic sensitivity, noise suppression, echo cancellation), how many others were in the call (a number, never who) and each reconnect with its time and reason. A report never holds sound, video or anyone else's name.

The count beside **Call reports** and the row on the dashboard's **Instance health** card say how many no Admin has opened yet. Opening the page marks what it shows as read, for every Admin; they keep their **New** mark until you leave.

## What the numbers suggest

- **Relayed, or over TCP, for many people:** check that the instance's UDP ports for calls are open ([self-hosting](../self-hosting/index.md)).
- **High loss or a long round trip for one person only:** their own connection (Wi-Fi far from the router, a busy upload, a VPN). Their report's **Details** shows whether the loss was on the way to them or from them.
- **Reconnects with no loss before them:** a network that changes or sleeps (a laptop lid, Wi-Fi to cellular).
- **Fine numbers but "they couldn't hear me":** look at the microphone's name and the voice settings: the wrong device, or a noise gate set too high.

## Keeping and deleting

Reports are kept for **30 days**, then deleted by themselves. **Delete** removes one at once, for every Admin; that's in the audit log. Each person finds their own reports in their [data download](../using-slandr/your-data.md), and they go with their account. Someone can send up to ten an hour.
