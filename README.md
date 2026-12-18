# Slandr

![Slandr: a community you own outright, slandr.dev](.github/assets/readme-banner.png)

Community chat you own outright: open source, self-hosted, in the shape of Discord.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset=".github/assets/readme-app-dark.png">
  <img alt="Slandr in a browser: The Felt Club's #general channel, with a photo of a felt keyboard, replies and the Members list" src=".github/assets/readme-app-light.png">
</picture>

- **Servers** with text channels, threads, forums, pages and galleries, polls and scheduled events.
- **Calls:** voice and video channels, screen sharing, stages and a soundboard.
- **Roles and permissions** for each server and each channel, and the tools to keep a server safe: filters, held messages, an answer to raids and cleanup after one.
- **Signing in safely,** with two-step sign-in and passkeys.
- **Moving in from Discord:** a server's channels, roles and emoji come across.
- **Yours to shape:** themes, bots, webhooks and plugins.
- **Apps:** the web app, which installs from the browser on phones and computers, and a desktop app for Windows and Linux, downloaded from [slandr.dev](https://slandr.dev).

End-to-end encryption isn't in this version.

What's new: [PATCH_NOTES.md](PATCH_NOTES.md), in plain words, and [CHANGELOG.md](CHANGELOG.md), in full.

## Running your own

Slandr runs on one machine of yours with Docker Compose: a small Linux VPS, or a Raspberry Pi 5 at home. You own the machine, the data and the address.

On a Debian or Ubuntu machine with a domain pointing at it:

```bash
curl -fsSL https://get.slandr.dev | bash
```

It installs Docker if it's missing, fetches the newest release into `~/slandr` and sets it up, asking for the domain. Then you open your address and make yourself the instance's Creator. [The quick path](https://docs.slandr.dev/self-hosting/quick-path) says what it does, and how to [read it first, or check it](https://docs.slandr.dev/self-hosting/quick-path#read-it-first-or-check-it).

[docs.slandr.dev](https://docs.slandr.dev) is the guide, for everyone: using Slandr, moderating a server, running an instance. [Self-hosting](https://docs.slandr.dev/self-hosting/) has a page for each part of running one: requirements and sizing, HTTPS, voice, backups, updates, a home machine or a Pi, and moving to another machine. [deploy/README.md](deploy/README.md) maps the scripts.

- **Uploads** (avatars, server icons) go in the `uploads` volume by default. Set `STORAGE_DRIVER=s3` and the `MINIO_*` settings to use a bucket on any S3-compatible server instead (Garage, SeaweedFS, MinIO).
- **Rate limits** are on in production, in Redis: signed-in requests per account, signed-out ones per address (`API_REQUESTS_PER_ADDRESS` for a campus or an office behind one address), and a named limit for each kind of action. `RATE_LIMITS=off` in `deploy/.env` lifts only the API's ceilings (since 0.10.0 every named limit stays on in production); they're off in development and test unless `RATE_LIMITS=on`. An unset `NODE_ENV` counts as production.

## Roadmap

[ROADMAP.md](ROADMAP.md) says what's coming next.

## For organizations and universities

Slandr Enterprise is a planned edition for organizations and universities, from Candr Software LLC, which makes Slandr: this same core under the same license, with modules of its own that are licensed separately. [The FAQ](https://docs.slandr.dev/faq#how-is-slandr-paid-for) says what it adds.

## Contributing and help

- [CONTRIBUTING.md](CONTRIBUTING.md): how to work on Slandr (setup, checks, conventions) and what you agree to. Every commit is signed off with `git commit -s`; there's no contributor license agreement.
- [SUPPORT.md](SUPPORT.md): where questions, bugs and ideas go. Start with [the docs](https://docs.slandr.dev) and [the FAQ](https://docs.slandr.dev/faq); questions and free help go to [Discussions](https://github.com/slandrhq/slandr/discussions); issues are for bugs.
- [SECURITY.md](SECURITY.md): reporting a security problem, privately.
- [TRADEMARKS.md](TRADEMARKS.md): using the Slandr name and logos.
- [EXTENSION-EXCEPTION.md](EXTENSION-EXCEPTION.md): the added permission for bots, integrations, plugins and themes.

## License

Slandr is free software, under the [GNU Affero General Public License](LICENSE), version 3 only. Releases up to 0.10.2 were offered under version 3 "or (at your option) any later version", and copies of those keep those terms.

Copyright (C) 2026 Eric Gallegos

In short: you can use, study, change and share it. If you share it, or a changed version, it stays under the same license with its source. And if you run a changed version for other people to use over a network, you have to offer those people its source too (section 13). Running it unchanged doesn't ask anything of you.

The fonts served with the app (Newsreader and Public Sans, in `apps/client/public/fonts`) keep their own license, the SIL Open Font License.
