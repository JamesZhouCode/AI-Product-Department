import { chromium } from 'playwright-core';

const browser = await chromium.launch({ headless: true, channel: 'msedge' });
const page = await browser.newPage({ viewport: { width: 1512, height: 950 } });
page.on('pageerror', (e) => console.log('[pageerror]', e.message.slice(0, 300)));
page.on('console', (m) => console.log('[console.' + m.type() + ']', m.text().slice(0, 300)));

await page.addInitScript(() => {
  const original = window.fetch;
  window.__fetchLog = [];
  window.fetch = (...args) => {
    const url = typeof args[0] === 'string' ? args[0] : args[0]?.url;
    window.__fetchLog.push(url);
    return original(...args);
  };
});

await page.goto('http://127.0.0.1:5173', { waitUntil: 'networkidle' });
await page.waitForTimeout(1500);
await page.locator('[data-testid="hub-rail-industry"]').click();
await page.waitForTimeout(1000);
await page.getByText('智能决策', { exact: true }).first().click();
await page.waitForTimeout(5000);
await page.evaluate(() => (window.__fetchLog = []));

await page.locator('[data-testid="admin-entry"]').click();
await page.waitForTimeout(400);
await page.locator('[data-testid="admin-password"]').fill('112358');
await page.locator('[data-testid="admin-unlock"]').click();
await page.waitForTimeout(6000);

const log = await page.evaluate(() => window.__fetchLog.filter((u) => String(u).includes('/api/')));
console.log('解锁后请求：', JSON.stringify(log, null, 1));
const section = await page.evaluate(() => {
  const node = document.querySelector('[data-testid="admin-trash"]');
  return node ? node.innerText.replace(/\s+/g, ' ').slice(0, 120) : '(无区块)';
});
console.log('区块文本：', section);
await browser.close();
