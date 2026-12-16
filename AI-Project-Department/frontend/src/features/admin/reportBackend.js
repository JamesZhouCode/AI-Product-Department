// 行业研究报告 · 后端客户端。
// 报告存储在 agent/report_store.py 的 report.db（/api/reports），
// 写操作需要口令（X-Atlas-Token，与政策库 / 管理后台共用 ADMIN_PASSWORD）。
import { ADMIN_PASSWORD } from './atlasDataSource';

const DEFAULT_TIMEOUT_MS = 30000;
const UPLOAD_TIMEOUT_MS = 180000;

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

/** 拉取某产业链已导入的行业报告清单（不含正文）。 */
export async function fetchIndustryReports(industryGroup) {
  const query = `?industry=${encodeURIComponent(industryGroup)}`;
  const payload = await request(`/api/reports${query}`);
  return payload?.reports || [];
}

/** 取某产业链最新一份报告（含解析后的篇/章/节/段落结构）；未导入时返回 null。 */
export async function fetchLatestIndustryReport(industryGroup) {
  const query = `?industry=${encodeURIComponent(industryGroup)}`;
  const payload = await request(`/api/reports/latest${query}`);
  return payload?.report || null;
}

/** 导入一份行业研究报告（PDF 原件 base64 + 前端解析后的结构化正文）。 */
export async function uploadIndustryReport({ industryGroup, fileName, parsed, pdfBase64, password }) {
  const query = `?industry=${encodeURIComponent(industryGroup)}`;
  return request(
    `/api/reports${query}`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json; charset=utf-8', ...authHeaders(password) },
      body: JSON.stringify({ fileName, parsed, pdfBase64 }),
    },
    UPLOAD_TIMEOUT_MS,
  );
}

/** 删除一份已导入的行业报告；删除后行研报告页对应内容一并移除。 */
export async function deleteIndustryReport(reportId, password) {
  return request(`/api/reports/${encodeURIComponent(reportId)}`, {
    method: 'DELETE',
    headers: authHeaders(password),
  });
}

/** 报告原件 PDF 的访问地址；download=true 时后端以 attachment 触发下载（导出报告用）。 */
export function industryReportPdfUrl(reportId, { download = false } = {}) {
  const base = `/api/reports/${encodeURIComponent(reportId)}/pdf`;
  return download ? `${base}?download=1` : base;
}
