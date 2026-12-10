// 复现：UI 删除后回到前端的那次 /api/atlas/data 到底返回了什么。
import { chromium } from 'playwright-core';

const browser = await chromium.launch({ headless: true, channel: 'msedge' });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
page.on('pageerror', (e) => console.log('[pageerror]', e.message.slice(0, 200)));
page.on('response', async (res) => {
  const url = res.url();
  if (!url.includes('/api/atlas/data')) return;
  let summary = '';
  try {
    const body = await res.json();
    const companies = body?.data?.companies?.length ?? -1;
    summary = `data=${Boolean(body?.data)} companies=${companies} cleared=${body?.cleared} files=${(body?.files || []).length}`;
  } catch (failure) {
    summary = 'parse-failed ' + String(failure).slice(0, 60);
  }
  console.log('[data-res]', res.status(), url.replace('http://127.0.0.1:5173', ''), summary);
});

await page.goto('http://127.0.0.1:5173', { waitUntil: 'networkidle' });
await page.waitForTimeout(1500);
await page.locator('[data-testid="hub-rail-industry"]').click();
await page.waitForTimeout(1000);
await page.getByText('智能决策', { exact: true }).first().click();
await page.waitForTimeout(1000);
await page.getByText('分层分类', { exact: true }).first().click();
await page.waitForTimeout(6000);
console.log('--- 打开面板 ---');

await page.locator('[data-testid="admin-entry"]').click();
await page.waitForTimeout(1200);
await page.locator('[data-testid="admin-password"]').fill('112358');
await page.locator('[data-testid="admin-unlock"]').click();
await page.waitForTimeout(12000);

console.log('--- 删除验证件 ---');
const target = page
  .locator('[data-testid="admin-file-row"]')
  .filter({ hasText: '__trash_verify.xlsx' })
  .first();
await target.locator('[data-testid="admin-file-delete"]').click();
await page.waitForTimeout(600);
await target.locator('[data-testid="admin-file-delete-confirm"]').click();
await page.waitForTimeout(30000);

const after = await page.evaluate(() => ({
  success: document.querySelector('.admin-success')?.innerText.replace(/\s+/g, ' ').slice(0, 220) || '',
  error: document.querySelector('.admin-error')?.innerText.replace(/\s+/g, ' ').slice(0, 220) || '',
  rows: document.querySelectorAll('[data-testid="admin-file-row"]').length,
  badge: document.querySelector('.admin-trash-badge')?.innerText || '0',
  total: (document.body.innerText.replace(/\s+/g, ' ').match(/企业总数[^0-9]{0,6}([\d,]+)/) || [])[1] || 'n/a',
}));
console.log('删除后状态：', JSON.stringify(after, null, 1));
await browser.close();
