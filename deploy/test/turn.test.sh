#!/usr/bin/env bash
# Whom LiveKit's TURN relays to and believes (0.10.0, deploy/lib.sh), on a scratch copy of deploy/ with stand-ins for
# docker, getent, ip, sudo, ufw, curl and openssl on PATH, so nothing real is touched:
#  - the deny list for TURN on 443: for 200 random addresses and the edges, the 32 prefixes and the address itself
#    cover IPv4 exactly once each (checked with Python's ipaddress);
#  - TURN on 443 on with a public address: that address and its list written; off: both cleared; no address, or one
#    that isn't public (a private, shared or loopback one): deny everything, and said so; an IPv6-only name said so;
#    a name that doesn't resolve during a start: the last addresses kept, and said so;
#  - this machine's address as LiveKit finds it (STUN, from two stand-in STUN servers here): each request one whole
#    datagram (IDs holding a newline byte first, in the middle and last), and a silent server or a refused port no end
#    to stun_ipv4 under set -e; allowed as well as the name's when the two differ and it's the address the kernel's
#    route to the STUN server leaves from (a Reserved IP), the deny list then covering IPv4 but those two exactly once
#    (100 random pairs); 1:1 NAT (the name's own address); split-horizon DNS (the name at a LAN address on an
#    interface, br-lan's too, and no public one: the STUN answer alone, once two servers agree on it; one answer alone or
#    two that differ write nothing new, said); a forged answer (neither, on an interface or not) refused, said; an
#    answer to another request, a private address or no answer ignored, and no answer keeping the last start's
#    address while the name stays; several A records: the one LiveKit finds if it's among them, else the lowest by
#    number (45.x before 104.x), the same at every start; a name with a public and a private address isn't split
#    horizon; Docker's, Podman's, Kubernetes' and libvirt's interfaces never make it so;
#  - deploy/compose.yml read by `docker compose config` both ways: LiveKit told to relay to nobody (the default), or to
#    all but the one address;
#  - deploy/voice.sh check: an address changed since the last start warned of, with the command; none written warned
#    of; the name and LiveKit's address differing said, split-horizon DNS and a forged answer too (said as allowed only
#    when written; STUN's servers disagreeing said); the other UDP ports
#    open at the machine's address named
#    (LiveKit's own and Caddy's 443 left out);
#  - the range Docker gave Compose's default network: read, written once, LiveKit started again once, then left;
#  - the firewall rule for 7880 and 7883: from that range only, the older rule from anywhere removed; nothing done when
#    it's right; both commands printed when sudo can't.
#   bash deploy/test/turn.test.sh            (CI; TURN_TEST_DIR=<folder> to work somewhere else than mktemp's)
set -uo pipefail
repo=$(cd "$(dirname "$0")/../.." && pwd)
work=$(mktemp -d "${TURN_TEST_DIR:-${TMPDIR:-/tmp}}/slandr-turn.XXXXXX") || { echo "turn.test.sh: no work folder (mktemp failed); stopping before anything runs" >&2; exit 1; }
[ -d "$work" ] || exit 1
trap "[ -n \"\${KEEP_WORK:-}\" ] || rm -rf \"\$work\"" EXIT
command -v python3 >/dev/null || { echo "python3 is needed"; exit 1; }
real_docker=$(command -v docker || true)
mkdir -p "$work/bin" "$work/proc"
export LOG="$work/calls.log" DNS="$work/dns" STUB="$work"
: > "$LOG"; : > "$DNS"
passed=0 failed=0
check() { # name, expected, actual
  if [ "$2" = "$3" ]; then passed=$((passed + 1)); echo "PASS  $1"
  else failed=$((failed + 1)); echo "FAIL  $1"; echo "      expected: $(printf '%q' "$2")"; echo "      got:      $(printf '%q' "$3")"; fi
}

co="$work/slandr"
mkdir -p "$co/deploy"
cp "$repo"/deploy/*.sh "$repo/deploy/slandr" "$repo/deploy/compose.yml" "$co/deploy/"
printf '{\n  "name": "slandr",\n  "version": "1.0.0",\n  "private": true\n}\n' > "$co/package.json"

# The stand-ins. getent: a name's address from $DNS ("name address" lines). docker: Compose's network with the range in
# $STUB/range, LiveKit running when $STUB/livekit says so (its sockets' inodes in that file), every call logged.
# sudo: runs what it's given when $STUB/sudo-ok exists (only `ufw status` with $STUB/sudo-status-ok), else fails. ufw: its status from $STUB/ufw-status, every
# change logged. curl: /livekit answers. openssl: the certificate is good.
cat > "$work/bin/getent" <<'SH'
#!/bin/bash
awk -v db="$1" -v n="$2" '$1 == n && (db != "ahostsv4" || $2 !~ /:/) { print $2 "  STREAM " n }' "$DNS"
exit 0
SH
cat > "$work/bin/docker" <<'SH'
#!/bin/bash
echo "docker $*" >> "$LOG"
case "$*" in
  info|"compose version") exit 0 ;;
  "network inspect bridge -f "*) echo 172.17.0.1 ;;
  "network ls -q "*) [ -s "$STUB/range" ] && echo 5a1d0c0ffee ;;
  "network inspect 5a1d0c0ffee -f "*) cat "$STUB/range"; echo 'fd8e:1234:5678::/64' ;;
  *" ps -q livekit"*) [ -f "$STUB/livekit" ] && echo livekitid ;;
  *" ps --status running --services"*) [ -f "$STUB/livekit" ] && echo livekit ;;
  "exec livekitid "*) while read -r i; do echo "lrwx------ 1 65534 65534 64 Nov  6 10:00 9 -> socket:[$i]"; done < "$STUB/livekit" ;;
esac
exit 0
SH
cat > "$work/bin/sudo" <<'SH'
#!/bin/bash
[ "$1" = -n ] && shift
# (a machine whose sudo lets `ufw status` alone run without a password: its rules readable, never changed)
[ -f "$STUB/sudo-status-ok" ] && [ "$*" = "ufw status" ] && exec "$@"
[ -f "$STUB/sudo-ok" ] || exit 1
exec "$@"
SH
cat > "$work/bin/ufw" <<'SH'
#!/bin/bash
[ "$1" = status ] && { cat "$STUB/ufw-status"; exit 0; }
echo "ufw $*" >> "$LOG"
SH
printf '#!/bin/bash\necho OK\n' > "$work/bin/curl"
printf '#!/bin/bash\nexit 0\n' > "$work/bin/openssl"
# ip: this machine's IPv4 addresses as `ip -4 -o addr show` prints them, loopback's and Docker's bridge's always, the
# others from $STUB/addrs ("eth0 198.51.100.99/20" lines); `ip -4 route get <address>`: the route out through eth0
# from the address in $STUB/src (none when it's empty), each address asked written to $STUB/route.asked
cat > "$work/bin/ip" <<'SH'
#!/bin/bash
if [ "$1 $2 $3" = "-4 route get" ]; then
  echo "$4" >> "$STUB/route.asked"
  [ ! -s "$STUB/src" ] || printf '%s via 192.0.2.1 dev eth0 src %s uid 1000 \n    cache \n' "$4" "$(cat "$STUB/src")"
  exit 0
fi
[ "$*" = "-4 -o addr show" ] || exit 0
printf '1: lo    inet 127.0.0.1/8 scope host lo\\       valid_lft forever preferred_lft forever\n'
printf '3: docker0    inet 172.17.0.1/16 brd 172.17.255.255 scope global docker0\\       valid_lft forever preferred_lft forever\n'
while read -r dev a; do [ -n "$dev" ] && printf '2: %s    inet %s scope global %s\\       valid_lft forever preferred_lft forever\n' "$dev" "$a" "$dev"; done < "$STUB/addrs"
exit 0
SH
: > "$STUB/addrs"; : > "$STUB/src"
chmod +x "$work/bin"/*
# Two STUN servers on 127.0.0.1 standing in for Google's and Twilio's: each answers a Binding request with the address
# in its file, $STUB/stun and $STUB/stun2 ("xor <ip>" as XOR-MAPPED-ADDRESS, "plain <ip>" as MAPPED-ADDRESS, "other-id
# <ip>" to some other request, "short <ip>" with a message length that ends before the address), or not at all; every
# datagram that isn't a whole 20-byte request is written to <its file>.split. And one that never answers.
cat > "$work/stun.py" <<'PY'
import ipaddress, socket, struct, sys
s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM); s.bind(('127.0.0.1', 0)); print(s.getsockname()[1])
while True:
    data, peer = s.recvfrom(2048)
    if len(data) != 20:
        with open(sys.argv[1] + '.split', 'a') as f: f.write(data.hex() + '\n')
    try: how, addr = open(sys.argv[1]).read().split()
    except Exception: continue
    if len(data) < 20 or data[:2] != b'\x00\x01': continue
    a, tid = int(ipaddress.IPv4Address(addr)), data[8:20]
    attr = struct.pack('!HHBBHI', 1, 8, 0, 1, 40000, a) if how == 'plain' else struct.pack('!HHBBHI', 0x20, 8, 0, 1, 40000 ^ 0x2112, a ^ 0x2112A442)
    if how == 'other-id': tid = bytes(12)
    s.sendto(struct.pack('!HHI', 0x0101, 4 if how == 'short' else len(attr), 0x2112A442) + tid + attr, peer)
PY
python3 -u "$work/stun.py" "$STUB/stun" > "$work/stun.port" 2> "$work/stun.err" &
stun_pid=$!
python3 -u "$work/stun.py" "$STUB/stun2" > "$work/stun2.port" 2>> "$work/stun.err" &
stun2_pid=$!
python3 -u -c 'import socket; s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM); s.bind(("127.0.0.1", 0)); print(s.getsockname()[1])
while True: s.recvfrom(2048)' > "$work/silent.port" 2>> "$work/stun.err" &
silent_pid=$!
trap 'kill "$stun_pid" "$stun2_pid" "$silent_pid" 2>/dev/null; [ -n "${KEEP_WORK:-}" ] || rm -rf "$work"' EXIT
for _ in $(seq 50); do [ -s "$work/stun.port" ] && [ -s "$work/stun2.port" ] && [ -s "$work/silent.port" ] && break; sleep 0.1; done
: > "$STUB/stun"; : > "$STUB/stun2"
SLANDR_STUN="127.0.0.1:$(cat "$work/stun.port")"
# Both servers (split-horizon DNS needs two that agree): for the lines that set it
STUN_TWO="$SLANDR_STUN 127.0.0.1:$(cat "$work/stun2.port")"
export PATH="$work/bin:$PATH" SLANDR_UFW_CONF="$work/ufw.conf" SLANDR_PROC_NET="$work/proc" SLANDR_STUN
lib() { (cd "$co/deploy" && bash -c "source ./lib.sh; $1" 2>&1); }
env_line() { grep -E "^$1=" "$co/deploy/.env" | tail -n 1; }
fresh_env() {
  printf 'PUBLIC_URL=https://chat.example.com\nPOSTGRES_PASSWORD=x\nBETTER_AUTH_SECRET=y\nREDIS_PASSWORD=%064d\nVIDEO_METER_SECRET=%064d\nLIVEKIT_API_KEY=slandr\nLIVEKIT_API_SECRET=%064d\nLIVEKIT_BIND=172.17.0.1\nLIVEKIT_UDP_PORT=7882\nLIVEKIT_TURN_UDP_PORT=3478\nCOMPOSE_PROFILES=voice,caddy\nDOMAIN=chat.example.com\n' 1 3 2 > "$co/deploy/.env"
}

# ------------------------------------------------------------ the deny list: the address's complement, exactly
python3 -c '
import random
random.seed(1009)
for _ in range(200): print(".".join(str(random.randrange(256)) for _ in range(4)))
print("0.0.0.1"); print("255.255.255.254"); print("0.0.0.0"); print("255.255.255.255")' > "$work/addresses"
(cd "$co/deploy" && bash -c 'source ./lib.sh; while read -r a; do printf "%s %s\n" "$a" "$(ipv4_all_but "$a")"; done' < "$work/addresses") > "$work/lists"
check 'the deny list: written for all 204 addresses' 204 "$(grep -c ',' "$work/lists")"
check '…each the 32 prefixes and the address itself covering IPv4 exactly once' "204 good" "$(python3 - "$work/lists" <<'PY'
import ipaddress, sys
good = 0
for line in open(sys.argv[1]):
    addr, lst = line.split()
    ip = ipaddress.IPv4Address(addr)
    nets = [ipaddress.IPv4Network(n) for n in lst.split(',')]  # strict: no host bits set
    if len(nets) != 32 or sorted(n.prefixlen for n in nets) != list(range(1, 33)): continue
    if any(ip in n for n in nets): continue
    spans = sorted([(int(n.network_address), int(n.broadcast_address)) for n in nets] + [(int(ip), int(ip))])
    if spans[0][0] != 0 or spans[-1][1] != 2**32 - 1: continue
    if all(a[1] + 1 == b[0] for a, b in zip(spans, spans[1:])): good += 1
print(good, 'good')
PY
)"

# ------------------------------------------------------------ TURN on 443 on, off, without an address
fresh_env
printf 'TURN=true\nTURN_DOMAIN=turn.chat.example.com\n' >> "$co/deploy/.env"
echo "turn.chat.example.com 203.0.113.7" > "$DNS"
out=$(lib ensure_turn_relay)
check 'TURN on 443 on, its name at a public address: that address pinned, every other one denied, nothing said' \
  "LIVEKIT_TURN_PEER=203.0.113.7|LIVEKIT_TURN_DENY=$(lib 'ipv4_all_but 203.0.113.7')|" "$(env_line LIVEKIT_TURN_PEER)|$(env_line LIVEKIT_TURN_DENY)|$out"
cp "$co/deploy/.env" "$work/env-on"
echo "turn.chat.example.com 198.51.100.20" > "$DNS"
out=$(lib ensure_turn_relay)
check '…the name moved: the new address written, the change said' \
  "LIVEKIT_TURN_PEER=198.51.100.20 1" "$(env_line LIVEKIT_TURN_PEER) $(grep -c "TURN on 443's address changed from 203.0.113.7 to 198.51.100.20" <<<"$out")"
sed -i 's/^TURN=true$/TURN=false/; s/^TURN_DOMAIN=.*/TURN_DOMAIN=/' "$co/deploy/.env"
out=$(lib ensure_turn_relay)
check 'TURN on 443 off: both cleared (compose.yml then denies everything), nothing said' "LIVEKIT_TURN_PEER=|LIVEKIT_TURN_DENY=|" "$(env_line LIVEKIT_TURN_PEER)|$(env_line LIVEKIT_TURN_DENY)|$out"
fresh_env
lib ensure_turn_relay > /dev/null
check '…and never written into a deploy/.env that had neither' "0" "$(grep -cE '^LIVEKIT_(TURN_PEER|TURN_DENY)=' "$co/deploy/.env")"
for bad in 10.0.0.5 100.64.0.1 127.0.0.1 172.17.0.1 192.168.1.20 169.254.1.1 0.0.0.1 255.255.255.254 224.0.0.1; do
  cp "$work/env-on" "$co/deploy/.env"
  if [ -n "$bad" ]; then echo "turn.chat.example.com $bad" > "$DNS"; else : > "$DNS"; fi
  out=$(lib ensure_turn_relay)
  check "TURN on 443 on, its name at ${bad:-no address}: deny everything (both empty), and said" "LIVEKIT_TURN_PEER=|LIVEKIT_TURN_DENY=|1 1" \
    "$(env_line LIVEKIT_TURN_PEER)|$(env_line LIVEKIT_TURN_DENY)|$(grep -c '! TURN on 443 relays nothing for now' <<<"$out") $(grep -c 'Once it points at this machine: deploy/update.sh --no-pull' <<<"$out")"
done
# The name doesn't resolve at all during a start (a resolver's bad moment): the last addresses kept, and said; with none
# kept, it relays nothing; a name with an IPv6 address only is said to have no IPv4 one
cp "$work/env-on" "$co/deploy/.env"; : > "$DNS"
out=$(lib ensure_turn_relay)
check 'TURN on 443 on, its name not resolving during a start: the last address kept, and said' "LIVEKIT_TURN_PEER=203.0.113.7|LIVEKIT_TURN_DENY=$(lib 'ipv4_all_but 203.0.113.7')|1" \
  "$(env_line LIVEKIT_TURN_PEER)|$(env_line LIVEKIT_TURN_DENY)|$(grep -cxF "! turn.chat.example.com doesn't resolve right now: TURN on 443 keeps relaying to 203.0.113.7, as at the last start." <<<"$out")"
sed -i 's/^LIVEKIT_TURN_PEER=.*/LIVEKIT_TURN_PEER=/; s/^LIVEKIT_TURN_DENY=.*/LIVEKIT_TURN_DENY=/' "$co/deploy/.env"
out=$(lib ensure_turn_relay)
check '…with no address kept: it relays nothing, said with the command' "LIVEKIT_TURN_PEER=|1 1" \
  "$(env_line LIVEKIT_TURN_PEER)|$(grep -cxF "! TURN on 443 relays nothing for now: turn.chat.example.com doesn't resolve here." <<<"$out") $(grep -c 'Once it points at this machine' <<<"$out")"
cp "$work/env-on" "$co/deploy/.env"; echo "turn.chat.example.com 2001:db8::7" > "$DNS"
out=$(lib ensure_turn_relay)
check 'TURN on 443 on, its name at an IPv6 address only: relays nothing, said as no IPv4 address' "LIVEKIT_TURN_PEER=|1" \
  "$(env_line LIVEKIT_TURN_PEER)|$(grep -cxF "! TURN on 443 relays nothing for now: turn.chat.example.com has no IPv4 address (calls run on IPv4)." <<<"$out")"

# The STUN request: one datagram of 20 bytes each time (printf alone split one whose ID held a newline byte, 0x0a: the
# ID is made fixed here, with it first, in the middle and last), and stun_ipv4 called directly under lib.sh's set -euo
# pipefail goes on to the next server past a silent one and a refused port
: > "$STUB/stun.split"; echo 'xor 198.51.100.99' > "$STUB/stun"
check 'STUN: requests whose ID holds 0x0a first, in the middle and last: all three answered, none sent in pieces' "3 0" \
  "$(for id in '0a 11 22 33 44 55 66 77 88 99 aa bb' '11 22 33 44 55 0a 66 77 88 99 aa bb' '11 22 33 44 55 66 77 88 99 aa bb 0a'; do
      ID=$id lib 'od() { if [ "$2" = -N12 ]; then echo " $ID"; else command od "$@"; fi; }; stun_ipv4; echo'
    done | grep -cxF 198.51.100.99) $(wc -l < "$STUB/stun.split")"
check '…stun_ipv4 called directly, a silent server and a refused port first: the third answers' "198.51.100.99 rc=0" \
  "$(cd "$co/deploy" && SLANDR_STUN="127.0.0.1:$(cat "$work/silent.port") 127.0.0.1:9 $SLANDR_STUN" bash -c 'source ./lib.sh; stun_ipv4; echo " rc=$?"' 2>&1)"

# This machine's address as LiveKit finds it (STUN): allowed as well as the name's when they differ and it's the
# address the kernel's route to the STUN server leaves from (a droplet with a Reserved IP: its own public address on
# eth0 with the anchor address, the default route from the public one)
printf 'eth0 198.51.100.99/20\neth0 10.10.0.5/16\neth1 10.124.0.2/20\n' > "$STUB/addrs"; echo 198.51.100.99 > "$STUB/src"
cp "$work/env-on" "$co/deploy/.env"; echo "turn.chat.example.com 203.0.113.7" > "$DNS"
echo 'xor 198.51.100.99' > "$STUB/stun"; : > "$STUB/route.asked"
out=$(lib ensure_turn_relay)
check 'a Reserved IP: STUN finds this machine at 198.51.100.99 (the route'"'"'s source), the name at 203.0.113.7: both allowed, every other address denied, the change said' \
  "LIVEKIT_TURN_PEER=203.0.113.7,198.51.100.99|LIVEKIT_TURN_DENY=$(lib 'ipv4_all_but 203.0.113.7 198.51.100.99')|1" \
  "$(env_line LIVEKIT_TURN_PEER)|$(env_line LIVEKIT_TURN_DENY)|$(grep -cxF "TURN on 443's address changed from 203.0.113.7 to 203.0.113.7 and 198.51.100.99 (turn.chat.example.com)." <<<"$out")"
check '…the route asked for is the one to the STUN server that answered' "127.0.0.1" "$(sort -u "$STUB/route.asked" | paste -sd' ')"
cp "$co/deploy/.env" "$work/env-two"
for how in 'xor 203.0.113.7' 'plain 203.0.113.7' 'other-id 198.51.100.99' 'short 198.51.100.99' 'xor 10.0.0.9' 'xor 100.64.0.1' ''; do
  cp "$work/env-on" "$co/deploy/.env"; echo "$how" > "$STUB/stun"
  out=$(lib ensure_turn_relay)
  check "…STUN answering ${how:-nothing}: the name's address alone" "LIVEKIT_TURN_PEER=203.0.113.7|" "$(env_line LIVEKIT_TURN_PEER)|$out"
done
echo 'plain 198.51.100.99' > "$STUB/stun"; cp "$work/env-on" "$co/deploy/.env"; lib ensure_turn_relay > /dev/null
check '…STUN answering with MAPPED-ADDRESS (an older server): read too' "LIVEKIT_TURN_PEER=203.0.113.7,198.51.100.99" "$(env_line LIVEKIT_TURN_PEER)"
# STUN gets no answer at a start (UDP lost at that moment): the name where it was keeps the address the last one found
cp "$work/env-two" "$co/deploy/.env"; : > "$STUB/stun"
out=$(lib ensure_turn_relay)
check '…STUN unanswered after a start that wrote both, the name where it was: both kept, the list as it was, said' \
  "LIVEKIT_TURN_PEER=203.0.113.7,198.51.100.99|LIVEKIT_TURN_DENY=$(lib 'ipv4_all_but 203.0.113.7 198.51.100.99')|1" \
  "$(env_line LIVEKIT_TURN_PEER)|$(env_line LIVEKIT_TURN_DENY)|$(grep -cxF "! STUN got no answer at this start: TURN on 443 keeps relaying to 203.0.113.7 and 198.51.100.99, as at the last start (turn.chat.example.com's address is the same)." <<<"$out")"
echo "turn.chat.example.com 203.0.113.8" > "$DNS"
out=$(lib ensure_turn_relay)
check '…STUN unanswered, the name moved: the name'"'"'s new address alone, the change said' "LIVEKIT_TURN_PEER=203.0.113.8|0|1" \
  "$(env_line LIVEKIT_TURN_PEER)|$(grep -c 'STUN got no answer' <<<"$out")|$(grep -cxF "TURN on 443's address changed from 203.0.113.7 and 198.51.100.99 to 203.0.113.8 (turn.chat.example.com)." <<<"$out")"
echo "turn.chat.example.com 203.0.113.7" > "$DNS"
# 1:1 NAT (AWS, GCP): only a private address on eth0, STUN finding the name's own address
printf 'eth0 172.31.5.9/20\n' > "$STUB/addrs"; echo 'xor 203.0.113.7' > "$STUB/stun"; cp "$work/env-on" "$co/deploy/.env"
out=$(lib ensure_turn_relay)
check '1:1 NAT: STUN finding the name'"'"'s address, none public on any interface: that address alone, nothing said' "LIVEKIT_TURN_PEER=203.0.113.7|" "$(env_line LIVEKIT_TURN_PEER)|$out"
# A forged STUN answer (on the network's path, or a false DNS answer for a STUN server): neither the name's address nor
# the route's source, so it buys nothing; with 1:1 NAT, on a machine with its public address on eth0, and with the
# forged address on an interface that isn't where packets leave from (a Service address on kube-ipvs0, Podman's
# bridge, a user's bridge, a second address on eth0)
refused="! STUN finds this machine at 198.51.100.66, but that's neither turn.chat.example.com's address nor the one this machine sends from, so TURN on 443 doesn't relay to it (only to 203.0.113.7)."
for addrs in 'eth0 172.31.5.9/20' 'eth0 203.0.113.7/24' 'eth0 172.31.5.9/20|kube-ipvs0 198.51.100.66/32' 'eth0 172.31.5.9/20|podman0 198.51.100.66/24' \
  'eth0 172.31.5.9/20|br0 198.51.100.66/24' 'eth0 172.31.5.9/20|eth0 198.51.100.66/24'; do
  tr '|' '\n' <<<"$addrs" > "$STUB/addrs"; echo "${addrs%%/*}" | awk '{ print $2 }' > "$STUB/src"
  echo 'xor 198.51.100.66' > "$STUB/stun"; cp "$work/env-on" "$co/deploy/.env"
  out=$(lib ensure_turn_relay)
  check "a forged STUN answer (198.51.100.66), ${addrs//|/, }, packets leaving from $(cat "$STUB/src"): refused, the name's address alone, said" \
    "LIVEKIT_TURN_PEER=203.0.113.7|LIVEKIT_TURN_DENY=$(lib 'ipv4_all_but 203.0.113.7')|1 1" \
    "$(env_line LIVEKIT_TURN_PEER)|$(env_line LIVEKIT_TURN_DENY)|$(grep -cxF "$refused" <<<"$out") $(grep -cxF "  If turn.chat.example.com should point at 198.51.100.66, change its DNS record, then: deploy/update.sh --no-pull" <<<"$out")"
done
: > "$STUB/src"
# A name with a public A record and a private one on this machine's interface isn't split horizon: the public one, a
# forged STUN answer refused as above, nothing said of split-horizon DNS
printf 'eth0 10.10.0.5/16\n' > "$STUB/addrs"; printf 'turn.chat.example.com 10.10.0.5\nturn.chat.example.com 203.0.113.7\n' > "$DNS"
echo 'xor 198.51.100.66' > "$STUB/stun"; cp "$work/env-on" "$co/deploy/.env"
out=$(lib ensure_turn_relay)
check 'the name at 10.10.0.5 (on eth0) and 203.0.113.7, STUN forged: the public one alone, refused said, no split horizon' \
  "LIVEKIT_TURN_PEER=203.0.113.7|1 0" "$(env_line LIVEKIT_TURN_PEER)|$(grep -cxF "$refused" <<<"$out") $(grep -c 'split-horizon' <<<"$out")"
echo "turn.chat.example.com 203.0.113.7" > "$DNS"
# Split-horizon DNS at home: the router answers the name with the server's LAN address, on its eth0, and it has no
# public one; STUN finds the home's public address, the only public one, alone, once two servers give it
SLANDR_STUN="$STUN_TWO"
printf 'eth0 192.168.1.20/24\n' > "$STUB/addrs"; echo "turn.chat.example.com 192.168.1.20" > "$DNS"
echo 'xor 198.51.100.50' > "$STUB/stun"; echo 'xor 198.51.100.50' > "$STUB/stun2"
cp "$work/env-on" "$co/deploy/.env"; sed -i 's/^LIVEKIT_TURN_PEER=.*/LIVEKIT_TURN_PEER=/; s/^LIVEKIT_TURN_DENY=.*/LIVEKIT_TURN_DENY=/' "$co/deploy/.env"
cp "$co/deploy/.env" "$work/env-none"
split_said="TURN on 443: turn.chat.example.com points at 192.168.1.20 here, this machine's address on its own network (split-horizon DNS), so it relays to 198.51.100.50, this machine's public address as STUN finds it."
out=$(lib ensure_turn_relay)
check 'split-horizon DNS (the name at 192.168.1.20 on eth0), both STUN servers finding 198.51.100.50: that one allowed, every other denied, said' \
  "LIVEKIT_TURN_PEER=198.51.100.50|LIVEKIT_TURN_DENY=$(lib 'ipv4_all_but 198.51.100.50')|1 0" \
  "$(env_line LIVEKIT_TURN_PEER)|$(env_line LIVEKIT_TURN_DENY)|$(grep -cxF "$split_said" <<<"$out") $(grep -c '!' <<<"$out")"
cp "$co/deploy/.env" "$work/env-split"
printf 'br-lan 192.168.1.20/24\n' > "$STUB/addrs"; cp "$work/env-none" "$co/deploy/.env"
out=$(lib ensure_turn_relay)
check '…the LAN address on br-lan (a bridge of the machine'"'"'s own, OpenWrt'"'"'s name): split horizon all the same' "LIVEKIT_TURN_PEER=198.51.100.50|1" \
  "$(env_line LIVEKIT_TURN_PEER)|$(grep -cxF "$split_said" <<<"$out")"
printf 'eth0 192.168.1.20/24\n' > "$STUB/addrs"
cp "$work/env-none" "$co/deploy/.env"
out=$(SLANDR_STUN="$STUN_TWO 127.0.0.1:$(cat "$work/silent.port")" lib ensure_turn_relay)
check '…three servers, two answering 198.51.100.50 and one silent: taken' "LIVEKIT_TURN_PEER=198.51.100.50|1" \
  "$(env_line LIVEKIT_TURN_PEER)|$(grep -cxF "$split_said" <<<"$out")"
# Only one server answering, or two that differ (one forged, or a false DNS answer for one server's name): nothing new
# written, said why; with nothing written before, it relays nothing
agree="with split-horizon DNS (turn.chat.example.com points at 192.168.1.20 here) an address counts only when two of them give it."
: > "$STUB/stun2"; cp "$work/env-split" "$co/deploy/.env"
out=$(lib ensure_turn_relay)
check '…one STUN server answering (198.51.100.50), the other silent: 198.51.100.50 kept as written, said why' "LIVEKIT_TURN_PEER=198.51.100.50|1 1" \
  "$(env_line LIVEKIT_TURN_PEER)|$(grep -cxF "! Only one STUN server answered at this start (198.51.100.50): $agree" <<<"$out") $(grep -cxF "  TURN on 443 keeps relaying to 198.51.100.50, as at the last start." <<<"$out")"
cp "$work/env-none" "$co/deploy/.env"
out=$(SLANDR_STUN="127.0.0.1:$(cat "$work/stun.port")" lib ensure_turn_relay)
check '…one STUN server set at all, nothing written before: relays nothing, said why, with the command' "LIVEKIT_TURN_PEER=|1 1" \
  "$(env_line LIVEKIT_TURN_PEER)|$(grep -cxF "! Only one STUN server answered at this start (198.51.100.50): $agree" <<<"$out") $(grep -cxF "  TURN on 443 relays nothing for now. Once they agree: deploy/update.sh --no-pull" <<<"$out")"
echo 'xor 198.51.100.66' > "$STUB/stun2"
for env in split none; do
  cp "$work/env-$env" "$co/deploy/.env"
  out=$(lib ensure_turn_relay)
  [ "$env" = split ] && want="LIVEKIT_TURN_PEER=198.51.100.50" || want="LIVEKIT_TURN_PEER="
  check "…the two STUN servers disagreeing (198.51.100.50, 198.51.100.66), ${env/none/nothing} written before: nothing new written, said why" "$want|1 0" \
    "$(env_line LIVEKIT_TURN_PEER)|$(grep -cxF "! STUN's servers disagree at this start on this machine's public address (198.51.100.50 or 198.51.100.66): $agree" <<<"$out") $(grep -c '198.51.100.66' <<<"$(env_line LIVEKIT_TURN_PEER)")"
done
echo 'xor 198.51.100.50' > "$STUB/stun2"
cp "$work/env-split" "$co/deploy/.env"; : > "$STUB/stun"; : > "$STUB/stun2"
out=$(lib ensure_turn_relay)
check '…STUN unanswered at the next start: 198.51.100.50 kept, said as split horizon' "LIVEKIT_TURN_PEER=198.51.100.50|1" \
  "$(env_line LIVEKIT_TURN_PEER)|$(grep -cxF "! STUN got no answer at this start: TURN on 443 keeps relaying to 198.51.100.50, as at the last start (turn.chat.example.com still answers here with this machine's LAN address)." <<<"$out")"
cp "$work/env-two" "$co/deploy/.env"
out=$(lib ensure_turn_relay)
check '…STUN unanswered after a start before split horizon (203.0.113.7 and 198.51.100.99): kept, said as split horizon' "LIVEKIT_TURN_PEER=203.0.113.7,198.51.100.99|1" \
  "$(env_line LIVEKIT_TURN_PEER)|$(grep -cxF "! STUN got no answer at this start: TURN on 443 keeps relaying to 203.0.113.7 and 198.51.100.99, as at the last start (turn.chat.example.com still answers here with this machine's LAN address)." <<<"$out")"
cp "$work/env-none" "$co/deploy/.env"
out=$(lib ensure_turn_relay)
check '…STUN unanswered with nothing kept: relays nothing, said as it is (not "once it points at this machine")' "LIVEKIT_TURN_PEER=|1 1 0" \
  "$(env_line LIVEKIT_TURN_PEER)|$(grep -cxF "! TURN on 443 relays nothing for now: turn.chat.example.com points at 192.168.1.20 here, this machine's address on its own network (split-horizon DNS), and STUN found no public address for this machine (UDP out to Google's and Twilio's STUN servers blocked?)." <<<"$out") $(grep -cxF '  Once STUN answers here: deploy/update.sh --no-pull' <<<"$out") $(grep -c 'Once it points at this machine' <<<"$out")"
echo 'xor 198.51.100.50' > "$STUB/stun"; echo 'xor 198.51.100.50' > "$STUB/stun2"
# The name at a private address that isn't this machine's own network: another machine's, loopback's, or one on the
# bridges and links of containers and virtual machines (Docker's docker0 and br-<id>, Podman's, CNI's, Kubernetes',
# libvirt's, a veth): not split horizon
for bad in 'eth9 192.168.1.30' 'docker0 172.17.0.1' 'lo 127.0.0.1' 'br-0123456789ab 172.18.0.1' 'podman0 10.88.0.1' 'cni0 10.22.0.1' \
  'kube-ipvs0 10.96.0.1' 'virbr0 192.168.122.1' 'veth1234 10.200.0.1' 'flannel.1 10.244.0.1' 'cali1a2b 10.245.0.1'; do
  dev=${bad% *} bad=${bad#* }
  [ "$dev" = eth9 ] || printf 'eth0 192.168.1.20/24\n%s %s/16\n' "$dev" "$bad" > "$STUB/addrs"
  cp "$work/env-none" "$co/deploy/.env"; echo "turn.chat.example.com $bad" > "$DNS"
  out=$(lib ensure_turn_relay)
  check "…the name at $bad ($([ "$dev" = eth9 ] && echo "on no interface here" || echo "on $dev")), STUN answering: not split horizon, relays nothing, said" "LIVEKIT_TURN_PEER=|1" \
    "$(env_line LIVEKIT_TURN_PEER)|$(grep -cxF "! TURN on 443 relays nothing for now: turn.chat.example.com points at $bad, not a public address of this machine." <<<"$out")"
done
SLANDR_STUN="127.0.0.1:$(cat "$work/stun.port")"; : > "$STUB/stun2"
: > "$STUB/stun"; : > "$STUB/addrs"; echo "turn.chat.example.com 203.0.113.7" > "$DNS"
printf 'turn.chat.example.com 203.0.113.9\nturn.chat.example.com 203.0.113.7\nturn.chat.example.com 10.0.0.2\n' > "$DNS"; : > "$STUB/stun"
peers=$(for _ in 1 2 3; do cp "$work/env-on" "$co/deploy/.env"; lib ensure_turn_relay > /dev/null; env_line LIVEKIT_TURN_PEER; done | sort -u | paste -sd' ')
check 'several A records (203.0.113.9, 203.0.113.7, 10.0.0.2): the lowest public one, at every start' "LIVEKIT_TURN_PEER=203.0.113.7" "$peers"
echo 'xor 203.0.113.9' > "$STUB/stun"; cp "$work/env-on" "$co/deploy/.env"; lib ensure_turn_relay > /dev/null
check '…STUN finding 203.0.113.9 among them: that one alone' "LIVEKIT_TURN_PEER=203.0.113.9" "$(env_line LIVEKIT_TURN_PEER)"
check 'ipv4_of: the lowest of several (any), the same each time' "10.0.0.2" "$(lib 'ipv4_of turn.chat.example.com')"
printf 'turn.chat.example.com 45.55.1.2\nturn.chat.example.com 104.16.1.1\n' > "$DNS"; : > "$STUB/stun"; cp "$work/env-on" "$co/deploy/.env"
lib ensure_turn_relay > /dev/null
check '…45.55.1.2 and 104.16.1.1: the lower by number (45.55.1.2, where text order would give 104.16.1.1)' "LIVEKIT_TURN_PEER=45.55.1.2 45.55.1.2,104.16.1.1" \
  "$(env_line LIVEKIT_TURN_PEER) $(lib 'ipv4s_of turn.chat.example.com' | paste -sd, -)"
: > "$STUB/stun"; echo "turn.chat.example.com 203.0.113.7" > "$DNS"
python3 -c '
import random
random.seed(2027)
for _ in range(100): print(" ".join(".".join(str(random.randrange(256)) for _ in range(4)) for _ in range(2)))
print("0.0.0.0 255.255.255.255"); print("203.0.113.7 203.0.113.6"); print("1.2.3.4 1.2.3.4")' > "$work/pairs"
(cd "$co/deploy" && bash -c 'source ./lib.sh; while read -r a b; do printf "%s %s %s\n" "$a" "$b" "$(ipv4_all_but "$a" "$b")"; done' < "$work/pairs") > "$work/pair-lists"
check 'the deny list for two addresses: for 103 pairs, its prefixes and the two cover IPv4 exactly once (at most 62)' "103 good" "$(python3 - "$work/pair-lists" <<'PY'
import ipaddress, sys
good = 0
for line in open(sys.argv[1]):
    a, b, lst = line.split()
    ips = {int(ipaddress.IPv4Address(a)), int(ipaddress.IPv4Address(b))}
    nets = [ipaddress.IPv4Network(n) for n in lst.split(',')]
    if len(nets) > 62 or any(any(ipaddress.IPv4Address(i) in n for i in ips) for n in nets): continue
    spans = sorted([(int(n.network_address), int(n.broadcast_address)) for n in nets] + [(i, i) for i in ips])
    if spans[0][0] == 0 and spans[-1][1] == 2**32 - 1 and all(x[1] + 1 == y[0] for x, y in zip(spans, spans[1:])): good += 1
print(good, 'good')
PY
)"

check 'public_ipv4: refuses what isn'"'"'t four numbers to 255' "no no no no yes" \
  "$(for a in 256.1.1.1 1.2.3 1.2.3.4.5 'a.b.c.d' 8.8.8.8; do lib "public_ipv4 '$a' && echo yes || echo no"; done | paste -sd' ')"

# ------------------------------------------------------------ deploy/compose.yml as Compose reads it, both ways
lkconfig() { # the .env to read with
  (cd "$co/deploy" && SLANDR_TAG=1.0.0 "$real_docker" compose -f compose.yml --env-file "$1" config --format json 2> "$work/compose.err") \
    | python3 -c 'import json, sys; print(json.load(sys.stdin)["services"]["livekit"]["environment"]["LIVEKIT_CONFIG"])' 2>&1 | sed 's/^ *//'
}
if [ -n "$real_docker" ] && "$real_docker" compose version > /dev/null 2>&1; then
  fresh_env; cp "$co/deploy/.env" "$work/env-off"
  conf=$(lkconfig "$work/env-off")
  check 'compose.yml, TURN on 443 off: LiveKit relays to nobody, believes PROXY headers from 172.16.0.0/12' \
    "1 1" "$(grep -cxF "deny_peer_cidrs: [0.0.0.0/0, '::/0']" <<<"$conf") $(grep -cxF "proxy_protocol_trusted_cidrs: ['172.16.0.0/12']" <<<"$conf")"
  cp "$work/env-on" "$co/deploy/.env"; echo "turn.chat.example.com 203.0.113.7" > "$DNS"; lib ensure_turn_relay > /dev/null
  echo 'LIVEKIT_PROXY_TRUSTED=172.18.0.0/16' >> "$co/deploy/.env"
  conf=$(lkconfig "$co/deploy/.env")
  check '…TURN on 443 on: all but 203.0.113.7 denied (32 prefixes and IPv6), PROXY headers from the network only' \
    "1 1" "$(grep -cxF "deny_peer_cidrs: [$(lib 'ipv4_all_but 203.0.113.7'), '::/0']" <<<"$conf") $(grep -cxF "proxy_protocol_trusted_cidrs: ['172.18.0.0/16']" <<<"$conf")"
else
  echo "SKIP  compose.yml as Compose reads it (no docker compose here)"
fi

# ------------------------------------------------------------ deploy/voice.sh check: the address, and what else a relay reaches
touch "$STUB/livekit"
printf 'ENABLED=no\n' > "$work/ufw.conf"
: > "$DNS"
cp "$work/env-on" "$co/deploy/.env"
# What listens on UDP: LiveKit's media port and TURN (its sockets, inodes 701 and 702), Caddy's 443, the machine's
# own resolver (on 127.0.0.53), something on the bridge only, NTP on the machine's address, mDNS on every IPv6 one
proc_udp() {
  printf '  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode\n' > "$work/proc/udp"
  printf '  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode\n' > "$work/proc/udp6"
  printf '   1: 00000000:1EC2 00000000:0000 07 00000000:00000000 00:00000000 00000000 65534 0 701 2\n' >> "$work/proc/udp"
  printf '   2: 00000000:0D96 00000000:0000 07 00000000:00000000 00:00000000 00000000 65534 0 702 2\n' >> "$work/proc/udp"
  printf '   3: 00000000:01BB 00000000:0000 07 00000000:00000000 00:00000000 00000000     0 0 703 2\n' >> "$work/proc/udp"
  printf '   4: 3500007F:0035 00000000:0000 07 00000000:00000000 00:00000000 00000000   101 0 704 2\n' >> "$work/proc/udp"
  printf '   5: 010011AC:270F 00000000:0000 07 00000000:00000000 00:00000000 00000000     0 0 705 2\n' >> "$work/proc/udp"
  printf '   6: 077100CB:007B 00000000:0000 07 00000000:00000000 00:00000000 00000000     0 0 706 2\n' >> "$work/proc/udp"
  printf '   7: 077100CB:9C40 0A000001:1F90 01 00000000:00000000 00:00000000 00000000     0 0 707 2\n' >> "$work/proc/udp"
  printf '   8: 00000000000000000000000000000000:14E9 00000000000000000000000000000000:0000 07 00000000:00000000 00:00000000 00000000 0 0 708 2\n' >> "$work/proc/udp6"
}
proc_udp
printf '701\n702\n' > "$STUB/livekit"
echo "turn.chat.example.com 203.0.113.7" >> "$DNS"
lib ensure_turn_relay > /dev/null
vcheck() { (cd "$co" && bash deploy/voice.sh check 2>&1); }
out=$(vcheck)
check 'voice.sh check, the name where it was: no change said; the other UDP ports open at the address named (NTP, mDNS), LiveKit'"'"'s, Caddy'"'"'s 443, the resolver'"'"'s and the bridge'"'"'s left out' \
  "0 1" "$(grep -c "address changed" <<<"$out") $(grep -cF "! TURN on 443 relays to this machine's own address (203.0.113.7), so past its firewall to the other UDP ports open there: 123, 5353." <<<"$out")"
sed -i 's/^turn.chat.example.com .*/turn.chat.example.com 198.51.100.20/' "$DNS"
out=$(vcheck)
check '…the name moved since the last start: the change said, with the command' 1 "$(grep -cxF "! TURN on 443's address changed: 203.0.113.7 to 198.51.100.20. Run deploy/update.sh --no-pull" <<<"$out")"
: > "$work/proc/udp6"; sed -i '/:007B /d' "$work/proc/udp"
sed -i 's/^turn.chat.example.com .*/turn.chat.example.com 203.0.113.7/' "$DNS"
check '…nothing else open there: nothing said of it' 0 "$(vcheck | grep -c 'past its firewall')"
sed -i 's/^LIVEKIT_TURN_PEER=.*/LIVEKIT_TURN_PEER=/' "$co/deploy/.env"
check '…no address written at the last start: it relays nothing, said with the command' 1 \
  "$(vcheck | grep -cxF "! TURN on 443 relays nothing: turn.chat.example.com didn't point at this machine when Slandr last started. Once it does: deploy/update.sh --no-pull")"
cp "$work/env-two" "$co/deploy/.env"; echo 'xor 198.51.100.99' > "$STUB/stun"; printf 'eth0 198.51.100.99/20\n' > "$STUB/addrs"; echo 198.51.100.99 > "$STUB/src"
out=$(vcheck)
check '…the name at 203.0.113.7, LiveKit finding 198.51.100.99 (both written): the difference said, no change' "1 0" \
  "$(grep -cxF "! turn.chat.example.com points at 203.0.113.7, but LiveKit finds this machine at 198.51.100.99 (a Reserved or floating IP, or a second address): calls through 443 are relayed to 198.51.100.99, which TURN on 443 allows as well as 203.0.113.7." <<<"$out") $(grep -c 'address changed' <<<"$out")"
echo 'xor 198.51.100.100' > "$STUB/stun"; printf 'eth0 198.51.100.100/20\n' > "$STUB/addrs"; echo 198.51.100.100 > "$STUB/src"
out=$(vcheck)
check '…LiveKit finding another address since the last start: the change said, with the command, and not said as allowed' "1 0" \
  "$(grep -cxF "! TURN on 443's address changed: 203.0.113.7 and 198.51.100.99 to 198.51.100.100. Run deploy/update.sh --no-pull" <<<"$out") $(grep -c 'allows' <<<"$out")"
printf 'eth0 172.31.5.9/20\n' > "$STUB/addrs"; echo 172.31.5.9 > "$STUB/src"; echo 'xor 198.51.100.66' > "$STUB/stun"; cp "$work/env-on" "$co/deploy/.env"
out=$(vcheck)
check '…a forged STUN answer: refused, said, no change and no Reserved IP said' "1 0 0" \
  "$(grep -cxF "$refused" <<<"$out") $(grep -c 'address changed' <<<"$out") $(grep -c 'Reserved' <<<"$out")"
printf 'eth0 10.10.0.5/16\n' > "$STUB/addrs"; printf 'turn.chat.example.com 10.10.0.5\nturn.chat.example.com 203.0.113.7\n' > "$DNS"
out=$(vcheck)
check '…the name at 10.10.0.5 (on eth0) and 203.0.113.7, STUN forged: refused said, no split horizon, nothing said as allowed' "1 0 0" \
  "$(grep -cxF "$refused" <<<"$out") $(grep -c 'split-horizon' <<<"$out") $(grep -c 'allows' <<<"$out")"
: > "$STUB/src"
SLANDR_STUN="$STUN_TWO"
printf 'eth0 192.168.1.20/24\n' > "$STUB/addrs"; echo 'xor 198.51.100.50' > "$STUB/stun"; echo 'xor 198.51.100.50' > "$STUB/stun2"; echo "turn.chat.example.com 192.168.1.20" > "$DNS"
cp "$work/env-split" "$co/deploy/.env"
out=$(vcheck)
check '…split-horizon DNS: said, no change, no Reserved IP, nothing refused' "1 0 0 0" \
  "$(grep -cxF "turn.chat.example.com points at 192.168.1.20 here, this machine's address on its own network (split-horizon DNS): calls through 443 are relayed to 198.51.100.50, this machine's public address as STUN finds it, which TURN on 443 allows." <<<"$out") $(grep -c 'address changed' <<<"$out") $(grep -c 'Reserved' <<<"$out") $(grep -c 'neither' <<<"$out")"
echo 'xor 198.51.100.51' > "$STUB/stun"; echo 'xor 198.51.100.51' > "$STUB/stun2"
out=$(vcheck)
check '…split-horizon DNS, STUN finding another address since the last start: the change said, and not said as allowed' "1 0" \
  "$(grep -cxF "! TURN on 443's address changed: 198.51.100.50 to 198.51.100.51. Run deploy/update.sh --no-pull" <<<"$out") $(grep -c 'allows' <<<"$out")"
echo 'xor 198.51.100.50' > "$STUB/stun"
out=$(vcheck)
check '…split-horizon DNS, the two STUN servers disagreeing: said why, no change and nothing said as allowed' "1 0 0" \
  "$(grep -cxF "! STUN's servers disagree at this start on this machine's public address (198.51.100.50 or 198.51.100.51): with split-horizon DNS (turn.chat.example.com points at 192.168.1.20 here) an address counts only when two of them give it, so this check can't tell whether 198.51.100.50 is still this machine's." <<<"$out") $(grep -c 'address changed' <<<"$out") $(grep -c 'allows' <<<"$out")"
SLANDR_STUN="127.0.0.1:$(cat "$work/stun.port")"; : > "$STUB/stun2"
cp "$work/env-none" "$co/deploy/.env"
check '…split-horizon DNS, nothing written at the last start: said as it is' 1 \
  "$(vcheck | grep -cxF "! TURN on 443 relays nothing: turn.chat.example.com points at 192.168.1.20 here, this machine's address on its own network (split-horizon DNS), and STUN found no public address for this machine when Slandr last started. Once STUN answers here: deploy/update.sh --no-pull")"
: > "$STUB/stun"; : > "$STUB/addrs"
rm -f "$STUB/livekit"

# ------------------------------------------------------------ the network's range, read after a start
fresh_env
echo 172.18.0.0/16 > "$STUB/range"
: > "$LOG"
lib livekit_trusts_network > /dev/null
check 'the range Docker gave the default network: written, LiveKit started again once, the network found by its Compose labels' \
  "LIVEKIT_PROXY_TRUSTED=172.18.0.0/16 1 1" \
  "$(env_line LIVEKIT_PROXY_TRUSTED) $(grep -c 'compose -f compose.yml up -d --no-build --wait livekit' "$LOG") $(grep -c 'network ls -q --filter label=com.docker.compose.project=slandr --filter label=com.docker.compose.network=default' "$LOG")"
: > "$LOG"
lib livekit_trusts_network > /dev/null
check '…the same range at the next start: LiveKit left alone' "0" "$(grep -c 'up -d' "$LOG")"
echo 192.168.240.0/20 > "$STUB/range"
sed -i 's/^COMPOSE_PROFILES=.*/COMPOSE_PROFILES=caddy/' "$co/deploy/.env"
lib livekit_trusts_network > /dev/null
check '…another range without voice here: written, nothing started' "LIVEKIT_PROXY_TRUSTED=192.168.240.0/20 0" "$(env_line LIVEKIT_PROXY_TRUSTED) $(grep -c 'up -d' "$LOG")"
: > "$STUB/range"
lib livekit_trusts_network > /dev/null
check '…no network to read (Slandr not started): what was written kept' "LIVEKIT_PROXY_TRUSTED=192.168.240.0/20" "$(env_line LIVEKIT_PROXY_TRUSTED)"

# ------------------------------------------------------------ the firewall's rule for 7880 and 7883: from that range only
fresh_env; echo 'LIVEKIT_PROXY_TRUSTED=172.18.0.0/16' >> "$co/deploy/.env"
printf 'ENABLED=yes\n' > "$work/ufw.conf"
touch "$STUB/sudo-ok"
printf 'Status: active\n\nTo                         Action      From\n--                         ------      ----\n22/tcp                     ALLOW       Anywhere\n172.17.0.1 7880,7883/tcp   ALLOW       Anywhere                   # Slandr: the containers reach LiveKit\n3478/udp                   ALLOW       Anywhere\n' > "$STUB/ufw-status"
: > "$LOG"
out=$(lib 'livekit_firewall bridge')
check 'ufw on, the rule from before 0.10.0 (from anywhere): the range'"'"'s added, the old one removed, said' \
  "1 1 1 2" "$(grep -cxF "ufw allow proto tcp from 172.18.0.0/16 to 172.17.0.1 port 7880,7883 comment Slandr: the containers reach LiveKit" "$LOG") $(grep -cxF 'ufw delete allow proto tcp to 172.17.0.1 port 7880,7883' "$LOG") $(grep -c '✓ Allowed.' <<<"$out") $(wc -l < "$LOG")"
printf 'Status: active\n\nTo                         Action      From\n--                         ------      ----\n172.17.0.1 7880,7883/tcp   ALLOW       172.18.0.0/16              # Slandr: the containers reach LiveKit\n3478/udp                   ALLOW       Anywhere\n' > "$STUB/ufw-status"
: > "$LOG"
check '…the rule already from the range: nothing done, nothing said' "|0" "$(lib 'livekit_firewall bridge')|$(wc -l < "$LOG")"
printf 'Status: active\n\nTo                         Action      From\n--                         ------      ----\n172.17.0.1 7880,7883/tcp   ALLOW       172.20.0.0/16              # Slandr: the containers reach LiveKit\n' > "$STUB/ufw-status"
: > "$LOG"
lib 'livekit_firewall bridge' > /dev/null
check '…from another range (the network made again): the new one added, the old one removed' "1 1" \
  "$(grep -c 'ufw allow proto tcp from 172.18.0.0/16 to 172.17.0.1 port 7880,7883' "$LOG") $(grep -cxF 'ufw delete allow proto tcp from 172.20.0.0/16 to 172.17.0.1 port 7880,7883' "$LOG")"
rm -f "$STUB/sudo-ok"; : > "$LOG"
out=$(lib 'livekit_firewall bridge')
check '…sudo wanting a password: both commands printed, nothing done' "1 1 0" \
  "$(grep -cF 'sudo ufw allow proto tcp from 172.18.0.0/16 to 172.17.0.1 port 7880,7883 comment "Slandr: the containers reach LiveKit"' <<<"$out") $(grep -cF 'sudo ufw delete allow proto tcp to 172.17.0.1 port 7880,7883' <<<"$out") $(grep -c 'ufw allow\|ufw delete' "$LOG")"

# ------------------------------------------------------------ a rule left open after Update now (0.10.0, S95): kept as
# LIVEKIT_FIREWALL, tried again at every start, said by doctor (which Health shows) until deploy/slandr firewall
open_rule='Status: active\n\nTo                         Action      From\n--                         ------      ----\n22/tcp                     ALLOW       Anywhere\n172.17.0.1 7880,7883/tcp   ALLOW       Anywhere                   # Slandr: the containers reach LiveKit\n3478/udp                   ALLOW       Anywhere\n'
narrow_rule='Status: active\n\nTo                         Action      From\n--                         ------      ----\n172.17.0.1 7880,7883/tcp   ALLOW       172.18.0.0/16              # Slandr: the containers reach LiveKit\n3478/udp                   ALLOW       Anywhere\n'
mark() { env_line LIVEKIT_FIREWALL; }
doctor_line() { lib 'SLANDR_FORMAT=kv SLANDR_AREA=voice; if firewall_check; then rc=0; else rc=1; fi; echo "rc=$rc area=$SLANDR_AREA"' < /dev/null; }
fresh_env; echo 'LIVEKIT_PROXY_TRUSTED=172.18.0.0/16' >> "$co/deploy/.env"
printf 'ENABLED=yes\n' > "$work/ufw.conf"
printf "$open_rule" > "$STUB/ufw-status"
rm -f "$STUB/sudo-ok" "$STUB/sudo-status-ok"; : > "$LOG"
out=$(lib 'livekit_firewall bridge' < /dev/null)
check 'Update now through the helper (no sudo, ufw'"'"'s rules unreadable): both commands printed, nothing done, LIVEKIT_FIREWALL=unknown' \
  "1 1 0 LIVEKIT_FIREWALL=unknown" "$(grep -cF 'sudo ufw allow proto tcp from 172.18.0.0/16 to 172.17.0.1 port 7880,7883' <<<"$out") $(grep -cF 'sudo ufw delete allow proto tcp to 172.17.0.1 port 7880,7883' <<<"$out") $(grep -c 'ufw allow\|ufw delete' "$LOG") $(mark)"
touch "$STUB/sudo-status-ok"
out=$(lib 'livekit_firewall bridge' < /dev/null)
check '…its rules readable but not changeable: the open rule found, LIVEKIT_FIREWALL=open, the commands printed' \
  "1 1 LIVEKIT_FIREWALL=open" "$(grep -cF "✗ That didn't work. Run it by hand: sudo ufw allow proto tcp from 172.18.0.0/16" <<<"$out") $(grep -cF 'and remove the rule that lets anyone reach them: sudo ufw delete allow proto tcp to 172.17.0.1 port 7880,7883' <<<"$out") $(mark)"
rm -f "$STUB/sudo-status-ok"
out=$(lib 'livekit_firewall_follows' < /dev/null)
check 'the next start, the range unchanged, still no sudo: tried again (the commands printed), the mark kept' \
  "1 LIVEKIT_FIREWALL=open" "$(grep -cF 'sudo ufw delete allow proto tcp to 172.17.0.1 port 7880,7883' <<<"$out") $(mark)"
check 'doctor without sudo, the mark set: one ✗ line naming deploy/slandr firewall, in an area of its own' \
  "level=bad area=firewall text=This machine's firewall still lets anyone reach LiveKit's ports 7880 and 7883 at 172.17.0.1. On the machine: deploy/slandr firewall (sudo asks for your password).|rc=1 area=voice" \
  "$(doctor_line | paste -sd '|')"
sed -i 's/^LIVEKIT_FIREWALL=.*/LIVEKIT_FIREWALL=unknown/' "$co/deploy/.env"
check '…the mark unknown: the ✗ line says the rules couldn'"'"'t be read' \
  "level=bad area=firewall text=This machine's firewall (ufw) is on, and whether it still lets anyone reach LiveKit's ports 7880 and 7883 at 172.17.0.1 couldn't be read here. On the machine: deploy/slandr firewall (sudo asks for your password).|rc=1 area=voice" \
  "$(doctor_line | paste -sd '|')"
sed -i 's/^LIVEKIT_FIREWALL=.*/LIVEKIT_FIREWALL=open/' "$co/deploy/.env"
touch "$STUB/sudo-ok"; : > "$LOG"
out=$(lib 'livekit_firewall_follows' < /dev/null)
check '…the next start with sudo: the range'"'"'s rule added, the open one removed, said, the mark gone' \
  "1 1 1 " "$(grep -cxF "ufw allow proto tcp from 172.18.0.0/16 to 172.17.0.1 port 7880,7883 comment Slandr: the containers reach LiveKit" "$LOG") $(grep -cxF 'ufw delete allow proto tcp to 172.17.0.1 port 7880,7883' "$LOG") $(grep -c '✓ Allowed.' <<<"$out") $(mark)"
: > "$LOG"
out=$(lib 'livekit_firewall_follows' < /dev/null)
check '…and the start after: nothing to try again (no mark, the range the same)' "|0" "$out|$(wc -l < "$LOG")"
rm -f "$STUB/sudo-ok"; touch "$STUB/sudo-status-ok"
echo LIVEKIT_FIREWALL=open >> "$co/deploy/.env"
printf "$narrow_rule" > "$STUB/ufw-status"
check 'doctor with the rules readable and only the range'"'"'s: ✓, and the mark cleared' \
  "level=ok area=firewall text=This machine's firewall lets only Slandr's containers (172.18.0.0/16) reach LiveKit's ports 7880 and 7883 at 172.17.0.1|rc=0 area=voice|" \
  "$(doctor_line | paste -sd '|')|$(mark)"
printf "$open_rule" > "$STUB/ufw-status"
check '…readable with the open rule and no mark: ✗, and the mark set' "1 LIVEKIT_FIREWALL=open" "$(doctor_line | grep -c '^level=bad area=firewall') $(mark)"
rm -f "$STUB/sudo-status-ok"
# ufw off, ufw missing, voice off: no line, no mark, no ufw call (a mark left from before is dropped where ufw is checked)
printf 'ENABLED=no\n' > "$work/ufw.conf"; : > "$LOG"
check 'ufw off: no doctor line; a start drops the mark and calls no ufw' "rc=0 area=voice||0" "$(doctor_line)|$(lib 'livekit_firewall_follows' < /dev/null; mark)|$(wc -l < "$LOG")"
printf 'ENABLED=yes\n' > "$work/ufw.conf"; echo LIVEKIT_FIREWALL=open >> "$co/deploy/.env"
mv "$work/bin/ufw" "$work/ufw.away"; : > "$LOG"
# A machine with a ufw of its own (GitHub's runners have /usr/sbin/ufw): each PATH folder holding one is swapped for a
# folder of links to everything else in it, so nothing on PATH is called ufw
no_ufw_path() {
  local d s f out=
  local IFS=:
  for d in $PATH; do
    if [ -e "$d/ufw" ]; then
      s="$work/no-ufw$(printf %s "$d" | tr / _)"; mkdir -p "$s"
      for f in "$d"/*; do [ "${f##*/}" = ufw ] || ln -sf "$f" "$s/"; done
      out+="$s:"
    else out+="$d:"; fi
  done
  printf %s "${out%:}"
}
check 'ufw missing: no doctor line; a start drops the mark' "rc=0 area=voice|" "$(PATH=$(no_ufw_path); command -v ufw; doctor_line)|$(PATH=$(no_ufw_path); lib 'livekit_firewall_follows' < /dev/null; mark)"
mv "$work/ufw.away" "$work/bin/ufw"
echo LIVEKIT_FIREWALL=open >> "$co/deploy/.env"
sed -i 's/^COMPOSE_PROFILES=.*/COMPOSE_PROFILES=caddy/' "$co/deploy/.env"; : > "$LOG"
check 'voice off: no doctor line; a start leaves everything alone' "rc=0 area=voice|LIVEKIT_FIREWALL=open|0" "$(doctor_line)|$(lib 'livekit_firewall_follows' < /dev/null; mark)|$(wc -l < "$LOG")"
out=$(cd "$co/deploy" && ./slandr firewall 2>&1 < /dev/null)
check 'deploy/slandr firewall, voice off: says so, changes nothing' "Voice isn't on this machine: LiveKit has no ports here for the firewall. Nothing changed.|0" "$out|$(wc -l < "$LOG")"
sed -i 's/^COMPOSE_PROFILES=.*/COMPOSE_PROFILES=voice,caddy/' "$co/deploy/.env"
printf 'ENABLED=no\n' > "$work/ufw.conf"
check '…ufw off: says so, changes nothing' "This machine's firewall (ufw) is off. Nothing changed.|0" "$(cd "$co/deploy" && ./slandr firewall 2>&1 < /dev/null)|$(wc -l < "$LOG")"
printf 'ENABLED=yes\n' > "$work/ufw.conf"; touch "$STUB/sudo-ok"; : > "$LOG"
out=$(cd "$co/deploy" && ./slandr firewall 2>&1 < /dev/null); rc=$?
check '…ufw on with the open rule, sudo asked: replaced, said, the mark gone' \
  "1 1 1 1 rc=0 " "$(grep -cxF "ufw allow proto tcp from 172.18.0.0/16 to 172.17.0.1 port 7880,7883 comment Slandr: the containers reach LiveKit" "$LOG") $(grep -cxF 'ufw delete allow proto tcp to 172.17.0.1 port 7880,7883' "$LOG") $(grep -cxF '✓ Allowed.' <<<"$out") $(grep -cxF "✓ Only Slandr's containers (172.18.0.0/16) can reach LiveKit's ports 7880 and 7883 at 172.17.0.1." <<<"$out") rc=$rc $(mark)"
rm -f "$STUB/sudo-ok"
out=$(cd "$co/deploy" && ./slandr firewall 2>&1 < /dev/null); rc=$?
check '…sudo refused: the commands printed, a ✗, the mark kept (unknown: the rules unread)' \
  "1 rc=1 LIVEKIT_FIREWALL=unknown" "$(grep -cF "✗ LiveKit's ports 7880 and 7883 at 172.17.0.1 may still be open to anyone: run the commands above by hand, then deploy/slandr doctor." <<<"$out") rc=$rc $(mark)"

# ------------------------------------------------------------ rules Slandr didn't write (L's read, N5): doctor's ✓ only
# when nothing but Slandr's rule reaches 7880 or 7883; another rule from anywhere is a ✗, one from a named address a !
# that names it; neither is ever removed. Slandr's own older ones (the DigitalOcean image's, an old range) are replaced
hdr='Status: active\n\nTo                         Action      From\n--                         ------      ----\n'
narrow='172.17.0.1 7880,7883/tcp   ALLOW       172.18.0.0/16              # Slandr: the containers reach LiveKit\n'
fw_case() { # status lines after the header; doctor run with the rules readable
  fresh_env; echo 'LIVEKIT_PROXY_TRUSTED=172.18.0.0/16' >> "$co/deploy/.env"
  printf 'ENABLED=yes\n' > "$work/ufw.conf"; printf "$hdr$1" > "$STUB/ufw-status"
  rm -f "$STUB/sudo-ok"; touch "$STUB/sudo-status-ok"; : > "$LOG"
}
# (as ufw prints them: a rule without a comment padded with spaces to the comment's column)
fw_case "$narrow"'7880/tcp                   ALLOW       Anywhere                  \n7880/tcp (v6)              ALLOW       Anywhere (v6)             \n'
check 'doctor: the narrow rule and a "7880/tcp ALLOW Anywhere" of the Admin'"'"'s: a ✗ naming it, no ✓, no mark' \
  "level=bad area=firewall text=This machine's firewall has a rule Slandr didn't write that lets anyone reach LiveKit's port 7880 or 7883 at 172.17.0.1: 7880/tcp ALLOW Anywhere. Slandr leaves it; if nothing needs it, remove it on the machine: sudo ufw status numbered, then sudo ufw delete <its number>.|rc=1 area=voice|" \
  "$(doctor_line | paste -sd '|')|$(mark)"
fw_case "$narrow"'172.17.0.1                 ALLOW       Anywhere\n'
check '…"ALLOW Anywhere" to the bridge address, every port: a ✗ naming it' "1 0 rc=1" \
  "$(doctor_line | grep -cF "lets anyone reach LiveKit's port 7880 or 7883 at 172.17.0.1: 172.17.0.1 ALLOW Anywhere. Slandr leaves it") $(doctor_line | grep -c '^level=ok') $(doctor_line | grep -o 'rc=[01]')"
fw_case "$narrow"'7000:8000/tcp              ALLOW       Anywhere\n172.16.0.0/12 7883/tcp     LIMIT       Anywhere\n'
check '…a range of ports, and a range of addresses holding the bridge one: both named in the ✗' "1" \
  "$(doctor_line | grep -cF 'at 172.17.0.1: 7000:8000/tcp ALLOW Anywhere; 172.16.0.0/12 7883/tcp LIMIT Anywhere. Slandr leaves it')"
fw_case "$narrow"'7881/tcp                   ALLOW       Anywhere\n7880/udp                   ALLOW       Anywhere\n10.0.0.1 7880/tcp          ALLOW       Anywhere\nOpenSSH                    ALLOW       Anywhere\n172.17.0.1 7880/tcp        DENY        Anywhere\n'
check '…rules that don'"'"'t reach them (another port, UDP, another address, a program, a DENY): the ✓ as before' \
  "level=ok area=firewall text=This machine's firewall lets only Slandr's containers (172.18.0.0/16) reach LiveKit's ports 7880 and 7883 at 172.17.0.1|rc=0 area=voice" \
  "$(doctor_line | paste -sd '|')"
admin='172.17.0.1 7880,7883/tcp   ALLOW       10.0.0.5                   # monitoring\n'
fw_case "$narrow$admin"'Anywhere                   ALLOW       10.0.0.0/8\nAnywhere on docker0        ALLOW       Anywhere\n'
check '…an Admin'"'"'s rules from one address, a range, and on docker0: a ! naming each (not "anyone"), no ✓, no ✗, no mark' \
  "level=warn area=firewall text=This machine's firewall also lets these reach LiveKit's port 7880 or 7883 at 172.17.0.1, by rules Slandr didn't write, left as they are: 10.0.0.5 (172.17.0.1 7880,7883/tcp ALLOW 10.0.0.5); 10.0.0.0/8 (Anywhere ALLOW 10.0.0.0/8); Anywhere (Anywhere on docker0 ALLOW Anywhere)|rc=0 area=voice|" \
  "$(doctor_line | paste -sd '|')|$(mark)"
echo LIVEKIT_FIREWALL=open >> "$co/deploy/.env"; touch "$STUB/sudo-ok"
out=$(lib 'livekit_firewall_follows' < /dev/null)
check '…a start with the mark set and sudo: the Admin'"'"'s rules never removed (no ufw call), the mark cleared' "0|" "$(wc -l < "$LOG")|$(mark)"
fw_case "$admin"'172.17.0.1 7880,7883/tcp   ALLOW       Anywhere                   # Slandr: the containers reach LiveKit\n'
touch "$STUB/sudo-ok"
out=$(cd "$co/deploy" && ./slandr firewall 2>&1 < /dev/null); rc=$?
check 'deploy/slandr firewall beside an Admin'"'"'s rule: Slandr'"'"'s open one replaced, the Admin'"'"'s kept and named, rc 0' \
  "1 1 0 1 1 rc=0" "$(grep -cxF "ufw allow proto tcp from 172.18.0.0/16 to 172.17.0.1 port 7880,7883 comment Slandr: the containers reach LiveKit" "$LOG") $(grep -cxF 'ufw delete allow proto tcp to 172.17.0.1 port 7880,7883' "$LOG") $(grep -c '10.0.0.5' "$LOG") $(grep -cxF "✓ Slandr's rule lets only its containers (172.18.0.0/16) reach LiveKit's ports 7880 and 7883 at 172.17.0.1." <<<"$out") $(grep -cxF "! These also reach them, by rules Slandr didn't write, left as they are: 10.0.0.5 (172.17.0.1 7880,7883/tcp ALLOW 10.0.0.5)" <<<"$out") rc=$rc"
fw_case "$narrow"'7880/tcp                   ALLOW       Anywhere\n'
touch "$STUB/sudo-ok"
out=$(cd "$co/deploy" && ./slandr firewall 2>&1 < /dev/null); rc=$?
check '…beside an Admin'"'"'s rule from anywhere: nothing removed, a ✗ naming it, rc 1' "0 1 rc=1" \
  "$(grep -c 'ufw delete' "$LOG") $(grep -cF "✗ A rule Slandr didn't write still lets anyone reach LiveKit's port 7880 or 7883 at 172.17.0.1, left as it is: 7880/tcp ALLOW Anywhere." <<<"$out") rc=$rc"
fw_case '172.17.0.1 7880,7883/tcp   ALLOW       172.16.0.0/12              # Slandr: the containers reach LiveKit\n'
touch "$STUB/sudo-ok"
out=$(lib 'livekit_firewall bridge ask' < /dev/null)
check 'the DigitalOcean image'"'"'s rule (Docker'"'"'s private ranges, Slandr'"'"'s comment): the first setup puts the range'"'"'s in its place' "1 1 " \
  "$(grep -cxF "ufw allow proto tcp from 172.18.0.0/16 to 172.17.0.1 port 7880,7883 comment Slandr: the containers reach LiveKit" "$LOG") $(grep -cxF 'ufw delete allow proto tcp from 172.16.0.0/12 to 172.17.0.1 port 7880,7883' "$LOG") $(mark)"
check '…and the image adds that rule, never one from anywhere' "1 0" \
  "$(grep -cxF "ufw allow proto tcp from 172.16.0.0/12 to 172.17.0.1 port 7880,7883 comment 'Slandr: the containers reach LiveKit'" "$repo/deploy/templates/digitalocean/scripts/build.sh") $(grep -c 'ufw allow proto tcp to 172.17.0.1' "$repo/deploy/templates/digitalocean/scripts/build.sh")"

# ------------------------------------------------------------ at a terminal (L's read, N4): why sudo asks, said before it does
fw_case "$narrow" ; rm -f "$STUB/sudo-status-ok"; echo LIVEKIT_FIREWALL=open >> "$co/deploy/.env"
out=$(cd "$co/deploy" && script -qec 'bash -c "source ./lib.sh; livekit_firewall_follows"' /dev/null < /dev/null 2>&1 | tr -d '\r')
check 'a start at a terminal, sudo wanting a password: the reason said first, before sudo asks' "1 1" \
  "$(grep -cxF "This machine's firewall (ufw) needs its rule for LiveKit's ports 7880 and 7883 put right, so sudo asks for your password. Ctrl-C skips it; deploy/slandr firewall does it later." <<<"$out") $(head -n 1 <<<"$out" | grep -c '^This machine.s firewall (ufw) needs')"
touch "$STUB/sudo-ok"; out2=$(cd "$co/deploy" && script -qec 'bash -c "source ./lib.sh; livekit_firewall_follows"' /dev/null < /dev/null 2>&1 | tr -d '\r')
check '…not said when sudo won'"'"'t ask, nor without a terminal' "0 0" "$(grep -c 'so sudo asks for your password' <<<"$out2") $(lib 'livekit_firewall_follows' < /dev/null | grep -c 'so sudo asks')"

# ------------------------------------------------------------ deploy/slandr restart tries again too (L's read, N3)
fw_case '172.17.0.1 7880,7883/tcp   ALLOW       Anywhere                   # Slandr: the containers reach LiveKit\n'
echo LIVEKIT_FIREWALL=open >> "$co/deploy/.env"; touch "$STUB/sudo-ok"
out=$(cd "$co/deploy" && ./slandr restart 2>&1 < /dev/null)
check 'deploy/slandr restart with the mark set: restarted, then the rule put right and the mark gone' "1 1 1 " \
  "$(grep -c '^docker compose .*restart' "$LOG") $(grep -cxF 'ufw delete allow proto tcp to 172.17.0.1 port 7880,7883' "$LOG") $(grep -c '✓ Allowed.' <<<"$out") $(mark)"

echo "---"
echo "$passed passed, $failed failed"
[ "$failed" -eq 0 ]
