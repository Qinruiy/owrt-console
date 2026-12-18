#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
IMAGE_NAME="owrt-builder:ubuntu24"
VOLUME_NAME="owrt-vikingyfy-build"
BRANCH="${OWRT_BRANCH:-owrt}"
PREPARE_ONLY=0
CLEAN_BUILD=0

for arg in "$@"; do
  case "$arg" in
    --prepare-only) PREPARE_ONLY=1 ;;
    --clean) CLEAN_BUILD=1 ;;
    *)
      echo "Unknown option: $arg"
      echo "Usage: $0 [--prepare-only] [--clean]"
      exit 1
      ;;
  esac
done

echo "==> [1/4] Checking Docker / Colima runtime..."
if ! docker info >/dev/null 2>&1; then
  if command -v colima >/dev/null 2>&1; then
    echo "==> Starting Colima VM (8 CPU, 10 GB RAM, 60 GB ext4 disk)..."
    colima start --cpu 8 --memory 10 --disk 60
  else
    echo "ERROR: Docker is not running and colima was not found."
    exit 1
  fi
fi

echo "==> [2/4] Building Linux buildroot image ($IMAGE_NAME)..."
docker build -t "$IMAGE_NAME" -f "$SCRIPT_DIR/Dockerfile.builder" "$SCRIPT_DIR"

echo "==> [3/4] Ensuring case-sensitive Linux ext4 Docker volume ($VOLUME_NAME)..."
docker volume create "$VOLUME_NAME" >/dev/null

echo "==> [4/4] Running VIKINGYFY/immortalwrt ($BRANCH) build inside container..."
docker run --rm -t \
  -v "$VOLUME_NAME:/build" \
  -v "$REPO_ROOT:/workspace:ro" \
  -e "OWRT_BRANCH=$BRANCH" \
  -e "PREPARE_ONLY=$PREPARE_ONLY" \
  -e "CLEAN_BUILD=$CLEAN_BUILD" \
  "$IMAGE_NAME" \
  bash -lc '
    set -euo pipefail
    if [ ! -d /build/immortalwrt/.git ]; then
      git clone --depth 1 -b "$OWRT_BRANCH" https://github.com/VIKINGYFY/immortalwrt.git /build/immortalwrt
    else
      git -C /build/immortalwrt fetch --depth 1 origin "$OWRT_BRANCH"
      git -C /build/immortalwrt checkout -f "FETCH_HEAD"
    fi

    if [ "$CLEAN_BUILD" = "1" ] && [ -d /build/immortalwrt ]; then
      echo "==> --clean: removing tmp/, build_dir/, staging_dir/ (preserving dl/)..."
      rm -rf /build/immortalwrt/tmp /build/immortalwrt/build_dir /build/immortalwrt/staging_dir
    fi

    rm -rf /build/src-copy
    cp -a /workspace /build/src-copy
    bash /build/src-copy/immortalwrt/prepare-tree.sh /build/immortalwrt

    if [ "$PREPARE_ONLY" = "1" ]; then
      echo "==> --prepare-only finished. Tree & .config ready in volume $VOLUME_NAME:/build/immortalwrt"
      exit 0
    fi

    cd /build/immortalwrt
    make download -j8
    make -j"$(nproc)" || make -j1 V=s
  '

if [ "$PREPARE_ONLY" = "0" ]; then
  mkdir -p "$REPO_ROOT/dist"
  docker run --rm \
    -v "$VOLUME_NAME:/build:ro" \
    -v "$REPO_ROOT/dist:/dist" \
    "$IMAGE_NAME" \
    bash -lc '
      cp -av /build/immortalwrt/bin/targets/qualcommax/ipq60xx/*jdcloud_re-cs-02* /dist/ 2>/dev/null || true
      cp -av /build/immortalwrt/.config /dist/resolved.config
      find /build/immortalwrt/bin/packages -name "*owrt-ui*" -o -name "*athena-led*" -exec cp -av {} /dist/ \; 2>/dev/null || true
    '
  echo "==> Build artifacts exported to $REPO_ROOT/dist/"
fi
