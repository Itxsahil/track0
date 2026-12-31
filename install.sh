#!/usr/bin/env bash
# track0's installer and manager, for a Linux server with Docker.
#
#   curl -fsSL https://raw.githubusercontent.com/Itxsahil/track0/main/install.sh | bash
#
# It asks for your domain and a way to sign in, makes every secret, and
# starts track0 behind Caddy with HTTPS. Then `track0` manages it:
#
#   track0 update            new version (images and migrations)
#   track0 backup [file]     dump the database
#   track0 restore <file>    put a dump back (replaces the current data)
#   track0 status | logs [service] | stop | start
#
# Every answer can also come from the environment, for unattended installs:
#   TRACK0_DOMAIN, RESEND_API_KEY, EMAIL_FROM, GOOGLE_CLIENT_ID,
#   GOOGLE_CLIENT_SECRET, GITHUB_CLIENT_ID, GITHUB_CLIENT_SECRET,
#   S3_ENDPOINT, S3_BUCKET, S3_REGION, S3_ACCESS_KEY_ID, S3_SECRET_ACCESS_KEY,
#   TRACK0_YES=1 (no questions; fail if something is missing).
# And where it goes: TRACK0_DIR (default /opt/track0), TRACK0_REF (the
# git branch or tag to install from, default main), TRACK0_VERSION (the
# image tag, default latest).

set -euo pipefail

TRACK0_DIR="${TRACK0_DIR:-/opt/track0}"
TRACK0_REF="${TRACK0_REF:-main}"
TRACK0_REPO="${TRACK0_REPO:-Itxsahil/track0}"
RAW="https://raw.githubusercontent.com/${TRACK0_REPO}/${TRACK0_REF}"
ENV_FILE="${TRACK0_DIR}/.env"

bold=$'\033[1m'
dim=$'\033[2m'
red=$'\033[31m'
green=$'\033[32m'
reset=$'\033[0m'
if [[ ! -t 1 ]]; then bold="" dim="" red="" green="" reset=""; fi

say() { printf '%s\n' "$*"; }
step() { printf '\n%s▸ %s%s\n' "$bold" "$*" "$reset"; }
ok() { printf '  %s✓%s %s\n' "$green" "$reset" "$*"; }
die() {
	printf '\n%s✗ %s%s\n' "$red" "$*" "$reset" >&2
	exit 1
}

# Questions read from the terminal, so they work under `curl … | bash`.
can_ask() { [[ "${TRACK0_YES:-}" != "1" ]] && { : </dev/tty; } 2>/dev/null; }

ask() { # ask VAR "Question" [default]
	local var="$1" question="$2" default="${3:-}" answer
	if [[ -n "${!var:-}" ]]; then return; fi
	if ! can_ask; then
		printf -v "$var" '%s' "$default"
		return
	fi
	if [[ -n "$default" ]]; then
		read -r -p "  ${question} ${dim}[${default}]${reset} " answer </dev/tty
	else
		read -r -p "  ${question} " answer </dev/tty
	fi
	printf -v "$var" '%s' "${answer:-$default}"
}

ask_secret() { # ask_secret VAR "Question"
	local var="$1" question="$2" answer
	if [[ -n "${!var:-}" ]] || ! can_ask; then return; fi
	read -r -s -p "  ${question} " answer </dev/tty
	printf '\n'
	printf -v "$var" '%s' "$answer"
}

yes_no() { # yes_no "Question" default(y|n)
	local answer
	if ! can_ask; then [[ "$2" == "y" ]]; return; fi
	read -r -p "  $1 ${dim}[$([[ "$2" == "y" ]] && echo "Y/n" || echo "y/N")]${reset} " answer </dev/tty
	answer="${answer:-$2}"
	[[ "$answer" =~ ^[Yy] ]]
}

secret() { head -c 32 /dev/urandom | base64 | tr -d '/+=\n' | head -c 40; }

# compose.override.yml, if you add one next to compose.yml, holds your own
# changes; updates never touch it.
compose() {
	local files=(-f "${TRACK0_DIR}/compose.yml")
	[[ -f "${TRACK0_DIR}/compose.override.yml" ]] && files+=(-f "${TRACK0_DIR}/compose.override.yml")
	docker compose "${files[@]}" --project-directory "$TRACK0_DIR" "$@"
}

need_root() {
	if [[ "$(id -u)" != "0" ]]; then
		die "Run this as root (or with sudo): it writes to ${TRACK0_DIR} and uses ports 80 and 443."
	fi
}

ensure_docker() {
	step "Docker"
	if command -v docker >/dev/null && docker compose version >/dev/null 2>&1; then
		ok "$(docker --version | cut -d, -f1), $(docker compose version --short 2>/dev/null || echo compose)"
		return
	fi
	[[ "$(uname -s)" == "Linux" ]] || die "Install Docker Desktop first: https://docs.docker.com/get-docker/"
	if yes_no "Docker isn't installed. Install it now (get.docker.com)?" y; then
		curl -fsSL https://get.docker.com | sh
		systemctl enable --now docker >/dev/null 2>&1 || true
		ok "Docker installed"
	else
		die "track0 runs in Docker: install it, then run this again."
	fi
}

fetch_files() {
	mkdir -p "$TRACK0_DIR/backups"
	for file in deploy/compose.yml deploy/Caddyfile install.sh; do
		local target
		target="${TRACK0_DIR}/$(basename "$file")"
		[[ "$file" == install.sh ]] && target="${TRACK0_DIR}/track0"
		curl -fsSL "${RAW}/${file}" -o "${target}.new" || die "Couldn't download ${file} from ${RAW}"
		mv "${target}.new" "$target"
	done
	chmod +x "${TRACK0_DIR}/track0"
	ln -sf "${TRACK0_DIR}/track0" /usr/local/bin/track0 2>/dev/null || true
}

valid_domain() {
	[[ "$1" == "localhost" ]] || [[ "$1" =~ ^([a-zA-Z0-9]([a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?\.)+[a-zA-Z]{2,}$ ]]
}

configure() {
	step "Your address"
	say "  ${dim}The domain people will open, such as track.example.com. Point its DNS"
	say "  (an A or AAAA record) at this server first: Caddy gets the HTTPS"
	say "  certificate for it. Type localhost to try track0 out on this machine.${reset}"
	ask TRACK0_DOMAIN "Domain:"
	valid_domain "${TRACK0_DOMAIN:-}" || die "\"${TRACK0_DOMAIN:-}\" isn't a domain name, such as track.example.com."
	local url="https://${TRACK0_DOMAIN}"

	step "Signing in"
	say "  ${dim}track0 has no passwords. People sign in with a code sent by email,"
	say "  or with Google or GitHub; at least one is needed so the first person"
	say "  can sign up. Passkeys and SSO can be added later from the app.${reset}"
	local tries=0
	while true; do
		if [[ -z "${RESEND_API_KEY:-}" ]] && can_ask && yes_no "Send sign-in codes by email with Resend (resend.com)?" y; then
			ask_secret RESEND_API_KEY "Resend API key (re_…):"
			say "  ${dim}The sender's domain must be verified in Resend.${reset}"
			ask EMAIL_FROM "Send from:" "track0 <no-reply@${TRACK0_DOMAIN}>"
		fi
		if [[ -z "${GOOGLE_CLIENT_ID:-}" ]] && can_ask && yes_no "Sign in with Google?" n; then
			say "  ${dim}Google Cloud console → APIs & Services → Credentials → OAuth client ID"
			say "  (Web application). Authorized redirect URI: ${url}/api/auth/callback/google${reset}"
			ask GOOGLE_CLIENT_ID "Google client ID:"
			ask_secret GOOGLE_CLIENT_SECRET "Google client secret:"
		fi
		if [[ -z "${GITHUB_CLIENT_ID:-}" ]] && can_ask && yes_no "Sign in with GitHub?" n; then
			say "  ${dim}github.com/settings/developers → New OAuth App."
			say "  Authorization callback URL: ${url}/api/auth/callback/github${reset}"
			ask GITHUB_CLIENT_ID "GitHub client ID:"
			ask_secret GITHUB_CLIENT_SECRET "GitHub client secret:"
		fi
		if [[ -n "${RESEND_API_KEY:-}" || (-n "${GOOGLE_CLIENT_ID:-}" && -n "${GOOGLE_CLIENT_SECRET:-}") || (-n "${GITHUB_CLIENT_ID:-}" && -n "${GITHUB_CLIENT_SECRET:-}") ]]; then
			break
		fi
		tries=$((tries + 1))
		if ! can_ask || ((tries >= 3)); then
			die "Nobody could sign in: set up Resend (RESEND_API_KEY), Google (GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET) or GitHub (GITHUB_CLIENT_ID and GITHUB_CLIENT_SECRET)."
		fi
		say "  ${red}Pick at least one: without email, Google or GitHub nobody could sign in.${reset}"
	done
	[[ -n "${RESEND_API_KEY:-}" && -z "${EMAIL_FROM:-}" ]] && EMAIL_FROM="track0 <no-reply@${TRACK0_DOMAIN}>"

	step "Attachments (optional)"
	say "  ${dim}Images and videos in issues are stored in an S3-compatible bucket,"
	say "  such as Cloudflare R2 (no egress fees) or AWS S3. Skip it to leave"
	say "  attachments off; you can add a bucket later in ${ENV_FILE}.${reset}"
	if [[ -n "${S3_BUCKET:-}" ]] || (can_ask && yes_no "Store attachments in a bucket now?" n); then
		ask S3_ENDPOINT "Endpoint (R2: https://<account id>.r2.cloudflarestorage.com):"
		ask S3_BUCKET "Bucket:"
		ask S3_REGION "Region:" "auto"
		ask S3_ACCESS_KEY_ID "Access key ID:"
		ask_secret S3_SECRET_ACCESS_KEY "Secret access key:"
		say "  ${dim}Give the bucket a CORS rule allowing PUT and GET from ${url}.${reset}"
	fi

	step "Writing ${ENV_FILE}"
	mkdir -p "$TRACK0_DIR"
	umask 077
	cat >"$ENV_FILE" <<EOF
# track0's settings, written by \`track0 install\`. Change a value, then run
# \`track0 start\` to apply it. Keep this file private: it holds secrets.
TRACK0_DOMAIN=${TRACK0_DOMAIN}
TRACK0_URL=${url}
TRACK0_VERSION=${TRACK0_VERSION:-latest}

POSTGRES_PASSWORD=${POSTGRES_PASSWORD:-$(secret)}
BETTER_AUTH_SECRET=${BETTER_AUTH_SECRET:-$(secret)}
ZERO_ADMIN_PASSWORD=${ZERO_ADMIN_PASSWORD:-$(secret)}

RESEND_API_KEY=${RESEND_API_KEY:-}
EMAIL_FROM="${EMAIL_FROM:-}"

AUTH_GOOGLE=$([[ -n "${GOOGLE_CLIENT_ID:-}" ]] && echo true || echo false)
GOOGLE_CLIENT_ID=${GOOGLE_CLIENT_ID:-}
GOOGLE_CLIENT_SECRET=${GOOGLE_CLIENT_SECRET:-}
AUTH_GITHUB=$([[ -n "${GITHUB_CLIENT_ID:-}" ]] && echo true || echo false)
GITHUB_CLIENT_ID=${GITHUB_CLIENT_ID:-}
GITHUB_CLIENT_SECRET=${GITHUB_CLIENT_SECRET:-}

S3_ENDPOINT=${S3_ENDPOINT:-}
S3_BUCKET=${S3_BUCKET:-}
S3_REGION=${S3_REGION:-auto}
S3_ACCESS_KEY_ID=${S3_ACCESS_KEY_ID:-}
S3_SECRET_ACCESS_KEY=${S3_SECRET_ACCESS_KEY:-}
EOF
	umask 022
	ok "Secrets made; this file is readable by root only"
}

wait_until_up() {
	step "Starting (the first start can take a few minutes)"
	local deadline=$((SECONDS + 600)) state=""
	while ((SECONDS < deadline)); do
		state="$(compose ps --format '{{.Service}} {{.Health}}' 2>/dev/null || true)"
		if grep -q '^web healthy' <<<"$state" && grep -q '^server healthy' <<<"$state"; then
			ok "The app and the API are up"
			break
		fi
		if compose ps -a --format '{{.Service}} {{.State}} {{.ExitCode}}' 2>/dev/null | grep -Eq '^migrate exited [1-9]'; then
			compose logs --tail 30 migrate >&2 || true
			die "The database migration failed (above). Fix it, then run: track0 start"
		fi
		sleep 5
	done
	((SECONDS < deadline)) || {
		compose ps >&2 || true
		die "track0 didn't come up in 10 minutes. See: track0 logs"
	}
	local domain
	domain="$(env_value TRACK0_DOMAIN)"
	for _ in $(seq 1 24); do
		if curl -fsS --max-time 5 --resolve "${domain}:443:127.0.0.1" -k "https://${domain}/api/sign-in-methods" >/dev/null 2>&1; then
			ok "Caddy is serving https://${domain}"
			return
		fi
		sleep 5
	done
	say "  ${red}Caddy hasn't got a certificate yet.${reset} Check the domain's DNS points here and"
	say "  ports 80 and 443 are open, then see: track0 logs caddy"
}

env_value() { grep -E "^$1=" "$ENV_FILE" | head -1 | cut -d= -f2- | tr -d '"'; }

cmd_install() {
	need_root
	say "${bold}track0${reset} — self-hosted issue tracking"
	ensure_docker
	if [[ -f "$ENV_FILE" ]]; then
		step "track0 is already installed in ${TRACK0_DIR}"
		say "  Keeping its settings and data. To change a setting, edit ${ENV_FILE},"
		say "  then run: track0 start"
	else
		configure
	fi
	step "Downloading track0 (${TRACK0_REF})"
	fetch_files
	ok "${TRACK0_DIR}/compose.yml, Caddyfile and the track0 command"
	compose pull --quiet --policy missing 2>/dev/null || compose pull --quiet
	compose up -d --remove-orphans
	wait_until_up
	local url
	url="$(env_value TRACK0_URL)"
	say ""
	say "${green}${bold}track0 is running at ${url}${reset}"
	say "  Open it and sign up: the first person creates the first workspace."
	say "  ${dim}Manage it with: track0 status | logs | update | backup${reset}"
}

cmd_update() {
	need_root
	[[ -f "$ENV_FILE" ]] || die "track0 isn't installed in ${TRACK0_DIR}: run the installer first."
	step "Updating track0"
	fetch_files
	compose pull --quiet
	compose up -d --remove-orphans
	wait_until_up
	docker image prune -f >/dev/null 2>&1 || true
	ok "Up to date (migrations ran before the server started)"
}

cmd_backup() {
	need_root
	local file="${1:-${TRACK0_DIR}/backups/track0-$(date +%Y%m%d-%H%M%S).dump}"
	step "Backing up the database"
	compose exec -T postgres pg_dump -U postgres -Fc track0 >"$file"
	chmod 600 "$file"
	ok "Saved ${file} ($(du -h "$file" | cut -f1))"
	say "  ${dim}Copy it off this server; restore it with: track0 restore ${file}${reset}"
}

cmd_restore() {
	need_root
	local file="${1:-}"
	[[ -f "$file" ]] || die "Usage: track0 restore <file from track0 backup>"
	say "This replaces everything in track0's database with ${file}."
	[[ "${TRACK0_YES:-}" == "1" ]] || yes_no "Restore it?" n || die "Nothing changed."
	step "Restoring"
	compose stop web server zero-cache
	compose exec -T postgres pg_restore -U postgres -d track0 --clean --if-exists --no-owner <"$file"
	# Zero's copy of the database is now out of date: drop it and its
	# replication slot, and it copies the restored data afresh.
	compose rm -sf zero-cache
	docker volume rm -f track0_zero_data >/dev/null
	compose exec -T postgres psql -U postgres -d track0 -qAt -c \
		"select pg_drop_replication_slot(slot_name) from pg_replication_slots where slot_name like 'track0_%' and not active" >/dev/null
	compose up -d
	wait_until_up
	ok "Restored ${file}"
}

usage() {
	sed -n '2,24p' "$0" 2>/dev/null | sed 's/^# \{0,1\}//'
}

main() {
	local command="${1:-install}"
	shift || true
	case "$command" in
	install) cmd_install "$@" ;;
	update | upgrade) cmd_update "$@" ;;
	backup) cmd_backup "$@" ;;
	restore) cmd_restore "$@" ;;
	status) compose ps ;;
	logs) compose logs --tail 200 -f "$@" ;;
	start) compose up -d --remove-orphans && wait_until_up ;;
	stop) compose stop ;;
	help | -h | --help) usage ;;
	*) die "Unknown command \"${command}\". Try: track0 help" ;;
	esac
}

main "$@"
