// 验收：新增营销记录 → 营销状态自动点亮 → 地图/统计同步更新。
import { chromium } from 'playwright-core';
const browser = await chromium.launch({ headless: true, channel: 'msedge' });
const page = await browser.newPage({ viewport: { width: 1720, height: 960 } });
await page.goto('http://127.0.0.1:5173', { waitUntil: 'networkidle' });
await page.waitForTimeout(1200);
await page.locator('button, a', { hasText: '地图' }).first().click();
await page.waitForTimeout(2000);
await page.locator('select').first().selectOption({ label: '算力产业' });
await page.waitForTimeout(3000);

// 先筛选「未营销」，点击其中一家企业
await page.locator('.marketing-quick-row button', { hasText: '未营销' }).click();
await page.waitForTimeout(1500);
const target = await page.evaluate(() => {
  const map = window.__icMap;
  const hit = (map.queryRenderedFeatures() || []).find(
    (f) => !f.properties.point_count && f.properties.marketingStatus === 'none' && f.geometry,
  );
  if (!hit) return null;
  const p = map.project(hit.geometry.coordinates);
  return { x: p.x, y: p.y, name: hit.properties.name, id: hit.properties.id };
});
console.log('target unmarketed company:', target?.name, target?.id);
if (!target) { await browser.close(); process.exit(1); }
const box = await page.locator('.map-canvas').boundingBox();
await page.mouse.click(box.x + target.x, box.y + target.y);
await page.waitForTimeout(1500);

// 填写并提交新增营销记录表单
await page.locator('.marketing-add-button').click();
await page.locator('.marketing-form select').selectOption('visit');
await page.locator('.marketing-form input[type="date"]').fill('2026-11-19');
const contents = page.locator('.marketing-form textarea');
if (await contents.count()) await contents.first().fill('上门拜访，实地调研数据中心建设进度');
await page.locator('.marketing-form input:not([type="date"])').first().fill('完成拜访，企业有融资意向');
await page.locator('.marketing-submit').click();
await page.waitForTimeout(1500);

// 验证：详情状态变为已触达；切回全部企业后统计已营销数 +1
const statusBadge = await page.locator('.marketing-status-badge').textContent().catch(() => '(missing)');
console.log('status after submit:', statusBadge?.trim());
await page.locator('.marketing-quick-row button', { hasText: '全部企业' }).click();
await page.waitForTimeout(1500);
const stats = await page.locator('.map-marketing-stats').textContent();
console.log('stats after add:', stats);
// localStorage 持久化验证
const persisted = await page.evaluate(() => JSON.parse(localStorage.getItem('industry-marketing-events-v3') || '{}'));
console.log('persisted events for company:', JSON.stringify(persisted[target.id]?.map((e) => e.eventType)));
// 营销模块特写截图
const panel = page.locator('.marketing-panel');
await panel.scrollIntoViewIfNeeded().catch(() => {});
await page.waitForTimeout(400);
await panel.screenshot({ path: 'outputs/marketing-shots/04-marketing-panel.png' }).catch(() => {});
await browser.close();
console.log('done');
