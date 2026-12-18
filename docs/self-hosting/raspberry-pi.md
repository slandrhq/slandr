# A Raspberry Pi

A **Raspberry Pi 5** can run Slandr at home. The 8 GB one is what's been tested; it isn't required. A small VPS is still the easier start: at home, your internet connection and your router are what get in the way, not the Pi.

**Where it stands:** the guide's Pi steps below are written from Slandr's own Pi and its load tests, but the full drill on a fresh Pi, with the Cloudflare Tunnel and a LiveKit elsewhere, waits for the Pi's SSD and the Pi's load tests with today's networking. A check that warns when Slandr runs from an SD card with an SSD attached, and the Pi's row in the call sizes (its numbers are placeholders until then), wait for them too.

## Preparing it

- Install **Raspberry Pi OS Lite (64-bit)** with Raspberry Pi Imager; Bookworm and Trixie both work. In its settings, turn on SSH and set your user.
- **Boot from an SSD** if you can, on USB or an NVMe HAT. SD cards wear out under a database, and when they fail they often lose everything on them.
- **Give it a fixed address** on your network, with a DHCP reservation in your router.
- **Install git and Docker** as on any machine ([Requirements and sizing](requirements.md#preparing-it)): Raspberry Pi OS Lite has no git.
- **Turn on memory limits.** The Pi's kernel ships with them off, so Docker ignores Slandr's limits on each container. Slandr still runs, but one busy container could starve the others. Add two settings to the end of the kernel command line, which is a single line, then reboot:

  ```bash
  sudo sed -i '1 s/$/ cgroup_enable=memory cgroup_memory=1/' /boot/firmware/cmdline.txt
  sudo reboot
  ```

  Once Docker is installed, `docker info | grep -i warning` should say nothing about memory. If it still does, look for a `cgroup_disable=memory` line in `/boot/firmware/config.txt` and remove it.

Then set it up as any machine: the [quick path](quick-path.md), or [Setting up](setup.md) step by step. Setup downloads the release's ARM images ([Ready-made images](setup.md#run-setup)). Where they can't be downloaded, the Pi builds them: the first time much longer than the 15 to 20 minutes a 2-core VPS took to build them, later updates much less.

## Reaching it

A Pi at home is reached the way any [home machine behind a router](home-machine.md) is: forward ports 80, 443 and the voice ports in your router, or use the Cloudflare Tunnel for the website and a LiveKit elsewhere for calls, so nothing needs forwarding.

## How much it carries

On a wired home network, a Pi 5 carried hundreds in voice: 700 people in voice channels of ten with one UDP port, and 1,200 with [a port for each connection](voice.md#a-udp-port-for-each-connection) ([What was measured](requirements.md#what-was-measured)). At home the upload runs out long before the Pi does: 20 Mbit/s up carries a presentation to about 5 people, or one camera channel of six. Setup measures your upload and sizes calls to it.

LiveKit's own default range of UDP ports clashes with avahi on a Pi; Slandr's range, 40000–49999, doesn't.
