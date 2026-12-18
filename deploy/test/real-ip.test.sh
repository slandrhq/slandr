#!/usr/bin/env bash
# Whom the web server believes X-Forwarded-For from (0.10.0, S94), on a scratch copy of deploy/ and the web image's
# script, with a stand-in for docker on PATH, so nothing real is touched:
#  - docker/nginx/18-slandr-real-ip.sh: REAL_IP_FROM empty, every private address as before; addresses and ranges,
#    IPv4 and IPv6, separated by spaces or commas; "range !address": that range but the address, exactly (checked with
#    Python's ipaddress, at the edges and for 60 random ranges and addresses, IPv4 and IPv6); anything else (a name, a
#    range too wide, an address out of every range, a glob, more than 100) stopping the container with a message and
#    writing nothing;
#  - lib.sh's web_trusts_network after a start: with Caddy or a tunnel, Compose's network's ranges (IPv4 and IPv6) but
#    their gateway, written and the web container started again once, then left; a proxy on this machine
#    (HTTP_BIND=127.0.0.1): the IPv4 gateway alone; a proxy elsewhere: what was set kept, empty or not; no network to
#    read: what was written kept; a gateway Docker didn't name: the range's first address; what it writes taken by the
#    script, the gateway believed for nothing and every other address of the range for once;
#  - good_real_ip (setup's --proxy-from): what the script takes, and nothing else;
#  - deploy/compose.yml read by `docker compose config` (when Docker is here): REAL_IP_FROM from deploy/.env reaching
#    the web container as written, and empty when it isn't set.
#   bash deploy/test/real-ip.test.sh            (CI; REAL_IP_TEST_DIR=<folder> to work somewhere else than mktemp's)
set -uo pipefail
repo=$(cd "$(dirname "$0")/../.." && pwd)
work=$(mktemp -d "${REAL_IP_TEST_DIR:-${TMPDIR:-/tmp}}/slandr-real-ip.XXXXXX") || { echo "real-ip.test.sh: no work folder (mktemp failed); stopping before anything runs" >&2; exit 1; }
[ -d "$work" ] || exit 1
trap "[ -n \"\${KEEP_WORK:-}\" ] || rm -rf \"\$work\"" EXIT
command -v python3 >/dev/null || { echo "python3 is needed"; exit 1; }
real_docker=$(command -v docker || true)
export LOG="$work/calls.log" STUB="$work"
: > "$LOG"
passed=0 failed=0
check() { # name, expected, actual
  if [ "$2" = "$3" ]; then passed=$((passed + 1)); echo "PASS  $1"
  else failed=$((failed + 1)); echo "FAIL  $1"; echo "      expected: $(printf '%q' "$2")"; echo "      got:      $(printf '%q' "$3")"; fi
}

co="$work/slandr"
mkdir -p "$co/deploy" "$co/docker/nginx" "$work/bin" "$work/gen"
cp "$repo"/deploy/*.sh "$repo/deploy/slandr" "$repo/deploy/compose.yml" "$co/deploy/"
cp "$repo/docker/nginx/18-slandr-real-ip.sh" "$co/docker/nginx/"
printf '{\n  "name": "slandr",\n  "version": "1.0.0",\n  "private": true\n}\n' > "$co/package.json"
script="$co/docker/nginx/18-slandr-real-ip.sh"

# The script as the web container runs it: what it writes ("" when it wrote nothing), its exit code, what it said
gen() { # REAL_IP_FROM
  rm -f "$work/gen/real-ip.conf"
  (cd "$work/gen" && REAL_IP_FROM=$1 NGINX_ENVSUBST_OUTPUT_DIR="$work/gen" sh "$script") > "$work/said" 2>&1
  echo $? > "$work/rc"
}
ranges() { sed -n 's/^set_real_ip_from \(.*\);$/\1/p' "$work/gen/real-ip.conf" 2>/dev/null; }
# Whether the ranges written are exactly REAL_IP_FROM's ranges without its !addresses: none overlapping, none missing
exact() { python3 -c '
import ipaddress, sys
want, got = sys.argv[1].replace(",", " ").split(), [ipaddress.ip_network(r) for r in sys.argv[2].split()]
nets = [ipaddress.ip_network(e, strict=False) for e in want if not e.startswith("!")]
for x in (ipaddress.ip_address(e[1:]) for e in want if e.startswith("!")):
    nets = [p for n in nets for p in ((n.address_exclude(ipaddress.ip_network(x)) if x.version == n.version and x in n else [n]))]
key = lambda n: (n.version, n)
print("exact" if sorted(got, key=key) == sorted(nets, key=key) else f"differs: {sorted(map(str, got))} for {sorted(map(str, nets))}")
' "$1" "$(ranges | tr '\n' ' ')"; }

# ------------------------------------------------------------ the web image's script
gen ''
check 'REAL_IP_FROM empty: every private address, as before 0.10.0' "0 10.0.0.0/8 172.16.0.0/12 192.168.0.0/16 127.0.0.1 fc00::/7 ::1" "$(cat "$work/rc") $(ranges | xargs)"
gen ' , '
check '…spaces and commas alone are empty too' "0 6" "$(cat "$work/rc") $(ranges | wc -l)"
gen '172.18.0.0/16 !172.18.0.1'
check 'Compose'"'"'s range but its gateway: 16 ranges, exactly the range without the gateway' "0 16 exact" "$(cat "$work/rc") $(ranges | wc -l) $(exact '172.18.0.0/16 !172.18.0.1')"
check '…the setting written above them, as given' '# REAL_IP_FROM=172.18.0.0/16 !172.18.0.1 (18-slandr-real-ip.sh)' "$(head -n 1 "$work/gen/real-ip.conf")"
gen 'fd8e:1234:5678::/64 !fd8e:1234:5678::1'
check '…IPv6: a /64 but its gateway, 64 ranges, exactly' "0 64 exact" "$(cat "$work/rc") $(ranges | wc -l) $(exact 'fd8e:1234:5678::/64 !fd8e:1234:5678::1')"
v='172.18.0.0/16,!172.18.0.1 fd8e:1234:5678::/64 !fd8e:1234:5678::1 !172.18.255.255 192.168.1.5 ::1'
gen "$v"
check '…both, two addresses out of one range, single addresses, commas: exactly' "0 exact" "$(cat "$work/rc") $(exact "$v")"
gen '0.0.0.0/0 !203.0.113.7 ::/0 !2001:db8::7'
check '…the whole of IPv4 and IPv6 but one address each: 160 ranges, exactly' "0 160 exact" "$(cat "$work/rc") $(ranges | wc -l) $(exact '0.0.0.0/0 !203.0.113.7 ::/0 !2001:db8::7')"
gen 'FD00:ABCD::/32 !fd00:abcd:0:0:0:0:0:1 10.1.2.3/8'
check '…capitals, an address written out in full, a range with its low bits set: exactly' "0 exact" "$(cat "$work/rc") $(exact 'FD00:ABCD::/32 !fd00:abcd:0:0:0:0:0:1 10.1.2.3/8')"
# Overlapping ranges (Codex F8 C-SHOULD 3): the address left out of every range holding it, not the first only
held() { python3 -c '
import ipaddress, sys
x = ipaddress.ip_address(sys.argv[1])
print("held by " + " ".join(r for r in sys.argv[2].split() if ipaddress.ip_network(r).version == x.version and x in ipaddress.ip_network(r)) if any(ipaddress.ip_network(r).version == x.version and x in ipaddress.ip_network(r) for r in sys.argv[2].split()) else "in none")
' "$1" "$(ranges | tr '\n' ' ')"; }
for v in '172.18.0.0/16 172.18.0.0/24 !172.18.0.1' '172.18.0.0/24 172.18.0.0/16 !172.18.0.1' '172.18.0.1 172.18.0.0/16 !172.18.0.1' 'fd00:1::/64 fd00:1::/120 !fd00:1::1'; do
  gen "$v"
  check "overlapping ranges, $v: the address in none of the ranges written, exactly the ranges without it" "0 in none exact" \
    "$(cat "$work/rc") $(held "$(sed -n 's/.*!//p' <<<"$v")") $(exact "$v")"
done
# 60 random ranges with an address in each (30 IPv4, 30 IPv6), one at a time
python3 -c '
import ipaddress, random
random.seed(94)
for v in (4, 6):
    for _ in range(30):
        bits = 32 if v == 4 else 128
        p = random.randint(0, bits)
        a = ipaddress.ip_address(random.getrandbits(bits)) if v == 4 else ipaddress.IPv6Address(random.getrandbits(128))
        n = ipaddress.ip_network(f"{a}/{p}", strict=False)
        x = n.network_address + random.randint(0, n.num_addresses - 1)
        print(f"{n} !{x}")
' > "$work/random"
bad_random=0
whole=0
while read -r v; do
  gen "$v"
  # (a /32 or /128 without its one address leaves nothing: refused, said, since round 2 of F8's read)
  if [ "${v%% *}" = "${v##*!}/32" ] || [ "${v%% *}" = "${v##*!}/128" ]; then
    whole=$((whole + 1))
    [ "$(cat "$work/rc") $(grep -c 'leaves out every address it lists' "$work/said")" = "1 1" ] || { bad_random=$((bad_random + 1)); echo "      $v: $(cat "$work/rc")"; }
    continue
  fi
  [ "$(cat "$work/rc") $(exact "$v")" = "0 exact" ] || { bad_random=$((bad_random + 1)); echo "      $v: $(cat "$work/rc") $(exact "$v")"; }
done < "$work/random"
check "…60 random ranges and an address in each, IPv4 and IPv6: each exactly the range without it ($whole a single address, refused as leaving nothing)" 0 "$bad_random"
touch "$work/gen/a-file"
for bad in 'caddy' '1.2.3.4/33' 'fd00::/129' '1.2.3.256' '1.2.3' '01234.1.1.1' 'fd00:::1' '1:2:3:4:5:6:7:8:9' '1::2::3' 'fd00::12345' \
  '::ffff:1.2.3.4' '!1.2.3.4' '172.18.0.0/16 !10.0.0.1' '172.18.0.0/16 !172.18.0.0/24' '172.18.0.0/16 !172.18.0.1 !172.18.0.1' '*' \
  '172.18.0.0/16;' '10.0.0.0/8 $(id)' "$(printf '10.0.0.%d ' $(seq 0 100))" '1.2.3.4/32 !1.2.3.4' '10.0.0.0/8 !10.0.0.1 !10.0.0.1'; do
  gen "$bad"
  check "refused: $(printf '%q' "$bad" | cut -c1-60) (exit 1, said why and what it is, nothing written)" "1 1 none" \
    "$(cat "$work/rc") $(grep -c 'The web container stops here until REAL_IP_FROM is fixed' "$work/said") $([ -e "$work/gen/real-ip.conf" ] && echo written || echo none)"
done
gen 'caddy'
check '…the reason in a sentence' 1 "$(grep -cF 'REAL_IP_FROM must be addresses or ranges nginx believes X-Forwarded-For from (172.18.0.0/16, fd00:1::/64), separated by spaces, with !address leaving one out of a range; "caddy" is neither.' "$work/said")"
gen '172.18.0.0/16 !10.0.0.1'
check '…an address out of every range said as such' 1 "$(grep -cxF 'REAL_IP_FROM: 10.0.0.1 is in none of the ranges it lists.' "$work/said")"
# (read F8 round 2 N2) The same address left out twice: said as such, not as out of every range; every address left
# out (nothing believed): said, not written as a file that believes no one
gen '10.0.0.0/8 !10.0.0.1 !10.0.0.1'
check '…the same address left out twice said as such' "1 0" "$(grep -cxF 'REAL_IP_FROM leaves out 10.0.0.1 twice: write it once.' "$work/said") $(grep -c 'in none of the ranges' "$work/said")"
gen '1.2.3.4/32 !1.2.3.4'
check '…every address it lists left out: said' 1 "$(grep -cxF "REAL_IP_FROM leaves out every address it lists, so nginx would believe X-Forwarded-For from no one: list the proxy's addresses, or leave REAL_IP_FROM empty." "$work/said")"

# ------------------------------------------------------------ after a start: lib.sh, web_trusts_network
# docker: Compose's default network by its labels when $STUB/ranges has lines ("range gateway", as `network inspect`
# prints them with the template lib.sh gives), every call logged
cat > "$work/bin/docker" <<'SH'
#!/bin/bash
echo "docker $*" >> "$LOG"
case "$*" in
  info|"compose version") exit 0 ;;
  "network ls -q "*) [ -s "$STUB/ranges" ] && echo 5a1d0c0ffee ;;
  "network inspect 5a1d0c0ffee -f {{range .IPAM.Config}}{{.Subnet}} {{.Gateway}}{{println}}{{end}}") cat "$STUB/ranges" ;;
  "network inspect 5a1d0c0ffee -f "*) echo "unexpected: $*" >> "$LOG" ;;
esac
exit 0
SH
chmod +x "$work/bin/docker"
export PATH="$work/bin:$PATH"
lib() { (cd "$co/deploy" && bash -c "source ./lib.sh; $1" 2>&1); }
env_line() { grep -E "^$1=" "$co/deploy/.env" | tail -n 1; }
fresh_env() { printf 'PUBLIC_URL=https://chat.example.com\nPOSTGRES_PASSWORD=x\nBETTER_AUTH_SECRET=y\nREDIS_PASSWORD=z\nVIDEO_METER_SECRET=w\nCOMPOSE_PROFILES=%s\nHTTP_BIND=%s\n' "$1" "$2" > "$co/deploy/.env"; }
ups() { grep -c 'compose -f compose.yml up -d --no-build --wait web' "$LOG"; }
printf '172.18.0.0/16 172.18.0.1\nfd8e:1234:5678::/64 fd8e:1234:5678::1\n' > "$STUB/ranges"

fresh_env caddy,voice 127.0.0.1; : > "$LOG"
lib web_trusts_network > /dev/null
check 'Caddy: Compose'"'"'s ranges but their gateways written, the web container started again once, the network found by its labels' \
  "REAL_IP_FROM=172.18.0.0/16 !172.18.0.1 fd8e:1234:5678::/64 !fd8e:1234:5678::1 1 1 0" \
  "$(env_line REAL_IP_FROM) $(ups) $(grep -c 'network ls -q --filter label=com.docker.compose.project=slandr --filter label=com.docker.compose.network=default' "$LOG") $(grep -c unexpected "$LOG")"
gen "$(env_line REAL_IP_FROM | cut -d= -f2-)"
check '…taken by the web image'"'"'s script: the gateways believed for nothing, every other address of both ranges for once' "0 exact" \
  "$(cat "$work/rc") $(exact '172.18.0.0/16 !172.18.0.1 fd8e:1234:5678::/64 !fd8e:1234:5678::1')"
: > "$LOG"
lib web_trusts_network > /dev/null
check '…the same at the next start: the web container left alone' 0 "$(ups)"
printf '192.168.240.0/20 192.168.240.1\n' > "$STUB/ranges"
lib web_trusts_network > /dev/null
check '…Docker gave the network another range: written, started again' "REAL_IP_FROM=192.168.240.0/20 !192.168.240.1 1" "$(env_line REAL_IP_FROM) $(ups)"
: > "$STUB/ranges"; : > "$LOG"
lib web_trusts_network > /dev/null
check '…no network to read (Slandr not started): what was written kept, nothing started' "REAL_IP_FROM=192.168.240.0/20 !192.168.240.1 0" "$(env_line REAL_IP_FROM) $(ups)"
printf '172.18.0.0/16 172.18.0.1\nfd8e:1234:5678::/64 fd8e:1234:5678::1\n' > "$STUB/ranges"
fresh_env tunnel 127.0.0.1; : > "$LOG"
lib web_trusts_network > /dev/null
check 'a tunnel: the same as Caddy' "REAL_IP_FROM=172.18.0.0/16 !172.18.0.1 fd8e:1234:5678::/64 !fd8e:1234:5678::1 1" "$(env_line REAL_IP_FROM) $(ups)"
fresh_env '' 127.0.0.1; : > "$LOG"
lib web_trusts_network > /dev/null
check 'a proxy on this machine (HTTP_BIND=127.0.0.1): the IPv4 gateway alone, how it arrives through the published port' "REAL_IP_FROM=172.18.0.1 1" "$(env_line REAL_IP_FROM) $(ups)"
fresh_env '' 0.0.0.0; echo 'REAL_IP_FROM=192.168.1.5' >> "$co/deploy/.env"; : > "$LOG"
lib web_trusts_network > /dev/null
check 'a proxy elsewhere: the address given at setup kept, nothing started' "REAL_IP_FROM=192.168.1.5 0" "$(env_line REAL_IP_FROM) $(ups)"
fresh_env voice 0.0.0.0; echo 'REAL_IP_FROM=' >> "$co/deploy/.env"; : > "$LOG"
lib web_trusts_network > /dev/null
check '…none given: left empty (every private address, as before), nothing started' "REAL_IP_FROM= 0" "$(env_line REAL_IP_FROM) $(ups)"
fresh_env '' ''; : > "$LOG"
lib web_trusts_network > /dev/null
check '…HTTP_BIND not set (Compose'"'"'s default, 0.0.0.0): the same' "0 0" "$(grep -c '^REAL_IP_FROM=' "$co/deploy/.env") $(ups)"
printf '172.20.0.0/16 \nfd8e:1::/64\n' > "$STUB/ranges"
fresh_env caddy 127.0.0.1
lib web_trusts_network > /dev/null
check 'a gateway Docker didn'"'"'t name: the range'"'"'s first address, Docker'"'"'s own choice' "REAL_IP_FROM=172.20.0.0/16 !172.20.0.1 fd8e:1::/64 !fd8e:1::1" "$(env_line REAL_IP_FROM)"
printf 'not-a-range 1.2.3.4\n172.21.0.0/16 172.21.0.1\n' > "$STUB/ranges"
fresh_env caddy 127.0.0.1
lib web_trusts_network > /dev/null
check '…a line that isn'"'"'t a range: passed over' "REAL_IP_FROM=172.21.0.0/16 !172.21.0.1" "$(env_line REAL_IP_FROM)"
fresh_env caddy 127.0.0.1; printf '172.18.0.0/16 172.18.0.1\n' > "$STUB/ranges"
printf '#!/bin/bash\necho "docker $*" >> "$LOG"\ncase "$*" in "network ls -q "*) echo 5a1d0c0ffee ;; "network inspect "*) cat "$STUB/ranges" ;; *" up "*) exit 1 ;; esac\nexit 0\n' > "$work/bin/docker"
out=$(lib 'web_trusts_network; echo "rc=$?"')
check '…the web container not starting again: said, what was written before put back (the next start tries again), the start not failed' "1 0 rc=0" \
  "$(grep -cxF '! The web container didn'"'"'t start again with REAL_IP_FROM=172.18.0.0/16 !172.18.0.1: deploy/slandr logs web says why.' <<<"$out") $(grep -c '^REAL_IP_FROM=.' "$co/deploy/.env") $(tail -n 1 <<<"$out")"

# ------------------------------------------------------------ setup's --proxy-from: good_real_ip
good=0
for v in 192.168.1.5 10.0.0.0/24 'fd00::5' '10.0.0.0/8, 192.168.0.0/16' '172.18.0.0/16 !172.18.0.1'; do lib "good_real_ip '$v'" > /dev/null && good=$((good + 1)); done
check 'good_real_ip: addresses, ranges, lists and !addresses the script takes' 5 "$good"
bad=0
for v in '' caddy proxy.lan '1.2.3.4/33' '!1.2.3.4' '10.0.0.0/8 $(id)' '"10.0.0.1"' '10.0.0.1 #x'; do lib "good_real_ip $(printf '%q' "$v")" > /dev/null || bad=$((bad + 1)); done
check '…and refuses what it doesn'"'"'t (a name, a range too wide, an address alone with !, a command, quotes, a comment)' 8 "$bad"

# ------------------------------------------------------------ deploy/compose.yml, read by docker compose config
if [ -n "$real_docker" ] && "$real_docker" compose version > /dev/null 2>&1; then
  cfg() { (cd "$co/deploy" && COMPOSE_PROFILES='' "$real_docker" compose -p slandr-real-ip-test -f compose.yml config --format json 2>/dev/null) \
    | python3 -c 'import json, sys; print(repr(json.load(sys.stdin)["services"]["web"]["environment"].get("REAL_IP_FROM")))'; }
  fresh_env '' 127.0.0.1; echo 'REAL_IP_FROM=172.18.0.0/16 !172.18.0.1 fd8e:1234:5678::/64 !fd8e:1234:5678::1' >> "$co/deploy/.env"
  check 'deploy/compose.yml: REAL_IP_FROM reaches the web container as deploy/.env has it, spaces and all' \
    "'172.18.0.0/16 !172.18.0.1 fd8e:1234:5678::/64 !fd8e:1234:5678::1'" "$(cfg)"
  fresh_env '' 127.0.0.1
  check '…not set: empty (every private address)' "''" "$(cfg)"
  # What each start writes after the server is up (REAL_IP_FROM, HOST_ADDRESSES, LIVEKIT_PROXY_TRUSTED) mustn't change
  # the server's settings, or the next start makes the server again (f8e: a second update.sh --no-pull did, after the
  # update from 0.9.21 wrote them, and again after HOST_ADDRESSES changed)
  srv() { (cd "$co/deploy" && COMPOSE_PROFILES='' "$real_docker" compose -p slandr-real-ip-test -f compose.yml config --format json 2>/dev/null) \
    | python3 -c 'import hashlib, json, sys; e = json.load(sys.stdin)["services"]["server"]["environment"]; print(len(e), sorted(k for k in ("REAL_IP_FROM", "HOST_ADDRESSES", "LIVEKIT_PROXY_TRUSTED") if e.get(k)), hashlib.sha256(json.dumps(e, sort_keys=True).encode()).hexdigest()[:16])'; }
  fresh_env '' 127.0.0.1; before=$(srv)
  printf '%s\n' 'REAL_IP_FROM=172.18.0.0/16 !172.18.0.1' 'HOST_ADDRESSES=203.0.113.7 10.0.0.5' 'LIVEKIT_PROXY_TRUSTED=172.18.0.0/16' >> "$co/deploy/.env"
  check '…the server'"'"'s settings the same with REAL_IP_FROM, HOST_ADDRESSES and LIVEKIT_PROXY_TRUSTED written as without (none of them reaches it)' \
    "same []" "$([ -n "$before" ] && [ "$(srv)" = "$before" ] && echo same || echo "differ: $before / $(srv)") $(srv | sed -E 's/^[0-9]+ (\[[^]]*\]).*/\1/')"
  fresh_env '' 127.0.0.1
else
  echo "SKIP  deploy/compose.yml read by docker compose config (no Docker here)"
fi

echo ""
echo "$passed passed, $failed failed"
[ "$failed" = 0 ]
