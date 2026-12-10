#!/bin/sh
# 容器入口：单进程（后端同时托管 API 与静态前端）
set -eu

mkdir -p /data

# 首次运行且数据卷为空时，可用镜像内种子库初始化（当前未内置，预留扩展位）
if [ ! -s "$ATLAS_DB" ] && [ -f /app/seed/atlas.db ]; then
  echo "[entrypoint] 数据卷为空，写入种子库 atlas.db"
  cp /app/seed/atlas.db "$ATLAS_DB"
fi
if [ ! -s "$FINREPORT_DB" ] && [ -f /app/seed/finreport.db ]; then
  echo "[entrypoint] 数据卷为空，写入种子库 finreport.db"
  cp /app/seed/finreport.db "$FINREPORT_DB"
fi

if [ ! -s "$ATLAS_DB" ]; then
  echo "[entrypoint] 提示：$ATLAS_DB 不存在，将创建空库（页面无数据），请挂载已有数据卷"
fi

echo "[entrypoint] 监听 ${AGENT_HOST}:${AGENT_PORT}，静态目录 ${STATIC_ROOT}"
cd /app
exec python agent/service.py
