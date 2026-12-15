# 产业链图谱 · Docker 部署说明

单镜像、单进程：`agent/service.py` 同时提供 `/api/*` 与前端静态资源（含 1.1GB 的 PMTiles 底图），
无需 nginx，容器只暴露一个端口。

| 项目 | 值 |
|---|---|
| 镜像标签 | `atlas-chain:20261215` |
| 平台 | `linux/amd64`（x86_64） |
| 镜像体积 | 1.17 GiB（导出 tar.gz 1.2 GB，载入后约占 1.3 GB 磁盘） |
| 暴露端口 | `8080` |
| 数据卷 | `/data`（`atlas.db`、`finreport.db`、`policy.db`） |
| 静态目录 | `/app/dist`（镜像内置，含 1.11 GB 地图） |
| 基础镜像 | `python:3.12-slim`（内置 openpyxl 3.1.5 + et_xmlfile 2.0.0 离线 wheel，构建不需要联网） |

## 产物

```
dist-docker/
├── atlas-chain-20261208-amd64.tar.gz        # 1.2 GB  镜像（Docker 方式）
├── atlas-agent-20261210.tar.gz              #  91 KB  后端代码包（原生 Python 方式，含 3.24 适配）
├── atlas-data-20261208.tar.gz               # 129 MB  数据库快照（解压得 atlas.db + finreport.db）
├── data/
│   ├── atlas.db                             # 346 MB  一致性快照，含 WAL 内容
│   └── finreport.db                         #  72 MB
├── SHA256SUMS.txt                           # 校验清单
├── atlas-chain-20261208-amd64.tar.gz.part00~03   # 300 MB 分卷
└── container-check.png                      # 容器内实测截图
```

> ⚠️ `atlas-chain:20261208` 镜像内的 `/app/agent` 是 **3.24 适配之前**的代码（含窗口函数）。
> 若走原生部署，后端代码请用 `atlas-agent-20261210.tar.gz`；`dist/` 仍可从镜像里 `docker cp` 取出。
> 需要把镜像一起更新的话，重跑 `bash docker/build-and-export.sh 20261210` 即可。

## 一、离线部署（推荐）

服务器上：

```bash
# 1. 载入镜像
gunzip -c atlas-chain-20261208-amd64.tar.gz | docker load

# 2. 准备数据目录
mkdir -p /opt/atlas/data
tar -xzf atlas-data-20261208.tar.gz -C /opt/atlas/data

# 3. 放一份 compose 文件（见仓库 docker-compose.yml）
cd /opt/atlas && vi docker-compose.yml

# 4. 起服务
docker compose up -d
docker compose logs -f atlas
```

只有 `docker run` 也可以：

```bash
docker run -d --name atlas-chain --restart unless-stopped \
  -p 8080:8080 \
  -v /opt/atlas/data:/data \
  -e ATLAS_TOKEN=你的口令 \
  atlas-chain:20261208
```

## 二、验证

```bash
curl -s http://127.0.0.1:8080/api/health | head -c 300   # 应返回 status: ok 与三个产业组统计
curl -sI http://127.0.0.1:8080/ | head -5                # 应返回 200 与 text/html
# 地图 Range 必须生效（PMTiles 靠 206 分片读取）：
curl -sI -H 'Range: bytes=0-1023' http://127.0.0.1:8080/map/osm-china.pmtiles | head -5
# 期望：HTTP/1.1 206 Partial Content + Content-Range: bytes 0-1023/<总大小>
```

浏览器打开 `http://服务器IP:8080/`，三个产业组数据应完整，地图可缩放。

## 三、环境变量

| 变量 | 默认（镜像内） | 说明 |
|---|---|---|
| `AGENT_PORT` | `8080` | 监听端口 |
| `AGENT_HOST` | `0.0.0.0` | 监听地址 |
| `ATLAS_DB` | `/data/atlas.db` | 业务库路径 |
| `FINREPORT_DB` | `/data/finreport.db` | 财报库路径 |
| `STATIC_ROOT` | `/app/dist` | 前端静态目录，置空则只提供 API |
| `ATLAS_TOKEN` | 空 | 设置后上传/删除需带 `X-Atlas-Token` 头；**公网部署必须设置** |

## 四、数据维护

- **备份**：`docker compose stop` 后直接复制 `/opt/atlas/data`；或热备份用
  `python3 -c "import sqlite3;c=sqlite3.connect('/opt/atlas/data/atlas.db');c.execute(\"VACUUM INTO '/tmp/atlas-backup.db'\")"`。
- **更新数据**：管理员后台上传 Excel 即可，数据落在 `/data/atlas.db`，容器重建不丢。
- **升级镜像**：`docker load` 新镜像 → `docker compose up -d`（数据卷保留）。镜像里的前端与后端代码随之更新。

## 五、常见问题

**1. 地图空白 / 一直加载**
前面若还套了一层 nginx、SLB 或网关，必须允许 `Range` 请求透传，且不要对 `.pmtiles` 开启 gzip。
本镜像自身已正确处理 206 分片与 `Accept-Ranges`。

**2. 上传大 Excel 报错**
后端单请求上限 512MB（`MAX_BODY`）。反向代理层需同步放开 `client_max_body_size`。

**3. 页面有框架没数据**
`/data` 里没有 `atlas.db`，或挂了空目录。检查 `docker compose logs atlas` 是否有
`atlas.db 不存在，将创建空库` 提示。

**4. 时区不对**
镜像已设 `TZ=Asia/Shanghai`；如挂载了宿主机的 `/etc/localtime` 则以其为准。

**5. 接口很慢（Windows 上自测时）**
Docker Desktop（Windows/macOS）把宿主机目录映射进容器时走用户态文件共享，
SQLite 随机读会被放大 10~20 倍：同一份数据，容器内卷读取 `payload` 1.3s，
Windows 绑定挂载要 28s，前端会因为超时显示「0 家企业」。
**生产 Linux 挂本地盘没有这个问题**；本机自测请改用命名卷，例如：

```bash
docker volume create atlas-data
docker run --rm -v atlas-data:/data -v "$PWD/dist-docker/data:/src:ro" \
  --entrypoint sh atlas-chain:20261208 -c "cp /src/*.db /data/"
docker run -d -p 8082:8080 -v atlas-data:/data atlas-chain:20261208
```

**6. 构建机磁盘吃紧**
`docker system df` 里 Build Cache 可能占十几 GB，且大部分可回收：
`docker builder prune -f`。旧镜像用 `docker image prune -a`。

---

## 六、本机构建（开发用）

```bash
# 需先有 frontend/dist（pnpm build 产物，含地图）
cd frontend && pnpm build && cd ..

# 构建 + 导出 tar.gz
bash docker/build-and-export.sh 20261208

# 打数据快照
python docker/make-data-snapshot.py dist-docker/data
```

> 注意：构建机若访问不了 docker.io，`FROM` 只能用本地已有镜像（当前用 `python:3.12-slim`），
> 且 Dockerfile 首行不能再写 `# syntax=docker/dockerfile:1`（那会触发去仓库拉 frontend 镜像）。

---

## 七、分卷上传（大文件上传受限时）

镜像归档 1.2GB，已切成 4 个 300MB 分卷，与 `SHA256SUMS.txt` 一起放在 `dist-docker/`：

```
atlas-chain-20261208-amd64.tar.gz.part00   300.0 MB
atlas-chain-20261208-amd64.tar.gz.part01   300.0 MB
atlas-chain-20261208-amd64.tar.gz.part02   300.0 MB
atlas-chain-20261208-amd64.tar.gz.part03   298.4 MB
atlas-data-20261208.tar.gz                 129 MB   （小于 300MB，未切）
SHA256SUMS.txt
```

**服务器上合并**（必须按序，part00 → part03）：

```bash
cat atlas-chain-20261208-amd64.tar.gz.part0* > atlas-chain-20261208-amd64.tar.gz

# 校验，须等于 85bd6c66c44f02a80c62a8b2768f40d0a9c9d0fe3bc0a547848f377e4bee06ad
sha256sum -c SHA256SUMS.txt

gunzip -c atlas-chain-20261208-amd64.tar.gz | docker load
```

**Windows 上合并**（cmd，逐条追加更稳妥）：

```bat
copy /b part00+part01+part02+part03 atlas-chain-20261208-amd64.tar.gz
certutil -hashfile atlas-chain-20261208-amd64.tar.gz SHA256
```

分卷传坏一个就整包报废，务必先跑 `sha256sum -c` 再 `docker load`。
合并成功后原 `.part*` 可以删除，腾出 1.2GB。

---

## 八、原生 Python 部署（不装 Docker）

后端仅依赖 **openpyxl**（xlsx 解析，随 `agent/requirements.txt` 声明；Python 3.8+ 用 3.1.5，Python 3.7.9 用 3.1.3 + et_xmlfile 1.1.0），其余为标准库 + SQLite。Docker 镜像已内置该依赖，原生部署需自行 `pip install -r agent/requirements.txt`。

### 8.1 前置检查（三条都要过）

```bash
python3 -V                                              # 需 ≥ 3.7（代码用了 from __future__ import annotations）
python3 -c "import sqlite3; print(sqlite3.sqlite_version)"   # 需 ≥ 3.24
python3 -c "import sqlite3; c=sqlite3.connect(':memory:'); c.execute('CREATE VIRTUAL TABLE t USING fts5(x)'); print('FTS5 ok')"
```

**SQLite 版本要求**：

| 版本 | 影响 |
|---|---|
| ≥ 3.27 | 全部功能可用 |
| 3.24 ~ 3.26 | 可用。窗口函数已改为 Python 侧排名（`cover_sort_key`），不再依赖 3.25；快照脚本自动降级为 backup API |
| < 3.24 | **不可用**。财报导入依赖 UPSERT（`ON CONFLICT DO UPDATE`），启动横幅会打印告警 |

FTS5 若不满足，财报模块的企业名搜索会报错，需换一个编译了 FTS5 的 libsqlite3。

### 8.2 目录布局

```
/opt/atlas/
├── agent/        # 后端代码（约 340 KB，来自 atlas-agent-*.tar.gz）
├── dist/         # 前端构建产物，必须含 map/osm-china.pmtiles（约 1.3 GB）
└── data/
    ├── atlas.db
    └── finreport.db
```

**`dist/` 直接从已 load 的镜像里取**，省掉再传 1.3 GB：

```bash
docker create --name atlas-tmp atlas-chain:20261208
mkdir -p /opt/atlas
docker cp atlas-tmp:/app/dist /opt/atlas/dist
docker rm atlas-tmp
```

**后端代码用部署包**（镜像里的 `/app/agent` 是旧版，含窗口函数，别直接从镜像拷）：

```bash
tar -xzf atlas-agent-20261210.tar.gz -C /opt/atlas     # 解出 /opt/atlas/agent
```

数据仍用之前解压好的：

```bash
mv /opt/atlas/data /opt/atlas/data.bak 2>/dev/null || true
mkdir -p /opt/atlas/data
tar -xzf atlas-data-20261208.tar.gz -C /opt/atlas/data
```

### 8.3 启动

```bash
cd /opt/atlas
AGENT_HOST=0.0.0.0 AGENT_PORT=8080 \
STATIC_ROOT=/opt/atlas/dist \
ATLAS_DB=/opt/atlas/data/atlas.db \
FINREPORT_DB=/opt/atlas/data/finreport.db \
python3 -u agent/service.py
```

启动横幅会打印版本自检结果，确认无误后再交给 systemd：

```
atlas-data 服务已启动：http://0.0.0.0:8080
  atlas db     : /opt/atlas/data/atlas.db
  finreport db : /opt/atlas/data/finreport.db
  python       : 3.10.12
  sqlite       : 3.24.0（FTS5 可用）
  compat       : SQLite 3.24：窗口函数不可用，已走 Python 侧排名兼容路径
  compat       : SQLite < 3.27：VACUUM INTO 不可用，快照脚本自动降级为 backup API
```

`-u` 不能省：输出重定向到文件/日志时 Python 默认块缓冲，启动报错会迟迟看不到。

### 8.4 systemd 常驻

```ini
# /etc/systemd/system/atlas.service
[Unit]
Description=Atlas Chain Service
After=network.target

[Service]
Type=simple
WorkingDirectory=/opt/atlas
Environment=PYTHONUNBUFFERED=1
Environment=AGENT_HOST=0.0.0.0
Environment=AGENT_PORT=8080
Environment=STATIC_ROOT=/opt/atlas/dist
Environment=ATLAS_DB=/opt/atlas/data/atlas.db
Environment=FINREPORT_DB=/opt/atlas/data/finreport.db
# 公网部署时取消注释，值必须与前端管理员口令一致
# Environment=ATLAS_TOKEN=你的口令
ExecStart=/usr/bin/python3 /opt/atlas/agent/service.py
Restart=always
RestartSec=3

[Install]
WantedBy=multi-user.target
```

```bash
systemctl daemon-reload && systemctl enable --now atlas
systemctl status atlas --no-pager
journalctl -u atlas -f
```

> 端口 < 1024（如 80）需要 `AmbientCapabilities=CAP_NET_BIND_SERVICE`，否则 systemd 下会 Permission denied。

### 8.5 与 Docker 方式的差异

| 项 | Docker | 原生 Python |
|---|---|---|
| 依赖 | 镜像自带 Python 3.12 + openpyxl 3.1.5 + SQLite 3.46.1 | 需 Python ≥3.7（3.7.9 用 openpyxl 3.1.3）+ libsqlite3 ≥3.24（含 FTS5） |
| 升级 | 换镜像 | 覆盖 `/opt/atlas/agent` 后 `systemctl restart atlas` |
| 日志 | `docker logs` | `journalctl -u atlas` |
| 数据 | `/data` 卷 | `/opt/atlas/data` |
| 隔离 | 有 | 无，跑在宿主环境里 |

### 8.6 备份（原生方式的坑）

WAL 模式下直接拷 `atlas.db` 会丢最近的写入，必须连 `-wal` 一起，或先停服务：

```bash
systemctl stop atlas
tar -czf /opt/atlas-backup-$(date +%m%d).tar.gz -C /opt/atlas data
systemctl start atlas
```

或用 SQLite 自带的在线备份，不用停机：

```bash
python3 - <<'PY'
import sqlite3
src = sqlite3.connect('/opt/atlas/data/atlas.db')
dst = sqlite3.connect('/opt/backup/atlas.db')
src.backup(dst)          # 3.24 也能用，WAL 内容一并写入
dst.close(); src.close()
PY
```
