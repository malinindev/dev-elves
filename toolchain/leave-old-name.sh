#!/usr/bin/env bash
# Moves a machine from engineering-workflows, the pack's name up to 0.20, to dev-elves. setup.sh runs
# it; it does nothing on a machine that never had the old name, and is safe to rerun after a failure.
#
#   leave-old-name.sh check           refuse while a run of the old name has not ended
#   leave-old-name.sh move <setup.sh>  move the settings and the chains, then remove what is left
#
# The old pack goes last: as long as it is installed, a move that was cut off is done again.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
OLD_ID="malinindev/engineering-workflows/workflows"
OLD_RUNS="malinindev/engineering-workflows:"
OLD_KEY="malinindev.engineering-workflows"
NEW_KEY="malinindev.dev-elves"
OLD_MARKETPLACE="engineering-workflows"
OLD_SKILLS=(setup-repo discovery specify engineer engineer-lite feature)
ARCHON_DIR="${ARCHON_HOME:-$HOME/.archon}"

warn() { printf '\033[33mwarning:\033[0m %s\n' "$*" >&2; }
die() { printf '\033[31merror:\033[0m %s\n' "$*" >&2; exit 1; }

command -v archon >/dev/null 2>&1 || exit 0
installed="$(archon plugin list 2>/dev/null)" || die "'archon plugin list' failed, so it is not known whether engineering-workflows is installed"
grep -qF "$OLD_ID" <<<"$installed" || exit 0

# A run that goes on needs the old plugins, and a finished stage starts the next one by the old chain.
check() {
  local runs
  # From the pack's own checkout: Archon answers inside a git repository only.
  runs="$(cd "$ROOT" && archon workflow status --all --json | jq -r --arg old "$OLD_RUNS" '.runs[] | select(.workflow_name | startswith($old)) | "  \(.id) \(.status)"')" ||
    die "cannot read the runs of engineering-workflows from 'archon workflow status --all --json'"
  [ -z "$runs" ] || die "engineering-workflows is dev-elves now, and these runs of the old name have not ended:
$runs
Nothing was changed. Let them end (or 'archon workflow cancel <id>'), then install again."
}

# The settings of one repository, in its main checkout. Files git tracks are the team's to change.
move_settings() {
  local repo="$1" old=".archon/packs/$OLD_KEY.yaml" new=".archon/packs/$NEW_KEY.yaml" exclude file
  [ -f "$repo/$old" ] || return 0
  if git -C "$repo" ls-files --error-unmatch "$old" >/dev/null 2>&1; then
    [ -f "$repo/$new" ] || warn "$repo: $old is in git; run /elf-setup-repo there, which renames it in a pull request. Until that is merged, runs take no settings"
    return 0
  fi
  if [ -f "$repo/$new" ]; then
    warn "$repo has both $old and $new; the first is not read any more"
    return 0
  fi
  # Kept out of git and copied into each run's checkout under the new name before it gets that name.
  exclude="$(git -C "$repo" rev-parse --path-format=absolute --git-common-dir)/info/exclude"
  for file in "$exclude" "$repo/.archon/config.yaml"; do
    [ -f "$file" ] || continue
    sed "s/${OLD_KEY//./\\.}\.yaml/$NEW_KEY.yaml/g" "$file" >"$file.dev-elves"
    # Written in place: the file keeps its mode, and a link stays one.
    cat "$file.dev-elves" >"$file"
    rm "$file.dev-elves"
  done
  mv "$repo/$old" "$repo/$new"
  echo "  $repo: the settings are in $new"
}

move() {
  local setup="$1" repo name dir link bindings
  bindings="$(find "$ARCHON_DIR/triggers" "$ARCHON_DIR/bindings" -type f -name "$OLD_KEY-*.json" 2>/dev/null || true)"
  while read -r repo; do
    [ -n "$repo" ] || continue
    if [ ! -d "$repo" ]; then warn "$repo is gone; its chain is removed"; continue; fi
    move_settings "$repo"
    "$setup" project "$repo" </dev/null
  done < <([ -z "$bindings" ] || tr '\n' '\0' <<<"$bindings" | xargs -0 jq -r '.binding.launch.cwd // empty' | sort -u)
  [ -z "$bindings" ] || tr '\n' '\0' <<<"$bindings" | xargs -0 rm -f

  # Only links into a checkout of the pack: a skill of the same name from elsewhere stays.
  for dir in "$HOME/.claude/skills" "$HOME/.agents/skills"; do
    for name in "${OLD_SKILLS[@]}"; do
      link="$(readlink "$dir/$name" 2>/dev/null || true)"
      case "$link" in */skills/"$name") ;; *) continue ;; esac
      grep -qsF 'malinindev/engineering-workflows' "${link%/skills/"$name"}/install.sh" || continue
      rm "$dir/$name"
    done
  done

  # Every plugin of a marketplace goes with it.
  if claude plugin marketplace list --json | jq -e --arg old "$OLD_MARKETPLACE" 'any(.[]; .name == $old)' >/dev/null; then
    claude plugin marketplace remove "$OLD_MARKETPLACE" >/dev/null
  fi
  archon plugin remove "$OLD_ID" >/dev/null
  echo "  engineering-workflows is removed. Its checkout (~/.engineering-workflows, unless you chose another) can be deleted."
}

case "${1:-}" in
  check) check ;;
  move) check; move "${2:?the path of setup.sh}" ;;
  *) die "usage: $0 check | move <setup.sh>" ;;
esac
