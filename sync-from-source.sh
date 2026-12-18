#!/usr/bin/env bash
# sync-from-source.sh — refresh this publish bundle from the live-control repo.
# Run this whenever you edit build-guide/ or learning-guide/ in the source repo,
# then commit + push to publish the changes.
set -euo pipefail

SRC="/home/medprime/Medprime/live-control"
HERE="$(cd "$(dirname "$0")" && pwd)"

echo "Syncing guides from $SRC …"
rm -rf "$HERE/build-guide" "$HERE/learning-guide"
cp -r "$SRC/build-guide"    "$HERE/build-guide"
cp -r "$SRC/learning-guide" "$HERE/learning-guide"
# no build artifacts should ever ship
find "$HERE/build-guide" "$HERE/learning-guide" -name "_test.html" -delete 2>/dev/null || true

echo "Done. Now publish the update:"
echo "  cd $HERE"
echo "  git add -A && git commit -m 'update guides' && git push"
