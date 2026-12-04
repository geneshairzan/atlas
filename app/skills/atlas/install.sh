#!/usr/bin/env bash
# Install the ATLAS skill by symlink (edits here take effect at once).
#   install.sh                    -> ./.claude/skills/atlas   (current project)
#   install.sh --project <dir>    -> <dir>/.claude/skills/atlas
#   install.sh --user             -> ~/.claude/skills/atlas   (every project)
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
DEST="$BASE/.claude/skills/atlas"
if [[ $MODE == uninstall ]]; then
  if [[ -L "$DEST" ]]; then rm "$DEST" && echo "removed $DEST"; else echo "nothing to remove at $DEST"; fi
  exit 0
fi
if [[ -e "$DEST" && ! -L "$DEST" ]]; then echo "skip $DEST: exists and is not a symlink" >&2; exit 1; fi
mkdir -p "$(dirname "$DEST")"
ln -sfn "$SRC" "$DEST"
chmod +x "$SRC/atlas"
echo "linked $DEST -> $SRC"
echo "next: set ATLAS_URL, ATLAS_TOKEN, ATLAS_WORKSPACE (or .atlas.json), then: $SRC/atlas info"
