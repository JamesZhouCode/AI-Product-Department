// 功能验证：地图拓客四个下拉筛选（公司资质 / 分层分类 / 商业机会 / 营销契机）。
import { chromium } from 'playwright-core';
import { mkdirSync } from 'node:fs';
import path from 'node:path';

const outDir = path.resolve(
  path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Z]:)/, '$1')),
  '../outputs/marketing-shots',
);
mkdirSync(outDir, { recursive: true });
const width = Number(process.env.SHOT_WIDTH || 1720);
const browser = await chromium.launch({ headless: true, channel: 'msedge' });
const page = await browser.newPage({ viewport: { width, height: 960 } });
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
await page.waitForTimeout(4500);

const sourceCount = () =>
  page.evaluate(() => {
    const map = window.__icMap;
    if (!map) return null;
    const features = map.querySourceFeatures('companies') || [];
    const names = new Set();
    for (const feature of features) {
      const name = feature.properties?.name;
      if (name) names.add(name);
    }
    return names.size;
  });

const selects = page.locator('.map-filter-select');
const labels = await page.locator('.map-filter-select-button').allTextContents();
const before = await sourceCount();

// 1) 公司资质：专精特新小巨人
await page.locator('.map-filter-select-button', { hasText: '公司资质' }).click();
const qualOptions = await page.locator('.map-filter-select-panel .map-filter-option').allTextContents();
await page.locator('.map-filter-option', { hasText: '专精特新小巨人' }).click();
await page.keyboard.press('Escape');
await page.waitForTimeout(1600);
const afterLittleGiant = await sourceCount();

// 2) 商业机会：再融资（与资质取交集）
await page.locator('.map-filter-select-button', { hasText: '商业机会' }).click();
const opportunityOptions = await page
  .locator('.map-filter-select-panel .map-filter-option')
  .allTextContents();
await page.locator('.map-filter-option', { hasText: '再融资' }).click();
await page.keyboard.press('Escape');
await page.waitForTimeout(1600);
const afterRefinance = await sourceCount();
await page.screenshot({ path: path.join(outDir, '30-filter-dropdowns.png') });

// 3) 分层分类：行业腰部（与前面两项取交集）
await page.locator('.map-filter-select-button', { hasText: '分层分类' }).click();
const tierOptions = await page.locator('.map-filter-select-panel .map-filter-option').allTextContents();
await page.locator('.map-filter-option', { hasText: '行业腰部' }).click();
await page.keyboard.press('Escape');
await page.waitForTimeout(1600);
const afterTier = await sourceCount();

// 4) 营销契机：已开户
await page.locator('.map-filter-select-button', { hasText: '营销契机' }).click();
const marketingOptions = await page
  .locator('.map-filter-select-panel .map-filter-option')
  .allTextContents();
await page.keyboard.press('Escape');

console.log(
  JSON.stringify(
    {
      viewportWidth: width,
      dropdowns: selects ? labels.length : 0,
      labels,
      qualificationOptions: qualOptions,
      opportunityOptions,
      tierOptions,
      marketingOptions,
      featuresBefore: before,
      featuresLittleGiant: afterLittleGiant,
      featuresLittleGiantAndRefinance: afterRefinance,
      featuresPlusTier: afterTier,
    },
    null,
    2,
  ),
);
await browser.close();
