#!/bin/sh
# roll-flow gate: the version in package.json must have a "## X.Y.Z" heading in
# CHANGELOG.md, so every version bump ships with its changelog entry. A roll's
# working version (X.Y.Z-roll<N>, X.Y.Z-dev) is checked as its base X.Y.Z,
# because the roll's entry lives under "## X.Y.Z (unreleased)".
set -eu

version=$(sed -n 's/^[[:space:]]*"version":[[:space:]]*"\([^"]*\)".*/\1/p' package.json | head -n 1)
if [ -z "$version" ]; then
  echo "check-changelog: no version found in package.json" >&2
  exit 1
fi

base=${version%%-*}
escaped=$(printf '%s' "$base" | sed 's/\./\\./g')
if grep -Eq "^##[[:space:]]+v?${escaped}([^0-9A-Za-z.]|\$)" CHANGELOG.md; then
  echo "check-changelog: CHANGELOG.md has an entry for $base (package.json is $version)"
else
  echo "check-changelog: CHANGELOG.md has no \"## $base\" section for package.json version $version; add one" >&2
  exit 1
fi
