#!/usr/bin/env bash
# 壁画展厅 2.53M 重跑 LOD 转换（复刻 backend _build_lod_official 两步官方流程）
# 背景：上次转换 status=failed（splat-transform 写盘 exit=9）⇒ 只落了 lod-meta.json + 0_0
#       一个瓦片，meta 引用的其余瓦片全缺 ⇒ 引擎 404 黑屏。DB stream_url 指向
#       /static-models/supersplat/a6df26f1/lod-meta.json ⇒ 产物直接写该路径对应的磁盘目录。
set -e
cd "$(dirname "$0")/.."
TOOL="npx --no-install splat-transform"
SRC="models/converted/0b30d913-7807-4237-9b93-732a01c5bad6---/input.ply"
OUT="models/supersplat/a6df26f1"
TMP="$OUT/_lod_tmp"
total=2530437
mkdir -p "$TMP"

# 清理旧失败残骸（lod-meta.json 与残缺瓦片一并重建）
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
ls "$OUT" | head -6
echo "tiles=$(ls "$OUT" | grep -c '^[0-9]*_')"
