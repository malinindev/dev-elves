#!/usr/bin/env bash
# Installs or updates dev-elves on this machine:
#
#   curl -fsSL https://raw.githubusercontent.com/malinindev/dev-elves/main/install.sh | bash
#
# Keeps a checkout in ~/.dev-elves (EW_HOME), at the latest release unless EW_VERSION
# names another tag or ref, and runs toolchain/setup.sh. Run it again to update.
set -euo pipefail

# Everything runs from main, so a shell reading this script from a pipe has read all of it first.
main() {
  local dir="${EW_HOME:-$HOME/.dev-elves}" ref
  command -v git >/dev/null 2>&1 || { echo "error: install git first" >&2; exit 1; }
  if [ -d "$dir/.git" ]; then
    git -C "$dir" fetch --quiet --tags --force origin
  else
    git clone --quiet https://github.com/malinindev/dev-elves "$dir"
  fi
  ref="${EW_VERSION:-$(git -C "$dir" tag --list 'v*' --sort=-v:refname | head -n1)}"
  git -C "$dir" -c advice.detachedHead=false checkout --quiet "${ref:-origin/main}"
  echo "dev-elves $(git -C "$dir" describe --tags --always)"
  "$dir/toolchain/setup.sh" </dev/null
}

main
