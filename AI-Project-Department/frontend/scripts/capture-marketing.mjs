// 截图留档：营销点亮地图 + 企业详情营销模块。
import { chromium } from 'playwright-core';
import { mkdirSync } from 'node:fs';
import path from 'node:path';

const outDir = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Z]:)/, '$1')), '../outputs/marketing-shots');
mkdirSync(outDir, { recursive: true });
const browser = await chromium.launch({ headless: true, channel: 'msedge' });
const page = await browser.newPage({ viewport: { width: 1720, height: 960 } });
await page.goto('http://127.0.0.1:5173', { waitUntil: 'networkidle' });
await page.waitForTimeout(1200);
await page.locator('button, a', { hasText: '地图' }).first().click();
await page.waitForTimeout(2000);
await page.locator('select').first().selectOption({ label: '算力产业' });
await page.waitForTimeout(3500);
await page.screenshot({ path: path.join(outDir, '01-map-overview.png') });

// 放大到长三角看光环与路网。
await page.evaluate(() => window.__icMap?.easeTo({ center: [120.3, 31.5], zoom: 8.5, duration: 800 }));
await page.waitForTimeout(1600);
await page.screenshot({ path: path.join(outDir, '02-map-zoom-city.png') });

// 点击一个已营销企业看详情：先筛选已合作，再点击渲染出的企业点。
await page.locator('.marketing-quick-row button', { hasText: '已合作' }).click();
await page.waitForTimeout(1800);
const clicked = await page.evaluate(() => {
  const map = window.__icMap;
  const hit = (map.queryRenderedFeatures() || []).find((f) => f.properties?.marketingStatus === 'partner');
  if (!hit) return null;
  const point = map.project(hit.geometry.coordinates);
  return { x: point.x, y: point.y, name: hit.properties.name };
});
console.log('click target:', clicked?.name);
if (clicked) {
  const box = await page.locator('.map-canvas').boundingBox();
  await page.mouse.click(box.x + clicked.x, box.y + clicked.y);
  await page.waitForTimeout(1500);
  const panelText = await page.locator('.marketing-panel').textContent().catch(() => '(missing)');
  console.log('marketing panel:', panelText?.slice(0, 120));
  await page.screenshot({ path: path.join(outDir, '03-company-detail.png') });
}
await browser.close();
console.log('shots saved to', outDir);
