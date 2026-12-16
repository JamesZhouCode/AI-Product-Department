// 管理员财报批量替换 · 后端接口客户端。
// 严格绑定当前选中的产业链：上传整包 ZIP 后由后端异步解析并原子替换当前链财报数据，
// 名册按链管理，移除企业或变更共享财报时先复核。
import { ADMIN_PASSWORD } from './atlasDataSource';
import { mapHostIndustryToChain } from '../finreport/finreportModel';

const DEFAULT_TIMEOUT_MS = 30000;
const ZIP_UPLOAD_TIMEOUT_MS = 180000;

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

/** 当前顶栏选中的产业链是否支持财报模块管理。 */
export function isFinReportSupportedIndustry(industry) {
  return Boolean(mapHostIndustryToChain(industry));
}

/** 读取当前产业链的财报入库概览、最近导入批次与已入库企业简表。 */
export async function fetchFinReportAdminSummary(industry) {
  const chain = mapHostIndustryToChain(industry);
  if (!chain) return null;
  return request(`/api/finreport/admin/summary?chain=${encodeURIComponent(chain)}`, {
    headers: authHeaders(),
  });
}

/** 上传整包 ZIP 并启动当前产业链的后台批量替换任务，立即返回 job 快照。 */
export async function startFinReportZipReplace(industry, file) {
  const chain = mapHostIndustryToChain(industry);
  if (!chain) {
    throw new Error(`当前产业链（${industry || '未选择'}）暂不支持财报导入`);
  }
  if (!file) {
    throw new Error('请选择要上传的 ZIP 压缩包');
  }
  const params = new URLSearchParams({
    chain,
    name: file.name || `${chain}财报.zip`,
  });
  return request(
    `/api/finreport/import/zip?${params.toString()}`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/zip', ...authHeaders() },
      body: file,
    },
    ZIP_UPLOAD_TIMEOUT_MS,
  );
}

/** 轮询财报批量替换任务进度。 */
export async function fetchFinReportImportJob(jobId) {
  return request(`/api/finreport/import/jobs/${encodeURIComponent(jobId)}`, {
    headers: authHeaders(),
  });
}

function decision(path, body) {
  return request(
    path,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...authHeaders() },
      body: JSON.stringify(body),
    },
    ZIP_UPLOAD_TIMEOUT_MS,
  );
}

export function decideFinReportReview(
  industry,
  job,
  action,
  { allowProductRemovals = false, allowCompanyRemovals = false } = {},
) {
  return decision('/api/finreport/import/review', {
    jobId: job.jobId,
    chain: mapHostIndustryToChain(industry),
    token: job.review.token,
    action,
    allowProductRemovals,
    allowCompanyRemovals,
  });
}

export function restoreFinReportVersion(batchId) {
  return decision('/api/finreport/admin/restore', { batchId, confirm: true });
}

/** 清空当前产业链的财报归属（不影响其他产业链）。 */
export async function clearChainFinReports(industry) {
  const chain = mapHostIndustryToChain(industry);
  if (!chain) {
    throw new Error(`当前产业链（${industry || '未选择'}）暂不支持财报清空`);
  }
  return request(`/api/finreport/admin/chain?chain=${encodeURIComponent(chain)}`, {
    method: 'DELETE',
    headers: authHeaders(),
  });
}
