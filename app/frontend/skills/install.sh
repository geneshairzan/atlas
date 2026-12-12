#!/usr/bin/env bash
# Install the four ATLAS skills by symlink (edits here take effect at once):
#   atlas-doc-read, atlas-doc-write, atlas-review-read, atlas-review-write (one shared CLI in _cli/).
#   install.sh                    -> ./.claude/skills/<skill>   (current project)
#   install.sh --project <dir>    -> <dir>/.claude/skills/<skill>
#   install.sh --user             -> ~/.claude/skills/<skill>   (every project)
#   install.sh --uninstall [--user | --project <dir>]
# Install also removes the old single "atlas" skill when it is a symlink. wreview-* skills are left alone.
set -euo pipefail
SRC=$(cd "$(dirname "$0")" && pwd)
SKILLS=(atlas-doc-read atlas-doc-write atlas-review-read atlas-review-write)
RETIRED=(atlas)
BASE="$PWD"; MODE=install
while [[ $# -gt 0 ]]; do
  case "$1" in
    --user) BASE="$HOME" ;;
    --project) shift; BASE=$(cd "${1:?--project needs a directory}" && pwd) ;;
    --uninstall) MODE=uninstall ;;
    -h|--help) sed -n '2,8p' "$0"; exit 0 ;;
    *) echo "usage: $0 [--user | --project <dir>] [--uninstall]" >&2; exit 2 ;;
  esac
  shift
done
DIR="$BASE/.claude/skills"

unlink_if_symlink() {
  if [[ -L "$1" ]]; then rm "$1" && echo "removed $1"
  elif [[ -e "$1" ]]; then echo "skip $1: not a symlink, remove it by hand" >&2
  fi
}

if [[ $MODE == uninstall ]]; then
  for s in "${SKILLS[@]}"; do unlink_if_symlink "$DIR/$s"; done
  exit 0
fi

mkdir -p "$DIR"
chmod +x "$SRC/_cli/atlas"
for s in "${RETIRED[@]}"; do unlink_if_symlink "$DIR/$s"; done
for s in "${SKILLS[@]}"; do
  if [[ -e "$DIR/$s" && ! -L "$DIR/$s" ]]; then echo "skip $DIR/$s: exists and is not a symlink" >&2; continue; fi
  ln -sfn "$SRC/$s" "$DIR/$s"
  echo "linked $DIR/$s -> $SRC/$s"
done
echo "next: set ATLAS_URL, ATLAS_TOKEN, ATLAS_WORKSPACE (documents) and/or ATLAS_REVIEW_PROJECT (review), or .atlas.json; then: $SRC/_cli/atlas info"
