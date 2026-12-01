// 验证：管理员上传后图谱环节卡片副标题显示该环节包含的产品，而非「管理员上传」；
// 并兼容旧存档（note 仍为「管理员上传」时按产品列表重新生成）。
import { chromium } from 'playwright-core';

const BASE = 'G:/对公经营智能化项目/产业链图谱数据规范化/储能产业链/';
const browser = await chromium.launch({ headless: true, channel: 'msedge' });
const page = await browser.newPage({ viewport: { width: 1720, height: 960 } });
const errors = [];
page.on('pageerror', (error) => errors.push(String(error).slice(0, 160)));
await page.goto('http://127.0.0.1:5173', { waitUntil: 'networkidle' });
await page.waitForTimeout(1000);
await page.locator('[data-testid="hub-rail-industry"]').click();
await page.waitForTimeout(1500);

await page.locator('[data-testid="admin-entry"]').click();
await page.locator('[data-testid="admin-password"]').fill('112358');
await page.locator('[data-testid="admin-unlock"]').click();
await page.locator('[data-testid="admin-excel-file"]').setInputFiles([
  BASE + '储能__企业信息表_20261127.xlsx',
  BASE + '储能_企业关系表_20261127.xlsx',
]);
await page.waitForFunction(
  () => document.querySelector('.admin-success') || document.querySelector('.admin-error'),
  null,
  { timeout: 180000 },
);
await page.locator('.admin-close').click();
await page.waitForTimeout(1500);

const readNotes = () =>
  page.evaluate(() => ({
    notes: [...document.querySelectorAll('.ic-atlas-stage-card .ic-atlas-stage-head small')]
      .slice(0, 3)
      .map((el) => el.textContent.trim()),
    stageCount: document.querySelectorAll('.ic-atlas-stage-card').length,
  }));

const out = {};
out.afterUpload = await readNotes();
await page.screenshot({ path: 'outputs/stage-note-uploaded.png' });

// 模拟旧存档：把 localStorage 里的 note 改回「管理员上传」后刷新。
await page.evaluate(() => {
  for (const key of Object.keys(localStorage)) {
    if (!key.startsWith('baihe-admin-atlas:')) continue;
    const payload = JSON.parse(localStorage.getItem(key));
    const palette = payload?.data?.atlasPalette;
    if (!Array.isArray(palette)) continue;
    palette.forEach((group) => {
      group.note = '管理员上传';
      if (group.atlas) group.atlas.note = '管理员上传';
    });
    localStorage.setItem(key, JSON.stringify(payload));
  }
});
await page.reload({ waitUntil: 'networkidle' });
await page.waitForTimeout(1000);
await page.locator('[data-testid="hub-rail-industry"]').click();
await page.waitForTimeout(1500);
out.afterLegacyReload = await readNotes();
out.errors = errors;
console.log(JSON.stringify(out, null, 2));
await browser.close();
