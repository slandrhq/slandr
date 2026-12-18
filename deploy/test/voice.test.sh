#!/usr/bin/env bash
# The video meter and deploy/voice.sh (0.10.0, K11; off unless turned on since k11f), on a scratch copy of deploy/ with
# stand-ins for docker (every call logged; the instance's camera places in a file, moved by call-sizes.js --swap as the
# server moves them) and curl on PATH, so nothing real is touched; the real Compose, where there is one, reads
# compose.yml to say what would start:
#  - voice here, as setup writes it: the meter off and not started; `meter on` starts it (its own profile) and lowers
#    the camera places setup wrote, in deploy/.env and on the instance; `meter off` stops it, removes its container and
#    puts them back; a place an Admin set by hand is left, with what fits said; `meter on` twice lowers them once;
#  - `size` with the meter on proposes fewer camera places and keeps what they'd be without it;
#  - the recommendation at the end of setup: on machines above a Small VPS only;
#  - `elsewhere`: the meter off there and not started, said; `meter on` turns it on there (its own profile, its
#    LiveKit the one elsewhere, the cost said) without touching camera places, and `meter off` off again; moving
#    elsewhere with it on beside this machine's LiveKit turns it off and puts the camera places back;
#  - `meter on` with voice off: refused.
#   bash deploy/test/voice.test.sh            (CI; VOICE_TEST_DIR=<folder> to work somewhere else than mktemp's)
set -uo pipefail
repo=$(cd "$(dirname "$0")/../.." && pwd)
work=$(mktemp -d "${VOICE_TEST_DIR:-${TMPDIR:-/tmp}}/slandr-voice.XXXXXX") || { echo "voice.test.sh: no work folder (mktemp failed); stopping before anything runs" >&2; exit 1; }
[ -d "$work" ] || exit 1
trap "[ -n \"\${KEEP_WORK:-}\" ] || rm -rf \"\$work\"" EXIT
real_docker=$(command -v docker || true)
mkdir -p "$work/bin"
export LOG="$work/calls.log"
: > "$LOG"
passed=0 failed=0
check() { # name, expected, actual
  if [ "$2" = "$3" ]; then passed=$((passed + 1)); echo "PASS  $1"
  else failed=$((failed + 1)); echo "FAIL  $1"; echo "      expected: $(printf '%q' "$2")"; echo "      got:      $(printf '%q' "$3")"; fi
}

co="$work/slandr"
mkdir -p "$co/deploy"
cp "$repo"/deploy/*.sh "$repo/deploy/slandr" "$repo/deploy/compose.yml" "$co/deploy/"
printf '{\n  "name": "slandr",\n  "version": "1.0.0",\n  "private": true\n}\n' > "$co/package.json"

export INSTANCE="$work/instance"
cat > "$work/bin/docker" <<'SH'
#!/bin/bash
# The daemon's version (1.0.0, lib.sh's floor), not logged: what's counted is what Compose is asked
[ "$*" = 'version -f {{.Server.Version}}' ] && { echo 29.1.3; exit 0; }
echo "docker $*" >> "$LOG"
case "$*" in
  # Compose's start failing once a file is there (FAIL_UP)
  "compose -f compose.yml up -d --wait --remove-orphans") [ ! -e "${FAIL_UP:-/nonexistent}" ] || { echo "up failed" >&2; exit 1; } ;;
  "network inspect bridge -f "*) echo 172.17.0.1 ;;
  # The server's call-sizes.js --swap (lib/callSizes.ts swapCallLimits): each KEY=from:to moved where the instance has
  # from; one already at to is said so (moved by nothing); else kept
  "compose -f compose.yml exec -T server node dist/scripts/call-sizes.js --swap "*)
    shift 9
    for a in "$@"; do
      k=${a%%=*}; v=${a#*=}; from=${v%:*}; to=${v#*:}; cur=$(sed -n "s/^$k=//p" "$INSTANCE")
      if [ "$cur" = "$from" ] && [ "$from" != "$to" ]; then sed -i "s/^$k=.*/$k=$to/" "$INSTANCE"; echo "$k set $to"
      elif [ "$cur" = "$to" ]; then echo "$k already $to"; else echo "$k kept $cur"; fi
    done ;;
esac
exit 0
SH
printf '#!/bin/bash\necho 200\n' > "$work/bin/curl"
# The machine (sizing.sh): a Small VPS unless a check says otherwise (CORES, MEM_MB, PI), whatever runs the test
printf '#!/bin/bash\necho "${CORES:-2}"\n' > "$work/bin/nproc"
export SLANDR_TEST_ROOT="$work/machine"
mkdir -p "$SLANDR_TEST_ROOT/proc/device-tree"
machine() { # <cores> <memory in MB> [pi]
  export CORES=$1
  printf 'MemTotal:        %s kB\n' "$(( $2 * 1024 ))" > "$SLANDR_TEST_ROOT/proc/meminfo"
  if [ -n "${3:-}" ]; then printf 'Raspberry Pi 5 Model B Rev 1.0\0' > "$SLANDR_TEST_ROOT/proc/device-tree/model"
  else rm -f "$SLANDR_TEST_ROOT/proc/device-tree/model"; fi
}
machine 2 3911
chmod +x "$work/bin"/*
export PATH="$work/bin:$PATH"

secret64() { head -c 32 /dev/urandom | od -An -tx1 | tr -d ' \n'; }
env_of() { sed -n "s/^$1=//p" "$co/deploy/.env" | tail -n 1; }
fresh() { # a deploy/.env as setup writes it with voice here (Caddy and voice)
  cat > "$co/deploy/.env" <<ENV
PUBLIC_URL=https://chat.example.com
DOMAIN=chat.example.com
COMPOSE_PROFILES=caddy,voice
POSTGRES_PASSWORD=$(secret64)
BETTER_AUTH_SECRET=$(secret64)
REDIS_PASSWORD=$(secret64)
POSTGRES_APP_USER=slandr_app
POSTGRES_APP_PASSWORD=$(secret64)
LIVEKIT_API_KEY=slandr
LIVEKIT_API_SECRET=$(secret64)
LIVEKIT_URL=
LIVEKIT_HOST=
LIVEKIT_CSP=
VIDEO_METER=off
VIDEO_METER_SECRET=$(secret64)
LIVEKIT_BIND=172.17.0.1
LIVEKIT_UDP_PORT=7882
CALL_CAMERAS_PER_SERVER=5
CALL_CAMERAS=25
ENV
  chmod 600 "$co/deploy/.env"
  printf 'CALL_CAMERAS_PER_SERVER=5\nCALL_CAMERAS=25\n' > "$INSTANCE"
  : > "$LOG"
}
inst() { printf '%s/%s' "$(sed -n 's/^CALL_CAMERAS_PER_SERVER=//p' "$INSTANCE")" "$(sed -n 's/^CALL_CAMERAS=//p' "$INSTANCE")"; }
places() { printf '%s/%s %s' "$(env_of CALL_CAMERAS_PER_SERVER)" "$(env_of CALL_CAMERAS)" "$(env_of CALL_CAMERAS_WITHOUT_METER)"; }
rm_meter() { grep -c 'compose -f compose.yml rm -sf meter' "$LOG"; }
voice() { (cd "$co/deploy" && bash voice.sh "$@") > "$work/out" 2>&1; echo $?; }
said() { grep -cF -- "$1" "$work/out"; }
# What the real Compose would start with this deploy/.env, and where the meter would reach LiveKit
starts_meter() {
  [ -n "$real_docker" ] || { echo 'no Compose'; return; }
  # Asked up to three times (2026-11-20): on CI's runner `compose config` now and then fails, which read as "not
  # started" in a different check each run; its error goes to the run's log when every try fails.
  local services
  for _ in 1 2 3; do
    services=$(cd "$co/deploy" && "$real_docker" compose -f compose.yml --env-file .env config --services 2>"$work/compose-err") && break
    services=''
    sleep 1
  done
  [ -n "$services" ] || sed 's/^/      compose config: /' "$work/compose-err" >&2
  grep -qx meter <<< "$services" && echo yes || echo no
}
meter_livekit() {
  [ -n "$real_docker" ] || { echo 'no Compose'; return; }
  (cd "$co/deploy" && "$real_docker" compose -f compose.yml --env-file .env --profile meter config --format json 2>/dev/null) |
    python3 -c 'import json,sys; print(json.load(sys.stdin)["services"]["meter"]["environment"]["METER_LIVEKIT_URL"])' 2>/dev/null || echo '?'
}

# ------------------------------------------------------------ voice here
fresh
check 'voice here, as setup writes it (0.10.0 k11f): the meter off, not started' "off no" "$(env_of VIDEO_METER) $(starts_meter)"
code=$(voice meter on)
check '…meter on: VIDEO_METER=on, its own profile, started, reaching LiveKit on the bridge' "0 on caddy,voice,meter yes ws://172.17.0.1:7880" \
  "$code $(env_of VIDEO_METER) $(env_of COMPOSE_PROFILES) $(starts_meter) $(meter_livekit)"
check '…fewer camera places, in deploy/.env (what they were kept) and on the instance, said; its cost in CPU said, none in participants' \
  "1/5 5,25 1/5 1 1 1 0" "$(places) $(inst) $(said 'Cameras in one server'"'"'s calls: 1 (from 5).') $(said 'Cameras on the whole instance: 5 (from 25).') $(said 'costs CPU in every call') $(said 'billed')"
code=$(voice meter on)
check '…meter on again: the places lowered once only' "0 1/5 5,25 1/5" "$code $(places) $(inst)"
: > "$LOG"
code=$(voice meter off)
check '…meter off: VIDEO_METER=off, its profile gone, its container removed, not started, said' "0 off caddy,voice 1 no 1" \
  "$code $(env_of VIDEO_METER) $(env_of COMPOSE_PROFILES) $(rm_meter) $(starts_meter) $(said 'The video meter is off')"
check '…the camera places put back, in deploy/.env and on the instance' "5/25  5/25 1" "$(places) $(inst) $(said 'Cameras in one server'"'"'s calls: 5 (from 1).')"
# An Admin's own number for one server's cameras (Instance admin → Voice and video)
fresh
sed -i 's/^CALL_CAMERAS_PER_SERVER=.*/CALL_CAMERAS_PER_SERVER=8/' "$INSTANCE"
code=$(voice meter on)
check 'a place set by hand: left on the instance, what fits said; the other lowered' "0 8/5 1" "$code $(inst) $(said 'Cameras in one server'"'"'s calls: 8, set by hand in Control panel → Voice and video, so left as it is; with the video meter on, about 1 fit this machine.')"
code=$(voice meter off)
check '…meter off: the hand-set one still left, the other put back' "0 8/25 5/25 " "$code $(inst) $(places)"

# ------------------------------------------------------------ voice.sh size with the meter on, and setup's advice
fresh
sed -i 's/^VIDEO_METER=.*/VIDEO_METER=on/' "$co/deploy/.env"
code=$( (cd "$co/deploy" && printf 'n\n500\ny\n' | bash voice.sh size) > "$work/out" 2>&1; echo $?)
w=$(env_of CALL_CAMERAS_WITHOUT_METER)
want=$( (cd "$co/deploy" && say() { :; }; source ./sizing.sh; meter_places "${w%,*}" "${w#*,}" | tr ' ' /) )
check 'size with the meter on: fewer camera places proposed, what they'"'"'d be without it kept, said' "0 $want 1" \
  "$code $(env_of CALL_CAMERAS_PER_SERVER)/$(env_of CALL_CAMERAS) $(said 'The video meter is on, so camera places are fewer')"
# The cut at each size (0.10.0 K11, k11f fix round 2): the same 20 camera places off the whole instance, one server's
# calls the same share of theirs, at least one each; numbers below what the processor carries lose only what takes
# them under it
cut() { (cd "$co/deploy" && say() { :; }; source ./sizing.sh; meter_places "$1" "$2" | tr ' ' /); }
check 'the cut: a Small VPS 5/25 → 1/5, a slow upload'"'"'s 4/20 → 1/5, more given by hand (10/50) → 6/30' "1/5 1/5 6/30" "$(cut 5 25) $(cut 4 20) $(cut 10 50)"
machine 4 7900
check '…a Medium machine 10/50 → 6/30, a slow upload'"'"'s 4/20 kept' "6/30 4/20" "$(cut 10 50) $(cut 4 20)"
machine 8 16000
check '…a Large machine 20/100 → 16/80' "16/80" "$(cut 20 100)"
machine 4 8000 pi
check '…a Raspberry Pi 3/15 → 1/1' "1/1" "$(cut 3 15)"
# meter on and off at each size, through deploy/voice.sh: the cut, in deploy/.env and on the instance, and back
fresh_at() { fresh; sed -i "s/^CALL_CAMERAS_PER_SERVER=.*/CALL_CAMERAS_PER_SERVER=$1/; s/^CALL_CAMERAS=.*/CALL_CAMERAS=$2/" "$co/deploy/.env" "$INSTANCE"; }
on_off() { # <cores> <MB> <per server> <instance> [pi]: meter on, then off
  machine "$1" "$2" "${5:-}"; fresh_at "$3" "$4"
  local c1 on_places on_inst c2
  c1=$(voice meter on); on_places=$(places); on_inst=$(inst)
  c2=$(voice meter off)
  printf '%s %s %s %s %s %s' "$c1" "$on_places" "$on_inst" "$c2" "$(places)" "$(inst)"
}
check 'meter on and off on a Small VPS: 1/5 in both, then 5/25' "0 1/5 5,25 1/5 0 5/25  5/25" "$(on_off 2 3911 5 25)"
check '…on a Medium machine: 6/30, then 10/50' "0 6/30 10,50 6/30 0 10/50  10/50" "$(on_off 4 7900 10 50)"
check '…on a Large machine: 16/80, then 20/100' "0 16/80 20,100 16/80 0 20/100  20/100" "$(on_off 8 16000 20 100)"
check '…on a Raspberry Pi: 1/1, then 3/15' "0 1/1 3,15 1/1 0 3/15  3/15" "$(on_off 4 8000 3 15 pi)"
# An Admin's own 8 per server on a Medium machine: kept across on and off, what fits said each way
machine 4 7900; fresh_at 10 50; sed -i 's/^CALL_CAMERAS_PER_SERVER=.*/CALL_CAMERAS_PER_SERVER=8/' "$INSTANCE"
code=$(voice meter on); a1="$code $(inst) $(said 'with the video meter on, about 6 fit this machine.')"
code=$(voice meter off)
check '…an Admin'"'"'s own 8 per server on a Medium machine: kept with the meter on (about 6 said) and off (about 10), the other moved and back' \
  "0 8/30 1 0 8/50 10/50  1" "$a1 $code $(inst) $(places) $(said 'with the video meter off, about 10 fit this machine.')"
machine 2 3911
advice() { (cd "$co/deploy" && say() { printf '%s\n' "$*"; }; source ./sizing.sh; export size_name=$1; meter_advice) | grep -c 'deploy/voice.sh meter on'; }
check 'setup'"'"'s advice: said on a Medium and a Large machine, not on a Small VPS or a Pi' "1 1 0 0" "$(advice Medium) $(advice Large) $(advice 'Small VPS') $(advice 'Raspberry Pi')"

# ------------------------------------------------------------ a LiveKit elsewhere
fresh
lk_secret=$(printf 'k%.0s' {1..40})
elsewhere() { (cd "$co/deploy" && printf 'APIkey\n%s\n' "$lk_secret" | bash voice.sh elsewhere wss://lk.example.com) > "$work/out" 2>&1; echo $?; }
code=$(elsewhere)
check 'elsewhere: voice there, the meter off, its container removed, said, no note of why' "0 wss://lk.example.com caddy off 1 1 0" \
  "$code $(env_of LIVEKIT_URL) $(env_of COMPOSE_PROFILES) $(env_of VIDEO_METER) $(rm_meter) $(said 'deploy/voice.sh meter on turns it on') $(grep -c '^VIDEO_METER_ELSEWHERE=' "$co/deploy/.env")"
check '…and not started' no "$(starts_meter)"
code=$(voice meter on)
check '…meter on: its own profile, VIDEO_METER=on, the cost said, camera places untouched' "0 caddy,meter on 1 5/25  5/25" "$code $(env_of COMPOSE_PROFILES) $(env_of VIDEO_METER) $(said 'three hidden participants') $(places) $(inst)"
check '…started, reaching the LiveKit elsewhere' "yes wss://lk.example.com" "$(starts_meter) $(meter_livekit)"
: > "$LOG"
code=$(voice meter off)
check '…meter off: its profile gone, VIDEO_METER=off, its container removed, not started' "0 caddy off 1 no" \
  "$code $(env_of COMPOSE_PROFILES) $(env_of VIDEO_METER) $(rm_meter) $(starts_meter)"
# On there, then voice back here: still on, beside this machine's LiveKit now, the camera places making room for it
code=$(voice meter on)
code=$( (cd "$co/deploy" && bash voice.sh on < /dev/null) > "$work/out" 2>&1; echo $?)
check '…voice back here with it on: still on, its profile kept, fewer camera places, in deploy/.env and on the instance' "0 on caddy,meter,voice 1/5 5,25 1/5" \
  "$code $(env_of VIDEO_METER) $(env_of COMPOSE_PROFILES) $(places) $(inst)"
# On beside this machine's LiveKit, then moved elsewhere
fresh
voice meter on > /dev/null
code=$(elsewhere)
check 'elsewhere with the meter on here: turned off, its profile gone, the camera places put back, said' "0 off caddy 5/25  5/25 1" \
  "$code $(env_of VIDEO_METER) $(env_of COMPOSE_PROFILES) $(places) $(inst) $(said 'it was on beside this machine')"

# ------------------------------------------------------------ the meter's places kept straight (k11f fix round 1)
export FAIL_UP="$work/fail-up"
# Voice off and on again with the meter on: started again with voice, the places as they were
fresh
voice meter on > /dev/null; voice off > /dev/null
code=$(voice on < /dev/null)
check 'meter on, voice off, voice on: still on, its profile back, started, the places as they were' "0 on yes yes 1/5 5,25 1/5" \
  "$code $(env_of VIDEO_METER) $([[ ,$(env_of COMPOSE_PROFILES), == *,meter,* ]] && echo yes || echo no) $(starts_meter) $(places) $(inst)"
# A meter on whose start fails: the instance's places moved by the next meter on, and put back by meter off
fresh
touch "$FAIL_UP"; c1=$(voice meter on); rm -f "$FAIL_UP"
check 'meter on whose start fails: deploy/.env lowered, the instance not yet' "1 1/5 5,25 5/25" "$c1 $(places) $(inst)"
c2=$(voice meter on)
check '…meter on again: the instance moved too, said' "0 1/5 1/5 1" "$c2 $(env_of CALL_CAMERAS_PER_SERVER)/$(env_of CALL_CAMERAS) $(inst) $(said 'Cameras in one server'"'"'s calls: 1 (from 5).')"
c3=$(voice meter off)
check '…meter off: back to 5/25 in both, nothing said to be set by hand' "0 5/25  5/25 0" "$c3 $(places) $(inst) $(said 'set by hand')"
# A meter off whose start fails: deploy/.env keeps the meter's numbers until the instance's are put back
fresh
voice meter on > /dev/null
touch "$FAIL_UP"; c1=$(voice meter off); rm -f "$FAIL_UP"
check 'meter off whose start fails: deploy/.env and the instance both still at the meter'"'"'s' "1 off 1/5 5,25 1/5" "$c1 $(env_of VIDEO_METER) $(places) $(inst)"
c2=$(voice meter off)
check '…meter off again: both put back' "0 5/25  5/25" "$c2 $(places) $(inst)"
# On, off, on, off three times: no drift
fresh
for _ in 1 2 3; do voice meter on > /dev/null; voice meter off > /dev/null; done
check 'meter on and off three times: 5/25 in both, nothing kept' "5/25  5/25 " "$(places) $(inst) $(env_of CALL_CAMERAS_MOVED_FOR_METER)"
# VIDEO_METER=watch set by hand costs the same: meter on lowers the places as from off
fresh; sed -i 's/^VIDEO_METER=.*/VIDEO_METER=watch/' "$co/deploy/.env"
code=$(voice meter on)
check 'watch set by hand, then meter on: the places lowered as for on' "0 1/5 5,25 1/5" "$code $(places) $(inst)"
# An Admin's own 1 per server, the meter's number: not taken as the scripts', so kept across meter on and off, said
fresh; sed -i 's/^CALL_CAMERAS_PER_SERVER=.*/CALL_CAMERAS_PER_SERVER=1/' "$INSTANCE"
voice meter on > /dev/null; code=$(voice meter off)
check 'an Admin'"'"'s own 1 per server across meter on and off: kept, what fits said; the other put back' "0 1/25 5/25  1" \
  "$code $(inst) $(places) $(said 'Cameras in one server'"'"'s calls: 1, set by hand in Control panel → Voice and video, so left as it is; with the video meter off, about 5 fit this machine.')"

# ------------------------------------------------------------ voice off
fresh
sed -i 's/^COMPOSE_PROFILES=.*/COMPOSE_PROFILES=caddy/; s/^LIVEKIT_API_SECRET=.*/LIVEKIT_API_SECRET=/' "$co/deploy/.env"
code=$(voice meter on)
check 'voice off: meter on refused, said why, nothing changed' "1 1 off" "$([ "$code" != 0 ] && echo 1) $(said 'Voice is off') $(env_of VIDEO_METER)"
check '…and the meter not started' no "$(starts_meter)"

# ------------------------------------------------------------ typed sizes
# "n" at "Keep these?" asks each number, after "n" to measuring the upload and 500 Mbit/s typed (since 0.9.0 it stopped
# the script: ${!v%%:*} named a variable that can't exist)
machine 2 3911; fresh
code=$( (cd "$co/deploy" && printf 'n\n500\nn\n\n3\n\n\n12\n\n\n\n\n\n\n\n\n' | bash voice.sh size) > "$work/out" 2>&1; echo $?)
check 'size, "n" at "Keep these?": each number asked, the typed ones written (3 and 12 cameras)' \
  "0 3/12" "$code $(env_of CALL_CAMERAS_PER_SERVER)/$(env_of CALL_CAMERAS)"

# ------------------------------------------------------------ voice.sh memory: its size read by lib.sh's mib_of, which
# the server's SERVER_MEMORY shares since 0.10.2 (a whole number with m or g)
fresh
code=$(voice memory 2g)
check 'memory 2g: LIVEKIT_MEMORY written, and where it starts cleaning up (85%)' "0 2g 1740MiB" "$code $(env_of LIVEKIT_MEMORY) $(env_of LIVEKIT_GOMEMLIMIT)"
code=$(voice memory 1536M)
check '…1536M' "0 1536M 1305MiB" "$code $(env_of LIVEKIT_MEMORY) $(env_of LIVEKIT_GOMEMLIMIT)"
code=$(voice memory 08g)
check '…08g (a leading zero is still ten'"'"'s)' "0 08g 6963MiB" "$code $(env_of LIVEKIT_MEMORY) $(env_of LIVEKIT_GOMEMLIMIT)"
for size in 2gb 1.5g abc 2048 -1g 99999999g; do
  code=$(voice memory "$size")
  check "…$size: not a size, nothing written" "1 1 08g" "$code $(said "Not a size: $size (use m or g, for example 768m or 2g)") $(env_of LIVEKIT_MEMORY)"
done
code=$(voice memory 128m)
check '…128m: under what LiveKit needs, nothing written' "1 1 08g" "$code $(said 'LiveKit needs at least 256m.') $(env_of LIVEKIT_MEMORY)"

# ------------------------------------------------------------ the server's memory limit (0.10.2, read S1): each
# voice.sh and tunnel.sh command that writes deploy/.env or makes containers again, and deploy/slandr rotate-secret,
# refuses a SERVER_MEMORY Slandr refuses first (64m, which Compose would give the server; abc, at which Compose stops
# partway): its sentence, deploy/.env as it was, and Docker not asked at all. 1g goes on to Docker
memtry() { # SERVER_MEMORY, script and its arguments → exit, sentences, deploy/.env, Docker's calls
  local before code
  fresh; sed -i '/SERVER_MEMORY/d' "$co/deploy/.env"; [ -z "$1" ] || printf 'SERVER_MEMORY=%s\n' "$1" >> "$co/deploy/.env"
  shift
  before=$(sha256sum < "$co/deploy/.env"); : > "$LOG"
  (cd "$co/deploy" && env -u SERVER_MEMORY TMPDIR="$work" timeout 60 bash "$@") < /dev/null > "$work/out" 2>&1; code=$?
  printf '%s %s %s %s' "$code" "$(grep -c '^Error: Nothing changed: SERVER_MEMORY in deploy/\.env \(is 64m, and the server needs at least 512m\|isn'"'"'t a size Slandr takes\)' "$work/out")" \
    "$([ "$(sha256sum < "$co/deploy/.env")" = "$before" ] && echo same || echo written)" "$(wc -l < "$LOG")"
}
token=$(printf 'a%.0s' $(seq 80))
for cmd in 'voice.sh on' 'voice.sh off' 'voice.sh turn off' 'voice.sh memory 2g' 'voice.sh ports one' 'voice.sh size' 'voice.sh elsewhere wss://lk.example.com' \
  'voice.sh meter on' 'voice.sh meter off' "tunnel.sh on $token" 'tunnel.sh off' 'slandr rotate-secret --yes' 'slandr rotate-secret --finish'; do
  # shellcheck disable=SC2086 # (the command's words)
  for v in 64m abc; do check "SERVER_MEMORY=$v, ${cmd%% a*}: refused in its sentence, deploy/.env as it was, Docker not asked" "1 1 same 0" "$(memtry "$v" $cmd)"; done
  # shellcheck disable=SC2086
  r=$(memtry 1g $cmd)
  check "SERVER_MEMORY=1g, ${cmd%% a*}: not refused, Docker asked" "0 yes" "$(set -- $r; echo "$2 $([ "$4" -gt 0 ] && echo yes)")"
done
# What only reads is left alone: voice.sh check and memory with no size
for cmd in 'voice.sh check' 'voice.sh memory'; do
  # shellcheck disable=SC2086
  r=$(memtry 64m $cmd)
  check "SERVER_MEMORY=64m, $cmd: not refused (it writes nothing; doctor names the setting)" "0 same yes" "$(set -- $r; echo "$2 $3 $([ "$4" -gt 0 ] && echo yes)")"
done
# The scripts' Compose calls that make a container (lib.sh compose: up, create, run) ask too; the others don't
compose_says() { fresh; printf 'SERVER_MEMORY=%s\n' "$1" >> "$co/deploy/.env"; shift; : > "$LOG"
  (cd "$co/deploy" && env -u SERVER_MEMORY bash -c 'source ./lib.sh; compose "$@"; echo "rc=$?"' _ "$@") 2>&1 < /dev/null | grep -c '^Error: SERVER_MEMORY in deploy/.env is 64m'
  wc -l < "$LOG"; }
for sub in 'up -d --wait' 'create server' 'run --rm server true'; do
  # shellcheck disable=SC2086
  check "lib.sh compose $sub with SERVER_MEMORY=64m: refused, Docker not asked" "1 0" "$(compose_says 64m $sub | paste -sd' ')"
  # shellcheck disable=SC2086
  check "…with 1g: asked" "0 1" "$(compose_says 1g $sub | paste -sd' ')"
done
check 'lib.sh compose ps with SERVER_MEMORY=64m: asked as before (it makes nothing)' "0 1" "$(compose_says 64m ps | paste -sd' ')"

echo "---"
echo "$passed passed, $failed failed"
[ "$failed" -eq 0 ]
