#!/usr/bin/env bash
# Shallow-clone research repos (code only; no weights/datasets).
set -u
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
DEST="$ROOT/research/virtual-human/repos"
mkdir -p "$DEST"

clone() {
  name="$1"; url="$2"
  if [ -d "$DEST/$name/.git" ]; then
    echo "skip $name (exists)"
    return 0
  fi
  echo "clone $name"
  git clone --depth 1 --filter=blob:none "$url" "$DEST/$name" || echo "FAILED $name (network/license? check manually)"
}

clone LongCat-Video https://github.com/meituan-longcat/LongCat-Video.git
clone ComfyUI-LongCat-Avatar https://github.com/PedroMarinhoDev/ComfyUI-LongCat-Avatar.git

echo "done. Weights/datasets are NOT downloaded; see research/virtual-human/REPOS.md"
