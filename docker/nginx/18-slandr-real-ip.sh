#!/bin/sh
# Run by the nginx image before nginx starts (0.10.0, S94): whom nginx believes X-Forwarded-For from, REAL_IP_FROM, so
# nobody else can choose the address the per-address limits count. Addresses and ranges (172.18.0.0/16, fd00:1::/64,
# 127.0.0.1), separated by spaces or commas; "!address" leaves that one address out of a range listed (Docker's gateway,
# which is how the machine itself arrives: deploy/lib.sh, web_trusts_network, writes "range !gateway" for Caddy and a
# tunnel). Empty, every private address, as before 0.10.0 (a template, or an instance not yet updated). Anything else
# stops the web container here with a message rather than as a broken nginx.conf. nginx.conf includes what this writes.
set -euf
value=${REAL_IP_FROM:-}
out=${NGINX_ENVSUBST_OUTPUT_DIR:-/etc/nginx/generated}/real-ip.conf
list=$(printf '%s' "$value" | tr ',' ' ')
if [ -z "$(printf '%s' "$list" | tr -d ' \t')" ]; then
  printf '# REAL_IP_FROM is empty (18-slandr-real-ip.sh): every private address, as before 0.10.0\n' > "$out"
  for a in 10.0.0.0/8 172.16.0.0/12 192.168.0.0/16 127.0.0.1 fc00::/7 ::1; do printf 'set_real_ip_from %s;\n' "$a" >> "$out"; done
  exit 0
fi
# Each entry checked and each "!address" taken out of every range holding it (each becomes the ranges around it),
# in awk as the image has no other tool for it. An address becomes its bits, 32 or 128 of them, and back.
# shellcheck disable=SC2016
if ! conf=$(printf '%s\n' $list | awk '
  function fail(why) { printf "%s\n", why > "/dev/stderr"; bad = 1; exit 1 }
  function bits(n, w,   s) { s = ""; while (w-- > 0) { s = (n % 2) s; n = int(n / 2) } return s }
  function v4(a,   p, i, s) {
    if (a !~ /^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$/) return ""
    split(a, p, "."); s = ""
    for (i = 1; i <= 4; i++) { if (length(p[i]) > 3 || p[i] + 0 > 255) return ""; s = s bits(p[i] + 0, 8) }
    return s
  }
  function hex(h,   i, n) { n = 0; h = tolower(h); for (i = 1; i <= length(h); i++) n = n * 16 + index("0123456789abcdef", substr(h, i, 1)) - 1; return n }
  function v6(a,   halves, l, r, nl, nr, i, s, g, k) {
    if (a !~ /^[0-9A-Fa-f:]+$/ || a ~ /:::/ || gsub(/::/, "&", a) > 1) return ""
    if (index(a, "::")) {
      k = index(a, "::"); l = substr(a, 1, k - 1); r = substr(a, k + 2)
      nl = l == "" ? 0 : split(l, halves, ":"); nr = r == "" ? 0 : split(r, g, ":")
      if (nl + nr > 7) return ""
      a = l; for (i = 0; i < 8 - nl - nr; i++) a = a (a == "" ? "" : ":") "0"; if (r != "") a = a ":" r
    }
    if (split(a, g, ":") != 8) return ""
    s = ""
    for (i = 1; i <= 8; i++) { if (g[i] == "" || length(g[i]) > 4) return ""; s = s bits(hex(g[i]), 16) }
    return s
  }
  function num(b,   i, n) { n = 0; for (i = 1; i <= length(b); i++) n = n * 2 + substr(b, i, 1); return n }
  function text(b, w,   i, s) {
    s = ""
    if (w == 32) { for (i = 0; i < 4; i++) s = s (i ? "." : "") num(substr(b, i * 8 + 1, 8)); return s }
    for (i = 0; i < 8; i++) s = s (i ? ":" : "") sprintf("%x", num(substr(b, i * 16 + 1, 16)))
    return s
  }
  function pad(b, w) { while (length(b) < w) b = b "0"; return b }
  # "address" or "address/bits": its bits and width into B and W, or "" when it is neither IPv4 nor IPv6
  function parse(e,   a, p, b) {
    a = e; p = ""
    if (index(e, "/")) { a = substr(e, 1, index(e, "/") - 1); p = substr(e, index(e, "/") + 1); if (p !~ /^[0-9]+$/ || length(p) > 3) return 0 }
    b = v4(a); W = 32
    if (b == "") { b = v6(a); W = 128 }
    if (b == "") return 0
    if (p == "") p = W
    if (p + 0 > W) return 0
    B = substr(b, 1, p + 0)
    return 1
  }
  {
    e = $0
    if (e == "") next
    if (++count > 100) fail("REAL_IP_FROM lists more than 100 addresses or ranges.")
    if (substr(e, 1, 1) == "!") {
      if (!parse(substr(e, 2)) || length(B) != W) fail("REAL_IP_FROM: \"" e "\" leaves out one address (!172.18.0.1, !fd00:1::1), with no range.")
      nx++; xb[nx] = B; xw[nx] = W; xe[nx] = e
      next
    }
    if (!parse(e)) fail("REAL_IP_FROM must be addresses or ranges nginx believes X-Forwarded-For from (172.18.0.0/16, fd00:1::/64), separated by spaces, with !address leaving one out of a range; \"" e "\" is neither.")
    n++; rb[n] = B; rw[n] = W
  }
  END {
    if (bad) exit 1
    for (x = 1; x <= nx; x++) {
      # The same address left out twice: said as such (the second would find it in none of the pieces left)
      if (xw[x] "/" xb[x] in done) { printf "REAL_IP_FROM leaves out %s twice: write it once.\n", substr(xe[x], 2) > "/dev/stderr"; exit 1 }
      done[xw[x] "/" xb[x]] = 1
      found = 0
      # Out of every range holding it, overlapping ones too (172.18.0.0/16 172.18.0.0/24 !172.18.0.1: out of both)
      for (i = 1; i <= n; i++) {
        if (gone[i] || rw[i] != xw[x] || substr(xb[x], 1, length(rb[i])) != rb[i]) continue
        found = 1; gone[i] = 1
        # The range without that address: for each bit past the range'"'"'s, the half the address isn'"'"'t in (none of
        # which holds it, so the loop passes over them)
        for (j = length(rb[i]) + 1; j <= xw[x]; j++) { n++; rb[n] = substr(xb[x], 1, j - 1) (substr(xb[x], j, 1) == "1" ? "0" : "1"); rw[n] = xw[x] }
      }
      if (!found) { printf "REAL_IP_FROM: %s is in none of the ranges it lists.\n", substr(xe[x], 2) > "/dev/stderr"; exit 1 }
    }
    left = 0
    for (i = 1; i <= n; i++) if (!gone[i]) left++
    # Every range left out whole (1.2.3.4/32 !1.2.3.4): nobody would be believed, said rather than written
    if (!left) { printf "REAL_IP_FROM leaves out every address it lists, so nginx would believe X-Forwarded-For from no one: list the proxy'"'"'s addresses, or leave REAL_IP_FROM empty.\n" > "/dev/stderr"; exit 1 }
    for (i = 1; i <= n; i++) if (!gone[i]) printf "set_real_ip_from %s/%d;\n", text(pad(rb[i], rw[i]), rw[i]), length(rb[i])
  }'); then
  echo "The web container stops here until REAL_IP_FROM is fixed (it is \"$value\")." >&2
  exit 1
fi
{ printf '# REAL_IP_FROM=%s (18-slandr-real-ip.sh)\n' "$value"; printf '%s\n' "$conf"; } > "$out"
