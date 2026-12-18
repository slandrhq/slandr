# The host helper

Updating, restarting a service, `deploy/slandr doctor`'s checks and another container's log need the machine itself, which the server never gets: no Docker socket, no way out of its container. The **host helper** lets the Creator ask for them from the Control panel anyway. It's `deploy/helper.sh`, started by systemd as you when the server leaves a signed request, doing only what's on its short list.

What it does, what it never does, its limits and what happens if the server were taken over: [The host helper](../admins/host-helper.md). This page is installing it and how it sits on the machine.

## Installing it

`setup.sh` offers it at the keyboard, yes by default, and installs it without a question where it can: as root, or with sudo that needs no password ([Setting up](setup.md#every-answer-as-an-option)). `--helper off` skips it. The first `deploy/update.sh` you run at the keyboard after updating to 0.9.18 offers it once. Or any time:

```bash
deploy/slandr helper install     # two systemd units, as root (sudo asks once); then it tries the helper the whole way
deploy/slandr helper status      # installed and watching, when it last answered, what it did last
deploy/slandr helper ping        # try it the whole way through, without the server
deploy/slandr helper run         # handle what's waiting now, by hand
deploy/slandr helper uninstall
```

Run it as yourself, not with `sudo`: it refuses, because the helper runs as whoever installs it, and asks for sudo itself. It needs systemd, and Slandr in a folder whose path has no spaces.

`install` writes two units:

- `slandr-helper.path`, which watches `deploy/helper/inbox`;
- `slandr-helper.service`, a oneshot that runs `deploy/helper.sh run` as you, with a two-hour limit, no limit on how often it starts, a read-only `/usr` and `/etc`, and no new privileges unless Docker is the snap, whose launcher needs them.

Nothing runs in between, and nothing listens on the network. If `helper status` says the path unit failed, it gives the two `systemctl` commands that start it again. `uninstall` leaves `deploy/helper/state`, the helper's log.

**Without sudo,** `deploy/slandr helper install --user` makes them your own units. They need `loginctl enable-linger` to run while you're logged out, and you must be uid 1000, the server's user. `helper install --user` turns that on where it needs no password; otherwise it gives the command, and `deploy/slandr doctor` and `helper status` say so until it's on.

`deploy/.env` keeps the answer as `HOST_HELPER=on` or `off`, so neither script asks again. `HOST_HELPER=off` also tells the server there's no helper to ask.

## The folders, and who can reach them

Only the server mounts the helper's folders. The backup service, which reads the rest of `deploy/`, gets an empty, read-only folder in their place.

- **When you're uid 1000**, the server's user, as on most machines: the inbox and the outbox are yours alone (0700).
- **Otherwise** they're shared with the server's group, 1000, and nobody else: the inbox 2770, the outbox 2750, read-only for the server.
- `deploy/helper/state` is yours alone (0700).

The folders' modes keep out noise; the signature is what keeps out a forged request, from another account on the machine or from any other container. The helper also takes requests only from files owned by you or by uid 1000. With rootless Docker or Docker's `userns-remap`, the server's files belong to another uid on the machine, so every request is refused, logged as `owner`, and the helper can't be used there yet.

## A request

The server writes `deploy/helper/inbox/<id>.req`, mode 0644, with no secret in it:

```
v=1
id=6f1c…                    the job's id, a UUID (also the file's name)
op=restart                  ping, doctor, logs, restart, check-release, update, set-domain or report
service=livekit             logs and restart: a short lowercase name the helper checks against compose config --services
by=…                        who asked
expires=1792000000          five minutes on
mac=…                       HMAC-SHA256 (hex) of the lines above, under HKDF-SHA256(BETTER_AUTH_SECRET, "slandr host helper")
```

`logs` also takes `lines=`, 1 to 500; `update` takes `version=`, like `0.9.19`; and `set-domain` takes `domain=`, like `chat.example.com`.

The helper reads it with bash alone: no `eval`, every expansion quoted, its own `PATH`. It computes the signature with bash's `printf` and `sha256sum`, so the key is never on a command line, and answers in `deploy/helper/outbox`, which the server mounts read-only. [How a request is checked](../admins/host-helper.md#how-a-request-is-checked) lists everything it refuses.

## Where there's none

A one-click platform runs no units of yours, and keeps restarting and updating to the platform; the server still restarts itself. A machine without systemd keeps all of this on the command line: `deploy/slandr restart`, `deploy/slandr doctor`, `deploy/slandr logs`, `deploy/slandr update`.
