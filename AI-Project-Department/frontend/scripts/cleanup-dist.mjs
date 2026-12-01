// 清理历史验证/发布构建目录，保留当前 dist/ 与所有源数据。
// 用法：在 frontend 目录下运行  node scripts/cleanup-dist.mjs
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// 仅这些历史构建目录会被删除；当前 dist/、public/、src/ 等一律不动。
const targets = [
  'dist-verify-detail-2',
  'dist-verify-detail',
  'dist-verify-unify',
  'dist-release-nologin',
  'dist-verify2',
  'dist-release-new',
  'dist-release',
  'dist-verify-eco',
  'dist-verify-policy',
  'dist-check-scope',
  'dist-check',
  'dist-check-atlas',
  'dist-check-final',
];

const dryRun = process.argv.includes('--dry-run');
let freed = 0;
let removed = 0;

function dirSize(dir) {
  let total = 0;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, entry.name);
    try {
      if (entry.isDirectory()) total += dirSize(p);
      else total += fs.statSync(p).size;
    } catch {
      // 忽略竞态/权限异常
    }
  }
  return total;
}

console.log(dryRun ? '=== DRY RUN（仅预览，不删除）===' : '=== 开始清理历史构建 ===');
for (const name of targets) {
  const full = path.join(root, name);
  if (!fs.existsSync(full)) {
    console.log(`跳过（不存在）: ${name}`);
    continue;
  }
  const size = dirSize(full);
  if (dryRun) {
    console.log(`将删除: ${name}  (${(size / 1048576).toFixed(1)} MB)`);
    continue;
  }
  try {
    fs.rmSync(full, { recursive: true, force: true });
    freed += size;
    removed += 1;
    console.log(`已删除: ${name}  (释放 ${(size / 1048576).toFixed(1)} MB)`);
  } catch (error) {
    console.log(`删除失败: ${name}  ${error.message}`);
  }
}

console.log(
  dryRun
    ? `预览完成，共 ${targets.length} 个候选目录。`
    : `完成：删除 ${removed} 个目录，释放约 ${(freed / 1073741824).toFixed(2)} GB。当前 dist/ 已保留。`,
);
