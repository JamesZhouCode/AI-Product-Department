// 验证：顶栏省份筛选后，产业图谱卡片仅展示该省企业；省份缺失时给出提示。
import { chromium } from 'playwright-core';

const BASE = 'G:/对公经营智能化项目/产业链图谱数据规范化/储能产业链/';
const browser = await chromium.launch({ headless: true, channel: 'msedge' });
const page = await browser.newPage({ viewport: { width: 1720, height: 960 } });
const errors = [];
page.on('pageerror', (error) => errors.push(String(error).slice(0, 160)));
await page.goto('http://127.0.0.1:5173', { waitUntil: 'networkidle' });
await page.waitForTimeout(900);
await page.locator('[data-testid="hub-rail-industry"]').click();
await page.waitForTimeout(1400);

// 上传真实两份 Excel（含「省」列）。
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
await page.waitForTimeout(1400);

const snapshot = () =>
  page.evaluate(() => ({
    summary: document.querySelector('.ic-atlas-toolbar-summary')?.innerText?.replace(/\n/g, ' ').slice(0, 90) || '',
    notice: document.querySelector('.ic-atlas-region-notice')?.innerText?.replace(/\n/g, ' ') || '',
    stageCount: document.querySelectorAll('.ic-atlas-stage-card').length,
    companyChips: document.querySelectorAll('.ic-atlas-company-chip').length,
  }));

const out = {};
out.nationwide = await snapshot();
// 选择广东省（上传数据中 531 家）。
await page.locator('.region-scope-select').selectOption('广东省');
await page.waitForTimeout(900);
out.guangdong = await snapshot();
await page.screenshot({ path: 'outputs/region-scope-guangdong.png' });
// 切换全国。
await page.locator('.region-scope-select').selectOption('');
await page.waitForTimeout(700);
out.backToNation = await snapshot();
out.errors = errors;
console.log(JSON.stringify(out, null, 2));
await browser.close();
