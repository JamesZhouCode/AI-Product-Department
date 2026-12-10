// 管理员上传数据 · 后端落库客户端。
// 后端为纯标准库 Python 服务（agent/service.py，默认 127.0.0.1:8787），
// 开发态由 vite 代理 /api；生产同端口托管时直接同源访问。
// 口径：按文件覆盖 —— 同名文件再次上传时整包替换后端旧档。
import { industryGroupFor } from '../../chainPalette';
import { ADMIN_PASSWORD } from './atlasDataSource';

const DEFAULT_TIMEOUT_MS = 60000;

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
  const response = await fetch(`/api/atlas/file/${fileId}/content`);
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return response.blob();
}

/** 删除后端单个文件（原件与解析数据移入回收站，可恢复）。 */
export async function deleteAtlasFile(fileId) {
  return request(`/api/atlas/file/${fileId}`, { method: 'DELETE', headers: authHeaders() });
}

/** 回收站列表（最近删除，含保留天数）。 */
export async function listAtlasTrash(industryId) {
  const payload = await request(
    `/api/atlas/trash?industry=${encodeURIComponent(groupKey(industryId))}`,
  );
  return {
    files: payload?.files || [],
    retentionDays: Number(payload?.retentionDays || 0),
    count: Number(payload?.count || 0),
  };
}

/** 从回收站恢复一份文件（同名文件已存在时后者自动进回收站）。 */
export async function restoreAtlasTrash(trashId) {
  return request(`/api/atlas/trash/${trashId}/restore`, {
    method: 'POST',
    headers: authHeaders(),
  });
}

/** 彻底删除回收站里的一条记录，不可恢复。 */
export async function purgeAtlasTrash(trashId) {
  return request(`/api/atlas/trash/${trashId}`, { method: 'DELETE', headers: authHeaders() });
}

/** 清空某产业组的回收站。 */
export async function purgeAtlasTrashAll(industryId) {
  return request(`/api/atlas/trash?industry=${encodeURIComponent(groupKey(industryId))}`, {
    method: 'DELETE',
    headers: authHeaders(),
  });
}

/** 清空后端某产业组的全部上传数据（恢复默认数据源时调用）。 */
export async function deleteAtlasGroup(industryId) {
  return request(`/api/atlas/group?industry=${encodeURIComponent(groupKey(industryId))}`, {
    method: 'DELETE',
    headers: authHeaders(),
  });
}
