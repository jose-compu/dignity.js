#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

export CI_DECIDE_EVENT=hook
while IFS= read -r line; do
  case "$line" in
    *=*)
      key="${line%%=*}"
      val="${line#*=}"
      export "$key=$val"
      ;;
  esac
done < <("${ROOT}/scripts/ci-affected-decide.sh" | grep -E '^(coverage|jest_mode|diff_base)=')

if [ "${jest_mode:-}" = "full" ] || [ "${coverage:-false}" = "true" ]; then
  echo "Running full test suite (global or CI-affecting files changed)..."
  npm test
elif [ "${jest_mode:-}" = "onlyChanged" ]; then
  echo "origin/main missing; running jest --onlyChanged..."
  npx jest --onlyChanged --coverage=false
else
  echo "Running affected tests (changedSince=${diff_base:-origin/main})..."
  npx jest --changedSince="${diff_base:-origin/main}" --coverage=false
fi