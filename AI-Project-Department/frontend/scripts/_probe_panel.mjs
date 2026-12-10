import { chromium } from 'playwright-core';

const browser = await chromium.launch({ headless: true, channel: 'msedge' });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
page.on('pageerror', (e) => console.log('[pageerror]', e.message.slice(0, 300)));
page.on('console', (m) => {
  if (m.type() === 'error') console.log('[console.error]', m.text().slice(0, 300));
});
page.on('request', (r) => {
  const u = r.url();
  if (u.includes('/api/')) console.log('[req]', u.replace('http://127.0.0.1:5173', ''));
});

await page.goto('http://127.0.0.1:5173', { waitUntil: 'networkidle' });
await page.waitForTimeout(1500);
await page.locator('[data-testid="hub-rail-industry"]').click();
await page.waitForTimeout(1000);
await page.getByText('智能决策', { exact: true }).first().click();
await page.waitForTimeout(5000);

await page.locator('[data-testid="admin-entry"]').click();
await page.waitForTimeout(600);
const inputs = await page.locator('[data-testid="admin-password"]').count();
console.log('密码框数量：', inputs);
await page.locator('[data-testid="admin-password"]').fill('112358');
await page.locator('[data-testid="admin-unlock"]').click().catch((e) => console.log('解锁点击失败', e.message.slice(0, 80)));
await page.waitForTimeout(8000);

const state = await page.evaluate(() => {
  const panel = document.querySelector('.admin-panel');
  return {
    unlocked: !panel?.querySelector('.admin-password-form'),
    rows: document.querySelectorAll('[data-testid="admin-file-row"]').length,
    trashBadge: document.querySelector('.admin-trash-badge')?.innerText || '(无)',
    text: panel ? panel.innerText.replace(/\s+/g, ' ').slice(0, 260) : '(无面板)',
  };
});
console.log('状态：', JSON.stringify(state, null, 1));
await browser.close();
