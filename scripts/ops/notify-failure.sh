#!/usr/bin/env bash
# Sends a Telegram message that a systemd unit failed, with the explorer's own bot.
# deftrack-alert@.service runs it when a backup or a restore check fails; see
# "Scheduled Backups" in docs/operations.md.
#
# It stands alone, without lib.sh, because it runs from a copy outside the checkout: an
# alert must still go out when the units' guard stops a backup because the checkout was
# opened to other accounts. It reads .env as data, two keys only, and never runs it.

set -Eeuo pipefail

ENV_FILE=""
DRY_RUN=0
UNIT=""

usage() {
  cat <<'EOF'
Usage: notify-failure.sh --env-file PATH [--dry-run] UNIT

Send a Telegram message that UNIT failed, to TELEGRAM_ADMIN_ID with the bot in
TELEGRAM_BOT_TOKEN, both read from the environment file.

Options:
  --env-file PATH  The explorer's .env
  --dry-run        Check the configuration and print the message without sending it
  -h, --help       Show this help
EOF
}

log() {
  printf '[%s] %s\n' "$(date '+%Y-%m-%d %H:%M:%S')" "$*"
}

die() {
  printf '[%s] ERROR: %s\n' "$(date '+%Y-%m-%d %H:%M:%S')" "$*" >&2
  exit 1
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --env-file) [[ $# -ge 2 ]] || die "--env-file needs a path"; ENV_FILE="$2"; shift 2 ;;
    --dry-run) DRY_RUN=1; shift ;;
    -h|--help) usage; exit 0 ;;
    -*) die "Unknown option: $1" ;;
    *) [[ -z "$UNIT" ]] || die "Name one unit only"; UNIT="$1"; shift ;;
  esac
done

[[ -n "$UNIT" ]] || die "Name the unit that failed"
[[ "$UNIT" =~ ^[A-Za-z0-9@._:-]+$ ]] || die "Not a unit name: $(printf '%q' "$UNIT")"
[[ -n "$ENV_FILE" ]] || die "--env-file is required"
[[ -f "$ENV_FILE" && -r "$ENV_FILE" ]] || die "Cannot read $ENV_FILE"

trim() {
  local value="$1"
  value="${value#"${value%%[![:space:]]*}"}"
  printf '%s' "${value%"${value##*[![:space:]]}"}"
}

# The last KEY=value line wins, as in lib.sh's read_env_value. Blanks around the value and one
# pair of quotes are removed, then blanks inside the quotes: the app reads these two keys so too.
env_value() {
  local value
  value="$(awk -v key="$1" 'index($0, key "=") == 1 { value = substr($0, length(key) + 2) } END { print value }' "$ENV_FILE")"
  value="$(trim "${value%$'\r'}")"
  if [[ "$value" == \"*\" && "$value" == *\" ]] || [[ "$value" == \'*\' && "$value" == *\' ]]; then
    value="${value:1:${#value}-2}"
  fi
  trim "$value"
}

token="$(env_value TELEGRAM_BOT_TOKEN)"
chat="$(env_value TELEGRAM_ADMIN_ID)"
[[ -n "$token" && -n "$chat" ]] || die "Set TELEGRAM_BOT_TOKEN and TELEGRAM_ADMIN_ID in $ENV_FILE to send alerts"
# The values are never printed: the token gives control of the bot.
[[ "$token" =~ ^[0-9]+:[A-Za-z0-9_-]+$ ]] || die "TELEGRAM_BOT_TOKEN in $ENV_FILE does not look like a bot token"
# The app takes only a Telegram user id here, a positive number, and the alert goes to that user.
[[ "$chat" =~ ^[0-9]+$ && "$chat" =~ [1-9] ]] || die "TELEGRAM_ADMIN_ID in $ENV_FILE is not a Telegram user id"

message="DefTrack alert: ${UNIT} failed on $(uname -n) at $(date -u '+%Y-%m-%d %H:%M UTC'). Details: journalctl -u ${UNIT} -n 50"

if [[ "$DRY_RUN" -eq 1 ]]; then
  log "Dry run, not sent: $message"
  exit 0
fi

command -v curl >/dev/null 2>&1 || die "Required command not found: curl"
# The token is part of the address. curl reads that address from its standard input, so the
# token stays out of the process list, which every account on the host can read.
if ! printf 'url = "https://api.telegram.org/bot%s/sendMessage"\n' "$token" \
  | curl --config - --proto '=https' --silent --show-error --fail --max-time 20 --retry 2 --output /dev/null \
      --data-urlencode "chat_id=${chat}" --data-urlencode "text=${message}"; then
  die "Telegram did not take the alert for ${UNIT}"
fi
log "Alert sent for ${UNIT}"
