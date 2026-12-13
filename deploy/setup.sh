#!/usr/bin/env bash
# Run on the Trishar VM inside ~/trishar: installs Docker once, then builds and starts
# Trishar behind Caddy. Safe to run again after every new code upload.
set -euo pipefail
cd "$(dirname "$0")/.."

[ -f .env ] || { echo "Missing ~/trishar/.env. Copy it from the laptop first."; exit 1; }
pass=$(grep -E '^TRISHAR_PASSCODE=' .env | tail -1 | cut -d= -f2- || true)
[[ "$pass" =~ ^[A-Za-z0-9]{10,}$ ]] || { echo "Add TRISHAR_PASSCODE=<10 or more letters or digits> to .env."; exit 1; }

# Keep the cookie token across runs, so people already past the gate stay in.
token=$(grep -sE '^TRISHAR_GATE_TOKEN=' deploy/.env | cut -d= -f2- || true)
[ -n "$token" ] || token=$(openssl rand -hex 24)
umask 077
printf 'TRISHAR_PASSCODE=%s\nTRISHAR_GATE_TOKEN=%s\n' "$pass" "$token" > deploy/.env
chmod 600 .env

if ! command -v docker >/dev/null; then
  curl -fsSL https://get.docker.com | sudo sh
fi

# Limits come from .env, or the code defaults (Rs 200 spend a day, 10 turns a minute) when
# not set there. 200 turns a day per device is fixed in code.
grep -E '^(DAILY_SPEND_CAP_INR|TURNS_PER_MINUTE)=' .env || echo "limits: code defaults"

sudo docker compose -f deploy/compose.yml up -d --build --wait --wait-timeout 240
sudo docker compose -f deploy/compose.yml ps
