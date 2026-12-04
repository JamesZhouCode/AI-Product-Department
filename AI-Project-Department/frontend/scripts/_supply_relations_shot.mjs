import { chromium } from 'playwright-core';

const browser = await chromium.launch({ headless: true, channel: 'msedge' });
const page = await browser.newPage({ viewport: { width: 1512, height: 950 }, deviceScaleFactor: 2 });
await page.goto('http://127.0.0.1:5173', { waitUntil: 'networkidle' });
await page.waitForTimeout(1500);
await page.locator('[data-testid="hub-rail-industry"]').click();
await page.waitForTimeout(2000);
await page.locator('button, a', { hasText: '地图' }).first().click();
await page.waitForTimeout(3000);
const sw = page.locator('select[aria-label="当前产业链"]');
const opts = await sw.locator('option').allTextContents();
await sw.selectOption({ index: opts.findIndex((t) => t.includes('算力')) });
await page.waitForTimeout(7000);
const TARGET = process.env.TARGET || '泰豪科技';
const SUFFIX = process.env.SHOT_SUFFIX || 'taihao';
await page.locator('.search-box input').fill(TARGET.slice(0, 6));
await page.waitForTimeout(1500);
await page.evaluate((name) => {
  window.__targetName = name;
}, TARGET);
const pt = await page.evaluate(() => {
  const map = window.__icMap;
  const target = window.__targetName || '';
  const list = map.queryRenderedFeatures() || [];
  const f =
    list.find((x) => String(x.properties?.name || '') === target) ||
    list.find((x) => String(x.properties?.name || '').includes(target.slice(0, 4)));
  const p = map.project(f.geometry.coordinates);
  const box = map.getCanvas().getBoundingClientRect();
  return { x: box.x + p.x, y: box.y + p.y };
});
await page.mouse.click(pt.x, pt.y);
await page.waitForTimeout(3500);

const section = page.locator('[data-testid="company-supply-relations"]');
await section.scrollIntoViewIfNeeded();
await page.waitForTimeout(600);
await section.screenshot({ path: `outputs/marketing-shots/supply-relations-collapsed-${SUFFIX}.png` });

const rows = await section.locator('.relation-row').count();
const badges = await section.locator('.relation-chain-badge').allTextContents();
const dataFlags = await section.locator('.relation-row').evaluateAll((els) =>
  els.map((el) => el.getAttribute('data-on-chain')),
);
console.log('rows', rows, 'badges', badges, 'flags', dataFlags);

await section.locator('.relation-more-btn').first().click();
await page.waitForTimeout(700);
const expandedRows = await section.locator('.relation-row').count();
console.log('groups', await section.locator('.relation-group-head').allTextContents());
const expandedFlags = await section.locator('.relation-row').evaluateAll((els) =>
  els.map((el) => el.getAttribute('data-on-chain')),
);
console.log('expandedRows', expandedRows, 'first off-chain index', expandedFlags.indexOf('false'));
await section.screenshot({ path: `outputs/marketing-shots/supply-relations-expanded-${SUFFIX}.png` });

// 放大信息卡，看宽版排版
await page.locator('button[aria-label="放大企业信息卡"]').click();
await page.waitForTimeout(800);
const dialog = page.locator('.company-detail-rail.is-expanded');
await dialog.locator('[data-testid="company-supply-relations"]').scrollIntoViewIfNeeded();
await page.waitForTimeout(500);
await page.screenshot({ path: `outputs/marketing-shots/supply-relations-expanded-card-${SUFFIX}.png` });
await browser.close();
