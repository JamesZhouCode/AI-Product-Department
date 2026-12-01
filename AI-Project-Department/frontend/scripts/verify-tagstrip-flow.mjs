// 功能验证：点击标签胶囊与营销状态胶囊，确认筛选生效。
import { chromium } from 'playwright-core';
import { mkdirSync } from 'node:fs';
import path from 'node:path';

const outDir = path.resolve(
  path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Z]:)/, '$1')),
  '../outputs/marketing-shots',
);
mkdirSync(outDir, { recursive: true });
const browser = await chromium.launch({ headless: true, channel: 'msedge' });
const page = await browser.newPage({ viewport: { width: 1720, height: 960 } });
await page.goto('http://127.0.0.1:5173', { waitUntil: 'networkidle' });
await page.waitForTimeout(1500);
const enter = page.locator('[data-testid="hub-rail-industry"]').first();
if (await enter.count()) { await enter.click(); await page.waitForTimeout(1200); }
const mapTab = page.locator('button, a', { hasText: '地图' }).first();
if (await mapTab.count()) { await mapTab.click(); await page.waitForTimeout(2000); }
await page.locator('select').first().selectOption({ label: '算力产业' }).catch(() => {});
await page.waitForTimeout(3000);

const countFeatures = () =>
  page.evaluate(() => (window.__icMap?.queryRenderedFeatures() || []).filter((f) => f.properties?.name).length);

const before = await countFeatures();
// 1) 点击「上市公司」标签（第一行新占位标签）
await page.locator('.map-tag-strip:not(.marketing-strip) button', { hasText: '上市公司' }).click();
await page.waitForTimeout(1500);
const afterTag = await countFeatures();
const tagActive = await page.locator('.map-tag-strip:not(.marketing-strip) button.active').count();
// 2) 再点营销状态「已开户」
await page.locator('.marketing-strip button', { hasText: '已开户' }).click();
await page.waitForTimeout(1500);
const afterMkt = await countFeatures();
const mktActive = await page.locator('.marketing-strip button.active').count();
// 3) 清除筛选
const resetVisible = await page.locator('.filter-reset', { hasText: '清除筛选' }).count();
if (resetVisible) {
  await page.locator('.filter-reset').click();
  await page.waitForTimeout(1200);
}
const afterReset = await countFeatures();

console.log(JSON.stringify({
  featuresBefore: before,
  featuresAfterTag: afterTag,
  tagActivePills: tagActive,
  featuresAfterMarketing: afterMkt,
  marketingActivePills: mktActive,
  resetButtonExists: resetVisible > 0,
  featuresAfterReset: afterReset,
}, null, 2));
const shot = path.join(outDir, '10-tagstrip-fixed.png');
await page.screenshot({ path: shot });
console.log('saved', shot);
await browser.close();
