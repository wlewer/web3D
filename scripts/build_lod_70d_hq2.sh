#!/usr/bin/env bash
# 公平 A/B 变体：保持 --lod-chunk-extent 16（与现网 orig 机位/包围盒一致，framing 不变）
# 唯一变量 --webp-effort 4→8（更高 webp 保真），粗层抽稀结构与 orig 同构。
# 目的：隔离「webp 量化膨化」假设，排除 HQ 版 extent=8 改变机位造成的假象。
set -e
cd "$(dirname "$0")/.."
TOOL="npx --no-install splat-transform"
SRC="models/supersplat/70d702d0/output.ply"
OUT="models/supersplat/70d702d0-hq2"
TMP="$OUT/_lod_tmp"
total=4436892
mkdir -p "$TMP"

echo "[1/3] 抽稀粗档 0.6 -> $((total*60/100)) 点"
$TOOL -g 0 -w --decimate-adaptive $((total*60/100)) "$SRC" "$TMP/_coarse_0.ply"
echo "[2/3] 抽稀粗档 0.25 -> $((total*25/100)) 点"
$TOOL -g 0 -w --decimate-adaptive $((total*25/100)) "$SRC" "$TMP/_coarse_1.ply"

echo "[3/3] 组装 lod-meta（extent 16 / effort 8）—— 与 orig 同 framing"
$TOOL -g 0 -w -i 1 "$SRC" --tag-lod 0 "$TMP/_coarse_0.ply" --tag-lod 1 "$TMP/_coarse_1.ply" \
      "$OUT/lod-meta.json" --lod-chunk-count 256 --lod-chunk-extent 16 --lod-chunk-min 8 --webp-effort 8

rm -rf "$TMP"
echo "[DONE] HQ2 lod-meta -> $OUT/lod-meta.json"
echo "tiles=$(ls "$OUT" | grep -c '^[0-9]*_')"
