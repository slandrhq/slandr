# Running a stage

A stage is a call where the people on stage are heard and everyone else listens. What the audience sees is on [Stages](../using-slandr/stages.md).

**Who can:** **Manage channels** makes a stage channel. **Manage stage** starts it, changes its topic, brings people on and off, and ends it. Proctors (the Moderator role until 0.9.21) have Manage stage unless you changed their role.

## Making one

**Create a channel**, then **Stage**. A stage channel does nothing until someone starts it: without Manage stage, people can't join one that isn't live.

## Starting it

Open the channel and press **Start the stage**. Give it a **Topic** (what it's about) and press **Go live**. You're on stage, and everyone who can see the channel sees **Live** and the topic in their channel list.

If an [event](../using-slandr/events.md) is due in that stage, the dialog offers to start the stage as that event. Doing so tells the people who marked it Interested at once, and ending the stage ends the event.

**Edit topic** changes the topic while it's live. On a phone, Edit topic and End the stage are behind the **⋯** in the header, beside Live.

## Hands, and who's on stage

Beside the stage, **Hands** lists who asked to speak, the longest wait first.

- **Bring up** puts someone on stage. Their microphone opens.
- **To the audience**, on a speaker's tile, moves them back to listening. Their microphone closes.
- The **×** beside a hand lowers it without bringing the person up.

Someone you bring up doesn't need to have raised a hand. Muting someone for everyone, from their card, works on a stage as it does in any call.

## Ending it

**End the stage** asks first, since it acts for everyone. Then nobody is on stage, the microphones close and the channel goes quiet. Nobody is taken out of the call: people who were there stay connected, their page says the stage has ended and shows **Leave call**, and nobody new can join until the stage starts again. A stage also ends by itself when the last person leaves. The stage chat stays.

## Its permissions

A stage's channel settings list what applies to it: **View channels**, **Join voice**, **Request to speak**, **Manage stage**, **Send messages**, **Add reactions** and **Manage messages** for its chat, **Mute others**, **Move members** and **Create invites**. Deny Request to speak to a role and its members can listen but not ask.

On a stage, speaking comes from being on stage, not from the Speak permission. The app has no camera or screen sharing on a stage.

## Limits

Everyone in a stage, the audience included, counts toward the server's and the instance's [call limits](../admins/call-limits.md). An instance set for 30 people in calls per server holds a stage of 30.

From 0.9.18 a stage also holds only as many as its speakers leave room for: everyone on stage is sent to everyone listening, and the instance's numbers for one call (people talking at once, and people in one call) set how many voices one call may send. A stage of one or two speakers has room for far more people than a voice channel; the more on stage, the fewer can listen. Joining a stage that's full says so, and **Bring up** (or starting a stage with many on it) is refused, with how many could be on stage, when one more speaker would pass it: someone on stage can step down first ([People in one call](../admins/call-limits.md#people-in-one-call)).
