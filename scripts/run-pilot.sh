#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
export FASHN_DNS_MODE="${FASHN_DNS_MODE:-encrypted}"
export WEATHERAVATAR_DNS_MODE="${WEATHERAVATAR_DNS_MODE:-$FASHN_DNS_MODE}"
export OPENAI_OUTFIT_REVIEW_ENABLED="${OPENAI_OUTFIT_REVIEW_ENABLED:-1}"
export FASHN_USER_CREDIT_LIMIT="${FASHN_USER_CREDIT_LIMIT:-100}"
export FASHN_GLOBAL_CREDIT_LIMIT="${FASHN_GLOBAL_CREDIT_LIMIT:-100}"

PYTHON_BIN="${PYTHON_BIN:-.venv/bin/python}"
if [ ! -x "$PYTHON_BIN" ]; then
  PYTHON_BIN="$(command -v python3)"
fi

if [ -n "${CODEX_SECRETS_BIN:-}" ] && [ -x "$CODEX_SECRETS_BIN" ]; then
  exec "$CODEX_SECRETS_BIN" run --keys FASHN_API_KEY,OPENAI_API_KEY -- "$PYTHON_BIN" pilot.py
fi

exec "$PYTHON_BIN" pilot.py
