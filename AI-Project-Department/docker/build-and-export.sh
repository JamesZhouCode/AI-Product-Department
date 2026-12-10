#!/usr/bin/env bash
# 构建 linux/amd64 镜像并导出为可离线传输的 tar.gz
# 用法: bash docker/build-and-export.sh [标签]   → 默认 atlas-chain:YYYYMMDD
set -euo pipefail

cd "$(dirname "$0")/.."
VERSION="${1:-$(date +%Y%m%d)}"
TAG="atlas-chain:${VERSION}"
OUT_DIR="dist-docker"
ARCHIVE="${OUT_DIR}/atlas-chain-${VERSION}-amd64.tar.gz"

echo "==> 构建镜像 $TAG（linux/amd64）"
docker build --platform linux/amd64 -t "$TAG" -f docker/Dockerfile .

echo "==> 导出 $ARCHIVE"
mkdir -p "$OUT_DIR"
docker save "$TAG" | gzip -6 > "$ARCHIVE"

echo "==> 完成"
ls -lh "$ARCHIVE"
echo "镜像体积: $(docker image inspect "$TAG" --format '{{.Size}}' | awk '{printf "%.2f GB", $1/1024/1024/1024}')"
