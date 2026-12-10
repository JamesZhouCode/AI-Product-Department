// 验证「营销中」不再插旗、图例也不再列「营销中」。
import { chromium } from 'playwright-core';

const baseUrl = process.env.SMOKE_BASE_URL || 'http://127.0.0.1:5173';
const browser = await chromium.launch({ headless: true, channel: 'msedge' });
const page = await browser.newPage({ viewport: { width: 1512, height: 950 }, deviceScaleFactor: 2 });
const consoleErrors = [];
page.on('console', (m) => {
  if (m.type() === 'error') consoleErrors.push(m.text());
});
page.on('pageerror', (e) => consoleErrors.push(e.message));

await page.goto(baseUrl, { waitUntil: 'networkidle' });
await page.waitForTimeout(1500);
await page.locator('[data-testid="hub-rail-industry"]').click();
await page.waitForTimeout(2000);
await page.locator('button, a', { hasText: '地图' }).first().click();
await page.waitForTimeout(4500);

const legendText = await page.locator('.map-legend').innerText();
console.log('--- 图例文案 ---');
console.log(legendText.replace(/\n+/g, ' | '));

const info = await page.evaluate(() => {
  const map = window.__icMap;
  if (!map) return { map: false };
  const rendered = map.queryRenderedFeatures({ layers: ['company-marketing-flag'] }) || [];
  const byName = {};
  for (const f of rendered) {
    const n = f.properties.name;
    byName[n] = (byName[n] || 0) + 1;
  }
  const statuses = {};
  for (const f of rendered) {
    const s = f.properties.marketingStatus;
    statuses[s] = (statuses[s] || 0) + 1;
  }
  const src = map.querySourceFeatures('companyMarketingFlags') || [];
  const srcStatuses = {};
  for (const f of src) {
    const s = f.properties.marketingStatus;
    srcStatuses[s] = (srcStatuses[s] || 0) + 1;
  }
  return {
    map: true,
    renderedFlags: rendered.length,
    statuses,
    srcFeatures: src.length,
    srcStatuses,
    yunnan: byName['云南云天化股份有限公司'] || 0,
    tianqi: byName['天齐锂业股份有限公司'] || 0,
  };
});
console.log('--- 地图旗子 ---');
console.log(JSON.stringify(info, null, 1));

// 图例近景
await page.locator('.map-legend').screenshot({ path: 'outputs/marketing-shots/legend-no-marketing.png' });

// 放大到云南云天化看旗子堆叠
await page.evaluate(() => {
  window.__icMap?.jumpTo({ center: [102.6687, 24.982409], zoom: 6.4 });
});
await page.waitForTimeout(2500);
await page.screenshot({ path: 'outputs/marketing-shots/flag-yuntianhua-zoom.png' });

console.log('--- console errors ---', consoleErrors.length ? consoleErrors.slice(0, 3) : 'none');
await browser.close();
