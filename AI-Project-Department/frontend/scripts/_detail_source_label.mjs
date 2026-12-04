import { chromium } from 'playwright-core';
const browser = await chromium.launch({ headless: true, channel: 'msedge' });
const page = await browser.newPage({ viewport: { width: 1512, height: 950 }, deviceScaleFactor: 2 });
await page.goto('http://127.0.0.1:5173', { waitUntil: 'networkidle' });
await page.waitForTimeout(1500);
await page.locator('[data-testid="hub-rail-industry"]').click();
await page.waitForTimeout(2000);
await page.locator('button, a', { hasText: '地图' }).first().click();
await page.waitForTimeout(3500);
const pt = await page.evaluate(() => {
  const map = window.__icMap;
  map.jumpTo({ center: [113.72, 34.83], zoom: 8.2 });
  const f = (map.queryRenderedFeatures() || []).find((x) => String(x.properties?.name).includes('许继'));
  if (!f) return null;
  const p = map.project(f.geometry.coordinates);
  const box = map.getCanvas().getBoundingClientRect();
  return { x: box.x + p.x, y: box.y + p.y };
});
await page.waitForTimeout(1200);
if (pt) await page.mouse.click(pt.x, pt.y);
await page.waitForTimeout(1500);
const info = await page.evaluate(() => {
  const rail = document.querySelector('.company-detail-rail');
  const card = rail?.querySelector('[data-testid="company-profile-card"]');
  const head = card?.querySelector('.company-profile-head');
  return {
    name: rail?.querySelector('h2')?.innerText,
    headHTML: head?.innerHTML.replace(/\s+/g, ' ').trim(),
    headHasSource: Boolean(head?.querySelector('small')),
    railMentionsUploadExcel: rail?.innerText.includes('上传 Excel'),
    railSourceLines: Array.from(rail?.querySelectorAll('.section-title em, small') || [])
      .map((n) => n.innerText.trim())
      .filter((t) => t.includes('来源')),
  };
});
console.log(JSON.stringify(info, null, 1));
await page.locator('[data-testid="company-profile-card"]').screenshot({ path: 'outputs/marketing-shots/company-profile-no-source.png' });
await page.locator('.company-detail-rail').screenshot({ path: 'outputs/marketing-shots/company-detail-no-source-label.png' });
await browser.close();
