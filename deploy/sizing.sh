# shellcheck shell=bash
# Sizing calls to the machine (0.9.0). Sourced by setup.sh and voice.sh,
# after lib.sh. It gathers what the machine is (cores, memory, a Pi or not,
# at home or on a VPS, its upload speed), proposes the call limits, video
# quality and LiveKit's memory for it, says what runs out first, and writes
# them to deploy/.env. The server takes them as the instance's settings
# until first-run setup is done (and again from deploy/voice.sh size);
# Admins change them any time in Instance admin → Voice and video.

# ---- What the machine is (SLANDR_TEST_ROOT: another /proc, for the tests, as deploy/slandr report's)
size_cores=$(nproc 2>/dev/null || echo 1)
size_mem_mb=$(awk '/MemTotal/ { printf "%d", $2 / 1024 }' "${SLANDR_TEST_ROOT:-}/proc/meminfo" 2>/dev/null || echo 0)
size_model=$({ [ -r "${SLANDR_TEST_ROOT:-}/proc/device-tree/model" ] && tr -d '\0' < "${SLANDR_TEST_ROOT:-}/proc/device-tree/model"; } 2>/dev/null || true)
size_is_pi=; [[ ${size_model,,} == *raspberry* ]] && size_is_pi=1
# A private address on the interface the internet goes out of means a home
# router (or a VPS behind one, which looks the same from here).
size_iface=$(ip route show default 2>/dev/null | awk '{ print $5; exit }' || true)
size_addr=$(ip -4 addr show dev "${size_iface:-lo}" 2>/dev/null | awk '/inet / { sub("/.*", "", $2); print $2; exit }' || true)
size_at_home=
case $size_addr in 10.*|192.168.*|172.1[6-9].*|172.2[0-9].*|172.3[01].*|100.6[4-9].*|100.[7-9][0-9].*|100.1[01][0-9].*|100.12[0-7].*) size_at_home=1 ;; esac

machine_words() {
  if [ -n "$size_is_pi" ]; then printf '%s' "$(sed -E 's/^(Raspberry Pi [0-9]+).*/\1/' <<< "$size_model"), $((size_mem_mb / 1024 + (size_mem_mb % 1024 > 512))) GB"
  else printf '%s' "$size_cores core$([ "$size_cores" = 1 ] || printf s), $((size_mem_mb / 1024 + (size_mem_mb % 1024 > 512))) GB"; fi
  [ -n "$size_at_home" ] && printf ', at home (behind a router)' || printf ', on a VPS'
}

# ---- The upload speed, measured (a few seconds of data to Cloudflare's speed
# test) or asked. Sets size_upload (Mbit/s, whole) and size_upload_how.
measure_upload() {
  local bytes_per_s
  bytes_per_s=$(head -c 300000000 /dev/zero 2>/dev/null | curl -s -o /dev/null -w '%{speed_upload}' --max-time 6 -T - \
    -H 'Content-Type: application/octet-stream' https://speed.cloudflare.com/__up 2>/dev/null || true)
  bytes_per_s=${bytes_per_s%%.*}
  [[ $bytes_per_s =~ ^[0-9]+$ ]] && [ "$bytes_per_s" -gt 10000 ] || return 1
  size_upload=$((bytes_per_s * 8 / 1000000))
  [ "$size_upload" -ge 1 ] || size_upload=1
}

ask_upload() {
  local answer
  while :; do
    read -r -p "This connection's upload speed, in Mbit/s (your provider's plan says; a VPS usually has 1000 or more) [100]: " answer
    answer=${answer:-100}
    if [[ $answer =~ ^[0-9]+$ ]] && [ "$answer" -ge 1 ]; then size_upload=$answer; return; fi
    say "A whole number of Mbit/s, please."
  done
}

# Gather the upload: offers the measurement (it contacts Cloudflare), else asks.
gather_upload() {
  local answer
  say "Video is what a connection's upload pays for. Slandr can measure this machine's"
  say "upload by sending a few seconds of data to Cloudflare's speed test"
  say "(speed.cloudflare.com), or you can type the number."
  read -r -p "Measure it now? (y/n) [y]: " answer
  case ${answer:-y} in
    [Yy]*)
      say "Measuring (about six seconds)…"
      if measure_upload; then size_upload_how=measured; say "About $size_upload Mbit/s up."; return; fi
      say "The measurement didn't work (no internet from here, or the test didn't answer)."
      ;;
  esac
  ask_upload
  # shellcheck disable=SC2034 # (size_upload_how is for whoever sources this, as above; nothing reads it yet)
  size_upload_how=typed
}

# ---- Camera places with the video meter on (0.10.0 K11). The meter keeps three hidden listeners in every call with
# anything published, and costs CPU in each: on a Small VPS with every camera place in use at the defaults (25 cameras
# at 720p, 5 screens at 1080p30, 100 people in five calls), it took a box at 88% to saturation and froze video 7.7% of
# the time (the load tests). Its cost is close to fixed: a quarter to a third of a core in five calls
# whether 5 cameras were in them or 20 (23–32%). So with it on, the machine's camera places lose a fixed number,
# METER_CAMERA_CUT on the whole instance, not a share. Measured on a Small VPS under that load (5 minutes a step, each
# step twice but 20): without the meter, 25 cameras 82.4–82.8%; with it, 20 cameras 95.3%, 15 82.8% and 90.9%, 10
# 86.8% and 86.0%, 5 79.0% and 78.7%. The largest step at or under the box's CPU without the meter was 5 of 25: the
# meter costs about 20 camera places' worth (20 fewer cameras took about 35% of a core off LiveKit, room for the
# meter's 23–24% and what LiveKit forwards to it). Counted in places, not vCPUs: what one camera place costs a core is
# known only from this measurement (LiveKit's marginal cost of a camera), and the rows below scale whole budgets
# (voices and screens too) with the cores, so a row's places per vCPU would turn a third of a core into 4 places.
# Larger machines lose the same 20 on the instance, worked out from that cost, not measured; one server's calls lose
# the same share of theirs as the instance does. Both at least one. The cut comes off what the machine's processor
# carries (its row, or more if the numbers given are higher): places already below that (a slow upload's, or fewer
# chosen) lose only what takes them under it, since the meter costs CPU, not upload.
METER_CAMERA_CUT=20
meter_places() { # <places in one server's calls> <places on the instance>, without the meter: prints both with it
  local p=$1 a=$2 bp ba na np
  size_row # (in the caller's $(…), so its numbers stay there)
  bp=$(( p > size_cameras ? p : size_cameras )); ba=$(( a > size_cameras * 5 ? a : size_cameras * 5 ))
  na=$(( ba - METER_CAMERA_CUT )); [ "$na" -ge 1 ] || na=1
  np=$(( (bp * na * 2 + ba) / (2 * ba) )); [ "$np" -ge 1 ] || np=1; [ "$np" -le "$na" ] || np=$na
  printf '%s %s' "$(( p < np ? p : np ))" "$(( a < na ? a : na ))"
}

# The machine's row (0.9.0; the Pi's row is settled in 0.9.2): sets size_name, size_people, size_cameras,
# size_screens (per server), size_all_people and size_memory from the processor and memory alone.
size_row() {
  if [ -n "$size_is_pi" ]; then size_name="Raspberry Pi"; size_people=15; size_cameras=3; size_screens=1; size_all_people=40; size_memory=$([ "$size_mem_mb" -ge 7000 ] && echo 2g || echo 1g)
  elif [ "$size_cores" -ge 8 ] && [ "$size_mem_mb" -ge 15000 ]; then size_name="Large"; size_people=100; size_cameras=20; size_screens=10; size_all_people=600; size_memory=4g
  elif [ "$size_cores" -ge 4 ] && [ "$size_mem_mb" -ge 7000 ]; then size_name="Medium"; size_people=50; size_cameras=10; size_screens=5; size_all_people=300; size_memory=2g
  else size_name="Small VPS"; size_people=30; size_cameras=5; size_screens=3; size_all_people=150; size_memory=1g; fi
}

# ---- The proposal. Sets size_name, size_people, size_cameras, size_screens
# (per server), size_all_people, size_all_cameras, size_all_screens (the
# instance), size_talking and size_talking_carried (one channel, 0.9.18),
# size_channel_people and size_budget (one call, 0.9.18 slice 7b),
# size_memory, size_camera_q, size_screen_q and size_why.
propose_size() {
  local up=${size_upload:-1000}
  # The machine's row (size_row, above)
  size_row
  # People talking at once in one channel (0.9.18, part seven): half of what the load tests' "one channel, everyone
  # talking" row carried on a machine this size: 30 on a Raspberry Pi 5 as Slandr ships
  # and on a small VPS (2 vCPUs), 60 on 4 vCPUs; no 8-core machine was tested, so 120 there is twice the 4-core one.
  # Half keeps one busy channel from taking the machine in an edge case; an Admin can raise it toward what was carried.
  case $size_name in Large) size_talking_carried=120 ;; Medium) size_talking_carried=60 ;; *) size_talking_carried=30 ;; esac
  size_talking=$((size_talking_carried / 2))
  # Video from the upload: a presentation costs about its bitrate per viewer
  # (1080p30 is 5 Mbit/s each), a camera channel of six about 16 Mbit/s.
  if [ "$up" -ge 150 ]; then size_screen_q=1080p30; size_camera_q=720p
  elif [ "$up" -ge 60 ]; then size_screen_q=720p30; size_camera_q=540p
  elif [ "$up" -ge 25 ]; then size_screen_q=720p15; size_camera_q=360p
  elif [ "$up" -ge 10 ]; then size_screen_q=720p5; size_camera_q=360p
  else size_screen_q=360p15; size_camera_q=360p; fi
  # A slow upload also caps how many: about 1 Mbit/s per voice channel of ten,
  # 3 Mbit/s per camera, so under 100 Mbit/s the connection, not the machine, sets them.
  size_why="$( [ -n "$size_is_pi" ] && printf 'A Raspberry Pi' || printf '%s machine' "$size_name") ($(machine_words)): the processor and memory are the limit."
  if [ "$up" -lt 100 ]; then
    local cams=$((up / 3)); [ "$cams" -ge 1 ] || cams=1
    local people=$((up * 3)); [ "$people" -ge 5 ] || people=5
    [ "$cams" -lt "$size_cameras" ] && size_cameras=$cams
    [ "$people" -lt "$size_people" ] && size_people=$people
    [ $((people * 3)) -lt "$size_all_people" ] && size_all_people=$((people * 3))
    [ "$size_screens" -gt 1 ] && [ "$up" -lt 40 ] && size_screens=1
    # Every voice talking goes out to everyone listening: on a slow upload, no more than half of one server's people
    local talk=$((size_people / 2)); [ "$talk" -ge 2 ] || talk=2
    [ "$talk" -lt "$size_talking" ] && size_talking=$talk
    size_why="$( [ -n "$size_at_home" ] && printf 'Home connection' || printf 'Connection'), $up Mbit/s up: video is the limit."
  fi
  size_all_cameras=$((size_cameras * 5)); size_all_screens=$((size_screens * 5))
  # With the video meter on (size_meter=1, deploy/voice.sh): fewer camera places, to leave it room (above); what they'd
  # be without it is kept, for deploy/voice.sh meter off to put back
  size_cameras_plain=$size_cameras; size_all_cameras_plain=$size_all_cameras
  [ -z "${size_meter:-}" ] || read -r size_cameras size_all_cameras <<< "$(meter_places "$size_cameras" "$size_all_cameras")"
  # People in one call (0.9.18, slice 7b): a call's cost is its voices forwarded, everyone talking sent to everyone
  # else. The "all talking" row is that budget for a machine this size, carried × (carried − 1): 870 on 2 vCPUs (the
  # droplet run of 2026-10-21 carried 15 talking to 59 others as cleanly, and failed at 15 to 149). With size_talking
  # places to talk it leaves room for budget ÷ talking + 1 people, to the nearest 5: 60 with 15 talking on 2 vCPUs,
  # 120 with 30 on 4. On a slow upload each forwarded voice costs the voice quality's bitrate (VOICE_QUALITY, 48 kbit/s
  # unless set) and about 20 kbit/s of packets and the copy against loss, so the upload can be the budget.
  size_budget=$((size_talking_carried * (size_talking_carried - 1)))
  local voice_kbit
  voice_kbit=${VOICE_QUALITY:-$(declare -F env_get >/dev/null && env_get VOICE_QUALITY 48k)}
  voice_kbit=${voice_kbit%k}; [[ $voice_kbit =~ ^[0-9]+$ ]] || voice_kbit=48
  [ "$up" -lt 100 ] && [ $((up * 1000 / (voice_kbit + 20))) -lt "$size_budget" ] && size_budget=$((up * 1000 / (voice_kbit + 20)))
  size_channel_people=$(size_people_for "$size_talking")
}

# People in one call for a number talking at once: the budget ÷ talking + 1, to the nearest 5, at least 2 (0.9.18).
size_people_for() { # <talking>
  local p=$(( (size_budget / ${1:-1} + 1 + 2) / 5 * 5 ))
  [ "$p" -ge 2 ] || p=2
  printf '%s' "$p"
}

# What an hour of a presentation costs at a screen step, for `viewers` people, in GB.
presentation_gb() { # <step> <viewers>
  local mbit
  case $1 in 360p15) mbit=4 ;; 720p5) mbit=8 ;; 720p15) mbit=15 ;; 720p30) mbit=20 ;; 1080p15) mbit=25 ;; 1080p30) mbit=50 ;; 1080p60) mbit=80 ;; *) mbit=50 ;; esac
  # mbit is tenths of Mbit/s; GB an hour = Mbit/s × 3600 / 8 / 1000
  printf '%d' $((mbit * 3600 * $2 / 8 / 1000 / 10))
}

show_size() {
  say "Proposed for this machine ($(machine_words)):"
  say "  Each server's calls      $size_people people, $size_cameras camera$([ "$size_cameras" = 1 ] || printf s), $size_screens screen share$([ "$size_screens" = 1 ] || printf s) at once"
  say "  The whole instance       $size_all_people people, $size_all_cameras cameras, $size_all_screens screen shares"
  say "  Talking at once          $size_talking in any one voice channel (the load test carried $size_talking_carried all talking on a machine this size$([ "$size_name" = Large ] && printf ', projected from 4 cores'))"
  say "  People in one call       $size_channel_people in any one voice channel ($size_talking talking to everyone else: within the $size_budget voices forwarded that carried)"
  say "  Video sent               cameras up to $size_camera_q, screen shares up to $size_screen_q"
  [ -z "${size_meter:-}" ] || say "  The video meter is on, so camera places are fewer: $size_cameras and $size_all_cameras, from $size_cameras_plain and $size_all_cameras_plain without it"
  say "  LiveKit's memory         $size_memory"
  say "  Why: $size_why"
  say "  An hour of a screen share to 50 viewers at $size_screen_q sends about $(presentation_gb "$size_screen_q" 50) GB."
  [ -n "$size_at_home" ] || say "  (A VPS's monthly transfer allowance can't be measured; its provider's plan says.)"
}

# Let the Creator change any number; then write them. Reads `ask` from the caller.
confirm_size() {
  local answer
  read -r -p "Keep these? (y to keep, n to change each) [y]: " answer
  case ${answer:-y} in [Nn]*) ;; *) return ;; esac
  local v k
  for v in "size_people:People in one server's calls" "size_cameras:Cameras in one server's calls" "size_screens:Screen shares in one server's calls" \
           "size_all_people:People in calls on the whole instance" "size_all_cameras:Cameras on the whole instance" "size_all_screens:Screen shares on the whole instance" \
           "size_talking:People talking at once in any one voice channel" "size_channel_people:People in any one voice channel's call"; do
    # The variable's name before the colon (bash applies ${!…} before %%, so ${!v%%:*} named a variable that can't exist)
    k=${v%%:*}
    # The people in one call follow the talking number just chosen (0.9.18, slice 7b): its default is worked out again
    [ "$k" = size_channel_people ] && size_channel_people=$(size_people_for "$size_talking")
    while :; do
      read -r -p "${v#*:} [${!k}]: " answer
      answer=${answer:-${!k}}
      [[ $answer =~ ^[0-9]+$ ]] && [ "$answer" -ge 1 ] && [ "$answer" -le 10000 ] && { [ "$k" != size_channel_people ] || { [ "$answer" -ge 2 ] && [ "$answer" -le 2000 ]; }; } && { printf -v "$k" '%s' "$answer"; break; }
      [ "$k" = size_channel_people ] && say "A number from 2 to 2000." || say "A number from 1 to 10000."
    done
  done
  while :; do
    read -r -p "Cameras: 360p, 540p, 720p or 1080p [$size_camera_q]: " answer; answer=${answer:-$size_camera_q}
    case $answer in 360p|540p|720p|1080p) size_camera_q=$answer; break ;; esac
  done
  while :; do
    read -r -p "Screen shares: 360p15, 720p5, 720p15, 720p30, 1080p15, 1080p30 or 1080p60 [$size_screen_q]: " answer; answer=${answer:-$size_screen_q}
    case $answer in 360p15|720p5|720p15|720p30|1080p15|1080p30|1080p60) size_screen_q=$answer; break ;; esac
  done
  while :; do
    read -r -p "LiveKit's memory, like 1g or 2g [$size_memory]: " answer; answer=${answer:-$size_memory}
    [[ $answer =~ ^[0-9]+[mMgG]$ ]] && { size_memory=$answer; break; }
  done
}

# The sizes as .env lines (setup writes them into the new file; voice.sh puts them).
size_env_lines() {
  local mib=${size_memory%[mMgG]}
  case ${size_memory: -1} in g|G) mib=$((mib * 1024)) ;; esac
  cat <<EOF
CALL_PEOPLE_PER_SERVER=$size_people
CALL_CAMERAS_PER_SERVER=$size_cameras
CALL_SCREENS_PER_SERVER=$size_screens
CALL_PEOPLE=$size_all_people
CALL_CAMERAS=$size_all_cameras
CALL_SCREENS=$size_all_screens
CALL_TALKING=$size_talking
CALL_CHANNEL_PEOPLE=$size_channel_people
CALL_SIZED_CORES=$size_cores
CAMERA_QUALITY=$size_camera_q
SCREEN_QUALITY=$size_screen_q
LIVEKIT_MEMORY=$size_memory
LIVEKIT_GOMEMLIMIT=$((mib * 85 / 100))MiB
EOF
  # With the meter on, the camera places without it (deploy/voice.sh meter off puts them back)
  [ -z "${size_meter:-}" ] || printf 'CALL_CAMERAS_WITHOUT_METER=%s,%s\n' "$size_cameras_plain" "$size_all_cameras_plain"
}

# The video meter's recommendation (0.10.0), for setup's end and deploy/voice.sh size: on machines above a Small
# VPS, where there's CPU to spare for it, said plainly; nothing on a Small VPS or a Pi, where it costs the calls
meter_advice() {
  case ${size_name:-} in Medium|Large) ;; *) return 0 ;; esac
  say "The video meter is off. On a machine this size, turn it on if you want calls protected against abuse: it takes"
  say "down video sent past the call's limits within seconds, and it costs CPU in every call it's in (about a third of a"
  say "core in 25 calls with video, measured on a Small VPS), so camera places are fewer with it. To turn it on:"
  say "  deploy/voice.sh meter on"
}

# The network card's queue (0.9.0): with a port for each connection, video
# bursts overflow the kernel's default queue of 1,000 packets; 10,000 keeps
# them clean. Set now and at every boot (a small systemd service), with sudo.
QUEUE_UNIT=/etc/systemd/system/slandr-voice-queue.service
queue_iface() { ip route show default 2>/dev/null | awk '{ print $5; exit }' || true; }
queue_now() { local i; i=$(queue_iface); [ -n "$i" ] && cat "/sys/class/net/$i/tx_queue_len" 2>/dev/null || true; }
queue_help() {
  local i; i=$(queue_iface)
  say "With a port for each connection, the network card's queue should hold 10,000"
  say "packets (it holds $(queue_now) now). To set it now and at every boot:"
  say "  sudo tee $QUEUE_UNIT >/dev/null <<'UNIT'"
  say "[Unit]"
  say "Description=A longer network queue for Slandr's calls"
  say "After=network-online.target"
  say "[Service]"
  say "Type=oneshot"
  say "ExecStart=/sbin/ip link set ${i:-eth0} txqueuelen 10000"
  say "[Install]"
  say "WantedBy=multi-user.target"
  say "UNIT"
  say "  sudo systemctl daemon-reload && sudo systemctl enable --now slandr-voice-queue"
}
queue_set() {
  local i; i=$(queue_iface)
  [ -n "$i" ] || { say "? Couldn't tell which network interface the internet goes out of; see the guide for the queue."; return 0; }
  if [ "$(queue_now)" -ge 10000 ] 2>/dev/null && [ -f "$QUEUE_UNIT" ]; then say "✓ The network queue on $i holds $(queue_now) packets, at every boot."; return 0; fi
  if ! command -v sudo >/dev/null || ! command -v systemctl >/dev/null; then queue_help; return 0; fi
  # With nobody at the keyboard (setup.sh --yes, 0.9.18) sudo can't ask for a password: only one that needs none
  if { [ ! -t 0 ] || [ -n "${SLANDR_YES:-}" ] || [ -n "${SLANDR_NO_SUDO:-}" ]; } && [ "$(id -u)" != 0 ] && ! sudo -n true 2>/dev/null; then queue_help; return 0; fi
  say "Setting the network queue on $i to 10,000 packets, now and at every boot (asks for sudo)…"
  if sudo tee "$QUEUE_UNIT" >/dev/null <<UNIT && sudo systemctl daemon-reload && sudo systemctl enable --now slandr-voice-queue >/dev/null 2>&1; then
[Unit]
Description=A longer network queue for Slandr's calls
After=network-online.target

[Service]
Type=oneshot
ExecStart=$(command -v ip || echo /sbin/ip) link set $i txqueuelen 10000

[Install]
WantedBy=multi-user.target
UNIT
    say "✓ The network queue on $i holds $(queue_now) packets."
  else
    say "✗ That didn't work. By hand:"; queue_help
  fi
}
