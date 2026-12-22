#!/usr/bin/env bash
#
# clean-desk.sh - reset this checkout to a vanilla environment.
#
# Removes:
#   - BookOrbit containers, networks and volumes (production and dev compose
#     stacks, including the opt-in tts / read-aloud profiles)
#   - locally built images, and the pulled BookOrbit images with --images
#   - data/ (database and app data), .env (kept as a timestamped backup)
#   - node_modules, build output, coverage, caches and generated files
#
# Keeps:
#   - books/ and any other user files, unless --remove-library is used after
#     a library backup
#   - global pnpm / Docker caches unless --prune-cache is passed
#
# The ebook library (books/) can be archived into backups/ before cleaning;
# ./start-docker.sh --import-library restores it later.
#
# Usage: ./clean-desk.sh [--yes] [--keep-env] [--images] [--prune-cache]
#                        [--backup|--no-backup] [--remove-library]
#
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$ROOT_DIR"

assume_yes=0
keep_env=0
remove_images=0
prune_cache=0
backup_choice=""
remove_library=0

for arg in "$@"; do
  case "$arg" in
    -y | --yes) assume_yes=1 ;;
    --keep-env) keep_env=1 ;;
    --images) remove_images=1 ;;
    --prune-cache) prune_cache=1 ;;
    --backup) backup_choice=yes ;;
    --no-backup) backup_choice=no ;;
    --remove-library) remove_library=1 ;;
    -h | --help)
      sed -n '2,/^set -euo/{/^set -euo/!p}' "$0" | sed 's/^# \{0,1\}//'
      exit 0
      ;;
    *)
      printf 'clean-desk: unknown option: %s\n' "$arg" >&2
      exit 1
      ;;
  esac
done

log() { printf '%s\n' "$*"; }

if [[ "$assume_yes" -eq 0 ]]; then
  if [[ ! -t 0 ]]; then
    printf 'clean-desk: refusing to run non-interactively without --yes\n' >&2
    exit 1
  fi
  cat <<'EOF'
This will permanently delete:
  - BookOrbit containers, networks and volumes (dev and production)
  - data/ : the PostgreSQL database and app data
  - .env : backed up to .env.bak.<timestamp> first
  - node_modules, build output, coverage and other generated files
books/ is kept unless you choose to remove it after a backup.
EOF
  read -r -p "Continue? [y/N] " reply
  [[ "$reply" =~ ^[Yy]$ ]] || {
    log "aborted"
    exit 0
  }
fi

# --- Library backup (optional) -----------------------------------------------
books_dir="$ROOT_DIR/books"
backup_dir="$ROOT_DIR/backups"
library_backed_up=0

if [[ "$assume_yes" -eq 0 && -z "$backup_choice" ]]; then
  read -r -p "Back up the ebook library (books/) to backups/ first? [Y/n] " reply
  case "$reply" in
    [Nn]*) backup_choice=no ;;
    *) backup_choice=yes ;;
  esac
fi
backup_choice="${backup_choice:-no}"

if [[ "$remove_library" -eq 1 && "$backup_choice" != yes ]]; then
  printf 'clean-desk: --remove-library requires a library backup (pass --backup as well)\n' >&2
  exit 1
fi

if [[ "$backup_choice" == yes ]]; then
  if [[ -d "$books_dir" && -n "$(ls -A "$books_dir" 2>/dev/null)" ]]; then
    command -v tar >/dev/null 2>&1 || {
      printf 'clean-desk: tar is required for the library backup\n' >&2
      exit 1
    }
    mkdir -p "$backup_dir"
    library_archive="$backup_dir/books-$(date +%Y%m%d-%H%M%S).tar.gz"
    log "[library] backing up books/ to $(basename "$library_archive")"
    tar -C "$books_dir" -czf "$library_archive" .
    library_backed_up=1
    log "[library] backup written to $library_archive"
  else
    log "[library] books/ is missing or empty - nothing to back up"
  fi
fi

if [[ "$library_backed_up" -eq 1 && "$remove_library" -eq 0 && "$assume_yes" -eq 0 ]]; then
  read -r -p "Remove the library contents now that they are backed up? [y/N] " reply
  [[ "$reply" =~ ^[Yy]$ ]] && remove_library=1
fi
if [[ "$library_backed_up" -eq 1 && "$remove_library" -eq 1 ]]; then
  log "[library] removing books/ contents (the backup stays in backups/)"
  find "$books_dir" -mindepth 1 -maxdepth 1 -exec rm -rf {} +
fi

# --- Docker ------------------------------------------------------------------
if command -v docker >/dev/null 2>&1 && docker info >/dev/null 2>&1; then
  log "[docker] stopping and removing compose stacks"

  if [[ -f "$ROOT_DIR/.env" ]]; then
    cleanup_env="$ROOT_DIR/.env"
  else
    cleanup_env="$(mktemp)"
    trap 'rm -f "$cleanup_env"' EXIT
    cat >"$cleanup_env" <<'EOF'
APP_IMAGE=ghcr.io/bookorbit/bookorbit:latest
POSTGRES_USER=bookorbit
POSTGRES_PASSWORD=cleanup
POSTGRES_DB=bookorbit
JWT_SECRET=cleanup
SETUP_BOOTSTRAP_TOKEN=cleanup
APP_URL=http://localhost:3000
EOF
  fi

  if docker compose version >/dev/null 2>&1; then
    docker compose --env-file "$cleanup_env" -f docker-compose.yml \
      --profile tts --profile read-aloud \
      down -v --remove-orphans --rmi local >/dev/null 2>&1 || true
    docker compose --env-file "$cleanup_env" -f docker-compose.dev.yml \
      --profile tts \
      down -v --remove-orphans --rmi local >/dev/null 2>&1 || true
  fi

  leftover_containers="$(docker ps -aq --filter name=bookorbit- 2>/dev/null || true)"
  if [[ -n "$leftover_containers" ]]; then
    log "[docker] removing leftover containers"
    # shellcheck disable=SC2086
    docker rm -f -v $leftover_containers >/dev/null 2>&1 || true
  fi

  leftover_networks="$(docker network ls -q --filter name=bookorbit 2>/dev/null || true)"
  if [[ -n "$leftover_networks" ]]; then
    log "[docker] removing leftover networks"
    # shellcheck disable=SC2086
    docker network rm $leftover_networks >/dev/null 2>&1 || true
  fi

  if [[ "$remove_images" -eq 1 ]]; then
    log "[docker] removing BookOrbit images"
    docker images --format '{{.Repository}}:{{.Tag}} {{.ID}}' |
      awk '$1 ~ /^ghcr\.io\/bookorbit\/bookorbit/ { print $2 }' | sort -u |
      while read -r image_id; do
        [[ -n "$image_id" ]] && docker rmi -f "$image_id" >/dev/null 2>&1 || true
      done
  fi

  if [[ "$prune_cache" -eq 1 ]]; then
    log "[docker] pruning the global build cache"
    docker builder prune -f >/dev/null 2>&1 || true
  fi
else
  log "[docker] Docker is not running - skipping container cleanup"
fi

# --- Data --------------------------------------------------------------------
if [[ -d "$ROOT_DIR/data" ]]; then
  log "[data] removing data/ (database and app data)"
  rm -rf "$ROOT_DIR/data"
fi
rm -rf "$ROOT_DIR/docker/postgres/data"

# --- .env --------------------------------------------------------------------
if [[ "$keep_env" -eq 1 ]]; then
  log "[env] keeping .env (--keep-env)"
elif [[ -f "$ROOT_DIR/.env" ]]; then
  backup="$ROOT_DIR/.env.bak.$(date +%Y%m%d-%H%M%S)"
  mv "$ROOT_DIR/.env" "$backup"
  log "[env] moved .env to $(basename "$backup")"
fi
rm -f "$ROOT_DIR/client/.env" "$ROOT_DIR/server/.env" "$ROOT_DIR/.bookorbit-session.json"

# --- Build artefacts ---------------------------------------------------------
log "[files] removing dependencies and build output"
find "$ROOT_DIR" -name node_modules -type d -prune -exec rm -rf {} + 2>/dev/null || true
rm -rf \
  "$ROOT_DIR/server/dist" \
  "$ROOT_DIR/client/dist" \
  "$ROOT_DIR/client/dev-dist" \
  "$ROOT_DIR/packages"/*/dist \
  "$ROOT_DIR/workers/read-aloud/dist" \
  "$ROOT_DIR/coverage" \
  "$ROOT_DIR/server/coverage" \
  "$ROOT_DIR/client/coverage" \
  "$ROOT_DIR/test-results"
find "$ROOT_DIR" -name '*.tsbuildinfo' -type f -not -path '*/node_modules/*' -delete 2>/dev/null || true
rm -f "$ROOT_DIR/server/src/metadata.ts"
find "$ROOT_DIR/koreader-plugin" -name '*.mo' -type f -delete 2>/dev/null || true

log "[done] checkout is back to a vanilla state"
if [[ "$remove_library" -eq 1 ]]; then
  log "[note] books/ was emptied after the backup - restore it with: ./start-docker.sh --import-library"
else
  log "[note] books/ and your own files were kept"
fi
