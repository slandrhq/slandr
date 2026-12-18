#!/bin/sh
# Run by the nginx image before nginx starts (0.10.0): how many live connections one address may hold open at once,
# SOCKETS_PER_ADDRESS (1000 unless set; an IPv6 address by its /64), and an IPv6 /48 twice as many. A whole
# number from 1 to 1000000, or the web container stops here with a message rather than as a broken nginx.conf.
# nginx.conf's location /socket.io/ includes what this writes.
set -eu
value=${SOCKETS_PER_ADDRESS:-1000}
if ! printf '%s' "$value" | grep -Eq '^[1-9][0-9]{0,6}$' || [ "$value" -gt 1000000 ]; then
  echo "SOCKETS_PER_ADDRESS must be a whole number from 1 to 1000000 (live connections one address may hold open; 1000 by default), not \"$value\"." >&2
  exit 1
fi
# …and (0.10.2) the handshakes (new live connections) one address may start: SOCKET_CONNECTS_PER_MINUTE (120 unless set,
# the API's own setting, passed here too), four times it a minute with a burst of as many, and an IPv6 /48 twice that:
# twice what the API itself takes (two times it, the /48 four), so the API's count is the one an address meets, and
# nginx refuses only a flood past it, cheaply. The API reads it by the same rule, and stops with the same words
# (apps/server/src/config.ts; test/unit/config.test.mjs runs this for each case), so the two never disagree: one line
# only (grep reads each line of a value written over several).
connects=${SOCKET_CONNECTS_PER_MINUTE:-120}
if ! printf '%s' "$connects" | grep -Eq '^[1-9][0-9]{0,6}$' || [ "$(printf '%s' "$connects" | wc -l)" -ne 0 ] || [ "$connects" -gt 1000000 ]; then
  echo "SOCKET_CONNECTS_PER_MINUTE must be a whole number from 1 to 1000000 (new live connections a minute from one address; 120 by default), not \"$connects\"." >&2
  exit 1
fi
dir=${NGINX_ENVSUBST_OUTPUT_DIR:-/etc/nginx/generated}
printf '# SOCKETS_PER_ADDRESS=%s (17-slandr-sockets.sh): an address (IPv6: its /64), and an IPv6 /48 twice as many\nlimit_conn sockets %s;\nlimit_conn sockets48 %s;\n# SOCKET_CONNECTS_PER_MINUTE=%s: handshakes, a burst of as many as a minute allows\nlimit_req zone=handshakes burst=%s nodelay;\nlimit_req zone=handshakes48 burst=%s nodelay;\n' "$value" "$value" "$((value * 2))" "$connects" "$((connects * 4))" "$((connects * 8))" > "$dir/sockets.conf"
printf '# SOCKET_CONNECTS_PER_MINUTE=%s (17-slandr-sockets.sh): handshakes a minute from an address (IPv6: its /64), and an IPv6 /48\nlimit_req_zone $handshake_key zone=handshakes:10m rate=%sr/m;\nlimit_req_zone $handshake_block_key zone=handshakes48:10m rate=%sr/m;\n' "$connects" "$((connects * 4))" "$((connects * 8))" > "$dir/handshakes.conf"
