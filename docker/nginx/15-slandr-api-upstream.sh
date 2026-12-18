#!/bin/sh
# Run by the nginx image before it fills in its templates (0.9.18): API_UPSTREAM, where nginx reaches the API, is
# host:port and nothing else (letters, digits, dots, dashes and underscores, then a port), so a typo in a template stops
# the web container here with a message rather than as a broken nginx.conf. Unset, the image's default (server:3000).
set -eu
value=${API_UPSTREAM:-server:3000}
if ! printf '%s' "$value" | grep -Eq '^[A-Za-z0-9._-]+:[0-9]{1,5}$'; then
  echo "API_UPSTREAM must be host:port, where nginx reaches Slandr's API (server:3000 by default), not \"$value\"." >&2
  exit 1
fi
