#!/usr/bin/env bash
# Build native CPU OpenSplat 1.2.2 P0 inside WSL Ubuntu 24.04.
# Usage: sudo bash native_cpu_build.sh [/mnt/d/APP-WEB/web3D]
# Produces /opt/opensplat/build-p0/opensplat (masks + densify + P0 CPU fixes).
set -euo pipefail

ROOT="${1:-/mnt/d/APP-WEB/web3D}"
SRC="$ROOT/vendors/openSplat"
ZIP="$SRC/libtorch.zip"
PREFIX=/opt/opensplat
BRANCH=upgrade/p0-replay

[[ -f "$ZIP" ]] || { echo "missing $ZIP" >&2; exit 2; }
[[ "$(id -u)" == "0" ]] || { echo "run as root" >&2; exit 2; }

# Aliyun mirror (idempotent; project Dockerfile uses the same).
if [[ -f /etc/apt/sources.list.d/ubuntu.sources ]]; then
  sed -i 's|http://archive.ubuntu.com/ubuntu/|http://mirrors.aliyun.com/ubuntu/|g; \
          s|http://security.ubuntu.com/ubuntu/|http://mirrors.aliyun.com/ubuntu/|g' \
    /etc/apt/sources.list.d/ubuntu.sources
fi

export DEBIAN_FRONTEND=noninteractive
apt-get update -qq
apt-get install -y -qq build-essential cmake ninja-build git \
  libjpeg-dev libpng-dev libtiff-dev unzip \
  nlohmann-json3-dev libnanoflann-dev libcxxopts-dev libopencv-dev

rm -rf "$PREFIX/src-p0" "$PREFIX/build-p0" "$PREFIX/libtorch"
mkdir -p "$PREFIX/src-p0"
git -C "$SRC" archive --format=tar "$BRANCH" | tar -xf - -C "$PREFIX/src-p0"
unzip -q "$ZIP" -d "$PREFIX"

# libtorch 2.2 rejects in-place nan_to_num_ on Parameters; P0 cleanup must
# run on .data() (detached) instead. Keep the P0 behavior, fix autograd check.
sed -i 's/g\.nan_to_num_/g.data().nan_to_num_/; s/g\.clamp_/g.data().clamp_/; \
        s/param\.nan_to_num_/param.data().nan_to_num_/' "$PREFIX/src-p0/model.cpp"

mkdir -p "$PREFIX/build-p0"
cd "$PREFIX/build-p0"
cmake "$PREFIX/src-p0" -GNinja -DGPU_RUNTIME=CPU \
  -DCMAKE_BUILD_TYPE=Release \
  -DCMAKE_PREFIX_PATH="$PREFIX/libtorch/share/cmake"
ninja -j2

LD_LIBRARY_PATH="$PREFIX/libtorch/lib" "$PREFIX/build-p0/opensplat" --version
echo "OK: $PREFIX/build-p0/opensplat"
