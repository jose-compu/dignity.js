#!/usr/bin/env bash
# Decide affected vs full CI / local tests. Used by GitHub Actions and .githooks/.
# Prints human-readable lines to stdout; writes GITHUB_OUTPUT when that variable is set.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

is_global_file() {
  local f="$1"
  case "$f" in
    package.json|package-lock.json|.nvmrc) return 0 ;;
    jest.config.*|babel.config.*|babel.config.js|.babelrc|.babelrc.js) return 0 ;;
    tsconfig.json|tsconfig.*.json) return 0 ;;
    .github/workflows/*) return 0 ;;
    tests/fixtures/*|tests/helpers/*) return 0 ;;
    docs/benchmarks/*|docs/openapi-like.json|docs/assets/playground-demos.js) return 0 ;;
    scripts/ci-affected-decide.sh|.githooks/*) return 0 ;;
  esac
  return 1
}

is_browser_e2e_file() {
  local f="$1"
  case "$f" in
    tests/e2e/*|playwright.config.js|scripts/serve-docs.js) return 0 ;;
    docs/playground/*|docs/chess/*|docs/tictactoe/*|docs/apps/*) return 0 ;;
    docs/assets/playground.js|docs/assets/playground.css|docs/assets/playground-demos.js) return 0 ;;
  esac
  return 1
}

is_webrtc_file() {
  local f="$1"
  case "$f" in
    src/streaming/*|src/node/*|tests/integration/node-webrtc-peer-contract.test.js) return 0 ;;
  esac
  return 1
}

is_banner_file() {
  local f="$1"
  case "$f" in
    assets/banners/*|tests/unit/linkedin-banner.test.js|docs/assets/linkedin-banner.png) return 0 ;;
  esac
  return 1
}

is_node_matrix_file() {
  local f="$1"
  is_global_file "$f" && return 0
  case "$f" in
    package.json|package-lock.json|.nvmrc) return 0 ;;
  esac
  return 1
}

diff_has_match() {
  local matcher="$1"
  shift
  local f
  for f in "$@"; do
    "$matcher" "$f" && return 0
  done
  return 1
}

emit() {
  local key="$1"
  local value="$2"
  echo "$key=$value"
  if [ -n "${GITHUB_OUTPUT:-}" ]; then
    {
      echo "$key<<EOF"
      echo "$value"
      echo EOF
    } >> "$GITHUB_OUTPUT"
  fi
}

EVENT="${CI_DECIDE_EVENT:-}"
BASE_REF="${CI_DECIDE_BASE_REF:-main}"
BEFORE="${CI_DECIDE_BEFORE:-}"
SCHEDULE_QUIET="${CI_DECIDE_SCHEDULE_QUIET:-false}"

COVERAGE=false
JEST_MODE=affected
DIFF_BASE="origin/${BASE_REF}"
NODE_MATRIX='["22.x"]'
BROWSER_E2E=false
WEBRTC=false
BANNER=false
SCHEDULE_QUIET_OUT=false

if [ "$SCHEDULE_QUIET" = "true" ]; then
  SCHEDULE_QUIET_OUT=true
fi

if [ "$SCHEDULE_QUIET_OUT" = true ]; then
  emit schedule_quiet true
  emit coverage false
  emit jest_mode skip
  emit diff_base ""
  emit node_versions '["22.x"]'
  emit browser_e2e false
  emit webrtc false
  emit banner false
  echo "CI decision: schedule_quiet=true (no main commits in 24h); expensive jobs skipped."
  exit 0
fi

emit schedule_quiet false

CHANGED=()
case "$EVENT" in
  hook)
    if git show-ref --verify --quiet refs/remotes/origin/main; then
      mapfile -t CHANGED < <(git diff --name-only origin/main...HEAD 2>/dev/null || true)
      DIFF_BASE="origin/main"
    else
      mapfile -t CHANGED < <(git diff --name-only HEAD 2>/dev/null || true)
      JEST_MODE=onlyChanged
    fi
    ;;
  pull_request|merge_group)
    git fetch origin "$BASE_REF" --depth=1 2>/dev/null || git fetch origin "$BASE_REF"
    MERGE_BASE="$(git merge-base HEAD "origin/${BASE_REF}")"
    mapfile -t CHANGED < <(git diff --name-only "$MERGE_BASE" HEAD)
    DIFF_BASE="origin/${BASE_REF}"
    ;;
  push)
    if [ -z "$BEFORE" ] || [ "$BEFORE" = "0000000000000000000000000000000000000000" ]; then
      JEST_MODE=full
      COVERAGE=true
      NODE_MATRIX='["18.x","20.x","22.x"]'
      BROWSER_E2E=true
      WEBRTC=true
      BANNER=true
      emit coverage "$COVERAGE"
      emit jest_mode "$JEST_MODE"
      emit diff_base ""
      emit node_versions "$NODE_MATRIX"
      emit browser_e2e true
      emit webrtc true
      emit banner true
      echo "CI decision: push with empty before SHA → full suite with coverage."
      exit 0
    fi
    mapfile -t CHANGED < <(git diff --name-only "$BEFORE" HEAD)
    DIFF_BASE="$BEFORE"
    ;;
  publish)
    git fetch --tags 2>/dev/null || true
    if ! PREV="$(git describe --tags --abbrev=0 HEAD^ 2>/dev/null)"; then
      JEST_MODE=full
      COVERAGE=true
      emit coverage true
      emit jest_mode full
      emit diff_base ""
      echo "CI decision: publish with no previous tag → full suite with coverage."
      exit 0
    fi
    mapfile -t CHANGED < <(git diff --name-only "$PREV" HEAD)
    DIFF_BASE="$PREV"
    COVERAGE=false
  ;;
  schedule|workflow_dispatch)
    JEST_MODE=full
    COVERAGE=true
    NODE_MATRIX='["18.x","20.x","22.x"]'
    BROWSER_E2E=true
    WEBRTC=true
    BANNER=true
    emit coverage "$COVERAGE"
    emit jest_mode "$JEST_MODE"
    emit diff_base ""
    emit node_versions "$NODE_MATRIX"
    emit browser_e2e true
    emit webrtc true
    emit banner true
    echo "CI decision: scheduled/manual full suite with coverage."
    exit 0
    ;;
  *)
    echo "Unknown CI_DECIDE_EVENT=$EVENT" >&2
    exit 1
    ;;
esac

GLOBAL=false
if diff_has_match is_global_file "${CHANGED[@]}"; then
  GLOBAL=true
  JEST_MODE=full
  COVERAGE=true
  NODE_MATRIX='["18.x","20.x","22.x"]'
  BROWSER_E2E=true
  WEBRTC=true
  BANNER=true
else
  if diff_has_match is_browser_e2e_file "${CHANGED[@]}"; then
    BROWSER_E2E=true
  fi
  if diff_has_match is_webrtc_file "${CHANGED[@]}"; then
    WEBRTC=true
  fi
  if diff_has_match is_banner_file "${CHANGED[@]}"; then
    BANNER=true
  fi
  if diff_has_match is_node_matrix_file "${CHANGED[@]}"; then
    NODE_MATRIX='["18.x","20.x","22.x"]'
  fi
fi

emit coverage "$COVERAGE"
emit jest_mode "$JEST_MODE"
emit diff_base "$DIFF_BASE"
emit node_versions "$NODE_MATRIX"
emit browser_e2e "$BROWSER_E2E"
emit webrtc "$WEBRTC"
emit banner "$BANNER"

echo "CI decision: event=$EVENT global=$GLOBAL jest_mode=$JEST_MODE coverage=$COVERAGE"
echo "Changed files (${#CHANGED[@]}):"
printf '  %s\n' "${CHANGED[@]:-}"