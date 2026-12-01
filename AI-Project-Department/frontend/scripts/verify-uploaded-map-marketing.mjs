// 验证：上传真实 Excel 后，地图拓客按「经纬度」布点，且营销界面与算力行业一致。
import { chromium } from 'playwright-core';

const BASE = 'G:/对公经营智能化项目/产业链图谱数据规范化/储能产业链/';
const browser = await chromium.launch({ headless: true, channel: 'msedge' });
const page = await browser.newPage({ viewport: { width: 1720, height: 960 } });
const errors = [];
page.on('pageerror', (error) => errors.push(String(error).slice(0, 180)));
await page.goto('http://127.0.0.1:5173', { waitUntil: 'networkidle' });
await page.waitForTimeout(900);
await page.locator('[data-testid="hub-rail-industry"]').click();
await page.waitForTimeout(1400);

await page.locator('[data-testid="admin-entry"]').click();
await page.locator('[data-testid="admin-password"]').fill('112358');
await page.locator('[data-testid="admin-unlock"]').click();
await page
  .locator('[data-testid="admin-excel-file"]')
  .setInputFiles([BASE + '储能__企业信息表_20261127.xlsx', BASE + '储能_企业关系表_20261127.xlsx']);
await page.waitForFunction(
  () => document.querySelector('.admin-success') || document.querySelector('.admin-error'),
  null,
  { timeout: 180000 },
);
await page.locator('.admin-close').click();
await page.waitForTimeout(1200);

const out = {};
out.stored = await page.evaluate(() => {
  const key = Object.keys(localStorage).find((item) => item.startsWith('baihe-admin-atlas:'));
  const packed = JSON.parse(localStorage.getItem(key || ''));
  const points = (packed?.data?.companies || [])
    .map((company) => company.g)
    .filter((point) => Array.isArray(point) && point.length === 2);
  const keys = points.map(([lng, lat]) => `${lng},${lat}`);
  const counts = keys.reduce((map, key) => ({ ...map, [key]: (map[key] || 0) + 1 }), {});
  return {
    companies: packed?.data?.companies?.length || 0,
    withPoint: points.length,
    uniquePoints: Object.keys(counts).length,
    overlappingGroups: Object.values(counts).filter((size) => size > 1).length,
    sample: points[0],
  };
});

const mapTab = page.locator('button, a', { hasText: '地图拓客' }).first();
await mapTab.click();
await page.waitForTimeout(2000);
// 默认可能只看上市企业；切到全部企业，验证全量点位。
const allMode = page.locator('.segmented button', { hasText: '全部企业' });
if (await allMode.count()) {
  await allMode.click();
  await page.waitForTimeout(1400);
}
out.marketing = await page.evaluate(() => ({
  stats: (document.querySelector('.marketing-stats-card')?.innerText || '')
    .replace(/\n/g, ' ')
    .slice(0, 200),
  flagFilters: document.querySelectorAll('.marketing-strip .marketing-pill').length,
  legendFlags: document.querySelectorAll('.legend-flag').length,
  mapHasMarketingClass: Boolean(document.querySelector('.map-stage.has-marketing')),
  searchPlaceholder: document.querySelector('.search-box input')?.placeholder || '',
}));
await page.screenshot({ path: 'outputs/uploaded-map-marketing.png' });

// 点击一个营销筛选旗，确认筛选交互存在且不会报错。
const flag = page.locator('.marketing-strip .marketing-pill').nth(2);
if (await flag.count()) {
  await flag.click();
  await page.waitForTimeout(600);
}
out.afterFlagFilter = await page.evaluate(() => ({
  active: document.querySelectorAll('.marketing-strip .marketing-pill.active').length,
  stats: (document.querySelector('.marketing-stats-card')?.innerText || '')
    .replace(/\n/g, ' ')
    .slice(0, 200),
}));
out.errors = errors;
console.log(JSON.stringify(out, null, 2));
await browser.close();
