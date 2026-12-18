# Screen sharing

In a voice channel's call, **Share** shows the others a window or your whole screen, and **Stop sharing** in the same place ends it. Sharing needs the **Video** permission, and a channel has a set number of shares at once (one, unless your instance's Admin allows more).

**Share** can also send a capture device, such as a capture card with a console plugged into it ([Sharing a capture device](#sharing-a-capture-device)). Where you choose depends on where you share from:

- **In [the desktop app](desktop-app.md) on Windows, and on Linux with X11,** Share opens the app's own list as before: your windows, your screens, then **Devices**.
- **In a browser, and on Linux with Wayland,** Share opens a small menu when your computer lists a camera: **Screen or window** (the list you had before, the browser's or your desktop's) or **Capture device**. With no camera listed, Share opens the list straight away, as before.

A desktop app older than 0.10.2 keeps its old Share, with no capture device, until it updates.

## Watching a share

A share doesn't start playing for you by itself. It shows as a line in the call: who is sharing, and what ("Mara is sharing Minecraft").

- **Watch** puts the share on the stage and starts its sound.
- **Stop watching**, in the bar under the share, goes back to the call. The bar also has the share's volume and **Full screen**.
- **In full screen** the picture is alone. Move the pointer, tap, or press a key, and the controls come up: the share's volume, **Mute**, **Deafen**, **Camera**, **Stop watching** and **Leave**. They go again three seconds later. While you're muted a small mark stays in the corner, and the name of whoever is talking shows there while they talk. At the top right, small pictures of the people in the call, you first, light up while each of them talks (yours too, so it shows your microphone picks you up), with a mark on anyone muted or deafened. Up to six show (four on a narrow screen); past that the last place is **+N** for the rest, and whoever starts talking takes a place. They take no clicks, and they hide while **People** shows its row. **Your account → Voice → Show who’s talking over a full-screen share** turns them off on that device. **People**, the members icon among the controls, shows everyone in the call in a row under the picture, and hides them again; the picture makes room where the screen has none to spare. **Esc** leaves full screen. The speaker view has **Full screen** too, in the corner of the speaker's tile. An iPhone has no full screen for a page, so the button isn't offered there.

While a share (or, in Speaker view, whoever is talking) is on the stage, the others sit beside the picture or under it, whichever leaves the picture bigger in your window. **Your account → Appearance → People during a share** pins them to one place, unless that would leave the picture under half the size it has in the other place.

**Your account → Voice → Cameras in a call** is for the cameras themselves: **Fill the tile** crops each camera to its tile, **Whole picture** shows all of it with the tile around it. The small tiles beside or under a share always fill. It's kept on the device.

**In a short window** (a phone on its side, or a browser window under about 560 px high) the call makes room for the picture: its heading is one line, its controls are round buttons without their words, and the picture stands in the middle at the full height left. At its left are the share's name and the people in the call as small avatars (with their names in a wide window); press one for their card. At its right are the share's volume as an upright slider, with the speaker button under it for **Mute this share for me**, then **Full screen** and **Stop watching** (the crossed eye). Each button says its name when you point at it or reach it with the keyboard.

Until you press Watch, nothing of the share reaches you: no picture, no sound. If you join a channel where someone is already sharing, you see the same line.

**LIVE beside someone's name** in the channel list is the short way in. Press it and you're watching: the voice channel opens, you join it if you weren't in it (leaving another call if you were in one), and their share is on the stage. With the channel shown as avatars there is no LIVE mark; switch it to a list, or open the channel.

A control you can't use stays in its place, dashed, and says why when you point at it, reach it with the keyboard or tap it: every share or camera is in use and what the limit is, a moderator stopped yours and who, or the call is reconnecting.

## A share's volume

A share has its own volume, apart from the voice of the person sharing. While you're watching, the bar under the share has its slider (0 to 200%), and the speaker button beside the slider is **Mute this share for me**; in a narrow window or on a phone the speaker button opens both, and in a short window the slider stands upright beside the share. The same two are on the person's card, under their voice's volume.

It only changes what you hear, and it's remembered on that device for each person whose share it is. **Deafen** still silences everything.

## When you're the one sharing

- **You see your own share** on the stage, marked as a preview only you see. **Hide the preview** takes it away and the share goes on: a line above the people says you're sharing, with **Show the preview**. The share is stopped with the button you started it with, in the call's toolbar; in a window too narrow for that button, **Stop sharing** is under the call.
- **You see who is watching:** up to five people by name, then just how many. Only you are told.
- **What others see before they watch** is the share's name. [The desktop app](desktop-app.md) shows it in its share dialog, starting from the window's title, for you to change or clear. A browser only knows what kind of thing you picked, so the line says "a window", "a browser tab" or "their screen".

## Sound

Whether a share carries sound depends on where you share from. In [the desktop app](desktop-app.md) on Windows, it's the computer's sound. In a browser, it's what the browser offers: usually a tab's sound, or the computer's on Windows.

**On Windows 10, in a browser,** the call itself can't be kept out of the computer's sound, so the people watching would hear themselves. There the sound starts off: a note under the call offers **Share its sound anyway**. If you turn it on anyway, the people watching are told why they hear themselves, and each can turn your share down. A browser tab's sound is only that tab's, so it's shared as usual. Windows 11 keeps the call out, so none of this applies there.

In a browser on Windows 10 there's another way: take the share's sound from an input instead (below), such as a virtual audio cable that carries just the game. Its sound has no call in it, so the people watching aren't told they'll hear themselves. The note under the call offers it too: **Take its sound from an input**.

**On Windows 10, in the desktop app** (0.10.2), the app takes the computer's sound itself, with a small helper of its own that leaves out the app's own sound, the call included. So the dialog's **Share the computer's sound too** starts ticked there, as on Windows 11, and the people watching aren't told they'll hear themselves. While you share, Task Manager lists the helper as `slandr-share-sound.exe`; it ends with the share.

- If the helper can't start when you share, your screen is shared without its sound and the app says so. It never falls back to the computer's sound with the call in it. If it fails to start three times in a row, the app stops trying until you restart the app, and the dialog's sound starts unticked and says why.
- If it stops while you share, after running a few seconds, the app starts it again once. If it stops again, the sound stops, the picture goes on, and the app says so. Stop and share again for sound.
- If Windows doesn't offer what the helper needs, the dialog's sound starts unticked and says why, and ticking it means the people watching hear themselves, as in a browser; or take the share's sound from an input instead ([Sound from](#sound-from)).
- A program that plays the computer's sound again from its own process, such as some sound enhancers or virtual surround, can carry the call into the share all the same.

### Sound from

Once you're sharing, **Sound from** on your share says where its sound comes from, and changes it while the share goes on. It's under your preview, on the line that says you're sharing when the preview is hidden, and beside the picture in a short window. It works the same in the desktop app and in a browser, on every system.

- **The shared screen's sound**: what the share captured itself, as above. It's listed only when there is one.
- **An input**: any microphone or line your computer lists, by its name. A second microphone for commentary, a capture card's sound, or a virtual cable carrying one program. Its sound goes out as the input gives it, in stereo where it offers two channels, without the clean-up a microphone gets in the call (no echo cancellation, noise suppression or automatic volume).
- **No sound**: the picture alone.

**Your microphone in this call** is listed but can't be chosen: your voice would go out twice, once in the call and once in the share. Another microphone can. If you make the share's input your microphone in the call while you share (**Your account → Voice**), the share's sound stops and **Sound from** says **No sound**.

Changing it takes the old sound out before the new one goes in, so there's a short gap: in our tests the people watching heard the new sound within about four seconds. They keep watching, and the volume each set for your share stays. If a moderator has turned off your share's sound, a change only decides which sound waits for them; when they allow it, the one you chose last goes out.

**It's remembered on this device.** Choose an input and your next screen or window share starts with it, if it's plugged in then (the screen's own sound is still offered in the list). If it isn't, the share starts as usual, without a word. Choosing **The shared screen's sound** again goes back to the usual. If the input is unplugged while you share, the sound stops and **Sound from** says **No sound**; the picture goes on.

#### One program's sound on Windows

Windows can send one program's sound to a different output: in **Settings → System → Sound**, **App volume and device preferences** (under Advanced sound options) on Windows 10, **Volume mixer** on Windows 11. A virtual audio cable, such as VB-Cable, is a pretend speaker whose sound comes back as an input; Slandr doesn't make it or vouch for it.

1. Install the virtual cable, then set the game's **Output** to the cable's input (VB-Cable calls it "CABLE Input").
2. Share your screen or the game's window, and choose the cable's output ("CABLE Output") in **Sound from**.

The people watching hear the game and nothing else on your computer. You no longer hear the game yourself unless Windows plays the cable back to you: in the Sound control panel's **Recording** tab, the cable's output, **Properties → Listen → Listen to this device**.

## Sharing a capture device

A capture card, or any camera, can be shared like a screen: the others see a line naming it ("Theo is sharing Game Capture HD60 S+") and choose whether to watch. It's for a device your computer shows as a camera; a card that only works through its own program doesn't appear.

**Capture device** in Share's menu, or a device under **Devices** in the desktop app's list (its button then reads **Next**), opens **Share a capture device**:

- **Video**: your capture devices and cameras. It starts on the one you chose in the desktop app's list, else the one you shared last on this device, else one whose name looks like a capture card, else the first that isn't your camera in this call.
- **Sound**: **No sound** and your computer's inputs. It starts on what you chose last for that device, else the input that comes with it (marked **Comes with this device**), else **No sound**. **Your microphone in this call** is listed but can't be chosen; if the chosen sound becomes your microphone in the call while the dialog is open, it chooses again as it did when it opened.
- **A preview**, with the size and frame rate the device gives, and a level bar for its sound. You don't hear the sound in the dialog.
- **Go live** shares it once the preview shows a picture. **Cancel**, **Esc** or a click outside closes the dialog and lets go of the device.

If the device is your camera in this call, the dialog says so, and going live turns your camera off. While the camera has it, the preview shows it at your camera's size; once the camera is off, it goes out at the call's screen quality.

**What goes out.** The picture is sent as a screen share is, at up to the call's screen quality (the dialog says what that is: "Calls here send shares at up to …"), in the device's own shape: a 4:3 card stays 4:3, its top and bottom kept (a 1440×1080 card goes out at 960×720 in a call whose screen quality is 720p). At 360p the device is opened at 720p where it offers that, and scaled down, so a card that also lists small 4:3 modes still sends its 16:9 picture, at 640×360 (measured in Chromium and the desktop app). A browser that keeps a device's size when asked to scale it (Firefox's test camera does) has the device opened again at no more than the call's screen quality instead, so it still goes out within it: 640×360 at 360p in Firefox, in the preview and as it goes out. A device that can't be opened that small isn't shared, and Slandr tells you why. It's sent as moving pictures: when the connection can't carry both, it asks to keep its frame rate rather than its sharpness (a screen keeps its sharpness). Its sound goes out as the device gives it, in stereo where it offers two channels, without the clean-up a microphone gets in the call (no echo cancellation, noise suppression or automatic volume). [Sound from](#sound-from) changes the sound while you share; the device's own input is in its list.

**It's a share like any other.** It takes one of the channel's share places, so while you share a device you can't share a screen as well, and the moderators' **Stop screen share** and **Turn off share's sound** work on it as on a screen. If someone else goes live at the same moment for the last place, one of you gets it and the other is told it's taken.

**When something goes wrong:**

- **Another program is using the device** (OBS, or the card's own program): the dialog says so beside **Go live**, with **Try again**. Close it there first.
- **Unplugged while you share:** the share stops. If only its sound goes, the picture goes on and **Sound from** says **No sound**.
- **The call reconnects:** the share stops and you're told; share it again from the call.
- **The camera isn't allowed** for the instance: the dialog says how to allow it, as a call does for your camera.
- **A black picture:** check that the console or computer is on and sending to the card, and look at its video output settings (resolution, and any setting that protects what it shows, which some consoles turn on for games or films). We can't promise every card or console works.

## Moderators

Someone who can **Mute others** has two controls on a person's card in a call (click them in the call, or right-click them under the voice channel in the channel list), besides the ones for their microphone and camera:

- **Stop screen share** ends the share, and keeps them from sharing until **Allow screen sharing again**.
- **Turn off share's sound** silences the share for everyone and leaves the picture. It's for when the person sharing forgot what was playing. They're told, and so are the people watching. **Allow share's sound** brings it back, without sharing again.

Both follow the usual rule: you can act on people whose highest role is below yours, never on the Principal. Both are written to the audit log.
