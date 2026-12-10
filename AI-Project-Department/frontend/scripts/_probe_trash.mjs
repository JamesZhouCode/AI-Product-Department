import { chromium } from 'playwright-core';

const browser = await chromium.launch({ headless: true, channel: 'msedge' });
const page = await browser.newPage({ viewport: { width: 1512, height: 950 } });
page.on('console', (m) => console.log('[console.' + m.type() + ']', m.text().slice(0, 200)));
page.on('pageerror', (e) => console.log('[pageerror]', e.message.slice(0, 200)));
page.on('request', (req) => {
  const url = req.url();
  if (url.includes('/api/atlas')) console.log('[req]', url.replace('http://127.0.0.1:5173', ''));
});
page.on('response', async (res) => {
  const url = res.url();
  if (url.includes('/api/atlas/trash') || url.includes('/api/atlas/files')) {
    const body = await res.text().catch(() => '');
    console.log('[res]', res.status(), url.replace('http://127.0.0.1:5173', ''), body.slice(0, 160));
  }
});

await page.goto('http://127.0.0.1:5173', { waitUntil: 'networkidle' });
await page.waitForTimeout(1500);
await page.locator('[data-testid="hub-rail-industry"]').click();
await page.waitForTimeout(1000);
await page.getByText('智能决策', { exact: true }).first().click();
await page.waitForTimeout(6000);

const direct = await page.evaluate(async () => {
  const response = await fetch('/api/atlas/trash?industry=storage');
  const payload = await response.json();
  return { status: response.status, count: payload.count, files: (payload.files || []).length };
});
console.log('页面内直连回收站接口：', JSON.stringify(direct));

await page.locator('[data-testid="admin-entry"]').click();
await page.waitForTimeout(400);
await page.locator('[data-testid="admin-password"]').fill('112358');
await page.locator('[data-testid="admin-unlock"]').click();
await page.waitForTimeout(4000);

const section = await page.evaluate(() => {
  const node = document.querySelector('[data-testid="admin-trash"]');
  return {
    exists: Boolean(node),
    text: node ? node.innerText.replace(/\s+/g, ' ').slice(0, 180) : '',
    fileRows: document.querySelectorAll('[data-testid="admin-file-row"]').length,
  };
});
console.log('回收站区块：', JSON.stringify(section));
await browser.close();
