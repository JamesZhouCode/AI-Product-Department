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
await page.waitForTimeout(6500);

async function open(name, shot) {
  await page.locator('.search-box input').fill(name);
  await page.waitForTimeout(1500);
  const pt = await page.evaluate((n) => {
    const map = window.__icMap;
    const f = (map.queryRenderedFeatures() || []).find((x) => String(x.properties?.name || '').includes(n));
    if (!f) return null;
    const p = map.project(f.geometry.coordinates);
    const box = map.getCanvas().getBoundingClientRect();
    return { x: box.x + p.x, y: box.y + p.y };
  }, name);
  if (!pt) { console.log('no point', name); return; }
  await page.mouse.click(pt.x, pt.y);
  await page.waitForTimeout(1600);
  const state = await page.evaluate(() => {
    const rail = document.querySelector('.company-detail-rail');
    return {
      name: rail?.querySelector('h2')?.innerText,
      kicker: rail?.querySelector('.detail-kicker')?.innerText,
      badge: rail?.querySelector('.detail-listing')?.innerText.trim(),
      badgeCls: rail?.querySelector('.detail-listing')?.className,
      hasSector: Boolean(rail?.querySelector('.detail-sector')),
      sectorText: rail?.querySelector('.detail-content')?.innerText.split('\n').slice(0, 6),
    };
  });
  console.log(JSON.stringify(state));
  await page.locator('.company-detail-rail-scroll').screenshot({ path: shot });
}
await open('黄河科技', 'outputs/marketing-shots/company-listing-badge-unlisted.png');
await open('泰豪科技', 'outputs/marketing-shots/company-listing-badge-listed.png');
await browser.close();
