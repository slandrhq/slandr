#!/usr/bin/env bash
# Slandr's one-line installer (0.9.18), for a fresh Debian or Ubuntu machine:
#   curl -fsSL https://get.slandr.dev | bash
#   bash ~/slandr/deploy/get.sh --domain chat.example.com    (from a copy)
# It installs git and Docker if they're missing, fetches the newest release of
# Slandr into ~/slandr and runs deploy/setup.sh, asking only for the domain
# (with --ask, setup asks its other questions too, at the keyboard: 0.9.19).
# Run from a copy of Slandr (its own deploy/get.sh), it sets up that copy
# where it is instead, fetching nothing. Anything after -- goes to setup.sh as
# it is (deploy/setup.sh --help lists every answer it takes), and so do its
# SLANDR_* settings. sudo is asked for once, at the start.
#
# Read it before you run it; docs/self-hosting/quick-path.md gives its SHA-256 to check it by.
#
# Settings:
#   SLANDR_REPO    where to fetch Slandr from: a git URL (an SSH one uses your
#                  keys), or a git copy's folder, with its release tags
#                  (default: https://github.com/slandrhq/slandr.git)
#   SLANDR_TOKEN   a GitHub token, for an https://github.com/ SLANDR_REPO that
#                  needs one to read (a private fork); used for this download
#                  only, never kept (git 2.31 or later)
#   SLANDR_DIR     where Slandr goes (default: ~/slandr)
#   SLANDR_DOMAIN  the domain, so nothing is asked at all
#   SLANDR_ASK     1: setup asks its questions at the keyboard, as --ask does
set -euo pipefail

# Everything is in functions, called on the last line: a download cut off partway runs nothing.

say() { printf '%s\n' "$*"; }
die() { printf 'Error: %s\n' "$*" >&2; exit 1; }

# As root: itself when it is root, otherwise through sudo (which asks for your password at the keyboard).
as_root() {
  if [ "$(id -u)" = 0 ]; then "$@"
  elif command -v sudo >/dev/null; then sudo "$@"
  else die "This needs root for installing packages, and sudo isn't here. Run it as root, or install sudo."; fi
}

# This machine's family, from /etc/os-release: debian (Debian, Ubuntu, Raspberry Pi OS), fedora, rhel (AlmaLinux,
# Rocky Linux, RHEL, CentOS) or other.
os_family() {
  local id='' like=''
  if [ -r /etc/os-release ]; then
    # shellcheck source=/dev/null
    id=$(. /etc/os-release && printf '%s' "${ID:-}")
    # shellcheck source=/dev/null
    like=$(. /etc/os-release && printf '%s' "${ID_LIKE:-}")
  fi
  case " $id $like " in
    *' fedora '*) [ "$id" = fedora ] && printf fedora || printf rhel ;;
    *' debian '*|*' ubuntu '*) printf debian ;;
    *' rhel '*|*' centos '*) printf rhel ;;
    *) printf other ;;
  esac
}

# git, and curl for Docker's installer (which this machine has, having run this).
need_git() {
  command -v git >/dev/null && return 0
  say "Installing git…"
  case $(os_family) in
    debian) as_root apt-get update -qq && as_root env DEBIAN_FRONTEND=noninteractive apt-get install -y -qq git ca-certificates >/dev/null ;;
    fedora|rhel) as_root dnf install -y -q git ;;
    *) die "Install git, then run this again." ;;
  esac
}

# Docker from its own install script, on the families it supports; on the RHEL family it refuses, so the guide's
# recipe is printed instead.
need_docker() {
  local why
  if ! command -v docker >/dev/null || ! docker compose version >/dev/null 2>&1; then
    case $(os_family) in
      debian|fedora)
        say "Installing Docker, with its own install script (get.docker.com)…"
        curl -fsSL https://get.docker.com | as_root sh
        ;;
      rhel)
        say "Docker's install script doesn't support AlmaLinux, Rocky Linux or RHEL. Install Docker from its repository,"
        say "as docs/self-hosting/requirements.md says for them, then run this again:"
        say ""
        say "  sudo dnf install -y dnf-plugins-core"
        say "  sudo dnf config-manager --add-repo https://download.docker.com/linux/centos/docker-ce.repo"
        say "  sudo dnf install -y docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin"
        say "  sudo systemctl enable --now docker"
        say ""
        say "(On a cloud image whose Docker won't start with \"RULE_APPEND failed\", the guide gives two more lines.)"
        exit 1
        ;;
      *) die "Docker isn't installed, and this doesn't know how to install it here. Install Docker and Docker Compose v2 (docs.docker.com), then run this again." ;;
    esac
    command -v docker >/dev/null || die "Docker's install script finished, but there's no docker command."
  fi
  docker_access
  # Docker's version, before anything is fetched (1.0.0): Docker's script installs its newest, so this only stops a
  # Docker that was here already. One that couldn't be read goes on: setup asks again
  why=$(docker_version_refusal)
  [ -z "$why" ] || die "$why Then run this again."
}

# Slandr's floor for Docker (1.0.0), and how its version is read and told: deploy/lib.sh's, copied here (this script
# runs before there's a copy of lib.sh to read). templates.test.sh keeps the floors the same, setup.test.sh the verdicts.
DOCKER_FLOOR=28
# The daemon's version (docker version's Server.Version), or nothing; through sg when the docker group was only just
# given (docker_access).
docker_server_version() {
  if [ -n "$via_sg" ]; then timeout 20 sg docker -c "docker version -f '{{.Server.Version}}'" 2>/dev/null < /dev/null | head -n 1 || true
  else timeout 20 docker version -f '{{.Server.Version}}' 2>/dev/null < /dev/null | head -n 1 || true; fi
}
docker_major_of() {
  [[ ${1:-} =~ ^([0-9]{1,6})\.[0-9]{1,6}([^0-9]|$) ]] || return 0
  [ "$((10#${BASH_REMATCH[1]}))" -gt 0 ] || return 0
  printf '%s' "$((10#${BASH_REMATCH[1]}))"
}
docker_update_words() {
  local guide='docs/self-hosting/requirements.md#updating-docker'
  if [[ $(dpkg-query -W -f='${Status}' docker-ce 2>/dev/null) == *' ok installed' ]]; then
    printf '%s' 'sudo apt-get update && sudo apt-get install --only-upgrade docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin'
  elif rpm -q docker-ce > /dev/null 2>&1; then
    printf '%s' 'sudo dnf upgrade docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin'
  elif snap list docker > /dev/null 2>&1; then
    printf '%s' "sudo snap refresh docker (if it's still older than $DOCKER_FLOOR after that, Docker's own packages: $guide)"
  elif [[ $(dpkg-query -W -f='${Status}' docker.io 2>/dev/null) == *' ok installed' ]]; then
    printf '%s' "this is your distribution's own Docker (docker.io), older than Docker's own packages; $guide says how to swap it for them"
  elif rpm -q moby-engine > /dev/null 2>&1; then
    printf '%s' "this is your distribution's own Docker (moby-engine), older than Docker's own packages; $guide says how to swap it for them"
  else
    printf '%s' "$guide says how"
  fi
}
docker_version_refusal() {
  local v=${1-$(docker_server_version)} major
  major=$(docker_major_of "$v")
  [ -n "$major" ] && [ "$major" -lt "$DOCKER_FLOOR" ] || return 0
  v=${v//[^0-9A-Za-z.+~_-]/}
  printf '%s' "Docker ${v:0:40} is on this machine, and from 1.0.0 Slandr needs Docker $DOCKER_FLOOR or newer: it keeps the machine itself off Postgres and Redis's network and the tunnel's with a setting older Docker refuses or ignores. Update Docker first: $(docker_update_words). Docker restarts as it updates, and Slandr's containers with it."
}

# Whether sudo can be used here: as root, with sudo that needs no password, or with a keyboard to type one at.
can_sudo() { [ "$(id -u)" = 0 ] || sudo -n true 2>/dev/null || { command -v sudo >/dev/null && { : < /dev/tty; } 2>/dev/null; }; }

# Docker reachable by this user: as root, or already (in the docker group with it active, or rootless Docker); or in
# the docker group from now on, used for setup through sg, since this login doesn't have the group yet. Sets via_sg.
docker_access() {
  local me
  via_sg=
  [ "$(id -u)" = 0 ] && return 0
  docker info >/dev/null 2>&1 && return 0
  me=$(id -un)
  if ! getent group docker | cut -d: -f4 | tr ',' '\n' | grep -qx -- "$me"; then
    can_sudo || die "Docker is installed, but you ($me) aren't in the docker group, and adding you needs sudo's password. Run: sudo usermod -aG docker $me, log out and back in, then run this again."
    say "Adding you ($me) to the docker group, so you can run Slandr's containers…"
    as_root usermod -aG docker "$me"
  fi
  command -v sg >/dev/null \
    || die "You're in the docker group from your next login (this one can't use it: there's no sg here). Log out and back in, then run this again."
  via_sg=1
}

# A release's tag: v and three numbers (setup's and the helper's own pattern).
RELEASE_TAG_RE='^v(0|[1-9][0-9]{0,3})\.(0|[1-9][0-9]{0,4})\.(0|[1-9][0-9]{0,5})$'

# The newest release tag in git ls-remote's listing on standard input, newest by version, or nothing.
newest_tag() { sed -n 's|.*refs/tags/||p' | grep -E "$RELEASE_TAG_RE" | sort -V | tail -n 1 || true; }

# Whether a folder holds a copy of Slandr: its scripts and its package.json.
is_copy() { [ -f "$1/deploy/setup.sh" ] && [ -f "$1/deploy/lib.sh" ] && [ -f "$1/package.json" ]; }

# The copy of Slandr this script is part of, when it was run from one (bash ~/slandr/deploy/get.sh), or nothing (run
# from standard input, curl … | bash, or from a file of its own).
own_copy() {
  local src=${BASH_SOURCE[0]:-} d
  [ -f "$src" ] || return 0
  d=$(cd "$(dirname "$src")/.." 2>/dev/null && pwd) || return 0
  [ "$d/deploy/get.sh" -ef "$src" ] && is_copy "$d" && printf '%s' "$d"
  return 0
}

# git with the token's header (header, when there's a token) in its environment alone: exported in a subshell, so
# nothing else this starts has it, and on no command line; and for GitHub's own address only, so a redirect elsewhere
# never carries it.
# With an SSH source on GitHub (ssh_batch), ssh runs with BatchMode, so it never waits for an answer: its host keys
# are known (ssh_known_host), and a key that isn't accepted fails at once. Added to the ssh command git would use (the
# user's GIT_SSH_COMMAND or core.sshCommand, or ssh).
header='' ssh_batch=''
src_git() {
  (
    [ -z "$header" ] || export GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=http.https://github.com/.extraHeader GIT_CONFIG_VALUE_0="$header"
    if [ -n "$ssh_batch" ]; then
      GIT_SSH_COMMAND="${GIT_SSH_COMMAND:-$(git config --get core.sshCommand 2>/dev/null || echo ssh)} -o BatchMode=yes"
      export GIT_SSH_COMMAND
    fi
    exec git "$@"
  )
}

# GitHub's SSH host keys as it publishes them (docs.github.com, "GitHub's SSH key fingerprints", and api.github.com/meta;
# checked 2026-10-21): SHA256:+DiY3wvvV6TuJJhbpZisF/zLDA0zPMSvHdkr4UvCOqU (ED25519),
# SHA256:p2QAMXNIC1TJYWeIOttrVc98/R1BUFWu3/LiyKgUfQM (ECDSA), SHA256:uNiVztksCsDhcc0u9e8BujQXVUpKZIDTMczCvj3tD2s (RSA).
GITHUB_HOST_KEYS='github.com ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIOMqqnkVzrm0SdG6UOoqKLsabgH5C9okWi0dh2l9GKJl
github.com ecdsa-sha2-nistp256 AAAAE2VjZHNhLXNoYTItbmlzdHAyNTYAAAAIbmlzdHAyNTYAAABBBEmKSENjQEezOmxkZMy7opKgwFB9nkt5YRrYMjNuG5N87uRgg6CLrbo5wAdT/y6v0mKV0U2w0WZ2YB/++Tpockg=
github.com ssh-rsa AAAAB3NzaC1yc2EAAAADAQABAAABgQCj7ndNxQowgcQnjshcLrqPEiiphnt+VTTvDP6mHBL9j1aNUkY4Ue1gvwnGLVlOhGeYrnZaMgRK6+PKCUXaDbC7qtbW8gIkhL7aGCsOr/C56SJMy/BCZfxd1nWzAOxSDPgVsmerOBYfNqltV9/hWCqBywINIR+5dIg6JTJ72pcEpEjcYgXkE2YEFXV1JHnsKgbLWNlhScqb2UmyRkQyytRLtL+38TGxkxCflmO+5Z8CSSNY7GidjMIZ7Q4zMjA2n1nGrlTDkzwDCsw+wqFPGQA179cnfGWOWRVruj16z6XyvxvjJwbz0wQZ75XK5tKSb7FNyeIEs4TT4jk+S4dhPeAUC5y+bDYirYgM4GC7uEnztnZyaVWQ7B381AK4Qdrwt51ZqExKbQpTUNn+EjqoTwvqNj4kqx5QUCI0ThS/YkOxJCXmPUWZbhjpCg56i+2aB6CmK2JGhn57K5mj0MNdBXA4/WnwH6XoPWJzK5Nyu2zB3nAZp+S5hpQs+p1vN1/wsjk='

# The host of an SSH source (user@host:path, ssh://[user@]host[:port]/path), or nothing.
ssh_host() {
  local r=$1
  case $r in
    ssh://*) r=${r#ssh://}; r=${r%%/*}; r=${r##*@}; r=${r%%:*} ;;
    *://*) return 0 ;;
    *:*) r=${r%%:*}; r=${r##*@} ;;
    *) return 0 ;;
  esac
  printf '%s' "$r"
}

# Before an SSH source is read, so ssh's "Are you sure you want to continue connecting" never waits unexplained: for
# github.com, its published host keys added to ~/.ssh/known_hosts when that has none for it, and BatchMode on; for any
# other host whose key isn't known here, a line saying ssh will ask, and what to check first.
ssh_known_host() {
  local host kh=$HOME/.ssh/known_hosts
  is_local "$1" && return 0
  host=$(ssh_host "$1")
  [ -n "$host" ] || return 0
  if [ "$host" = github.com ]; then
    if ! host_known "$host" "$kh"; then
      ( umask 077; mkdir -p "$HOME/.ssh" && printf '%s\n' "$GITHUB_HOST_KEYS" >> "$kh" ) \
        || die "Couldn't add GitHub's host keys to $kh."
      say "Added GitHub's published SSH host keys to $kh (ED25519 SHA256:+DiY3wvvV6TuJJhbpZisF/zLDA0zPMSvHdkr4UvCOqU), so ssh has nothing to ask."
    fi
    ssh_batch=1
  elif ! host_known "$host" "$kh"; then
    say "ssh will ask you to confirm $host's host key: check its fingerprint with whoever runs $host, then type yes."
  fi
}
host_known() { # host, known_hosts file
  { command -v ssh-keygen >/dev/null && ssh-keygen -F "$1" -f "$2" >/dev/null 2>&1; } || grep -qsE "^([^ ]*,)?$1[ ,]" "$2"
}

# The line of git's output that says why it couldn't read a source: ssh's or the server's own words first (Permission
# denied (publickey), an unknown host key, a repository not found), then git's first fatal line, then its first line.
git_reason() {
  local out line
  out=$(grep -vE '^[0-9a-f]{40}[[:space:]]' | grep . || true)
  line=$(grep -m1 -E 'Permission denied|Host key verification failed|REMOTE HOST IDENTIFICATION HAS CHANGED|Repository not found|Could not resolve hostname|terminal prompts disabled|does not appear to be a git repository|Connection refused|Connection timed out|No route to host' <<<"$out" || true)
  [ -n "$line" ] || line=$(grep -m1 '^fatal:' <<<"$out" || true)
  [ -n "$line" ] || line=$(head -n 1 <<<"$out")
  printf '%s' "$line"
}

# A local folder for SLANDR_REPO: a path, not an address (git's own rule: an address has :// or host: before any /).
is_local() { case $1 in *://*) return 1 ;; /*|./*|../*|~*) return 0 ;; *:*) return 1 ;; *) return 0 ;; esac; }

# sudo, asked for once at the start, while someone is surely at the keyboard, and kept fresh until setup is done: what
# needs it at the end (the host helper's systemd units, the firewall rule for voice, the login message) is then done
# rather than left as commands to run by hand, however long the images take to build. Nothing at all as root, or with
# no sudo, or with nobody at a keyboard to ask (sudo that needs no password is used as it is).
# Asked only when something needs it: installing git or Docker, adding you to the docker group, or what setup does at
# the end (the helper's units where systemd runs and the helper isn't turned off, ufw's rule where ufw is on and voice
# may be here, the login message), unless nothing is started (--no-start). sudo_asked: the password was typed here,
# so its cache is cleared again at the end (sudo -k).
sudo_keeper='' sudo_asked=''
in_docker_group() { getent group docker | cut -d: -f4 | tr ',' '\n' | grep -qx -- "$(id -un)"; }
sudo_needed_now() {
  ! command -v git >/dev/null || ! command -v docker >/dev/null || ! docker compose version >/dev/null 2>&1 \
    || { ! docker info >/dev/null 2>&1 && ! in_docker_group; }
}
sudo_needed_later() { # setup's arguments
  local a prev='' helper=${SLANDR_HELPER:-} voice=${SLANDR_VOICE:-} start=1
  case ${SLANDR_NO_START:-} in ''|0|no|off|false) ;; *) start= ;; esac
  for a in "$@"; do
    case $prev:$a in
      --helper:*) helper=$a ;; --voice:*) voice=$a ;;
    esac
    case $a in --helper=*) helper=${a#*=} ;; --voice=*) voice=${a#*=} ;; --no-start) start= ;; esac
    prev=$a
  done
  [ -n "$start" ] || return 1
  { [ "$helper" != off ] && [ -d /run/systemd/system ]; } && return 0
  [ "$voice" != off ] && command -v ufw >/dev/null && grep -qs '^ENABLED=yes' /etc/ufw/ufw.conf
}
use_sudo_early() { # setup's arguments
  local now=''
  [ "$(id -u)" != 0 ] && command -v sudo >/dev/null || return 0
  if sudo_needed_now; then now=1; elif ! sudo_needed_later "$@"; then return 0; fi
  if ! sudo -n true 2>/dev/null; then
    { : < /dev/tty; } 2>/dev/null || return 0
    say "Setting up uses sudo: to install git and Docker where they're missing, and at the end for the host helper's"
    say "systemd units, the firewall rule voice needs and the login message. sudo asks for your password once, now,"
    say "and it's kept fresh until setup is done, so nothing waits for you after Slandr's images build."
    if ! sudo -v < /dev/tty; then
      [ -z "$now" ] || die "Without sudo, git and Docker can't be installed here (or you added to the docker group). Run this again and give your password, or install them first: docs/self-hosting/requirements.md (Preparing it)."
      say "Without sudo, setup ends with the commands for you to run by hand."
      return 0
    fi
    sudo_asked=1
  fi
  # Refreshed in the background every minute, while this runs (sudo's cache lasts 15 minutes; a build takes about as long)
  ( while sleep 60; do kill -0 "$$" 2>/dev/null || exit 0; sudo -n -v 2>/dev/null || exit 0; done ) > /dev/null 2>&1 < /dev/null &
  sudo_keeper=$!
}

# What get.sh leaves behind when it ends, however it ends: the file that carried setup's arguments, the sudo keeper.
argfile=
cleanup() {
  [ -z "$argfile" ] || rm -f -- "$argfile"
  [ -z "$sudo_keeper" ] || kill "$sudo_keeper" 2>/dev/null || true
  [ -z "$sudo_asked" ] || sudo -k 2>/dev/null || true
}

# Another install of Slandr on this machine (0.9.18; lib.sh's existing_install, which setup.sh asks too): compose.yml
# names Compose's project slandr, so a second copy would take over that instance's containers and data. Asked only of a
# Docker this user can reach already. Prints why to stop, or fails when there's none.
existing_install() { # this copy's deploy/ folder
  local here=$1 project=${COMPOSE_PROJECT_NAME:-slandr} where
  command -v docker >/dev/null && docker info >/dev/null 2>&1 || return 1
  [ -n "$(docker volume ls -q --filter "label=com.docker.compose.project=$project" 2>/dev/null)" ] || return 1
  where=$(docker ps -a --filter "label=com.docker.compose.project=$project" --format '{{.Label "com.docker.compose.project.working_dir"}}' 2>/dev/null | grep . | head -n 1 || true)
  if [ -n "$where" ] && [ -e "$here" ] && [ "$where" -ef "$here" ]; then
    printf '%s' "This copy was set up before: its data is still in Docker's volumes, but deploy/.env, whose secrets open it, is gone. Put it back from a backup (cp deploy/backups/<time>/env deploy/.env), then start it: deploy/update.sh --no-pull. To start over and lose that data: docker compose -f deploy/compose.yml down -v, then run this again."
  elif [ -n "$where" ]; then
    printf '%s' "Slandr is already installed on this machine, in ${where%/deploy} (Docker's project $project), and a second copy set up here would take over its containers and data. To update it: $where/slandr update; to check it: $where/slandr doctor."
  else
    printf '%s' "Slandr's data from an earlier install is still in Docker's volumes on this machine (project $project), without its containers, and a new install couldn't open its database. Set that install up again with its deploy/.env (from its backup), or, to lose that data: docker volume rm \$(docker volume ls -q --filter label=com.docker.compose.project=$project)"
  fi
}

# setup.sh's own check of a domain (a name with a dot, letters, digits, dots and dashes), after taking off https:// and
# a path, by bytes
clean_domain() { local d=${1#http://}; d=${d#https://}; printf '%s' "${d%%/*}"; }
good_domain() { [[ $1 =~ ^[A-Za-z0-9]([A-Za-z0-9.-]*[A-Za-z0-9])?$ && $1 == *.* ]]; }

# The source read (not when setting up a copy in place): the token's header, whether it answers, and its newest release
# (tag). Called from main, whose settings it reads and sets (bash's locals are seen by what a function calls).
read_source() {
  [ -z "$in_place" ] || return 0
  # A token for a repository that needs one, over HTTPS: a header for this download only, in git's settings from the
  # environment (git 2.31 or later; other users can't read a process's environment, as they can a command line) of
  # the two git commands that fetch (src_git), never in the URL, the copy's settings or anything else started here
  if [ -n "$token" ]; then
    [[ $repo == https://github.com/* ]] || die "SLANDR_TOKEN is a GitHub token: it works with an https://github.com/ SLANDR_REPO only (the default)."
    local v v_major v_minor
    v=$(git version | sed -n 's/^git version \([0-9]*\)\.\([0-9]*\).*/\1 \2/p')
    read -r v_major v_minor <<<"${v:-0 0}"
    [ "$v_major" -gt 2 ] || { [ "$v_major" -eq 2 ] && [ "$v_minor" -ge 31 ]; } \
      || die "This git ($(git version)) is older than 2.31, which SLANDR_TOKEN needs. Use SLANDR_REPO with an SSH address (docs/self-hosting/quick-path.md, From another source), or a newer git."
    header="Authorization: Basic $(printf 'x-access-token:%s' "$token" | base64 | tr -d '\n')"
  fi
  # The source read before Docker is installed: whether it answers, and its newest release
  ssh_known_host "$repo"
  say "Looking for the newest release at $repo…"
  rc=0
  listing=$(src_git ls-remote --tags --refs -- "$repo" 'v*' 2>&1 < /dev/null) || rc=$?
  if [ "$rc" != 0 ]; then
    why=$(git_reason <<<"$listing")
    why=${why:+ (git said: ${why:0:200})}
    if [ -z "$token" ] && [[ $repo == https://github.com/* ]]; then
      die "Slandr's repository can't be read at $repo$why. Check that this machine reaches github.com over HTTPS. For a repository that needs a sign-in, give a token that can read it (SLANDR_TOKEN), or an SSH address with a key that can (SLANDR_REPO): docs/self-hosting/quick-path.md says how."
    elif [ -n "$token" ]; then
      die "The token couldn't read $repo$why. It needs read access to the repository's contents (docs/self-hosting/quick-path.md)."
    elif ! is_local "$repo" && [[ $repo != http://* && $repo != https://* ]]; then
      die "Couldn't read $repo over SSH$why. Check that a key of yours can read it, and that ssh uses it: ssh-agent, ~/.ssh/config, or GIT_SSH_COMMAND=\"ssh -i ~/.ssh/<your key>\" (docs/self-hosting/quick-path.md, From another source)."
    fi
    die "Couldn't read $repo$why."
  fi
  tag=$(newest_tag <<<"$listing")
  if [ -z "$tag" ]; then
    is_local "$repo" && is_copy "$repo" \
      && die "No release found at $repo (no tag like v1.2.3). A git clone has them; or set that copy up where it is: bash $repo/deploy/get.sh"
    die "No release found at $repo (no tag like v1.2.3)."
  fi
}

usage() {
  sed -n '2,24p' "${BASH_SOURCE[0]}" 2>/dev/null | sed 's/^# \{0,1\}//' | grep . \
    || say "Slandr's one-line installer: curl -fsSL https://get.slandr.dev | bash -s -- --domain chat.example.com [setup.sh's options]"
}

main() {
  local repo=${SLANDR_REPO:-https://github.com/slandrhq/slandr.git} given_repo=${SLANDR_REPO:-} given_dir=${SLANDR_DIR:-}
  local home dir domain=${SLANDR_DOMAIN:-} tag arg token=${SLANDR_TOKEN:-} in_place='' self listing rc why branch used_token='' ask=''
  local -a setup=() run=()
  # Every check below by bytes, whatever this machine's language
  export LC_ALL=C
  # The token, if any, held here alone: nothing this starts (Docker's installer, sudo, setup) gets it
  unset SLANDR_TOKEN
  trap cleanup EXIT

  case ${SLANDR_ASK:-} in ''|0|no|off|false) ;; *) ask=1 ;; esac
  # setup.sh's --domain counts as the domain; --ask is get.sh's own; everything else is passed on
  while [ $# -gt 0 ]; do
    arg=$1; shift
    case $arg in
      -h|--help) usage; exit 0 ;;
      --ask) ask=1 ;;
      --domain) [ $# -gt 0 ] || die "--domain needs a value"; domain=$1; shift ;;
      --domain=*) domain=${arg#*=} ;;
      *) setup+=("$arg") ;;
    esac
  done
  [ "$(uname -s)" = Linux ] || die "Slandr runs on Linux (a VPS or a Raspberry Pi)."
  # --ask: setup's questions are answered at the keyboard, so there must be one (the script itself may arrive on standard input)
  [ -z "$ask" ] || { : < /dev/tty; } 2>/dev/null \
    || die "--ask has setup ask its questions at the keyboard, and there's none here. Run it in a terminal, or without --ask (setup then takes its defaults)."

  # Where it goes: the copy this was run from, when it was run from one and no other source or folder was named;
  # otherwise ~/slandr, with HOME from the system's list when it's unset (cloud-init's runcmd)
  home=${HOME:-$(getent passwd "$(id -u)" | cut -d: -f6)}
  [ -n "$home" ] || die "HOME isn't set, and this user's home folder can't be found (getent passwd). Set HOME, then run this again."
  export HOME=$home
  self=$(own_copy)
  if [ -n "$self" ] && [ -z "$given_repo" ] && [ -z "$given_dir" ]; then dir=$self; in_place=1
  else dir=${given_dir:-$home/slandr}; fi
  case $repo in -*) die "SLANDR_REPO can't start with a dash: $repo" ;; esac
  case $dir in -*) die "SLANDR_DIR can't start with a dash: $dir" ;; esac

  # The folder, before anything is asked: new or empty (fetched into), or a copy of Slandr not set up yet when no source
  # was named (set up where it is: cloned there by hand, as docs/self-hosting/setup.md does)
  # A copy that's set up already (deploy/.env) is never set up again, whichever way it was found
  if is_copy "$dir" && [ -f "$dir/deploy/.env" ]; then
    die "Slandr is installed in $dir already (it has deploy/.env). To update it: $dir/deploy/slandr update; to check it: $dir/deploy/slandr doctor. If its first start failed (the images didn't build, say), fix that, then start it: $dir/deploy/update.sh --no-pull."
  fi
  if [ -z "$in_place" ] && [ -e "$dir" ] && [ -n "$(ls -A "$dir" 2>/dev/null)" ]; then
    if [ -z "$given_repo" ] && is_copy "$dir"; then in_place=1
    elif is_copy "$dir"; then die "$dir already holds a copy of Slandr. Set that one up (bash $dir/deploy/get.sh), or set SLANDR_DIR to another folder to fetch into."
    else die "$dir already exists, and isn't a copy of Slandr. Set SLANDR_DIR to another folder."; fi
  fi
  # Another install on this machine already, which this copy would take over
  if why=$(existing_install "$dir/deploy"); then die "$why"; fi
  # A local folder as the source, before anything is installed: a git copy, with its history (git ls-remote reads its tags)
  if [ -z "$in_place" ] && [ -n "$given_repo" ] && is_local "$repo"; then
    [ -d "$repo" ] || die "SLANDR_REPO is $repo, and there's no folder there."
    if [ ! -e "$repo/.git" ] && [ ! -f "$repo/HEAD" ]; then
      is_copy "$repo" && die "$repo is a copy of Slandr without git's history (unpacked from an archive, say), so it has no releases to fetch. Set it up where it is instead: bash $repo/deploy/get.sh"
      die "$repo isn't a git repository (no .git in it)."
    fi
  fi

  # The domain is the one question: asked at the keyboard (the script itself arrives on standard input), unless given;
  # checked before anything is installed or fetched
  if [ -z "$domain" ]; then
    if { : < /dev/tty; } 2>/dev/null; then
      read -r -p "Domain people will open (for example chat.example.com): " domain < /dev/tty \
        || { say ""; die "No domain given (the question was closed). Run it again, or with: bash -s -- --domain chat.example.com"; }
    fi
    [ -n "$domain" ] || die "No domain given. Run it with --domain: curl -fsSL https://get.slandr.dev | bash -s -- --domain chat.example.com, or bash deploy/get.sh --domain chat.example.com in a copy."
  fi
  domain=$(clean_domain "$domain")
  good_domain "$domain" || die "\"$domain\" doesn't look like a domain name (for example chat.example.com)."

  # git never asks for a name or a password here: nobody may be there to answer, and GitHub refuses passwords anyway
  export GIT_TERMINAL_PROMPT=0 GCM_INTERACTIVE=never
  # The source read before sudo is asked for, when git is here to read it (Ubuntu's images have it), so a run without a
  # way in stops before the password; otherwise git is installed first
  if command -v git >/dev/null; then
    read_source
    use_sudo_early "${setup[@]}"
  else
    use_sudo_early "${setup[@]}"
    need_git
    read_source
  fi

  need_docker

  if [ -z "$in_place" ]; then
    say "Fetching Slandr ${tag#v} into $dir…"
    src_git -c advice.detachedHead=false clone -q --branch "$tag" -- "$repo" "$dir" < /dev/null
  else
    # As it is: a release checked out, a branch, or files without git's history (which can't fetch updates)
    tag=$(git -C "$dir" describe --exact-match --tags HEAD 2>/dev/null || true)
    branch=$(git -C "$dir" symbolic-ref -q --short HEAD 2>/dev/null || true)
    if [[ $tag =~ $RELEASE_TAG_RE ]]; then say "Setting up Slandr ${tag#v}, the copy in $dir…"
    elif [ -n "$branch" ]; then
      say "Setting up the copy in $dir. It follows $branch, not a release, so deploy/slandr update will pull $branch."
      tag=$(git -C "$dir" tag --list 'v*' 2>/dev/null | grep -E "$RELEASE_TAG_RE" | sort -V | tail -n 1 || true)
      [ -z "$tag" ] || say "(For the newest release instead, first: git -C $dir checkout $tag)"
    elif [ -e "$dir/.git" ]; then say "Setting up the copy in $dir, as it's checked out…"
    else say "Setting up the copy in $dir. It has no git history, so it can't fetch updates until it has (docs/self-hosting/updates.md)."; fi
  fi
  [ -n "$in_place" ] || [ -z "$token" ] || used_token=1
  unset token header GIT_TERMINAL_PROMPT GCM_INTERACTIVE

  # The rest is setup's: asking nothing more, with the domain; or, with --ask, asking what it wasn't given, its
  # questions answered at the keyboard (the terminal, as this script may have come on standard input). Through sg when
  # the docker group was only just given (this login doesn't have it yet): sg hands its command to sh, so the arguments
  # go through a file of this user's, written by bash and read back by bash, whatever they hold. SLANDR_FROM_GET: setup
  # never sends you back here to install Docker
  if [ -n "$ask" ]; then run=(bash "$dir/deploy/setup.sh" --domain "$domain" "${setup[@]}")
  else run=(bash "$dir/deploy/setup.sh" --yes --domain "$domain" "${setup[@]}"); fi
  export SLANDR_FROM_GET=1
  say ""
  if [ -n "$via_sg" ]; then
    argfile=$(mktemp /tmp/slandr-get.XXXXXX)
    declare -p run > "$argfile"
    if [ -n "$ask" ]; then sg docker -c "exec bash -c 'source \"\$0\"; rm -f -- \"\$0\"; exec \"\${run[@]}\"' $argfile" < /dev/tty
    else sg docker -c "exec bash -c 'source \"\$0\"; rm -f -- \"\$0\"; exec \"\${run[@]}\"' $argfile"; fi
  elif [ -n "$ask" ]; then "${run[@]}" < /dev/tty
  else "${run[@]}"; fi

  # Where updates will come from, when it isn't plain: a local folder, a token's download, or no git history at all
  if [ -n "$in_place" ] && [ ! -e "$dir/.git" ]; then
    say ""
    say "! This copy has no git history, so deploy/slandr update can't fetch new releases into it. Give it one: docs/self-hosting/updates.md (Where updates come from)."
  elif [ -z "$in_place" ] && [ -n "$given_repo" ] && is_local "$repo"; then
    say ""
    say "! Updates come from $repo, where this copy was fetched from: bring it up to date first (git -C $repo fetch --tags), or point this copy at Slandr's repository on GitHub (docs/self-hosting/updates.md, Where updates come from)."
  elif [ -n "$used_token" ]; then
    say ""
    say "! The token was for this download only, so deploy/slandr update can't fetch the next release: point this copy at an address it can read on its own (docs/self-hosting/updates.md, Where updates come from)."
  fi
}

via_sg=
main "$@"
