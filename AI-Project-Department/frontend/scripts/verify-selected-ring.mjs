// 临时验证：选中企业的光环颜色 —— 有营销状态时选中环/光晕应跟随营销色（不再出现环节色红环）。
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
// 预置营销事件：让阿里巴巴(广州)处于「有效营销」(account/绿) 状态，复现用户截图场景。
await page.addInitScript(() => {
  window.localStorage.setItem(
    'industry-marketing-events-v3',
    JSON.stringify({
      'cp-914401166756904259': [
        { eventType: 'product_intro', note: '验证事件', occurredAt: '2026-11-19' },
      ],
    }),
  );
});
await page.goto('http://127.0.0.1:5173', { waitUntil: 'networkidle' });
await page.waitForTimeout(1200);
await page.locator('button, a', { hasText: '地图' }).first().click();
await page.waitForTimeout(2000);
await page.locator('select').first().selectOption({ label: '算力产业' });
await page.waitForTimeout(3500);

// 放大到阿里巴巴(广州)数据坐标（杭州西湖区，数据解析结果）
await page.evaluate(() => window.__icMap?.flyTo({ center: [120.022, 30.2824], zoom: 12, duration: 1200 }));
await page.waitForTimeout(2000);

const target = await page.evaluate(() => {
  const map = window.__icMap;
  const hit = (map.queryRenderedFeatures() || []).find((f) =>
    String(f.properties?.name || '').includes('阿里巴巴(广州)'),
  );
  if (!hit) return null;
  const p = map.project(hit.geometry.coordinates);
  return { x: p.x, y: p.y, name: hit.properties.name, status: hit.properties.marketingStatus };
});
console.log('target:', target?.name, 'status:', target?.status);
if (!target) {
  console.log('FAIL: 未找到阿里巴巴点位');
  await browser.close();
  process.exit(1);
}

const box = await page.locator('.map-canvas').boundingBox();
await page.mouse.click(box.x + target.x, box.y + target.y);
await page.waitForTimeout(1600);
const shot = path.join(outDir, '05-selected-ring.png');
await page.screenshot({ path: shot });
console.log('saved', shot);
await browser.close();
