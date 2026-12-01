// 功能验证：企业详情卡展示「企业资质」标签（来自企业信息表 7 个资质列）。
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
if (await enter.count()) {
  await enter.click();
  await page.waitForTimeout(1200);
}
const mapTab = page.locator('button, a', { hasText: '地图' }).first();
if (await mapTab.count()) {
  await mapTab.click();
  await page.waitForTimeout(2000);
}
await page.locator('select').first().selectOption({ label: '储能产业' }).catch(() => {});
await page.waitForTimeout(4000);
await page.locator('.map-filter-select-button', { hasText: '公司资质' }).click();
await page.locator('.map-filter-option', { hasText: '专精特新小巨人' }).click();
await page.keyboard.press('Escape');
await page.waitForTimeout(2000);

const target = await page.evaluate(() => {
  const map = window.__icMap;
  const hit = (map.queryRenderedFeatures() || []).find(
    (feature) => feature.properties?.name && feature.layer?.id?.includes('company'),
  );
  if (!hit) return null;
  const point = map.project(hit.geometry.coordinates);
  return { x: point.x, y: point.y, name: hit.properties.name };
});
console.log('target', target);
if (target) {
  const box = await page.locator('.map-canvas').boundingBox();
  await page.mouse.click(box.x + target.x, box.y + target.y);
  await page.waitForTimeout(1600);
  const qualRow = await page.locator('.qual-row').textContent().catch(() => '(missing)');
  const name = await page.locator('.detail-content h2').textContent().catch(() => '(missing)');
  console.log(JSON.stringify({ name, qualRow }, null, 2));
  await page.locator('.detail-content').screenshot({ path: path.join(outDir, '21-detail-qual.png') });
}
await browser.close();
