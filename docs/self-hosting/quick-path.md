# The quick path

The shortest way to a running Slandr: a VPS, a domain, and one command. Most of the time it takes is downloading Slandr's images; where they can't be downloaded, it builds them on your machine instead, which takes **15 to 20 minutes** on 2 cores.

## What you need

- **A VPS running Debian or Ubuntu**, with 2 GB of memory or more (4 GB if you'll use voice a lot). [Requirements and sizing](requirements.md) has the rest.
- **A domain** whose **A record** points at the VPS's address. See [A domain and DNS](domain-and-dns.md). No domain yet? See [No domain yet](#no-domain-yet) below.
- **Ports 80 and 443 open** for the website, and **7881/tcp** and **7882/udp** for voice (**3478/udp** too, for [this machine's STUN server](voice.md#the-stun-server-browsers-use): better open; calls connect without it), in your provider's dashboard if it has a firewall there, and in ufw if it's on ([The firewall](requirements.md#the-firewall)).
- **An everyday user with sudo** on the machine, not root. A new VPS often has only root: [Preparing it](requirements.md#preparing-it) shows how to make one.

## The command

Log in as your everyday user and run:

```bash
curl -fsSL https://get.slandr.dev | bash
```

It fetches the newest release of Slandr into `~/slandr`, from Slandr's public repository, and sets it up. get.slandr.dev serves the newest release's `deploy/get.sh` byte for byte: [Read it first, or check it](#read-it-first-or-check-it) gives its SHA-256.

Give the domain on the command line and it asks nothing at all. Anything after the domain goes to `setup.sh` as it is, so every one of [setup's answers](setup.md#every-answer-as-an-option) works here too:

```bash
curl -fsSL https://get.slandr.dev | bash -s -- --domain chat.example.com
curl -fsSL https://get.slandr.dev | SLANDR_TUNNEL_TOKEN=<the tunnel's token> bash -s -- --domain chat.example.com --https tunnel --voice off
```

`--voice off` leaves calls out. With a tunnel, calls need the voice ports open on the machine anyway, or a LiveKit elsewhere: see [Voice](voice.md#here-the-ports).

To answer setup's other questions yourself rather than take its defaults (HTTPS, voice, the backup, the host helper), add `--ask`: `curl -fsSL https://get.slandr.dev | bash -s -- --ask`. Setup then asks at the keyboard what you didn't give.

## From a copy of Slandr

`get.sh` is also in every copy of Slandr, as `deploy/get.sh`. Run from a copy, it fetches nothing: it sets up that copy where it is, and later updates come from wherever the copy came from.

```bash
sudo apt update && sudo apt install -y git        # Debian's image has no git
git clone https://github.com/slandrhq/slandr.git ~/slandr
git -C ~/slandr -c advice.detachedHead=false checkout "$(git -C ~/slandr tag --list 'v*' --sort=-v:refname | grep -E '^v[0-9]+\.[0-9]+\.[0-9]+$' | head -n 1)"   # the newest release
bash ~/slandr/deploy/get.sh --domain chat.example.com
```

It takes the same options as the one line above.

## What it does

It asks one question, the domain, then:

1. from get.slandr.dev, if git is already here (Ubuntu's images have it), looks for the newest release before anything else; without git, that waits until git is installed (step 3). A copy set up where it is looks for nothing;
2. asks for your sudo password once, saying what for, and keeps it fresh until setup is done, so nothing waits for you after the images build;
3. installs git and Docker if they're missing, Docker from its own script at get.docker.com, and stops, changing nothing, if the Docker here is older than 28 ([Updating Docker](requirements.md#updating-docker));
4. sets up the copy it was run from, or, from get.slandr.dev, fetches the newest release into `~/slandr`;
5. runs `deploy/setup.sh` with the defaults: Caddy for HTTPS, voice on this machine, calls sized to it, the nightly backup on, and the [host helper](host-helper.md);
6. downloads the release's images. Where they can't be downloaded (a copy with changes of its own, say), it builds them on the machine instead, 15 to 20 minutes on 2 cores (longer on a Pi), while Docker's output scrolls by.

When it's done it prints the **setup code**. Open your domain and finish first-run setup with it: you become the instance's **Creator**. The last page of first-run setup has **Test from this browser**, which checks that calls reach the machine. Do it: closed voice ports are the commonest fault on a new instance, and nothing on the machine can see them from outside.

## If setup's last lines ask you to run something

Where sudo couldn't be used (you didn't give the password, or the user has no sudo), setup does what it can without it and ends with the commands for the rest. Lines starting with `!` are the ones to act on. You may see:

- `loginctl enable-linger <you>`: the host helper was installed as your own units, which systemd stops when you log out. Without it, **Update now** and the restarts in the Control panel stop working once you log out. Run it (with `sudo` in front if it asks for a password). `deploy/slandr doctor` says so until it's done.
- `sudo ufw allow proto tcp from 172.18.0.0/16 to 172.17.0.1 port 7880,7883 …`: ufw is on, and the containers need this rule to reach LiveKit (the first address is the range Docker gave Slandr's network, `LIVEKIT_PROXY_TRUSTED` in `deploy/.env`; yours may differ). From 0.10.0 it may come with `sudo ufw delete allow proto tcp to 172.17.0.1 port 7880,7883`, which removes the older rule that let anyone reach them.
- `deploy/slandr helper install`: the host helper isn't installed yet.
- `deploy/slandr login-message on`: optional. Each login then says where to finish first-run setup, until it's done.

Then run `deploy/slandr doctor`, which checks it all.

## If it stops

`get.sh` checks what it can before installing anything: the folder, the domain, and, where git is already here, that the source can be read. Setup then checks the machine before writing `deploy/.env`, Docker's version first. Fix what it names and run it again. Both refuse when Slandr is installed on the machine already (Docker holds its data), since a second copy would take that one over, and say where it is and how to update it.

If the images don't build, or the containers don't start, setup says so after Docker's error. By then `deploy/.env` is written, so don't run setup again: fix what the error says, then start Slandr with `deploy/update.sh --no-pull`. `deploy/slandr doctor` and [Troubleshooting](troubleshooting.md) help with the rest.

## Read it first, or check it

The script is short and meant to be read: `less ~/slandr/deploy/get.sh`. To check it's this release's, in `~/slandr/deploy`:

```bash
echo "a185a6536dd41bdcaf8c72e7edd24af08bb3e24f4bfd3b97546271f42d785b03  get.sh" | sha256sum -c -   # get.sh: OK
```

That hash is `deploy/get.sh` in this release. To check it before it runs, download it first, `curl -fsSL https://get.slandr.dev -o get.sh`, check it the same way, and run it from the file with `bash get.sh`. The copy at get.slandr.dev is always the newest release's, so a release that changes the script changes the hash here too.

## From another source

By default `get.sh` fetches from Slandr's public repository on GitHub, over HTTPS, with nothing to sign in to. To fetch from somewhere else, a fork or a mirror, give it one of these:

- **a source of your own** in `SLANDR_REPO`: an HTTPS or SSH address, which uses your keys, or the folder of a git copy, with its release tags.

  ```bash
  SLANDR_REPO=git@github.com:you/slandr.git bash get.sh
  ```

- **a GitHub token**, for a repository on GitHub that needs one to read (a private fork). It's used for that one download, never kept, and forgotten before `setup.sh` runs:

  ```bash
  read -rs SLANDR_TOKEN && export SLANDR_TOKEN   # paste the token and press Enter; nothing shows, and it stays out of your shell's history
  SLANDR_REPO=https://github.com/you/slandr.git bash get.sh
  unset SLANDR_TOKEN
  ```

  The token goes to git in its environment, which needs git 2.31 or later. It's never on a command line, in the address or in the copy's settings.

If the source can't be read, it stops at once and says so, before it asks for sudo where git is already installed (Ubuntu's images have it); without git, sudo comes first, to install it. git never stops to ask for a name or a password. With an SSH address on GitHub, `get.sh` adds GitHub's published host keys to `~/.ssh/known_hosts` if they aren't there, so ssh doesn't ask either; for another SSH host whose key isn't known yet, it says that ssh will ask, so check that host's fingerprint, then type `yes`.

With a token, `deploy/update.sh` can't fetch the next release later: point the copy at an address it can read on its own, as [Where updates come from](updates.md#where-updates-come-from) shows. With a local folder as the source, updates come from that folder too.

**The images.** Slandr's images are public on ghcr.io, so nothing signs in to download them. If ghcr.io asks for a sign-in anyway, `deploy/setup.sh` at the keyboard asks "Sign in now, with your GitHub name and a token that can read packages? (y/n) [n]". Answer `n` and the images are built on the machine. `get.sh` never asks, unless it's run with `--ask`.

Its other settings are `SLANDR_DIR`, where Slandr goes (`~/slandr` by default), `SLANDR_DOMAIN`, the domain, and `SLANDR_ASK=1`, the same as `--ask`.

## No domain yet

Use your machine's address with dashes, at **sslip.io**: for `203.0.113.7`, the domain `203-0-113-7.sslip.io`. sslip.io answers every such name with the address in it, so Caddy gets a real certificate for it. `turn.203-0-113-7.sslip.io` points at the machine too, so setup turns on [TURN on port 443](voice.md#calls-through-strict-networks-turn-on-port-443) and **Test from this browser** tries it.

```bash
curl -fsSL https://get.slandr.dev | bash -s -- --domain 203-0-113-7.sslip.io
```

When your own domain points at the machine, move to it with [Changing the domain](changing-the-domain.md#on-the-machine).

## On Fedora, AlmaLinux and Rocky Linux

On **Fedora** it installs with `dnf`. On **AlmaLinux, Rocky Linux and RHEL**, Docker's install script refuses the distribution, so the script prints the recipe from [Requirements and sizing](requirements.md#on-almalinux-or-rocky-linux) and stops. Install Docker that way, then run it again.

## Next

- [Email](email.md), so people can reset their own passwords. It's optional.
- [Backups](backups.md): the nightly one is on already; set up a copy off the machine.
- [Voice](voice.md), if calls don't connect, and [TURN on port 443](voice.md#calls-through-strict-networks-turn-on-port-443) for people on school and office networks.
- [Troubleshooting](troubleshooting.md), when something's off: start with `deploy/slandr doctor`.
