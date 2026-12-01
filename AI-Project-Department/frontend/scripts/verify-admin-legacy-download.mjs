// 验证早期上传（仅存解析数据、未留存原件）的文件清单展示与重建下载。
import { chromium } from 'playwright-core';

const BASE = 'G:/对公经营智能化项目/产业链图谱数据规范化/储能产业链/';
const browser = await chromium.launch({ headless: true, channel: 'msedge' });
const page = await browser.newPage({ viewport: { width: 1720, height: 960 }, acceptDownloads: true });
const errors = [];
page.on('pageerror', (error) => errors.push(String(error).slice(0, 160)));
await page.goto('http://127.0.0.1:5173', { waitUntil: 'networkidle' });
await page.waitForTimeout(1000);
const enter = page.locator('[data-testid="hub-rail-industry"]').first();
if (await enter.count()) { await enter.click(); await page.waitForTimeout(1500); }

await page.locator('[data-testid="admin-entry"]').click();
await page.locator('[data-testid="admin-password"]').fill('112358');
await page.locator('[data-testid="admin-unlock"]').click();
await page.locator('[data-testid="admin-excel-file"]').setInputFiles([
  BASE + '储能__企业信息表_20261127.xlsx',
  BASE + '储能_企业关系表_20261127.xlsx',
]);
await page.waitForFunction(() => document.querySelector('.admin-success') || document.querySelector('.admin-error'), null, { timeout: 180000 });

// 清掉 IndexedDB 原件，模拟早期版本只保留 localStorage 解析数据的情况。
await page.evaluate(async () => {
  await new Promise((resolve, reject) => {
    const request = indexedDB.deleteDatabase('baihe-admin-atlas-files');
    request.onsuccess = resolve;
    request.onerror = () => reject(request.error);
    request.onblocked = resolve;
  });
});
await page.locator('.admin-close').click();
await page.locator('[data-testid="admin-entry"]').click();
await page.locator('[data-testid="admin-password"]').fill('112358');
await page.locator('[data-testid="admin-unlock"]').click();
await page.waitForTimeout(300);

const out = {};
out.rowCount = await page.locator('[data-testid="admin-file-row"]').count();
out.rows = await page.locator('[data-testid="admin-file-row"] .admin-file-info').allTextContents();
out.downloadButtons = await page.locator('[data-testid="admin-file-download"]').allTextContents();
const [download] = await Promise.all([
  page.waitForEvent('download', { timeout: 20000 }),
  page.locator('[data-testid="admin-file-download"]').first().click(),
]);
out.downloadName = download.suggestedFilename();
await download.saveAs('outputs/legacy-download-check.xlsx');
out.errors = errors;
console.log(JSON.stringify(out, null, 2));
await browser.close();
