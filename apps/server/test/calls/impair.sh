#!/bin/sh
# Makes the test LiveKit's network worse on purpose (compose.yml here), and
# better again. Both directions: what LiveKit sends (the interface's own
# queue) and what it receives (redirected through an ifb device, which has a
# queue of its own). Only the browsers' side; the API's side stays clean.
#
#   impair.sh loss 5             5% of packets lost, each way
#   impair.sh delay 200 30       200 ms more each way, give or take 30 ms
#   impair.sh upload 1mbit       what LiveKit receives (the browsers' upload) capped
#   impair.sh cut                nothing gets through either way (100% loss)
#   impair.sh clear              as it was
#   impair.sh show               what is set now
#
# With --ports 50123,50124 at the end, only the traffic of those ports on the
# browsers' machine is touched (one person's call: their browser's ends of its
# connections to LiveKit, from its own getStats), and everyone else's call is
# left as it was. Without, everything on that side.
set -eu
NET=${CALLS_NET_CONTAINER:-slandr-calls-net-1}
run() { docker exec "$NET" sh -c "$1"; }

CMD=${1:-show}
[ $# -gt 0 ] && shift
PORTS=""
ARGS=""
while [ $# -gt 0 ]; do
  case "$1" in
    --ports) PORTS=$(echo "${2:?a comma-separated list}" | tr ',' ' '); shift 2 ;;
    *) ARGS="$ARGS $1"; shift ;;
  esac
done
# shellcheck disable=SC2086
set -- $ARGS

# The interface on the browsers' side, by its address (Docker names interfaces in no promised order)
DEV=$(docker exec "$NET" sh -c "ip -o -4 addr show | awk '/ 172\\.31\\.77\\.10\\// {print \$2}'")
[ -n "$DEV" ] || { echo "no interface with 172.31.77.10 in $NET: is the stack up?" >&2; exit 1; }

clear_all() {
  run "tc qdisc del dev $DEV root 2>/dev/null; tc qdisc del dev $DEV ingress 2>/dev/null; tc qdisc del dev ifb0 root 2>/dev/null; true"
}
# Incoming packets go through ifb0, where a root qdisc can hold them as an outgoing one does.
ingress_to_ifb() {
  run "ip link show ifb0 >/dev/null 2>&1 || ip link add ifb0 type ifb; ip link set ifb0 up
    tc qdisc add dev $DEV handle ffff: ingress
    tc filter add dev $DEV parent ffff: protocol all u32 match u32 0 0 action mirred egress redirect dev ifb0"
}
# One qdisc ($2) on a device ($1): on everything, or with --ports only on what matches those ports ($3: dport going
# out to the browser, sport coming in from it), everything else passing through a band of its own untouched.
shape() {
  if [ -z "$PORTS" ]; then
    run "tc qdisc add dev $1 root $2"
    return
  fi
  run "tc qdisc add dev $1 root handle 1: prio bands 4 priomap 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0
    tc qdisc add dev $1 parent 1:4 handle 40: $2"
  for p in $PORTS; do run "tc filter add dev $1 parent 1: protocol ip prio 1 u32 match ip $3 $p 0xffff flowid 1:4"; done
}
both() {
  clear_all
  ingress_to_ifb
  shape "$DEV" "netem $1" dport
  shape ifb0 "netem $1" sport
}

case "$CMD" in
  loss) both "loss ${1:?percent}%" ;;
  delay) both "delay ${1:?ms}ms ${2:-0}ms distribution normal" ;;
  upload)
    clear_all
    ingress_to_ifb
    # A token bucket on what arrives: the rate, a burst of a few packets, and a queue of about 200 ms before it drops.
    shape ifb0 "tbf rate ${1:?rate, e.g. 1mbit} burst 32kbit latency 200ms" sport
    ;;
  cut) both "loss 100%" ;;
  clear) clear_all ;;
  show) run "tc qdisc show dev $DEV; tc filter show dev $DEV 2>/dev/null; tc qdisc show dev ifb0 2>/dev/null; true" ;;
  *) echo "usage: impair.sh loss <percent> | delay <ms> [jitter ms] | upload <rate> | cut | clear | show  [--ports p1,p2]" >&2; exit 2 ;;
esac
