#!/usr/bin/env bash
# Sets up dev-elves on this machine, or connects a product repository to it.
#
#   toolchain/setup.sh                   install or update everything on this machine
#   toolchain/setup.sh project [<path>]  connect a product repository (/elf-setup-repo runs this)
#   toolchain/setup.sh qa-tools          install blind QA's tools alone (CI)
#   toolchain/setup.sh check             report what is installed, change nothing
#
# Safe to rerun: each step does nothing when its tool is already at the pinned version.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
# shellcheck source=toolchain/versions.env
. "$ROOT/toolchain/versions.env"
PACK_ID="malinindev/dev-elves/workflows"
PACK_KEY="malinindev.dev-elves"
BIN_DIR="${EW_BIN_DIR:-$HOME/.local/bin}"
SKILLS=(elf-setup-repo elf-feature elf-discovery elf-specify elf-engineer elf-engineer-lite elf-review elf-qa elf-pr elf-pr-watch)

say() { printf '\033[1m==>\033[0m %s\n' "$*"; }
warn() { printf '\033[33mwarning:\033[0m %s\n' "$*" >&2; }
die() { printf '\033[31merror:\033[0m %s\n' "$*" >&2; exit 1; }
have() { command -v "$1" >/dev/null 2>&1; }
# version_ge A B: true when version A >= version B.
version_ge() { [ "$(printf '%s\n%s\n' "$2" "$1" | sort -V | head -n1)" = "$2" ]; }
first_version() { grep -Eo '[0-9]+\.[0-9]+\.[0-9]+' | head -n1; }

check_prerequisites() {
  local missing=()
  for tool in git curl node npm gh claude codex jq; do have "$tool" || missing+=("$tool"); done
  [ ${#missing[@]} -eq 0 ] || die "install first: ${missing[*]}"

  local node_major gh_version claude_version git_version
  node_major="$(node -p 'process.versions.node.split(".")[0]')"
  [ "$node_major" -ge "$NODE_MIN_MAJOR" ] || die "Node $NODE_MIN_MAJOR or newer is required (found $(node --version))"
  git_version="$(git --version | first_version)"
  version_ge "$git_version" "$GIT_MIN_VERSION" || die "git $GIT_MIN_VERSION or newer is required to move fixes to their pull requests (found $git_version)"
  gh_version="$(gh --version | first_version)"
  version_ge "$gh_version" "$GH_MIN_VERSION" || die "gh $GH_MIN_VERSION or newer is required for QA video attachments (found $gh_version): https://cli.github.com"
  claude_version="$(claude --version | first_version)"
  version_ge "$claude_version" "$CLAUDE_CODE_MIN_VERSION" ||
    die "Claude Code $CLAUDE_CODE_MIN_VERSION or newer is required (found $claude_version): run 'claude update'"
  case ":$PATH:" in *":$BIN_DIR:"*) ;; *) warn "$BIN_DIR is not on PATH; add it, or tools installed there will not be found" ;; esac
  have timeout || have gtimeout || die "the 'timeout' command is required to stop the QA app of a cancelled run (macOS: brew install coreutils)"
}

# A run of the old Archon would go on under the new one: they all have to end first. The database is
# changed by the first start of the new one, so it is copied.
leave_old_archon() {
  local home="${ARCHON_HOME:-$HOME/.archon}" old working
  old="$(archon --version | first_version)"
  working="$(archon workflow status --all --json 2>/dev/null | jq -r '.runs[]? | "  \(.id)  \(.workflow_name)  \(.status)"' || true)"
  [ -z "$working" ] || die "Archon $old still has runs. Let each end, or stop it with 'archon workflow cancel <run-id>', then run this again:
$working"
  mkdir -p "$home/backups/archon-$old"
  cp "$home"/archon.db* "$home/backups/archon-$old/" 2>/dev/null || true
}

install_archon() {
  if have archon && [ "$(archon --version | first_version)" = "$ARCHON_VERSION" ]; then
    say "Archon $ARCHON_VERSION is installed"
  else
    ! have archon || leave_old_archon
    say "Installing Archon $ARCHON_VERSION"
    curl -fsSL https://archon.diy/install | VERSION="v$ARCHON_VERSION" bash -s -- --providers claude,codex
  fi
  # Providers must match the CLI version; adding them again is a no-op when they do.
  archon provider add claude codex >/dev/null
  local config="${ARCHON_HOME:-$HOME/.archon}/config.yaml"
  if ! grep -qE '^defaultAssistant:' "$config" 2>/dev/null; then
    mkdir -p "$(dirname "$config")"
    printf '\n# Set by dev-elves setup.sh\ndefaultAssistant: claude\n' >>"$config"
  fi
}

install_bun() {
  if have bun; then say "Bun $(bun --version) is installed"; return; fi
  say "Installing Bun $BUN_VERSION (the skills' scripts and QA's tools run on it)"
  npm install --global --prefix "$(dirname "$BIN_DIR")" "bun@$BUN_VERSION" >/dev/null
}

install_revmux() {
  if have revmux && [ "$(revmux --version | first_version)" = "$REVMUX_VERSION" ]; then
    say "revmux $REVMUX_VERSION is installed"
    return
  fi
  say "Installing revmux $REVMUX_VERSION into $BIN_DIR"
  install_release revmux "umputun/revmux/releases/download/v$REVMUX_VERSION/revmux_${REVMUX_VERSION}_$(platform).tar.gz"
}

# The system and the CPU, as the release files are named.
platform() {
  local arch
  case "$(uname -m)" in x86_64 | amd64) arch=amd64 ;; arm64 | aarch64) arch=arm64 ;; *) die "unsupported CPU $(uname -m)" ;; esac
  echo "$(uname -s | tr '[:upper:]' '[:lower:]')_$arch"
}

# install_release TOOL PATH: puts TOOL of a GitHub release's archive into BIN_DIR.
install_release() {
  local tmp
  tmp="$(mktemp -d)"
  curl -fsSL "https://github.com/$2" | tar -xz -C "$tmp"
  mkdir -p "$BIN_DIR"
  install -m 0755 "$tmp/$1" "$BIN_DIR/$1"
  rm -rf "$tmp"
  [ "$(command -v "$1")" = "$BIN_DIR/$1" ] || warn "another $1 comes first on PATH: $(command -v "$1")"
}

install_process_compose() {
  if have process-compose && [ "$(process-compose version | first_version)" = "$PROCESS_COMPOSE_VERSION" ]; then
    say "process-compose $PROCESS_COMPOSE_VERSION is installed"
    return
  fi
  say "Installing process-compose $PROCESS_COMPOSE_VERSION into $BIN_DIR (it starts and stops the apps for QA)"
  install_release process-compose "F1bonacc1/process-compose/releases/download/v$PROCESS_COMPOSE_VERSION/process-compose_$(platform).tar.gz"
}

install_playwright_mcp() {
  if have playwright-mcp && [ "$(npm ls --global --prefix "$(dirname "$BIN_DIR")" @playwright/mcp --json 2>/dev/null | jq -r '.dependencies["@playwright/mcp"].version // empty')" = "$PLAYWRIGHT_MCP_VERSION" ]; then
    say "Playwright MCP $PLAYWRIGHT_MCP_VERSION is installed"
  else
    say "Installing Playwright MCP $PLAYWRIGHT_MCP_VERSION (blind QA's browser)"
    npm install --global --prefix "$(dirname "$BIN_DIR")" "@playwright/mcp@$PLAYWRIGHT_MCP_VERSION" >/dev/null
  fi
  say "Installing the Chromium build Playwright MCP drives"
  "$BIN_DIR/playwright-mcp" install-browser chromium >/dev/null
}

install_ffmpeg() {
  # From 5.0 on, the filters that cut the pauses out work the same; a build of 2018 this script once installed names no version.
  if have ffmpeg && version_ge "$(ffmpeg -version | head -n1 | grep -Eo '[0-9]+\.[0-9]+' | head -n1)" 5.0; then say "ffmpeg is installed"; return; fi
  say "Installing ffmpeg into $BIN_DIR (it cuts the pauses out of the QA videos)"
  local prefix
  prefix="$(dirname "$BIN_DIR")"
  npm install --global --prefix "$prefix" "ffmpeg-static@$FFMPEG_STATIC_VERSION" >/dev/null
  ln -sfn "$(node -p 'require(process.argv[1])' "$prefix/lib/node_modules/ffmpeg-static")" "$BIN_DIR/ffmpeg"
  [ "$(command -v ffmpeg)" = "$BIN_DIR/ffmpeg" ] || warn "an older ffmpeg comes first on PATH: $(command -v ffmpeg)"
}

install_qa_tools() {
  install_playwright_mcp
  install_process_compose
  install_ffmpeg
}

install_claude_plugins() {
  say "Installing Compound Engineering and the revmux skill at the commits pinned in .claude-plugin/marketplace.json"
  if claude plugin marketplace list 2>/dev/null | grep -q 'dev-elves'; then
    claude plugin marketplace update dev-elves >/dev/null
  else
    claude plugin marketplace add "$ROOT" >/dev/null
  fi
  local plugin
  for plugin in compound-engineering revmux; do
    if claude plugin list 2>/dev/null | grep -q "$plugin@dev-elves"; then
      claude plugin update "$plugin@dev-elves" >/dev/null
    else
      claude plugin install "$plugin@dev-elves" --scope user >/dev/null
      # Its thirty commands stay out of the user's own sessions: Archon turns a plugin on for the steps
      # that name it. revmux stays on, /elf-review and /elf-pr use it in the user's chat. An update keeps the
      # user's choice.
      [ "$plugin" != compound-engineering ] || claude plugin disable "$plugin@dev-elves" >/dev/null
    fi
  done
}

# The same skill for Codex, at the tag of the revmux CLI. An older Codex has no plugins: the rest of the pack
# works there all the same.
install_codex_plugin() {
  local source=(umputun/revmux --ref "v$REVMUX_VERSION")
  say "Installing the revmux skill for Codex"
  # Codex takes another tag of a marketplace only once the old one is removed.
  codex plugin marketplace add "${source[@]}" >/dev/null 2>&1 || {
    codex plugin marketplace remove revmux >/dev/null 2>&1 || true
    codex plugin marketplace add "${source[@]}" >/dev/null || true
  }
  codex plugin add revmux@revmux >/dev/null ||
    warn "Codex has no revmux skill, so \$elf-review and \$elf-pr cannot review there: run 'codex update', then this again"
}

install_pack() {
  local ref
  ref="$(git -C "$ROOT" describe --tags --exact-match 2>/dev/null || true)"
  local target="$PACK_ID${ref:+@$ref}"
  if archon plugin list 2>/dev/null | grep -q "$PACK_ID"; then
    say "Updating the workflow pack to ${ref:-the default branch}"
    archon plugin update "$target"
  else
    say "Installing the workflow pack ${ref:-from the default branch}"
    archon plugin add "$target"
  fi
}

link_skills() {
  local dir name
  for dir in "$HOME/.claude/skills" "$HOME/.agents/skills"; do
    mkdir -p "$dir"
    for name in "${SKILLS[@]}"; do
      if [ -e "$dir/$name" ] && [ ! -L "$dir/$name" ]; then
        warn "$dir/$name exists and is not ours; leaving it, so /$name stays as it is"
        continue
      fi
      ln -sfn "$ROOT/skills/$name" "$dir/$name"
    done
  done
  say "Linked the skills: $(printf '/%s ' "${SKILLS[@]}")(Codex: \$elf-setup-repo …)"
}

report() {
  local line
  for line in \
    "archon:$(have archon && archon --version | first_version)" \
    "bun:$(have bun && bun --version)" \
    "revmux:$(have revmux && revmux --version | first_version)" \
    "playwright-mcp:$(have playwright-mcp && echo installed)" \
    "ffmpeg:$(have ffmpeg && echo installed)" \
    "process-compose:$(have process-compose && process-compose version | first_version)" \
    "claude:$(have claude && claude --version | first_version)" \
    "codex:$(have codex && codex --version | first_version)" \
    "gh:$(have gh && gh --version | first_version)"; do
    printf '  %-16s %s\n' "${line%%:*}" "${line#*:}"
  done
  gh auth status >/dev/null 2>&1 || warn "gh is not signed in: run 'gh auth login'"
  codex login status >/dev/null 2>&1 || warn "Codex is not signed in: run 'codex login'"
  local plugin
  for plugin in compound-engineering revmux; do
    claude plugin list 2>/dev/null | grep -q "$plugin@dev-elves" ||
      warn "The $plugin plugin is not installed for Claude Code"
  done
  codex plugin list --json 2>/dev/null | jq -e '.installed | any(.pluginId == "revmux@revmux")' >/dev/null ||
    warn "The revmux plugin is not installed for Codex"
}

connect_project() {
  local repo="${1:-$PWD}" slug
  repo="$(git -C "$repo" rev-parse --show-toplevel)" || die "$repo is not a git checkout"
  slug="$(cd "$repo" && gh repo view --json nameWithOwner --jq .nameWithOwner)" || die "gh cannot see the GitHub repository of $repo"
  say "Registering $repo with Archon"
  archon project add --path "$repo" >/dev/null
  say "Registering the chain (Discovery -> Specification -> Engineering) for github.com/$slug"
  archon pack bindings "$PACK_KEY" --repo "github.com/$slug" --cwd "$repo" --apply
  say "Connected $repo"
}

# A chain keeps the names of the settings it passes on as they were when it was registered.
refresh_projects() {
  local chains repo
  chains="$(find "${ARCHON_HOME:-$HOME/.archon}/triggers" -type f -name "$PACK_KEY-*.json" 2>/dev/null || true)"
  [ -n "$chains" ] || return 0
  while read -r repo; do
    "$0" project "$repo" </dev/null || warn "the chain of $repo could not be registered again: run '$0 project $repo'"
  done < <(tr '\n' '\0' <<<"$chains" | xargs -0 jq -r '.binding.launch.cwd // empty' | sort -u)
}

case "${1:-}" in
  project) connect_project "${2:-}" ;;
  qa-tools) install_qa_tools ;;
  check) report ;;
  "")
    check_prerequisites
    install_archon
    install_bun
    install_revmux
    install_qa_tools
    install_claude_plugins
    install_codex_plugin
    install_pack
    link_skills
    refresh_projects
    say "Done"
    report
    printf "\nNext: in a product repository, run /elf-setup-repo in Claude Code (in Codex, \$elf-setup-repo).\n"
    ;;
  *) die "usage: $0 [project [<path>] | qa-tools | check]" ;;
esac
