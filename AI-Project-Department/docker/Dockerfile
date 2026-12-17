# syntax 指令会让 daemon 去 docker.io 拉 frontend 镜像，内网环境不可达，故省略
FROM python:3.12-slim

ENV TZ=Asia/Shanghai \
    PYTHONUNBUFFERED=1 \
    STATIC_ROOT=/app/dist \
    ATLAS_DB=/data/atlas.db \
    FINREPORT_DB=/data/finreport.db \
    POLICY_DB=/data/policy.db \
    REPORT_DB=/data/report.db \
    AGENT_HOST=0.0.0.0 \
    AGENT_PORT=8080

WORKDIR /app

# 后端（仅 openpyxl 第三方依赖；agent/data 不进镜像，由数据卷挂载）
COPY agent/ /app/agent/
# 依赖 wheel 随构建上下文提供，pip 离线安装，构建期与运行期都不需要联网
COPY docker/wheels/ /app/wheels/
RUN pip install --no-cache-dir --no-index --find-links /app/wheels -r /app/agent/requirements.txt \
    && rm -rf /app/wheels
# 前端构建产物（含 map/osm-china.pmtiles），由后端同一端口托管
COPY frontend/dist/ /app/dist/
COPY docker/entrypoint.sh /app/entrypoint.sh

RUN chmod 0755 /app/entrypoint.sh && mkdir -p /data /app/seed

VOLUME ["/data"]
EXPOSE 8080

HEALTHCHECK --interval=30s --timeout=5s --start-period=25s --retries=3 \
  CMD python -c "import json,urllib.request;json.load(urllib.request.urlopen('http://127.0.0.1:8080/api/health',timeout=4))" || exit 1

ENTRYPOINT ["/app/entrypoint.sh"]
