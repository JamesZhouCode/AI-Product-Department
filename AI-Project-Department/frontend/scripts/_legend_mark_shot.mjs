import { chromium } from 'playwright-core';
const browser = await chromium.launch({ headless: true, channel: 'msedge' });
const page = await browser.newPage({
  viewport: { width: 1512, height: 950 },
  deviceScaleFactor: 3,
});
await page.goto('http://127.0.0.1:5173', { waitUntil: 'networkidle' });
await page.waitForTimeout(1500);
await page.locator('[data-testid="hub-rail-industry"]').click();
await page.waitForTimeout(2000);
await page.locator('button, a', { hasText: '地图' }).first().click();
await page.waitForTimeout(3000);
const sw = page.locator('select[aria-label="当前产业链"]');
const opts = await sw.locator('option').allTextContents();
await sw.selectOption({ index: opts.findIndex((t) => t.includes('算力')) });
await page.waitForTimeout(8000);
const legend = page.locator('.map-legend');
await legend.screenshot({ path: 'outputs/marketing-shots/legend-opportunity-icon.png' });
const row = legend.locator('.legend-row-opportunity');
console.log('row text:', (await row.innerText()).replace(/\n/g, ' | '));
console.log('attribution exists:', await page.locator('.attribution').count());
const box = await row.locator('svg').boundingBox();
console.log('svg box:', box);
await page.screenshot({ path: 'outputs/marketing-shots/legend-opportunity-full.png' });
await browser.close();
