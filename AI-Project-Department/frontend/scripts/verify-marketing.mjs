// 客户营销点亮 · 无头验收脚本（Windows，用系统 Edge）。
// 用法：node scripts/verify-marketing.mjs  （需 dev server 运行在 5173）
import { chromium } from 'playwright-core';

const baseUrl = process.env.SMOKE_BASE_URL || 'http://127.0.0.1:5173';
const consoleErrors = [];
const browser = await chromium.launch({
  headless: true,
  channel: 'msedge',
});
const page = await browser.newPage({ viewport: { width: 1600, height: 900 } });
page.on('console', (m) => {
  if (m.type() === 'error') consoleErrors.push(m.text());
});
page.on('pageerror', (e) => consoleErrors.push(e.message));

await page.goto(baseUrl, { waitUntil: 'networkidle' });
await page.waitForTimeout(1500);

// 1. 切到「产业建链-地图」页签（navGroups 里 map 页签文案）。
const mapTab = page.locator('button, a', { hasText: '地图' }).first();
await mapTab.click();
await page.waitForTimeout(2500);

// 2. 切换行业到算力产业。
const industrySelect = page.locator('select').first();
const options = await industrySelect.locator('option').allTextContents();
const computeLabel = options.find((t) => t.includes('算力'));
if (computeLabel) {
  await industrySelect.selectOption({ label: computeLabel });
  await page.waitForTimeout(3000);
}
console.log('industry options:', options.join(','));
console.log('switched to:', computeLabel || '(not found!)');

// 3. 地图调试句柄检查图层与营销属性。
const mapInfo = await page.evaluate(async () => {
  const map = window.__icMap;
  if (!map) return { map: false };
  const style = map.getStyle();
  const wanted = [
    'company-marketing-ring',
    'company-cluster-coverage',
    'company-clusters',
    'company-cluster-count',
  ];
  const layers = style.layers.map((l) => l.id);
  const present = Object.fromEntries(wanted.map((id) => [id, layers.includes(id)]));
  const source = style.sources.companies;
  // 渲染出来的 feature 里找营销状态
  const features = map.queryRenderedFeatures({ name: 'companies' }) || [];
  const withMarketing = features.filter((f) => f.properties?.marketingStatus && f.properties.marketingStatus !== 'none');
  const cluster = features.find((f) => f.properties?.point_count);
  return {
    map: true,
    loaded: map.loaded(),
    present,
    renderedFeatures: features.length,
    marketingFeatures: withMarketing.length,
    marketingSample: withMarketing.slice(0, 3).map((f) => ({
      name: f.properties.name,
      status: f.properties.marketingStatus,
      weight: f.properties.marketingWeight,
    })),
    clusterSample: cluster
      ? { count: cluster.properties.point_count, marketingCount: cluster.properties.marketingCount }
      : null,
  };
});
console.log('mapInfo:', JSON.stringify(mapInfo, null, 1));

// 4. 顶部统计条。
const statsText = await page.locator('.map-marketing-stats').textContent().catch(() => '(missing)');
console.log('stats bar:', statsText);

// 5. 左栏营销筛选模块。
const filterVisible = await page.locator('.filter-marketing').isVisible().catch(() => false);
console.log('marketing filter section visible:', filterVisible);
if (filterVisible) {
  // 点击「未营销」快捷筛选，统计应同步变化
  await page.locator('.marketing-quick-row button', { hasText: '未营销' }).click();
  await page.waitForTimeout(1800);
  const statsAfterFilter = await page.locator('.map-marketing-stats').textContent().catch(() => '(missing)');
  console.log('stats after unmarketed filter:', statsAfterFilter);
  const mapInfo2 = await page.evaluate(() => {
    const map = window.__icMap;
    const features = map.queryRenderedFeatures({ name: 'companies' }) || [];
    const statuses = new Set(features.filter((f) => !f.properties.point_count).map((f) => f.properties.marketingStatus || 'none'));
    return { rendered: features.length, statuses: Array.from(statuses) };
  });
  console.log('map after unmarketed filter:', JSON.stringify(mapInfo2));
}

// 6. 点击一个有营销事件的企业看详情营销模块（聚合展开到企业层）。
await page.locator('.marketing-quick-row button', { hasText: '全部企业' }).click().catch(() => {});
await page.waitForTimeout(1200);

console.log('console errors:', consoleErrors.length ? consoleErrors.slice(0, 8) : 'none');
await browser.close();
