// 回收站恢复验证（删除已由上一次运行完成，这里只验证「展开 → 恢复」）。
import { chromium } from 'playwright-core';

const browser = await chromium.launch({ headless: true, channel: 'msedge' });
const page = await browser.newPage({ viewport: { width: 1512, height: 950 }, deviceScaleFactor: 2 });
const errors = [];
page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
page.on('console', (m) => m.type() === 'error' && errors.push('console: ' + m.text()));

const totalOf = () =>
  page.evaluate(() => {
    const text = document.body.innerText.replace(/\s+/g, ' ');
    const match = text.match(/企业总数[^0-9]{0,6}([\d,]+)/);
    return match ? match[1] : 'n/a';
  });
const banners = () =>
  page.evaluate(() => ({
    success: document.querySelector('.admin-success')?.innerText.replace(/\s+/g, ' ').slice(0, 200) || '',
    error: document.querySelector('.admin-error')?.innerText.replace(/\s+/g, ' ').slice(0, 200) || '',
    syncing: document.querySelector('[data-testid="admin-syncing"]')?.innerText || '',
    badge: document.querySelector('.admin-trash-badge')?.innerText.trim() || '0',
  }));

await page.goto('http://127.0.0.1:5173', { waitUntil: 'networkidle' });
await page.waitForTimeout(1200);
await page.locator('[data-testid="hub-rail-industry"]').click();
await page.waitForTimeout(1000);
await page.getByText('智能决策', { exact: true }).first().click();
await page.waitForTimeout(800);
await page.getByText('分层分类', { exact: true }).first().click();
await page.waitForTimeout(5000);
console.log('恢复前企业总数：', await totalOf());

await page.locator('[data-testid="admin-entry"]').click();
await page.waitForTimeout(500);
await page.locator('[data-testid="admin-password"]').fill('112358');
await page.locator('[data-testid="admin-unlock"]').click();
await page.waitForTimeout(3500);
console.log('解锁后横幅：', JSON.stringify(await banners()));

await page.locator('[data-testid="admin-trash-toggle"]').click();
await page.waitForTimeout(900);
const rows = await page.evaluate(() =>
  [...document.querySelectorAll('[data-testid="admin-trash-row"]')].map((li) =>
    li.innerText.replace(/\s+/g, ' ').slice(0, 100),
  ),
);
console.log('回收站条目：', JSON.stringify(rows));
await page.screenshot({ path: 'outputs/marketing-shots/trash-panel.png' });

if (rows.length) {
  await page.locator('[data-testid="admin-trash-restore"]').first().click();
  await page.waitForTimeout(1000);
  console.log('恢复中横幅：', JSON.stringify(await banners()));
  await page.waitForTimeout(10000);
  console.log('恢复后横幅：', JSON.stringify(await banners()));
  const files = await page.evaluate(() =>
    [...document.querySelectorAll('[data-testid="admin-file-row"]')].map((li) =>
      li.querySelector('b')?.innerText.trim(),
    ),
  );
  console.log('清单含验证件：', files.includes('__trash_verify.xlsx'), '共', files.length, '份');
  await page.screenshot({ path: 'outputs/marketing-shots/trash-restored.png' });
  await page.keyboard.press('Escape');
  await page.waitForTimeout(8000);
  console.log('恢复后企业总数：', await totalOf());
}
console.log('控制台错误：', errors.length, errors.slice(0, 3));
await browser.close();
