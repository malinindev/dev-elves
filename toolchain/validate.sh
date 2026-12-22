#!/usr/bin/env bash
# Checks the repository without calling a model: types, the pack as Archon loads it, its
# fixtures, the scripts' unit tests, the Compound Engineering skill names it uses, and the
# Claude Code marketplace. Runs locally and in CI.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"
# shellcheck source=toolchain/versions.env
. toolchain/versions.env
fail=0
step() { printf '\n\033[1m==> %s\033[0m\n' "$*"; }
bad() { printf '\033[31mFAIL:\033[0m %s\n' "$*" >&2; fail=1; }

step "Types and unit tests of the pack's scripts"
bun install --frozen-lockfile >/dev/null
bun run typecheck || bad "typecheck"
archon script types --out types/archon-script.d.ts --check >/dev/null || bad "types/archon-script.d.ts is stale: run 'archon script types --out types/archon-script.d.ts'"
archon script preload --out tests/archon-script.preload.ts >/dev/null
bun test --parallel=4 --preload ./tests/archon-script.preload.ts tests/ || bad "unit tests"

step "Archon loads every workflow of the pack"
# Plugin skills (plugin:skill) resolve in Claude Code, not on disk: validate cannot see them and
# warns; the skill-name check below covers them.
report="$(archon validate workflows --workflow-source workflows --json 2>/dev/null)" || true
expected="$(find workflows -mindepth 2 -maxdepth 2 -name '*.yaml' -not -path 'workflows/.*' | wc -l | tr -d ' ')"
loaded="$(echo "$report" | jq '[.results[]? | select(.workflowName != null)] | length' 2>/dev/null || echo 0)"
[ "$loaded" = "$expected" ] || bad "archon validate checked $loaded of $expected workflows"
echo "$report" | jq -r '.results[] | select(.workflowName != null) | "  \(.workflowName): \(if (.issues | map(select(.level == "error")) | length) > 0 then "ERRORS" else "ok" end)"' 2>/dev/null || true
errors="$(echo "$report" | jq '[.results[]? | .issues[]? | select(.level == "error")] | length' 2>/dev/null || echo parse-failed)"
if [ "$errors" != 0 ]; then
  archon validate workflows --workflow-source workflows || true
  bad "archon validate reported errors ($errors)"
fi
# Expected warnings: plugin skills (checked below), and `failed` and `not-published`, which stop the item
# on purpose so it shows in `archon workflow attention`.
unexpected="$(echo "$report" | jq -r '.results[]? | .workflowName as $w | .issues[]? | select(.level == "warning") | select(.field != "skills") | select((.field == "stops" and (.message | test("outcome .(failed|not-published)."))) | not) | "\($w): \(.message)"' 2>/dev/null)"
[ -z "$unexpected" ] || { echo "$unexpected"; bad "archon validate reported unexpected warnings"; }

step "Workflow fixtures (dry runs, no model calls)"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
git -C "$tmp" init -q
mkdir -p "$tmp/.archon/workflows"
cp -R workflows "$tmp/.archon/workflows/engineering-workflows"
git -C "$tmp" -c user.email=ci@example.com -c user.name=ci commit -q --allow-empty -m init
(cd "$tmp" && archon workflow test .archon/workflows/engineering-workflows) || bad "workflow fixtures"

step "Compound Engineering skills the pack names exist at the pinned commit"
repo="$(jq -r '.plugins[] | select(.name == "compound-engineering") | .source.repo' .claude-plugin/marketplace.json)"
sha="$(jq -r '.plugins[] | select(.name == "compound-engineering") | .source.sha' .claude-plugin/marketplace.json)"
if available="$(gh api "repos/$repo/git/trees/$sha?recursive=1" --jq '.tree[].path | select(test("^skills/[^/]+/SKILL.md$")) | split("/")[1]')"; then
  while read -r skill; do
    echo "$available" | grep -qx "$skill" || bad "workflows name compound-engineering:$skill, which $repo@$sha does not have"
  done < <(grep -rhoE 'compound-engineering:ce-[a-z-]+' workflows | sed 's/compound-engineering://' | sort -u)
  echo "  checked against $repo@${sha:0:12}"
else
  bad "cannot read $repo@$sha from GitHub (gh api); is gh signed in?"
fi

step "The revmux skill is pinned at the commit of the revmux CLI the pack installs"
ref="$(jq -r '.plugins[] | select(.name == "revmux") | .source.ref' .claude-plugin/marketplace.json)"
pinned="$(jq -r '.plugins[] | select(.name == "revmux") | .source.sha' .claude-plugin/marketplace.json)"
[ "$ref" = "v$REVMUX_VERSION" ] || bad "the revmux plugin's ref is $ref, the CLI's version v$REVMUX_VERSION"
if tagged="$(gh api "repos/umputun/revmux/git/ref/tags/v$REVMUX_VERSION" --jq .object.sha)"; then
  [ "$tagged" = "$pinned" ] || bad "the revmux plugin is pinned at $pinned, tag v$REVMUX_VERSION is $tagged"
else
  bad "cannot read tag v$REVMUX_VERSION of umputun/revmux from GitHub (gh api)"
fi

step "Claude Code marketplace"
if command -v claude >/dev/null 2>&1; then
  claude plugin validate . || bad "claude plugin validate"
else
  echo "  claude not installed; skipped"
fi

step "Shell scripts"
if command -v shellcheck >/dev/null 2>&1; then
  shellcheck -x toolchain/*.sh || bad "shellcheck"
else
  bash -n toolchain/setup.sh toolchain/validate.sh || bad "bash syntax"
fi

if [ "$fail" != 0 ]; then
  printf '\n\033[31mSome checks failed.\033[0m\n'
  exit 1
fi
printf '\n\033[32mAll checks passed.\033[0m\n'
