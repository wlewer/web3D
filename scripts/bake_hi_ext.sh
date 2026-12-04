#!/bin/bash
# 高保真人体精编动作扩展包：两阶段（UAL+100STYLE → BVH 武术/太极/体操）
set -e
B="/d/Program Files/Blender Foundation/Blender 5.3/blender.exe"
CHAR="$1"   # human-hi-female | human-hi-male
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"
D="src/web-frontend/public/skeleton/${CHAR}.glb"
O="src/web-frontend/public/skeleton/${CHAR}-ext.glb"
RETARGET_PROFILE=ue RETARGET_EXT=1 RETARGET_DST="$D" RETARGET_OUT="$O" \
  "$B" -b -P scripts/blender/retarget_mocap_library.py > "logs/hi-${CHAR}-s1.log" 2>&1
RETARGET_PROFILE=ue RETARGET_EXT=1 \
  "$B" -b -P scripts/blender/retarget_omp_bvh.py -- "$O" none "$O" > "logs/hi-${CHAR}-s2.log" 2>&1
echo "HI_EXT_DONE ${CHAR}"
