// 验证：上传数据企业总数=2416（id 不再去重）；地图关系线只画供销；详情卡股东 top10。
import { chromium } from 'playwright-core';
const BASE = 'G:/对公经营智能化项目/产业链图谱数据规范化/储能产业链/';
const browser = await chromium.launch({ headless: true, channel: 'msedge' });
const page = await browser.newPage({ viewport: { width: 1720, height: 960 } });
const errors = [];
page.on('pageerror', (e) => errors.push(String(e).slice(0, 180)));
const readCount = () =>
  page.evaluate(() => {
    const m = window.__industryMap;
    const src = m?.getSource?.('companies');
    try {
      return src?._data?.features?.length ?? src?.serialize?.().data?.features?.length ?? -1;
    } catch (e) {
      return -1;
    }
  });
await page.goto('http://127.0.0.1:5173', { waitUntil: 'domcontentloaded' });
await page.waitForTimeout(700);
await page.locator('[data-testid="hub-rail-industry"]').click();
await page.waitForTimeout(1200);
await page.locator('[data-testid="admin-entry"]').click();
await page.locator('[data-testid="admin-password"]').fill('112358');
await page.locator('[data-testid="admin-unlock"]').click();
await page
  .locator('[data-testid="admin-excel-file"]')
  .setInputFiles([`${BASE}储能__企业信息表_20261127.xlsx`, `${BASE}储能_企业关系表_20261127.xlsx`]);
await page.waitForFunction(
  () => document.querySelector('.admin-success') || document.querySelector('.admin-error'),
  null,
  { timeout: 180000 },
);
const out = {};
out.importMessage = (await page.locator('.admin-success').allTextContents())
  .join(' ')
  .slice(0, 120);
await page.locator('.admin-close').click();
await page.waitForTimeout(1000);
await page.locator('button, a', { hasText: '地图拓客' }).first().click();
await page.waitForTimeout(2200);
const allMode = page.locator('.segmented button', { hasText: '全部企业' });
if (await allMode.count()) {
  await allMode.click();
  await page.waitForTimeout(1400);
}
out.mapFeatures = await readCount();
out.marketingStats = await page.evaluate(() =>
  (document.querySelector('.marketing-stats-card')?.innerText || '')
    .replace(/\n/g, ' ')
    .slice(0, 140),
);
// 选中一家企业：通过地图实例定位点位屏幕坐标后模拟点击。
const target = await page.evaluate(() => {
  const m = window.__industryMap;
  if (!m) return null;
  let feats = [];
  try {
    feats = m.querySourceFeatures('companies') || [];
  } catch (e) {}
  const hit =
    feats.find((f) => String(f.properties?.name || '').includes('云天化')) ||
    feats.find((f) => String(f.properties?.name || '').includes('天化'));
  if (!hit) return { found: false, total: feats.length };
  const pt = m.project(hit.geometry.coordinates);
  const rect = m.getContainer().getBoundingClientRect();
  return {
    found: true,
    name: hit.properties.name,
    x: pt.x + rect.left,
    y: pt.y + rect.top,
  };
});
console.log('target:', JSON.stringify(target));
if (target?.found) {
  await page.mouse.click(target.x, target.y);
  await page.waitForTimeout(1500);
}
out.selectedName = target?.name || '';
out.detailCompanyName = await page.evaluate(
  () => document.querySelector('.detail-content h2')?.innerText || '',
);
out.relationTypes = await page.evaluate(() => {
  const m = window.__industryMap;
  const src = m?.getSource?.('relations');
  let feats = [];
  try {
    feats = src?._data?.features || src?.serialize?.().data?.features || [];
  } catch (e) {}
  return {
    count: feats.length,
    types: [...new Set(feats.map((f) => f.properties?.relationType))],
  };
});
out.detailShareholders = await page.evaluate(() => {
  const card = document.querySelector('[data-testid="company-shareholders"]');
  if (!card) return null;
  return {
    rows: card.querySelectorAll('.shareholder-row').length,
    text: card.innerText.replace(/\n/g, ' ').slice(0, 320),
  };
});
out.detailRelationsText = await page.evaluate(() => {
  const sections = [...document.querySelectorAll('.detail-section')];
  const rel = sections.find((s) => s.innerText.includes('链上关系'));
  return rel ? rel.innerText.replace(/\n/g, ' ').slice(0, 220) : '';
});
out.errors = errors;
console.log(JSON.stringify(out, null, 2));
await page.screenshot({ path: 'outputs/upload-count-shareholders.png' });
await browser.close();
