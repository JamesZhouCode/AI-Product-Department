import { chromium } from 'playwright-core';

const browser = await chromium.launch({ headless: true, channel: 'msedge' });
const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
page.on('pageerror', (e) => console.log('[pageerror]', e.message.slice(0, 300)));
page.on('console', (m) => console.log('[console.' + m.type() + ']', m.text().slice(0, 300)));

await page.goto('http://127.0.0.1:5173', { waitUntil: 'networkidle' });
await page.waitForTimeout(1500);

const result = await page.evaluate(async () => {
  const mod = await import('/src/features/admin/atlasBackend.js');
  const names = Object.keys(mod);
  let outcome;
  try {
    const data = await mod.listAtlasTrash('储能产业');
    outcome = { ok: true, data };
  } catch (failure) {
    outcome = { ok: false, error: String(failure) };
  }
  return { exported: names.filter((n) => n.toLowerCase().includes('trash')), outcome };
});
console.log('导出：', JSON.stringify(result.exported));
console.log('调用结果：', JSON.stringify(result.outcome).slice(0, 400));
await browser.close();
