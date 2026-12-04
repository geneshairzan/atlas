#!/usr/bin/env bash
# Install the dnotes skill by symlink (edits here take effect at once).
#   install.sh                    -> ./.claude/skills/dnotes   (current project)
#   install.sh --project <dir>    -> <dir>/.claude/skills/dnotes
#   install.sh --user             -> ~/.claude/skills/dnotes   (every project)
#   install.sh --uninstall [--user | --project <dir>]
set -euo pipefail
SRC=$(cd "$(dirname "$0")" && pwd)
BASE="$PWD"; MODE=install
while [[ $# -gt 0 ]]; do
  case "$1" in
    --user) BASE="$HOME" ;;
    --project) shift; BASE=$(cd "${1:?--project needs a directory}" && pwd) ;;
    --uninstall) MODE=uninstall ;;
    -h|--help) sed -n '2,6p' "$0"; exit 0 ;;
    *) echo "usage: $0 [--user | --project <dir>] [--uninstall]" >&2; exit 2 ;;
  esac
  shift
done
DEST="$BASE/.claude/skills/dnotes"
if [[ $MODE == uninstall ]]; then
  if [[ -L "$DEST" ]]; then rm "$DEST" && echo "removed $DEST"; else echo "nothing to remove at $DEST"; fi
  exit 0
fi
if [[ -e "$DEST" && ! -L "$DEST" ]]; then echo "skip $DEST: exists and is not a symlink" >&2; exit 1; fi
mkdir -p "$(dirname "$DEST")"
ln -sfn "$SRC" "$DEST"
chmod +x "$SRC/dn"
echo "linked $DEST -> $SRC"
echo "next: set DNOTES_URL, DNOTES_TOKEN, DNOTES_WORKSPACE (or .dnotes.json), then: $SRC/dn info"
