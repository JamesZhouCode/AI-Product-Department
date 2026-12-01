// 验证：企业详情卡片已去除「企业重要度」「他行存量客户」「我行关系」。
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
const errors = [];
page.on('pageerror', (err) => errors.push('pageerror: ' + err.message));
await page.goto('http://127.0.0.1:5173', { waitUntil: 'networkidle' });
await page.waitForTimeout(1500);
const enter = page.locator('[data-testid="hub-rail-industry"]').first();
if (await enter.count()) { await enter.click(); await page.waitForTimeout(1200); }
const mapTab = page.locator('button, a', { hasText: '地图' }).first();
if (await mapTab.count()) { await mapTab.click(); await page.waitForTimeout(2000); }
await page.locator('select').first().selectOption({ label: '算力产业' }).catch(() => {});
await page.waitForTimeout(3000);

// 点击第一个企业点位
const clicked = await page.evaluate(() => {
  const map = window.__icMap;
  const feats = (map.queryRenderedFeatures() || []).filter((f) => f.properties?.name);
  if (!feats.length) return null;
  const p = map.project(feats[0].geometry.coordinates);
  return { x: p.x, y: p.y, name: feats[0].properties.name };
});
if (!clicked) {
  console.log('FAIL: 无点位可点击');
  await browser.close();
  process.exit(1);
}
const box = await page.locator('.map-canvas').boundingBox();
await page.mouse.click(box.x + clicked.x, box.y + clicked.y);
await page.waitForTimeout(1800);

const check = await page.evaluate(() => {
  const text = document.querySelector('.detail-content')?.textContent || '';
  return {
    detailOpen: text.length > 0,
    hasImportance: text.includes('企业重要度'),
    hasOtherBank: text.includes('他行存量客户'),
    hasBankRelation: text.includes('我行关系'),
    visitPriorityCardExists: Boolean(document.querySelector('.visit-priority-card')),
  };
});
console.log('clicked:', clicked.name);
console.log(JSON.stringify(check, null, 2));
console.log('errors:', errors.slice(0, 5));
const shot = path.join(outDir, '11-detail-card-cleaned.png');
await page.screenshot({ path: shot });
console.log('saved', shot);
await browser.close();
