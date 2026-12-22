#!/usr/bin/env bash
#
# start-docker.sh - prepare .env, validate published ports, launch the BookOrbit
# production compose stack, and create the initial administrator account.
#
# APP_URL is set to the machine's LAN address so the app is reachable from other
# devices on the network. Override the detected address with LAN_IP=... if needed.
#
# The generated administrator password is printed exactly once and is never stored.
#
# A library backup made by clean-desk.sh (backups/books-*.tar.gz) can be
# restored into the books directory before the stack starts.
#
# Usage: ./start-docker.sh [--converter] [--import-library [ARCHIVE]]
#   --converter              also start the on-demand format conversion worker
#   --import-library [ARCHIVE]
#                            restore a library backup into books/ before start;
#                            ARCHIVE defaults to the newest file in backups/
#
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$ROOT_DIR"

ENV_FILE="$ROOT_DIR/.env"
ENV_EXAMPLE="$ROOT_DIR/.env.example"
COMPOSE_FILE="$ROOT_DIR/docker-compose.yml"

log() { printf '%s\n' "$*"; }
die() {
  printf 'start-docker: %s\n' "$*" >&2
  exit 1
}

for cmd in docker openssl curl ss awk sed; do
  command -v "$cmd" >/dev/null 2>&1 || die "missing required command: $cmd"
done
docker compose version >/dev/null 2>&1 || die "docker compose (v2+) is required"
docker info >/dev/null 2>&1 || die "cannot reach the Docker daemon - is Docker running?"
[[ -f "$COMPOSE_FILE" ]] || die "missing $COMPOSE_FILE"
[[ -f "$ENV_EXAMPLE" ]] || die "missing $ENV_EXAMPLE"

converter_flag=false
library_import=""
while [[ $# -gt 0 ]]; do
  case "$1" in
    --converter)
      converter_flag=true
      shift
      ;;
    --import-library)
      library_import="latest"
      if [[ $# -gt 1 && "$2" != -* ]]; then
        library_import="$2"
        shift 2
      else
        shift
      fi
      ;;
    -h | --help)
      sed -n '2,/^set -euo/{/^set -euo/!p}' "$0"
      exit 0
      ;;
    *)
      die "unknown argument: $1 (usage: ./start-docker.sh [--converter] [--import-library [ARCHIVE]])"
      ;;
  esac
done

env_value() {
  local key="$1"
  sed -n "s/^${key}=//p" "$ENV_FILE" | tail -n 1 |
    sed -e 's/^"//' -e 's/"$//' -e "s/^'//" -e "s/'$//"
}

set_env_value() {
  local key="$1" value="$2" tmp
  tmp="$(mktemp "${ENV_FILE}.XXXXXX")"
  awk -v k="$key" -v v="$value" '
    index($0, k "=") == 1 && !/^#/ { print k "=" v; next }
    { print }
  ' "$ENV_FILE" >"$tmp"
  mv "$tmp" "$ENV_FILE"
}

has_env() {
  local key="$1"
  [[ -n "$(env_value "$key")" || -n "$(env_value "${key}_FILE")" ]]
}

ensure_env_key() {
  local key="$1" value="$2"
  grep -q "^${key}=" "$ENV_FILE" || printf '%s=%s\n' "$key" "$value" >>"$ENV_FILE"
}

random_hex() { openssl rand -hex "$1"; }

detect_lan_ip() {
  local ip=""
  if [[ -n "${LAN_IP:-}" ]]; then
    printf '%s' "$LAN_IP"
    return
  fi
  if command -v ip >/dev/null 2>&1; then
    ip="$(ip -4 route get 1.1.1.1 2>/dev/null |
      awk '{ for (i = 1; i <= NF; i++) if ($i == "src") { print $(i + 1); exit } }')"
  fi
  if [[ -z "$ip" ]] && command -v hostname >/dev/null 2>&1; then
    ip="$(hostname -I 2>/dev/null | tr ' ' '\n' |
      grep -E '^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$' | grep -v '^127\.' | head -n 1)"
  fi
  printf '%s' "$ip"
}

list_host_ips() {
  if command -v ip >/dev/null 2>&1; then
    ip -4 -o addr show 2>/dev/null |
      awk '$2 !~ /^(lo|docker|br-|veth|virbr)/ { split($4, a, "/"); print a[1] }'
  else
    hostname -I 2>/dev/null | tr ' ' '\n' |
      grep -E '^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$' | grep -v '^127\.'
  fi
}

books_host_path() {
  local path
  path="$(env_value BOOKS_HOST_PATH)"
  path="${path:-./books}"
  [[ "$path" == /* ]] || path="$ROOT_DIR/${path#./}"
  printf '%s' "$path"
}

resolve_library_archive() {
  local requested="$1" archive=""
  if [[ "$requested" == latest ]]; then
    archive="$(find "$ROOT_DIR/backups" -maxdepth 1 -name 'books-*.tar.gz' -printf '%T@ %p\n' 2>/dev/null |
      sort -rn | head -n 1 | cut -d' ' -f2- || true)"
    [[ -n "$archive" ]] || die "no library backup found in $ROOT_DIR/backups (run clean-desk.sh with a backup first)"
    log "[library] using the newest backup: $(basename "$archive")" >&2
  else
    archive="$requested"
    [[ "$archive" == /* ]] || archive="$ROOT_DIR/$archive"
    [[ -f "$archive" ]] || die "library backup not found: $requested"
  fi
  printf '%s' "$archive"
}

restore_library() {
  local archive="$1" target="$2"
  tar -tzf "$archive" >/dev/null 2>&1 || die "not a readable gzip tar archive: $archive"
  mkdir -p "$target"
  if [[ -n "$(ls -A "$target" 2>/dev/null)" ]]; then
    if [[ ! -t 0 ]]; then
      die "library directory is not empty: $target (empty it, or run interactively to merge)"
    fi
    read -r -p "$target is not empty. Merge the backup into it? [y/N] " reply
    [[ "$reply" =~ ^[Yy]$ ]] || die "library import aborted"
  fi
  log "[library] restoring $(basename "$archive") into $target"
  tar -C "$target" -xzf "$archive"
  log "[library] restored - rescan or create the library in BookOrbit once it starts"
}

# --- 1. .env -----------------------------------------------------------------
if [[ ! -f "$ENV_FILE" ]]; then
  log "[env] creating .env from .env.example with generated secrets"
  cp "$ENV_EXAMPLE" "$ENV_FILE"
  chmod 600 "$ENV_FILE"

  set_env_value POSTGRES_PASSWORD "$(random_hex 24)"
  set_env_value JWT_SECRET "$(random_hex 32)"
  set_env_value SETUP_BOOTSTRAP_TOKEN "$(random_hex 24)"
  set_env_value APP_URL "http://localhost:3000"
  set_env_value APP_PORT "3000"
  log "[env] generated POSTGRES_PASSWORD, JWT_SECRET and SETUP_BOOTSTRAP_TOKEN"
else
  log "[env] reusing existing .env (secrets are kept)"
fi

ensure_env_key CONVERTER_URL ""
ensure_env_key CONVERTER_TOKEN ""
ensure_env_key COMPOSE_PROFILES ""
if [[ -z "$(env_value CONVERTER_TOKEN)" ]]; then
  set_env_value CONVERTER_TOKEN "$(random_hex 32)"
  log "[env] generated CONVERTER_TOKEN"
fi

for key in APP_IMAGE POSTGRES_USER POSTGRES_DB JWT_SECRET SETUP_BOOTSTRAP_TOKEN APP_URL; do
  has_env "$key" || die "$key is not set in .env"
done
has_env POSTGRES_PASSWORD || die "POSTGRES_PASSWORD is not set in .env"

# --- 2. Port validation ------------------------------------------------------
port_in_use() {
  local port="$1"
  [[ -n "$(ss -H -ltn "sport = :${port}" 2>/dev/null)" ]]
}

port_belongs_to_us() {
  local port="$1"
  docker ps --filter 'name=bookorbit-app' --format '{{.Ports}}' 2>/dev/null |
    grep -qE "[:.]${port}->"
}

app_port_raw="$(env_value APP_PORT)"
app_port_raw="${app_port_raw:-3000}"
bind_prefix=""
if [[ "$app_port_raw" == *:* ]]; then
  bind_prefix="${app_port_raw%:*}"
  host_port="${app_port_raw##*:}"
else
  host_port="$app_port_raw"
fi
[[ "$host_port" =~ ^[0-9]+$ ]] || die "APP_PORT must be a port number (or address:port), got '$app_port_raw'"

if port_in_use "$host_port" && ! port_belongs_to_us "$host_port"; then
  log "[ports] host port $host_port is already in use - looking for a free port"
  candidate=$((host_port + 1))
  limit=$((host_port + 100))
  while ((candidate <= limit)) && port_in_use "$candidate"; do
    candidate=$((candidate + 1))
  done
  ((candidate <= limit)) || die "no free host port found between $((host_port + 1)) and $limit"
  host_port="$candidate"
  if [[ -n "$bind_prefix" ]]; then
    set_env_value APP_PORT "${bind_prefix}:${host_port}"
  else
    set_env_value APP_PORT "$host_port"
  fi
  log "[ports] using $host_port instead"
else
  log "[ports] host port $host_port is available"
fi

case "$bind_prefix" in
  '' | 0.0.0.0) probe_host="127.0.0.1" ;;
  '[::]' | '::') probe_host='[::1]' ;;
  *) probe_host="$bind_prefix" ;;
esac
base_url="http://${probe_host}:${host_port}"

# --- 3. Public (LAN) URL ------------------------------------------------------
lan_ip="$(detect_lan_ip)"
if [[ "$bind_prefix" == 127.* || "$bind_prefix" == '[::1]' ]]; then
  log "[lan] APP_PORT is bound to ${bind_prefix} - LAN access is disabled by that binding"
elif [[ -n "$lan_ip" ]]; then
  if [[ -n "$bind_prefix" && "$bind_prefix" != "0.0.0.0" && "$bind_prefix" != "[::]" ]]; then
    log "[lan] warning: APP_PORT is bound to ${bind_prefix} - other addresses will not be reachable"
  fi
  app_url="$(env_value APP_URL)"
  if [[ "$app_url" =~ ^https?://(localhost|127\.0\.0\.1|\[::1\])(:[0-9]+)?/?$ ]]; then
    set_env_value APP_URL "http://${lan_ip}:${host_port}"
    log "[lan] APP_URL set to http://${lan_ip}:${host_port}"
  else
    log "[lan] keeping custom APP_URL: ${app_url}"
  fi
  lan_ips="$(
    {
      printf '%s\n' "$lan_ip"
      list_host_ips
    } | awk 'NF && !seen[$0]++'
  )"
  log "[lan] the app is reachable from other devices at:"
  while read -r ip; do
    [[ -n "$ip" ]] && log "[lan]   http://${ip}:${host_port}"
  done <<<"$lan_ips"
  log "[lan] APP_URL stores a single address - set LAN_IP=... to choose another one"
else
  log "[lan] no LAN address detected - keeping localhost only (set LAN_IP=... to override)"
fi

display_url="$(env_value APP_URL)"
display_url="${display_url:-$base_url}"

# --- 4. Converter worker (opt-in) --------------------------------------------
if [[ "$converter_flag" == "true" ]]; then
  set_env_value CONVERTER_URL "http://converter:8788"
  profiles="$(env_value COMPOSE_PROFILES)"
  case ",$profiles," in
    *",converter,"*) ;;
    *) profiles="${profiles:+$profiles,}converter" ;;
  esac
  set_env_value COMPOSE_PROFILES "$profiles"
fi
export COMPOSE_PROFILES="$(env_value COMPOSE_PROFILES)"
converter_url="$(env_value CONVERTER_URL)"
if [[ ",${COMPOSE_PROFILES}," == *",converter,"* ]]; then
  log "[converter] enabled at ${converter_url:-http://converter:8788}"
else
  log "[converter] disabled: pass --converter to enable it"
fi

# --- 5. Library import (optional) -------------------------------------------
if [[ -n "$library_import" ]]; then
  command -v tar >/dev/null 2>&1 || die "missing required command: tar"
  restore_library "$(resolve_library_archive "$library_import")" "$(books_host_path)"
fi

# --- 6. Compose up -----------------------------------------------------------
mkdir -p "$ROOT_DIR/books"
log "[docker] starting the stack (image pulls can take a while)"
docker compose --env-file "$ENV_FILE" -f "$COMPOSE_FILE" up -d --wait

# --- 7. Wait for the API -----------------------------------------------------
setup_status_url="${base_url}/api/v1/auth/setup-status"
log "[api] waiting for ${setup_status_url}"
status_json=""
for _ in $(seq 1 90); do
  if status_json="$(curl -fsS "$setup_status_url" 2>/dev/null)"; then
    break
  fi
  status_json=""
  sleep 2
done
[[ -n "$status_json" ]] || die "API did not become ready in time - check: docker compose logs app"

needs_setup="$(printf '%s' "$status_json" | grep -o '"needsSetup":[[:space:]]*[a-z]*' | grep -o 'true\|false' || true)"

# --- 8. Initial administrator ------------------------------------------------
if [[ "$needs_setup" == "true" ]]; then
  setup_token="$(env_value SETUP_BOOTSTRAP_TOKEN)"
  if [[ -z "$setup_token" ]]; then
    token_file="$(env_value SETUP_BOOTSTRAP_TOKEN_FILE)"
    if [[ -n "$token_file" && -r "$token_file" ]]; then
      setup_token="$(cat "$token_file")"
    fi
  fi
  [[ -n "$setup_token" ]] || die "needs setup but SETUP_BOOTSTRAP_TOKEN is empty - cannot create the administrator"

  # Satisfies the setup policy: lower + upper + digit, well over 8 characters.
  admin_password="$(random_hex 12)Aa1"
  payload="$(printf '{"username":"admin","name":"Administrator","email":"admin@bookorbit.local","password":"%s"}' "$admin_password")"

  body_file="$(mktemp)"
  trap 'rm -f "$body_file"' EXIT
  http_code="$(curl -sS -o "$body_file" -w '%{http_code}' \
    -X POST "${base_url}/api/v1/auth/setup" \
    -H 'content-type: application/json' \
    -H "x-setup-token: ${setup_token}" \
    --data "$payload")"
  if [[ "$http_code" != "201" ]]; then
    printf 'start-docker: administrator creation failed (HTTP %s):\n' "$http_code" >&2
    cat "$body_file" >&2
    printf '\n' >&2
    exit 1
  fi

  cat <<EOF

  ================================================================
   BookOrbit initial administrator (shown once, not stored)
  ----------------------------------------------------------------
   URL:      ${display_url}
   Username: admin
   Email:    admin@bookorbit.local
   Password: ${admin_password}
  ----------------------------------------------------------------
   Save this password now. It cannot be recovered.
  ================================================================

EOF
else
  log "[setup] initial setup already completed - skipping administrator creation"
  log "[setup] open ${display_url} to sign in"
fi

log "[done] BookOrbit is running at ${display_url} (local: ${base_url})"
