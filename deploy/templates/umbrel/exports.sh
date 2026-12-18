# shellcheck shell=sh disable=SC2155,SC2154
# (umbrelOS sources this with derive_entropy defined, in its own form: export X=$(…))
# Slandr's secrets on umbrelOS (0.9.18), sourced by umbrelOS before the app starts: each derived from this device's
# seed for this app, so it's the same at every start and different on every device, and never written in a file here.
export APP_SLANDR_DB_PASSWORD="$(derive_entropy "${app_entropy_identifier}-postgres-password")"
export APP_SLANDR_AUTH_SECRET="$(derive_entropy "${app_entropy_identifier}-better-auth-secret")"
export APP_SLANDR_REDIS_PASSWORD="$(derive_entropy "${app_entropy_identifier}-redis-password")"
