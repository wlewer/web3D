#!/usr/bin/env bash
# 国际帆船展厅 70d702d0 — HQ 对照版 LOD（验证「webp 量化/分块粒度导致近景涂抹」假设）
# 变量：--lod-chunk-extent 16→8（分块空间减半 ⇒ 每块 scale 范围更窄 ⇒ 8-bit 量化误差更小）
#       --webp-effort 4→8（压缩保真更高）
# 产物写到对照目录 70d702d0-hq，不动现网 70d702d0（A/B 直接切 content URL 对比）。
set -e
cd "$(dirname "$0")/.."
TOOL="npx --no-install splat-transform"
SRC="models/supersplat/70d702d0/output.ply"
OUT="models/supersplat/70d702d0-hq"
TMP="$OUT/_lod_tmp"
total=4436892
mkdir -p "$TMP"

echo "[1/3] 抽稀粗档 0.6 -> $((total*60/100)) 点"
$TOOL -g 0 -w --decimate-adaptive $((total*60/100)) "$SRC" "$TMP/_coarse_0.ply"
echo "[2/3] 抽稀粗档 0.25 -> $((total*25/100)) 点"
$TOOL -g 0 -w --decimate-adaptive $((total*25/100)) "$SRC" "$TMP/_coarse_1.ply"

echo "[3/3] 组装 lod-meta（extent 8 / effort 8）"
$TOOL -g 0 -w -i 1 "$SRC" --tag-lod 0 "$TMP/_coarse_0.ply" --tag-lod 1 "$TMP/_coarse_1.ply" \
      "$OUT/lod-meta.json" --lod-chunk-count 256 --lod-chunk-extent 8 --lod-chunk-min 8 --webp-effort 8

rm -rf "$TMP"
echo "[DONE] HQ lod-meta -> $OUT/lod-meta.json"
echo "tiles=$(ls "$OUT" | grep -c '^[0-9]*_')"
