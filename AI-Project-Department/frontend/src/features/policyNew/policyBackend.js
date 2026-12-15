// 政策库 · 后端客户端。
// 政策数据统一从 agent/service.py 的 policy.db 读取（/api/policies），
// 后端不可用时由页面回落到内置 policyNewData.js，保证展示不受影响。
// 新增/删除需要口令，与产业链管理后台共用同一口令（X-Atlas-Token）。
import { ADMIN_PASSWORD } from '../admin/atlasDataSource';

const DEFAULT_TIMEOUT_MS = 30000;
const PDF_TIMEOUT_MS = 60000;
const ZIP_UPLOAD_TIMEOUT_MS = 300000;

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

const authHeaders = (password) => ({ 'X-Atlas-Token': password || ADMIN_PASSWORD });

/** 拉取政策列表；chain 传中文赛道名（储能/算力/集成电路），不传则全部。 */
export async function fetchPolicies(chain = '') {
  const query = chain ? `?chain=${encodeURIComponent(chain)}` : '';
  const payload = await request(`/api/policies${query}`);
  return payload?.policies || [];
}

/** 政策库统计（健康检查用）。 */
export async function fetchPolicyStats() {
  return request('/api/policies/stats', {}, 4000);
}

/** 重点省市/城市排序配置（整包携带）。后端未配置时返回 { configured:false }。 */
export async function fetchFocusConfig() {
  return request('/api/policies/focus', {}, 4000);
}

/** 政策原文 PDF 的 URL（走后端接口，逐段编码文件名中的 / 与中文）。 */
export function policyPdfUrl(pdfName) {
  if (!pdfName) return '';
  return `/api/policies/pdf?name=${encodeURIComponent(pdfName)}`;
}

/** 新增/更新一条政策。 */
export async function savePolicy(policy, password) {
  return request('/api/policies', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json; charset=utf-8', ...authHeaders(password) },
    body: JSON.stringify(policy),
  });
}

/** 批量导入政策数组。 */
export async function savePoliciesBatch(policies, password) {
  return request('/api/policies/batch', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json; charset=utf-8', ...authHeaders(password) },
    body: JSON.stringify(policies),
  });
}

/** 上传政策 PDF（raw body），文件名须与政策 pdf 字段一致。 */
export async function uploadPolicyPdf(pdfName, file, password) {
  return request(`/api/policies/pdf?name=${encodeURIComponent(pdfName)}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/pdf', ...authHeaders(password) },
    body: file,
  }, PDF_TIMEOUT_MS);
}

/** 删除一条政策，默认保留原文 PDF。 */
export async function deletePolicy(id, password) {
  return request(`/api/policies/${encodeURIComponent(id)}`, {
    method: 'DELETE',
    headers: authHeaders(password),
  });
}

/** 清空整个政策库（政策 + PDF，不可恢复）。需口令，服务端另要求 confirm=clear。 */
export async function clearAllPolicies(password) {
  return request('/api/policies/all?confirm=clear', {
    method: 'DELETE',
    headers: authHeaders(password),
  });
}

/** 整包上传政策 ZIP（Excel 台账 + PDF），后台解析并原子替换整库。返回 job。 */
export async function startPolicyZipReplace(file, password) {
  if (!file) throw new Error('请选择要上传的政策整包 ZIP');
  const params = new URLSearchParams({ name: file.name || '政策整包.zip' });
  return request(
    `/api/policies/import/zip?${params.toString()}`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/zip', ...authHeaders(password) },
      body: file,
    },
    ZIP_UPLOAD_TIMEOUT_MS,
  );
}

/** 查询政策整包导入任务进度。 */
export async function fetchPolicyImportJob(jobId) {
  return request(`/api/policies/import/jobs/${encodeURIComponent(jobId)}`);
}

/** 校验口令是否正确（借删除一个不存在的 id 探测鉴权，不会改动数据）。 */
export async function verifyPolicyPassword(password) {
  try {
    await request('/api/policies/__password_check__', {
      method: 'DELETE',
      headers: authHeaders(password),
    });
    return true; // 404 表示鉴权通过但目标不存在，即口令正确
  } catch (error) {
    if (/不存在/.test(error.message)) return true;
    return false;
  }
}
