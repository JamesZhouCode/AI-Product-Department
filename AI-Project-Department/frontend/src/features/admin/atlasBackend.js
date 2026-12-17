// 管理员上传数据 · 后端落库客户端。
// 后端为纯标准库 Python 服务（agent/service.py，默认 127.0.0.1:8787），
// 开发态由 vite 代理 /api；生产同端口托管时直接同源访问。
// 口径：按文件覆盖 —— 同名文件再次上传时整包替换后端旧档。
import { industryGroupFor } from '../../chainPalette';
import { ADMIN_PASSWORD } from './atlasDataSource';

const DEFAULT_TIMEOUT_MS = 60000;
// 数据包原包 30 MB 级、解析结果原始 JSON 可达 155 MB：内网/远程访问上传耗时可能
// 远超默认 60 秒，给足 30 分钟；同时通过 XHR 上报上传进度（避免界面看似卡死）。
const UPLOAD_TIMEOUT_MS = 30 * 60 * 1000;

/** 带上传进度的 XHR 请求（fetch 无法获取上传进度）。 */
function uploadWithProgress(
  path,
  { method, body, headers = {}, timeout = UPLOAD_TIMEOUT_MS, onProgress },
) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open(method, path);
    xhr.timeout = timeout;
    Object.entries(headers).forEach(([key, value]) => xhr.setRequestHeader(key, value));
    xhr.upload.onprogress = (event) => {
      if (!event.lengthComputable || !onProgress) return;
      onProgress(event.total ? event.loaded / event.total : 0);
    };
    xhr.onload = () => {
      let payload;
      try {
        payload = xhr.responseText ? JSON.parse(xhr.responseText) : null;
      } catch {
        payload = null;
      }
      if (xhr.status >= 200 && xhr.status < 300) resolve(payload);
      else reject(new Error(payload?.error || `HTTP ${xhr.status}`));
    };
    xhr.onerror = () => reject(new Error('网络错误：上传中断或后端不可达'));
    xhr.ontimeout = () =>
      reject(new Error(`上传超时（${Math.round(timeout / 1000)} 秒），请检查网络或后端服务后重试`));
    xhr.onabort = () => reject(new Error('上传已取消'));
    xhr.send(body);
  });
}

/** 解析结果 JSON 文本；浏览器支持 CompressionStream 时 gzip 压缩（155 MB → 约 15 MB）。 */
async function encodePayload(payload) {
  const text = JSON.stringify(payload);
  const rawHeaders = { 'Content-Type': 'application/json; charset=utf-8' };
  if (typeof CompressionStream === 'undefined') return { body: text, headers: rawHeaders };
  try {
    const stream = new Blob([text]).stream().pipeThrough(new CompressionStream('gzip'));
    const compressed = await new Response(stream).arrayBuffer();
    if (!compressed.byteLength) return { body: text, headers: rawHeaders };
    return {
      body: compressed,
      headers: { ...rawHeaders, 'Content-Encoding': 'gzip' },
    };
  } catch {
    return { body: text, headers: rawHeaders };
  }
}

/** 产业组 id：后端按 storage / compute 这类 id 落库，不能直接传中文产业链名。 */
const groupKey = (industryId) => (industryId ? industryGroupFor(industryId) : '');

async function request(path, options = {}, timeout = DEFAULT_TIMEOUT_MS) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeout);
  try {
    const response = await fetch(path, { ...options, signal: controller.signal });
    const text = await response.text();
    let payload = null;
    try {
      payload = text ? JSON.parse(text) : null;
    } catch {
      payload = null;
    }
    if (!response.ok) {
      throw new Error(payload?.error || `HTTP ${response.status}`);
    }
    return payload;
  } finally {
    clearTimeout(timer);
  }
}

const authHeaders = () => ({ 'X-Atlas-Token': ADMIN_PASSWORD });

/** 管理员上传时间记录（产业图谱数据 / 财报分析数据 / 政策库 / 行业报告）。 */
export async function fetchUploadHistory() {
  const payload = await request('/api/upload-history', {}, 15000);
  return Array.isArray(payload?.items) ? payload.items : [];
}

/** 后端数据服务是否可用（健康检查，10s 超时；后端统计首次可能稍慢）。 */
export async function atlasBackendAvailable() {
  try {
    const payload = await request('/api/health', {}, 10000);
    return payload?.status === 'ok';
  } catch {
    // 一次超时不代表服务挂了（可能正被大响应占用），重试一次再判死。
    try {
      const payload = await request('/api/health', {}, 10000);
      return payload?.status === 'ok';
    } catch {
      return false;
    }
  }
}

/**
 * 上传单个文件：先 PUT Excel 原件（raw body），再 POST 该文件的解析结果。
 * payload: { data: 完整数据源对象, details: {companyId: {field: value}} }
 * 后端按 (industry, name) 唯一：同名文件整包覆盖。
 */
export async function uploadAtlasFile(industryId, file, payload) {
  const params = new URLSearchParams({
    industry: groupKey(industryId),
    name: file.name,
    kind: file.kind || '',
  });
  const uploaded = await request(`/api/atlas/file?${params.toString()}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/octet-stream', ...authHeaders() },
    body: file.buffer,
  });
  await request(`/api/atlas/file/${uploaded.fileId}/data`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json; charset=utf-8', ...authHeaders() },
    body: JSON.stringify(payload),
  });
  return uploaded;
}

/** 拉取后端合并数据源（该产业组全部文件叠加，后上传者覆盖先上传者）。
 *  trim=1：后端按展示口径裁剪（关系只留链内、详情不随包），避免关系表大时
 *  首屏拉取上百 MB；详情由 IndexedDB 归档补齐。 */
export async function fetchAtlasMerged(industryId) {
  return request(`/api/atlas/data?industry=${encodeURIComponent(groupKey(industryId))}&trim=1`);
}

/**
 * 某在链企业的链外供销关系（供应商 / 客户里对端不在链表里的那些）。
 * trim 首屏包会把这类关系全部裁掉，选中企业时按需单独拉，避免首屏上百 MB。
 *
 * limit 取 2000：信息卡的「更多」要能展开全部对端（储能头部企业最多约 2000 条），
 * 后端默认 600 会把关系裁掉，卡片上就少一批企业。
 */
export async function fetchOffChainRelations(industryId, companyName, limit = 2000) {
  const params = new URLSearchParams({
    industry: groupKey(industryId),
    company: companyName,
    limit: String(limit),
  });
  const payload = await request(`/api/atlas/offchain-relations?${params.toString()}`, {}, 20000);
  // peerCount 是后端按全量索引算出的对端家数（不受 limit 截断影响），图例用它报总数。
  return {
    relations: payload?.relations || [],
    peerCount: Number(payload?.peerCount || 0),
    total: Number(payload?.total || 0),
    truncated: Boolean(payload?.truncated),
  };
}

/** 后端已落库文件清单（含原件，可重新下载）。 */ export async function listAtlasFiles(industryId) {
  const payload = await request(
    `/api/atlas/files?industry=${encodeURIComponent(groupKey(industryId))}`,
  );
  return payload?.files || [];
}

/** 下载后端归档的 Excel 原件。 */
export async function fetchAtlasFileContent(fileId) {
  const response = await fetch(`/api/atlas/file/${fileId}/content`, { cache: 'no-store' });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return response.blob();
}

/**
 * 上传产业图谱数据包（10 张表的 ZIP）：整包替换该产业组的全部旧数据。
 *
 * 表名校验在前端解析前完成，这里只负责把校验通过的包落库；服务端会在
 * 单事务里清掉旧包再写入新包，因此「导入新压缩包 = 完全覆盖旧内容」。
 */
export async function uploadAtlasZip(industryId, { name, buffer, tableCount = 0, onProgress }) {
  const params = new URLSearchParams({
    industry: groupKey(industryId),
    name,
    kind: tableCount ? `产业图谱数据包（${tableCount} 张表）` : '产业图谱数据包',
    tables: String(tableCount || 0),
  });
  return uploadWithProgress(`/api/atlas/zip?${params.toString()}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/octet-stream', ...authHeaders() },
    body: buffer,
    timeout: UPLOAD_TIMEOUT_MS,
    onProgress,
  });
}

/** 写入数据包的解析结果（整包覆盖该文件行）。 */
export async function uploadAtlasPayload(fileId, payload, { onProgress } = {}) {
  const { body, headers } = await encodePayload(payload);
  return uploadWithProgress(`/api/atlas/file/${fileId}/data`, {
    method: 'POST',
    headers: { ...headers, ...authHeaders() },
    body,
    timeout: UPLOAD_TIMEOUT_MS,
    onProgress,
  });
}

/** 永久删除后端单个文件（不回收站，不可恢复）。 */
export async function deleteAtlasFile(fileId) {
  return request(`/api/atlas/file/${fileId}`, { method: 'DELETE', headers: authHeaders() });
}

/**
 * 删除该产业组的数据包并清空全部上传数据（永久删除）。
 * revert=true 时连「已清空」标记一起清掉，前台回到系统内置数据。
 */
export async function deleteAtlasGroup(industryId, { revert = false } = {}) {
  const params = new URLSearchParams({ industry: groupKey(industryId) });
  if (revert) params.set('revert', '1');
  return request(
    `/api/atlas/group?${params.toString()}`,
    {
      method: 'DELETE',
      headers: authHeaders(),
    },
    180000,
  );
}
