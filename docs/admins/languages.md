# Languages

Since 0.9.20 every word Slandr writes itself, in the app and on the server, comes from a catalog of phrases, so Slandr can be read in other languages. **Slandr is in English for now.** Spanish, Portuguese (Brazil), French and Japanese are translated after the hardening pass, and each arrives with a **Beta** mark until someone fluent has read it.

What people write is never translated: messages, names, a server's rules, the front page's words, a role's or a server's own title. Those stay as they were written.

## Each person's language

Everyone chooses their own under **Your account → Language**. **Same as this browser** is the default: the browser's own language among the ones the instance offers that have a translation, else the front page's language, else English. A choice is saved to the account, so it follows them to every device and changes every tab they have open at once.

Someone signed out chooses under the sign-in, register and password reset forms. The choice is kept on that browser and moves onto the account when they sign up or sign in. While English is the only language with a translation, there's no picker there.

A language with no translation yet isn't listed in either place, whatever the instance offers.

## Control panel → Front page → Language

Changing these needs **Edit the front page**. Each change is saved at once.

- **The front page's language** is the language of the public pages at your address (the front page and public servers' pages), of emails to people who haven't chosen a language, and of anyone whose browser asks for one you don't offer. A language with no translation yet can't be chosen here.
- **Languages people can choose** are all on to start with. Turned off, a language leaves the pickers, and anyone who had chosen it gets their browser's again, with a line in Your account → Language saying why. English is always on, since Slandr is written in it, and so is the front page's own language: choose another front page language first to turn it off. A language not translated yet says **Not translated yet: people can choose it once it is.**

## What the server writes in each language

The server's own words follow the reader's language too, once that language has a translation:

- **Answers to someone using the app** (a refusal, a form's error, a socket's answer) are in their account's language, else the best their browser accepts among the instance's languages, else the front page's.
- **Words for someone else** (an email, a push notification, a notice on their dashboard) are in that person's language, else the front page's. Notices written before 0.9.20 stay as they were written.
- **A bot** is always answered in English, since its program reads the words.

Every answer from `/api` says which language its words are in (`Content-Language`).
