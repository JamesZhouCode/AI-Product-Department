// 回收站 UI 全流程（固定等待版，避开同步中的时序抖动）：
// 删除 → 回收站条目 → 恢复 → 前台数据回到页面。
import { chromium } from 'playwright-core';

const browser = await chromium.launch({ headless: true, channel: 'msedge' });
const page = await browser.newPage({ viewport: { width: 1512, height: 950 }, deviceScaleFactor: 2 });
const errors = [];
page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
page.on('console', (m) => m.type() === 'error' && errors.push('console: ' + m.text()));

const snap = async () =>
  page.evaluate(() => ({
    total: (document.body.innerText.replace(/\s+/g, ' ').match(/企业总数[^0-9]{0,6}([\d,]+)/) || [])[1] || 'n/a',
    rows: document.querySelectorAll('[data-testid="admin-file-row"]').length,
    badge: document.querySelector('.admin-trash-badge')?.innerText.trim() || '0',
    success: document.querySelector('.admin-success')?.innerText.replace(/\s+/g, ' ').slice(0, 190) || '',
    error: document.querySelector('.admin-error')?.innerText.replace(/\s+/g, ' ').slice(0, 190) || '',
    syncing: Boolean(document.querySelector('[data-testid="admin-syncing"]')),
  }));

await page.goto('http://127.0.0.1:5173', { waitUntil: 'networkidle' });
await page.waitForTimeout(1500);
await page.locator('[data-testid="hub-rail-industry"]').click();
await page.waitForTimeout(1000);
await page.getByText('智能决策', { exact: true }).first().click();
await page.waitForTimeout(1000);
await page.getByText('分层分类', { exact: true }).first().click();
await page.waitForTimeout(6000);
console.log('① 删除前：', JSON.stringify(await snap()));

await page.locator('[data-testid="admin-entry"]').click();
await page.waitForTimeout(1200);
await page.locator('[data-testid="admin-password"]').fill('112358');
await page.locator('[data-testid="admin-unlock"]').click();
await page.waitForTimeout(12000);
console.log('② 面板打开：', JSON.stringify(await snap()));

const target = page
  .locator('[data-testid="admin-file-row"]')
  .filter({ hasText: '__trash_verify.xlsx' })
  .first();
console.log('   目标行：', await target.count());
await target.locator('[data-testid="admin-file-delete"]').click();
await page.waitForTimeout(600);
await target.locator('[data-testid="admin-file-delete-confirm"]').click();
await page.waitForTimeout(25000);
console.log('③ 删除后：', JSON.stringify(await snap()));
await page.screenshot({ path: 'outputs/marketing-shots/trash-after-delete.png' });

await page.locator('[data-testid="admin-trash-toggle"]').click();
await page.waitForTimeout(1000);
const rows = await page.evaluate(() =>
  [...document.querySelectorAll('[data-testid="admin-trash-row"]')].map((li) =>
    li.innerText.replace(/\s+/g, ' ').slice(0, 120),
  ),
);
console.log('④ 回收站条目：', JSON.stringify(rows));
await page.screenshot({ path: 'outputs/marketing-shots/trash-panel.png' });

await page.locator('[data-testid="admin-trash-restore"]').first().click();
await page.waitForTimeout(25000);
console.log('⑤ 恢复后：', JSON.stringify(await snap()));
const names = await page.evaluate(() =>
  [...document.querySelectorAll('[data-testid="admin-file-row"]')].map((li) =>
    li.querySelector('b')?.innerText.trim(),
  ),
);
console.log('   清单含验证件：', names.includes('__trash_verify.xlsx'), '份数：', names.length);
await page.screenshot({ path: 'outputs/marketing-shots/trash-restored.png' });

await page.keyboard.press('Escape');
await page.waitForTimeout(10000);
console.log('⑥ 关面板后：', JSON.stringify(await snap()));
console.log('控制台错误：', errors.length, errors.slice(0, 3));
await browser.close();
