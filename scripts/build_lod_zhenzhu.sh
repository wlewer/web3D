#!/usr/bin/env bash
# 真珠 7.8M 真·多层级 LOD 生成（复刻 backend _build_lod_official 两步官方流程）
set -e
cd "$(dirname "$0")/.."
TOOL="npx --no-install splat-transform"
SRC="models/ztx/真珠_7.8M.ply"
OUT="models/converted/真珠舍利宝幢"
TMP="$OUT/_lod_tmp"
total=7798120
mkdir -p "$TMP"

# 清理旧的单层 LOD 残骸（保留 meta.json + 7个*.webp 生产产物）
cd "$OUT" && rm -rf lod-meta.json 0_* 1_* 2_* 3_* 4_* 5_* && cd - >/dev/null

echo "[1/3] 抽稀粗档 0.6 -> $((total*60/100)) 点"
$TOOL -g 0 -w "$SRC" -d $((total*60/100)) "$TMP/_coarse_0.ply"
echo "[2/3] 抽稀粗档 0.25 -> $((total*25/100)) 点"
$TOOL -g 0 -w "$SRC" -d $((total*25/100)) "$TMP/_coarse_1.ply"

echo "[3/3] 组装官方 lod-meta（3 层：tag0 全量 / tag1 0.6 / tag2 0.25）"
$TOOL -g 0 -w -i 1 "$SRC" --tag-lod 0 "$TMP/_coarse_0.ply" --tag-lod 1 "$TMP/_coarse_1.ply" \
      "$OUT/lod-meta.json" --lod-chunk-count 256 --lod-chunk-extent 16 --lod-chunk-min 8 --webp-effort 4

rm -rf "$TMP"
echo "[DONE] lod-meta -> $OUT/lod-meta.json"
