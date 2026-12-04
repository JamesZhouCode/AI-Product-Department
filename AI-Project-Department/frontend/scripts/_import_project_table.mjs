// 把「项目信息表」Excel 解析后写入后端 atlas 库（储能产业）。
// 用法：
//   node scripts/_import_project_table.mjs <xlsx路径> [--upload]
// 不带 --upload 只打印解析结果，便于先核对事件条数与项目类型分布。
import fs from 'node:fs';
import path from 'node:path';
import { parseAtlasUploads } from '../src/features/admin/atlasDataSource.js';

const ADMIN_PASSWORD = '112358';
const BASE = 'http://127.0.0.1:8787';
const filePath = process.argv[2];
const upload = process.argv.includes('--upload');
const industry = 'storage';

if (!filePath) {
  console.error('缺少 xlsx 路径');
  process.exit(1);
}

const name = path.basename(filePath);
const buffer = fs.readFileSync(filePath);
const parsed = parseAtlasUploads([{ name, buffer }], '储能产业', { allowEmptyCompanies: true });
const data = parsed.data;
const events = data.projectEvents || [];

const byType = {};
for (const event of events) byType[event.type] = (byType[event.type] || 0) + 1;

console.log('file          :', name, buffer.length, 'bytes');
console.log('recognized    :', parsed.recognized);
console.log('companies     :', (data.companies || []).length);
console.log('projectEvents :', events.length);
console.log('projectNames  :', new Set(events.map((e) => e.projectName)).size);
console.log('companyNames  :', new Set(events.map((e) => e.name)).size);
console.log('types         :', byType);
console.log('counts        :', data.counts?.projectEventCount, data.counts?.projectCompanyCount);
console.log('sample        :', JSON.stringify(events[0] || null));

if (!upload) {
  console.log('\n(dry-run，未写入后端；加 --upload 写入)');
  process.exit(0);
}

const params = new URLSearchParams({ industry, name, kind: '项目信息表' });
const putRes = await fetch(`${BASE}/api/atlas/file?${params.toString()}`, {
  method: 'PUT',
  headers: { 'Content-Type': 'application/octet-stream', 'X-Atlas-Token': ADMIN_PASSWORD },
  body: buffer,
});
const putText = await putRes.text();
if (!putRes.ok) {
  console.error('PUT failed', putRes.status, putText);
  process.exit(1);
}
const uploaded = JSON.parse(putText);
console.log('PUT ok        : fileId', uploaded.fileId);

const postRes = await fetch(`${BASE}/api/atlas/file/${uploaded.fileId}/data`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json; charset=utf-8', 'X-Atlas-Token': ADMIN_PASSWORD },
  body: JSON.stringify({ data, details: {} }),
});
const postText = await postRes.text();
if (!postRes.ok) {
  console.error('POST failed', postRes.status, postText);
  process.exit(1);
}
console.log('POST ok       :', postText.slice(0, 300));
