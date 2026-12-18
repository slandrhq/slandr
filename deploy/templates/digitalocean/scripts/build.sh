#!/bin/bash
# Run by Packer on the build Droplet, as root (0.9.18, deploy/templates/digitalocean/slandr.pkr.hcl): the system brought
# up to date, Docker from its own apt repository, Slandr's files in /opt/slandr and its images in Docker, the firewall,
# and the first-boot script and login message (uploaded before this runs). No secret is made here, and no deploy/.env:
# every Droplet makes its own at first boot (001_onboot).
#   SLANDR_IMAGES=archive   load prepare.sh's slandr-images.tar.gz (the default, while the images are private)
#   SLANDR_IMAGES=pull      download the version's published images instead (after 1.0.0)
#   SLANDR_SOURCE=archive   unpack prepare.sh's slandr-source.tar.gz: files, no git (the default, while the repository is
#                           private)
#   SLANDR_SOURCE=clone     clone the public repository at the version's release tag (after 1.0.0), so deploy/update.sh
#                           and the host helper can update from it
set -euo pipefail
export LC_ALL=C DEBIAN_FRONTEND=noninteractive
inputs=/root/slandr-inputs
dir=/opt/slandr
images=${SLANDR_IMAGES:-archive}
source=${SLANDR_SOURCE:-archive}
repo=https://github.com/slandrhq/slandr.git
apt_get() { apt-get -o DPkg::Lock::Timeout=300 -o Dpkg::Options::=--force-confdef -o Dpkg::Options::=--force-confold "$@"; }

echo "== Waiting for cloud-init to finish"
cloud-init status --wait >/dev/null || true

echo "== The system, up to date"
apt_get -qq update
apt_get -qq -y dist-upgrade
apt_get -qq -y install ca-certificates curl git ufw openssl

echo "== Docker, from Docker's apt repository"
install -m 0755 -d /etc/apt/keyrings
curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc
chmod a+r /etc/apt/keyrings/docker.asc
# shellcheck source=/dev/null
codename=$(. /etc/os-release && printf '%s' "${UBUNTU_CODENAME:-$VERSION_CODENAME}")
printf 'deb [arch=%s signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/ubuntu %s stable\n' \
  "$(dpkg --print-architecture)" "$codename" > /etc/apt/sources.list.d/docker.list
apt_get -qq update
apt_get -qq -y install docker-ce docker-ce-cli containerd.io docker-compose-plugin
systemctl enable --now docker
docker compose version
# Slandr's floor (1.0.0, deploy/lib.sh's DOCKER_FLOOR): Docker's repository gives its newest, so this only guards
docker_version=$(docker version -f '{{.Server.Version}}')
[[ $docker_version =~ ^([0-9]{1,6})\. ]] && [ "${BASH_REMATCH[1]}" -ge 28 ] \
  || { echo "Docker $docker_version is older than 28, which Slandr needs."; exit 1; }

echo "== Slandr's files and images, checked against prepare.sh's manifest"
manifest=$inputs/manifest.txt
[ -f "$manifest" ] || { echo "No manifest.txt uploaded (deploy/templates/digitalocean/prepare.sh makes it)."; exit 1; }
version=$(sed -n 's/^version=//p' "$manifest")
# deploy/compose.yml's own name for them: the first boot's deploy/.env doesn't name another registry
registry=ghcr.io/slandrhq
[[ $version =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || { echo "The manifest has no version."; exit 1; }
want=()
[ "$source" = clone ] || want+=(slandr-source.tar.gz)
[ "$images" = pull ] || want+=(slandr-images.tar.gz)
for f in "${want[@]}"; do
  sum=$(sed -n "s/^sha256=\([0-9a-f]\{64\}\)  $f\$/\1/p" "$manifest")
  [ -n "$sum" ] && printf '%s  %s\n' "$sum" "$inputs/$f" | sha256sum -c --quiet - || { echo "$f doesn't match the manifest."; exit 1; }
done
if [ "$source" = clone ]; then
  git -c advice.detachedHead=false clone -q --branch "v$version" -- "$repo" "$dir"
else
  mkdir -p "$dir"
  tar -xzf "$inputs/slandr-source.tar.gz" -C "$dir" --no-same-owner
fi
chown -R root:root "$dir"
[ ! -e "$dir/deploy/.env" ] || { echo "The source holds a deploy/.env: refusing to put it in an image."; exit 1; }
[ "$(sed -n 's/^  "version": "\(.*\)",$/\1/p' "$dir/package.json")" = "$version" ] || { echo "The source isn't version $version."; exit 1; }
if [ "$images" = pull ]; then
  for svc in server web backup caddy; do docker pull -q "$registry/slandr-$svc:$version"; done
else
  # The file's SHA-256 (checked above) is what proves them: an image's id can read differently in another Docker's
  # image store (containerd's), so here only that each one the manifest names is there by its name
  gunzip -c "$inputs/slandr-images.tar.gz" | docker load -q
  while read -r name _; do
    docker image inspect "$name" >/dev/null 2>&1 || { echo "$name isn't in what was loaded."; exit 1; }
  done < <(sed -n 's/^image=//p' "$manifest")
fi
# Postgres, Redis and LiveKit, as deploy/compose.yml pins them, so the first boot downloads nothing
(cd "$dir/deploy" && grep -E '^\s+image: [a-z]' compose.yml | awk '{ print $2 }' | grep -v '\$' | sort -u) | while read -r img; do docker pull -q "$img"; done
docker image ls

echo "== The firewall: SSH, the website (80, 443 and HTTP/3) and voice (7881/tcp, 7882/udp, and 3478/udp for its STUN)"
ufw --force reset >/dev/null
ufw default deny incoming
ufw default allow outgoing
ufw limit OpenSSH
ufw allow 80/tcp
ufw allow 443/tcp
ufw allow 443/udp
ufw allow 7881/tcp
ufw allow 7882/udp
# The browsers' STUN server in calls, this machine's own (0.9.19: LiveKit's TURN on UDP)
ufw allow 3478/udp
# The containers reach LiveKit at the host's address on Docker's bridge (deploy/lib.sh, livekit_firewall), from Docker's
# private ranges only (0.10.0, S95): Slandr's network isn't made yet, so its own range isn't known; the first boot's setup
# puts that range's rule in place of this one, and if it stops early, this one still lets nothing from outside in
ufw allow proto tcp from 172.16.0.0/12 to 172.17.0.1 port 7880,7883 comment 'Slandr: the containers reach LiveKit'
ufw --force enable
ufw status verbose

echo "== The first-boot script and the login message (cloud-init finished above, so it won't run here)"
install -D -m 0755 -o root -g root "$inputs/001_onboot" /var/lib/cloud/scripts/per-instance/001_onboot
install -D -m 0755 -o root -g root "$inputs/99-one-click" /etc/update-motd.d/99-one-click
# DigitalOcean's Ubuntu shows its own help in the login message: Slandr's says what's here instead
chmod -x /etc/update-motd.d/10-help-text 2>/dev/null || true
rm -rf -- "$inputs"
echo "Built: Slandr $version in $dir."
