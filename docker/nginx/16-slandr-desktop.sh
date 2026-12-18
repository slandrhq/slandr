#!/bin/sh
# Run by the nginx image before nginx starts (0.9.21): who may fetch the desktop app's packages at /desktop/.
# DESKTOP_DOWNLOADS is signed-in (the default: nginx asks the API whether the request carries a live session, and
# answers 401 with the page that says to sign in) or open (anyone, as before 0.9.21). Anything else stops the web
# container here with a message, as 15-slandr-api-upstream.sh does for API_UPSTREAM. nginx.conf's location /desktop/
# includes what this writes.
set -eu
out=${NGINX_ENVSUBST_OUTPUT_DIR:-/etc/nginx/generated}/desktop-downloads.conf
case "${DESKTOP_DOWNLOADS:-signed-in}" in
  signed-in)
    cat > "$out" <<'CONF'
# DESKTOP_DOWNLOADS=signed-in (16-slandr-desktop.sh): signed-in accounts only. While Slandr's server can't be
# reached (an update, a restart), auth_request's 500 becomes the page or JSON that says it's restarting, 503.
auth_request /_desktop_allowed;
error_page 401 @desktop_sign_in;
error_page 500 =503 $server_down;
CONF
    ;;
  open)
    echo '# DESKTOP_DOWNLOADS=open (16-slandr-desktop.sh): anyone may fetch the packages' > "$out"
    ;;
  *)
    echo "DESKTOP_DOWNLOADS must be signed-in (the default) or open, not \"$DESKTOP_DOWNLOADS\"." >&2
    exit 1
    ;;
esac
