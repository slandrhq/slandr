#!/usr/bin/env bash
# Installs a desktop entry for the development build, so the desktop knows
# the app: its icon and name in the dock and in the portals' dialogs.
# A desktop launch is unconfined, and Ubuntu 24.04+ doesn't let unconfined
# processes make user namespaces, so Chromium's sandbox falls back to its
# setuid helper, which an npm install can't make setuid: the app dies with
# "The SUID sandbox helper binary was found, but is not configured
# correctly". dev-launch.sh turns the sandbox off; packaged builds don't
# (a .deb installs the helper setuid; Flatpak brings its own sandbox).
set -euo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
app="$(cd "$here/.." && pwd)"
instance="${SLANDR_INSTANCE:-http://localhost:5173}"
dir="${XDG_DATA_HOME:-$HOME/.local/share}/applications"
mkdir -p "$dir"
cat > "$dir/app.slandr.Slandr.desktop" <<EOF
[Desktop Entry]
Type=Application
Name=Slandr (dev)
Comment=Slandr, the development build
Exec=env SLANDR_INSTANCE=$instance $app/linux/dev-launch.sh %U
Icon=$app/assets/icon.png
Terminal=false
Categories=Network;Chat;InstantMessaging;
StartupWMClass=slandr
StartupNotify=true
MimeType=x-scheme-handler/slandr;
EOF
xdg-mime default app.slandr.Slandr.desktop x-scheme-handler/slandr 2>/dev/null || true
update-desktop-database "$dir" 2>/dev/null || true
touch "$dir"
echo "wrote $dir/app.slandr.Slandr.desktop (instance $instance); if the desktop still runs an old copy, log out and in"
