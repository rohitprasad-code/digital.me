#!/usr/bin/env bash
# Builds the server for a phone (Termux on Android) and packs it into one file.
#   npm run build:phone [output folder, default ~/phone]
# Builds the last commit in a temporary folder, so your working copy, its .next
# folder and your private files are left alone.
set -euo pipefail

root="$(git rev-parse --show-toplevel)"
out="${1:-$HOME/phone}"
file="$out/digital-me-phone.tgz"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

cd "$root"
[ -z "$(git status --porcelain --untracked-files=no)" ] || echo "Note: uncommitted changes are not included."

git archive HEAD | tar -x -C "$work"
cd "$work"
echo "Installing packages..."
npm ci --no-audit --no-fund --loglevel=error
echo "Building..."
NEXT_TELEMETRY_DISABLED=1 npm run build

app=.next/standalone
cp -r public "$app/"
cp -r .next/static "$app/.next/"

# Native modules built for this computer can't run on Android: PDF graphics and
# image resizing. The app starts without them; PDFs are added from the computer.
rm -rf "$app"/node_modules/@napi-rs "$app"/node_modules/@img "$app"/node_modules/sharp "$app"/.next/node_modules/@napi-rs

native="$(find "$app" -name '*.node')"
if [ -n "$native" ]; then
  echo "These native modules won't load on the phone:" >&2
  echo "$native" >&2
  exit 1
fi

mkdir -p "$out"
COPYFILE_DISABLE=1 tar -czf "$file" -C "$app" .
echo "Built $file ($(du -h "$file" | cut -f1 | tr -d ' '), $(du -sh "$app" | cut -f1 | tr -d ' ') unpacked)"
