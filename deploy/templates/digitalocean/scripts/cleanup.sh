#!/bin/bash
# The last step of the image's build (0.9.18): DigitalOcean's own Marketplace scripts, from its marketplace-partners
# repository (Apache-2.0) at pinned commits, each checked against the SHA-256 it had when it was chosen:
#  - 90-cleanup.sh: the system up to date, apt's caches, /tmp, shell history, recent logs and cloud-init's record of
#    this build Droplet gone, root's authorized_keys and the SSH host keys removed (cloud-init makes new ones on each
#    Droplet), and the free space zeroed so the snapshot is small;
#  - 99-img-check.sh: the review's own checks (a supported OS, cloud-init, the firewall on, no pending security updates,
#    no passwords, keys or history left for any user, no DigitalOcean agent in /opt/digitalocean). It exits 1 on any
#    FAIL, which stops the build, so an image that wouldn't pass review is never made.
# Then the checks Slandr adds: no deploy/.env and no Docker sign-in in the image, the first-boot script in place.
set -euo pipefail
base=https://raw.githubusercontent.com/digitalocean/marketplace-partners
fetch() { # commit, script, sha256
  curl -fsSL "$base/$1/scripts/$2" -o "/root/$2"
  printf '%s  %s\n' "$3" "/root/$2" | sha256sum -c --quiet - || { echo "$2 isn't the script that was reviewed (its SHA-256 changed)."; exit 1; }
}
fetch b9f403d8f1b83b0e60d9128cc36638c2a6efc0c6 90-cleanup.sh 5e2fe7ce30892a26ed2731238d9f26c40ae8b1084b070ce095f3b99ab1a2cc81
fetch 735b351eb3aa244b610287ef17d9e70b002f83a1 99-img-check.sh 91ff2b1880439c97ccdc49554c5ed8901b89ef250c8ac5fffe52811c68abac49

echo "== Slandr's own checks"
[ ! -e /opt/slandr/deploy/.env ] || { echo "/opt/slandr/deploy/.env exists: an image must not carry one."; exit 1; }
if [ -e /root/.docker/config.json ] && grep -q '"auths"' /root/.docker/config.json && ! grep -q '"auths": *{ *}' /root/.docker/config.json; then
  echo "Docker has a registry sign-in saved (/root/.docker/config.json): an image must not carry one."; exit 1
fi
rm -rf /root/.docker
[ -x /var/lib/cloud/scripts/per-instance/001_onboot ] || { echo "The first-boot script isn't in place."; exit 1; }
# What else each Droplet runs once (the base image's own, if any), listed for the build's log
find /var/lib/cloud/scripts/per-instance -mindepth 1 ! -name 001_onboot -printf 'Also run at first boot (the base image'"'"'s): %p\n'


# Each Droplet its own machine id (systemd makes one at first boot when the file is empty; D-Bus's links to it) and no
# journal from the build
truncate -s 0 /etc/machine-id
rm -f /var/lib/dbus/machine-id
journalctl --rotate >/dev/null 2>&1 || true
journalctl --vacuum-time=1s >/dev/null 2>&1 || true

echo "== DigitalOcean's cleanup"
bash /root/90-cleanup.sh
echo "== DigitalOcean's image check"
bash /root/99-img-check.sh
rm -f /root/90-cleanup.sh /root/99-img-check.sh
