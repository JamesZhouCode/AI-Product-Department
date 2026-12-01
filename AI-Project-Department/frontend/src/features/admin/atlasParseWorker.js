// Excel 解析 Worker：关系表常见数十万行（解压后上百 MB XML），放在主线程解析
// 会让页面「正在解析文件…」长时间无响应。这里把 SheetJS 解析与字段映射整体
// 挪到后台线程，主线程只负责合并与落库。
import { parseAtlasUploads } from './atlasDataSource.js';

self.addEventListener('message', (event) => {
  const { files = [], industry = '' } = event.data || {};
  const results = [];
  try {
    files.forEach((file, index) => {
      self.postMessage({
        type: 'progress',
        index,
        total: files.length,
        name: file.name,
      });
      const parsed = parseAtlasUploads([{ name: file.name, buffer: file.buffer }], industry, {
        allowEmptyCompanies: true,
      });
      results.push({
        name: file.name,
        recognized: parsed.recognized || [],
        data: parsed.data,
        summary: parsed.summary,
      });
    });
    self.postMessage({ type: 'done', results });
  } catch (error) {
    self.postMessage({ type: 'error', error: String(error?.message || error) });
  }
});
