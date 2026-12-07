#!/usr/bin/env bash
# Native CPU OpenSplat 1.2.2 P0 runner (run inside WSL Ubuntu).
# Usage: bash native_cpu_train.sh <nerf_project_dir> <out.ply> [iters] [480|960|1920]
# Defaults: iters=1500, res=960 (callers pass explicit values; 24v preview uses 1000).
set -euo pipefail

PROJECT="${1:?nerf_project dir}"
OUT="${2:?output ply}"
ITERS="${3:-1500}"
RES="${4:-960}"
VAL_IMAGE="${VAL_IMAGE:-cam_24.png}"
# 断点续训：RESUME_PLY=/path/out_1000.ply 时从该检查点继续（任何被误杀后可用）
RESUME_PLY="${RESUME_PLY:-}"

FACTOR=1
case "$RES" in
  480)  DOWN=2; SCHED=100000 ;;
  960)  DOWN=1; SCHED=100000 ;;
  1440) DOWN=0; SCHED=100000; FACTOR=0.75 ;;
  # 1920 用恒定 1×（num-downscales=0）；若用 downscales=1 + sched=iters/2，
  # 500 步后 2^(1-step/500) < 1，会放大输入图（实测 930 步≈0.55×）→ 糊化。
  1920) DOWN=0; SCHED=100000 ;;
  *) echo "resolution must be 480, 960, 1440 or 1920" >&2; exit 2 ;;
esac

WARMUP=100
# 低机位（如 12 视角）训练时 loss 约束弱，densify 会爆炸增长（实测 750 步 97.7 万高斯，
# 单步 3 倍变慢、显存/内存上涨）。需要时可显式提前停止：DENSIFY_UNTIL=600 ...
STOP="${DENSIFY_UNTIL:-$(( ITERS * 9 / 10 ))}"
EVAL_DIR="${OUT%.ply}_eval"
mkdir -p "$EVAL_DIR"

export LD_LIBRARY_PATH=/opt/opensplat/libtorch/lib
# 4C/8T 默认 6 线程：留 2 个逻辑核给 Windows/录制浏览器；OMP_NUM_THREADS=4 更稳，8 更快但会卡 UI
export OMP_NUM_THREADS="${OMP_NUM_THREADS:-6}"
export MKL_NUM_THREADS="${MKL_NUM_THREADS:-6}"

# 稳定性闸门：10GB WSL 不允许 2000 步（实测 m4/m9 在评估阶段 thrash）；
# 2000 步需 WSL >=12GB。ALLOW_LOW_MEM=1 仅用于受控实验。
TOTAL_MB=$(awk '/MemTotal/{print int($2/1024)}' /proc/meminfo)
AVAIL_MB=$(awk '/MemAvailable/{print int($2/1024)}' /proc/meminfo)
if [ "${ITERS}" -ge 2000 ] && [ "${TOTAL_MB}" -lt 11500 ] && [ "${ALLOW_LOW_MEM:-0}" != "1" ]; then
  echo "ERROR: iters>=2000 requires WSL >=12GB (current ${TOTAL_MB}MB); use 1500 or raise .wslconfig" >&2
  exit 4
fi
if [ "${AVAIL_MB}" -lt 1500 ] && [ "${ALLOW_LOW_MEM:-0}" != "1" ]; then
  echo "ERROR: only ${AVAIL_MB}MB available in WSL; free memory or retry (ALLOW_LOW_MEM=1 to override)" >&2
  exit 5
fi

echo "CPU 3DGS: res=${RES} iters=${ITERS} down=${DOWN} sched=${SCHED} densify=${WARMUP}-${STOP}"
set -o pipefail
# 资源采样：每 10 秒记录 CPU/RSS/内存，退出时停（诊断慢/卡/爆的第一手数据）
( while true; do
    printf '{"t":%s,"rss_kb":%s,"cpu_pct":%s,"mem_avail_kb":%s,"load":%s}
'       "$(date +%s)" "$(awk '/VmRSS/{print $2}' /proc/$(pgrep -n opensplat || echo 1)/status 2>/dev/null || echo 0)"       "$(ps -o pcpu= -p $(pgrep -n opensplat || echo 1) 2>/dev/null | tr -d ' ' || echo 0)"       "$(awk '/MemAvailable/{print $2}' /proc/meminfo)"       "$(awk '{print $1}' /proc/loadavg)" >> "$EVAL_DIR/resources.jsonl"
    sleep 10
  done ) & TS_PID=$!
trap 'kill $TS_PID 2>/dev/null || true' EXIT
/opt/opensplat/build-p0/opensplat \
  --cpu --input "$PROJECT" ${RESUME_PLY:+--resume "$RESUME_PLY"} -d "$FACTOR" \
  -o "$OUT" \
  -n "$ITERS" --save-every "$(( ITERS / 2 ))" \
  --ssim-weight 0.2 --refine-every 50 \
  --densify-from "$WARMUP" --densify-until "$STOP" \
  --num-downscales "$DOWN" --resolution-schedule "$SCHED" \
  --val --val-image "$VAL_IMAGE" \
  --val-render "$EVAL_DIR" 2>&1 \
  | awk '{ printf "%.0f %s\n", systime(), $0; fflush() }' \
  | tee "$EVAL_DIR/train.log"
