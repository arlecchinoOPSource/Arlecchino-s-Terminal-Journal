#!/usr/bin/env bash
# Checks that a stable release tag names the checked-out commit, matches every version and lock file, and is
# on main (UPD-08, #78). Run from a checkout of the tag with origin/main fetched.
#   bash scripts/verify-release-tag.sh v2.1.0
set -euo pipefail
tag="${1:?usage: verify-release-tag.sh vX.Y.Z}"
fail() { echo "::error::$1" >&2; exit 1; }
[[ "$tag" =~ ^v[0-9]+\.[0-9]+\.[0-9]+$ ]] || fail "$tag is not a stable release tag (vX.Y.Z, no prerelease)."
version="${tag#v}"
node scripts/check_version.mjs "$tag"
[ "$(git rev-parse "$tag^{commit}")" = "$(git rev-parse HEAD)" ] || fail "The checkout is not the commit $tag names."
git merge-base --is-ancestor HEAD origin/main || fail "$tag is not on main."
lock_version="$(node -p "require('./package-lock.json').version")"
[ "$lock_version" = "$version" ] || fail "package-lock.json says $lock_version, not $version."
cargo_lock="$(awk '/^name = "terminal-journal"$/ { getline; gsub(/version = |"/, ""); print }' src-tauri/Cargo.lock)"
[ "$cargo_lock" = "$version" ] || fail "Cargo.lock says ${cargo_lock:-nothing} for terminal-journal, not $version."
echo "$tag: versions, locks and commit agree; on main."
