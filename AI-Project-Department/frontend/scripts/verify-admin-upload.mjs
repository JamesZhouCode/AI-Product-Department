// 验证管理员入口：密码校验 → 上传真实储能 Excel → 图谱切换数据源 → 刷新保持 → 恢复默认。
import { chromium } from 'playwright-core';

const BASE = 'G:/对公经营智能化项目/产业链图谱数据规范化/储能产业链/';
const COMPANY_XLSX = BASE + '储能__企业信息表_20261127.xlsx';
const RELATION_XLSX = BASE + '储能_企业关系表_20261127.xlsx';

const browser = await chromium.launch({ headless: true, channel: 'msedge' });
const page = await browser.newPage({ viewport: { width: 1720, height: 960 } });
const errors = [];
page.on('pageerror', (error) => errors.push(String(error).slice(0, 160)));
await page.goto('http://127.0.0.1:5173', { waitUntil: 'networkidle' });
await page.waitForTimeout(1200);
const enter = page.locator('[data-testid="hub-rail-industry"]').first();
if (await enter.count()) { await enter.click(); await page.waitForTimeout(1800); }

const out = {};
out.adminEntryVisible = await page.locator('[data-testid="admin-entry"]').isVisible();
await page.locator('[data-testid="admin-entry"]').click();
await page.locator('[data-testid="admin-password"]').fill('000000');
await page.locator('[data-testid="admin-unlock"]').click();
await page.waitForTimeout(200);
out.wrongPasswordError = (await page.locator('.admin-error').allTextContents()).join('|');

await page.locator('[data-testid="admin-password"]').fill('112358');
await page.locator('[data-testid="admin-unlock"]').click();
await page.waitForTimeout(200);
out.inputAcceptsMultiple = await page.locator('[data-testid="admin-excel-file"]').getAttribute('multiple') !== null;

// 上传真实的两份 Excel（企业信息表 + 关系表）
await page.locator('[data-testid="admin-excel-file"]').setInputFiles([COMPANY_XLSX, RELATION_XLSX]);
await page.waitForFunction(() => document.querySelector('.admin-success') || document.querySelector('.admin-error'), null, { timeout: 180000 });
out.uploadMessage = (await page.locator('.admin-success').allTextContents()).join('|').slice(0, 200);
out.uploadError = (await page.locator('.admin-error').allTextContents()).join('|').slice(0, 160);
out.fileRows = await page.locator('[data-testid="admin-file-row"]').count();
out.fileNames = (await page.locator('[data-testid="admin-file-row"] .admin-file-info b').allTextContents()).slice(0, 4);
const [download] = await Promise.all([
  page.waitForEvent('download', { timeout: 20000 }),
  page.locator('[data-testid="admin-file-download"]').first().click(),
]);
out.downloadName = download.suggestedFilename();
await page.locator('.admin-close').click();
await page.waitForTimeout(1800);

const readAtlas = () => page.evaluate(() => ({
  summary: document.querySelector('.ic-atlas-toolbar-summary')?.innerText?.replace(/\n/g, ' ').slice(0, 120) || '',
  stageCount: document.querySelectorAll('.ic-atlas-stage-card').length,
  sampleChips: [...document.querySelectorAll('.ic-atlas-company-chip')].slice(0, 3).map((el) => el.textContent.trim()),
}));
out.afterUpload = await readAtlas();

// 刷新后数据源应保持
await page.reload({ waitUntil: 'networkidle' });
await page.waitForTimeout(1200);
const enter2 = page.locator('[data-testid="hub-rail-industry"]').first();
if (await enter2.count()) { await enter2.click(); await page.waitForTimeout(1800); }
out.afterReload = await readAtlas();

// 恢复默认
await page.locator('[data-testid="admin-entry"]').click();
await page.locator('[data-testid="admin-password"]').fill('112358');
await page.locator('[data-testid="admin-unlock"]').click();
await page.waitForTimeout(200);
out.currentSource = (await page.locator('.admin-source-state').innerText()).replace(/\n/g, ' ').slice(0, 160);
await page.locator('button', { hasText: '恢复默认数据' }).click();
await page.waitForTimeout(300);
await page.locator('.admin-close').click();
await page.waitForTimeout(1500);
out.afterReset = await readAtlas();

out.errors = errors;
console.log(JSON.stringify(out, null, 2));
await browser.close();
