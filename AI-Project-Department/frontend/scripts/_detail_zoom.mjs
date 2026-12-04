import { chromium } from 'playwright-core';
const browser = await chromium.launch({ headless: true, channel: 'msedge' });
const page = await browser.newPage({ viewport: { width: 1512, height: 950 } });
await page.goto('http://127.0.0.1:5173', { waitUntil: 'networkidle' });
await page.waitForTimeout(1500);
await page.locator('[data-testid="hub-rail-industry"]').click();
await page.waitForTimeout(2000);
await page.locator('button, a', { hasText: '地图' }).first().click();
await page.waitForTimeout(3500);
await page.evaluate(() => window.__icMap.jumpTo({ center: [113.72, 34.83], zoom: 8.2 }));
await page.waitForTimeout(2000);
const pt = await page.evaluate(() => {
  const map = window.__icMap;
  const f = (map.queryRenderedFeatures() || []).find((x) => String(x.properties?.name).includes('许继'));
  if (!f) return null;
  const p = map.project(f.geometry.coordinates);
  const box = map.getCanvas().getBoundingClientRect();
  return { x: box.x + p.x, y: box.y + p.y };
});
if (pt) {
  await page.mouse.click(pt.x, pt.y);
} else {
  await page.evaluate(() => window.__icMap.fire('click', {}));
}
await page.waitForTimeout(1800);

// 无「编辑标签 / 暂无标签」，头部为放大 + ×
const railState = await page.evaluate(() => {
  const rail = document.querySelector('.company-detail-rail');
  if (!rail) return { found: false };
  const actions = rail.querySelector('.detail-header-actions');
  return {
    found: true,
    name: rail.querySelector('h2')?.innerText,
    hasTagRow: Boolean(rail.querySelector('.tag-row')),
    hasTagEditor: Boolean(rail.querySelector('.tag-editor')),
    hasEmptyTag: rail.innerText.includes('暂无标签'),
    hasEditTag: rail.innerText.includes('编辑标签'),
    headerButtons: actions
      ? Array.from(actions.querySelectorAll('button')).map((b) => b.textContent.trim() || b.getAttribute('aria-label'))
      : [],
    closeColor: actions ? getComputedStyle(actions.querySelector('.close-detail')).color : '',
  };
});
console.log('rail:', JSON.stringify(railState));
await page.screenshot({ path: 'outputs/marketing-shots/company-detail-rail-header.png' });

// 点击放大
await page.locator('.expand-detail').click();
await page.waitForTimeout(700);
const expanded = await page.evaluate(() => {
  const rail = document.querySelector('.company-detail-rail');
  const layer = document.querySelector('.detail-expand-layer');
  if (!rail || !layer) return { found: false };
  const r = rail.getBoundingClientRect();
  return {
    found: true,
    cls: rail.className,
    rect: { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) },
    centerOffset: {
      x: Math.round(r.x + r.width / 2 - window.innerWidth / 2),
      y: Math.round(r.y + r.height / 2 - window.innerHeight / 2),
    },
    bodyOverflow: getComputedStyle(document.body).overflow,
    layerZ: getComputedStyle(layer).zIndex,
    position: getComputedStyle(rail).position,
    scrollH: rail.querySelector('.company-detail-rail-scroll')?.scrollHeight,
    clientH: rail.querySelector('.company-detail-rail-scroll')?.clientHeight,
    inBody: rail.parentElement === layer,
  };
});
console.log('expanded:', JSON.stringify(expanded));
await page.screenshot({ path: 'outputs/marketing-shots/company-detail-expanded.png' });

// 滚轮可滚动
await page.mouse.move(760, 500);
await page.mouse.wheel(0, 600);
await page.waitForTimeout(500);
const scrolled = await page.evaluate(
  () => document.querySelector('.company-detail-rail-scroll')?.scrollTop || 0,
);
console.log('scrollTop:', scrolled);
await page.screenshot({ path: 'outputs/marketing-shots/company-detail-expanded-scrolled.png' });

// ESC 还原
await page.keyboard.press('Escape');
await page.waitForTimeout(500);
const restored = await page.evaluate(() => ({
  hasLayer: Boolean(document.querySelector('.detail-expand-layer')),
  cls: document.querySelector('.company-detail-rail')?.className,
  bodyOverflow: getComputedStyle(document.body).overflow,
}));
console.log('restored:', JSON.stringify(restored));
await page.screenshot({ path: 'outputs/marketing-shots/company-detail-restored.png' });

// 再放大后点 ×：应清除选中企业
await page.locator('.expand-detail').click();
await page.waitForTimeout(500);
await page.locator('.close-detail').click();
await page.waitForTimeout(600);
console.log(
  'afterClear:',
  JSON.stringify(
    await page.evaluate(() => ({
      rail: Boolean(document.querySelector('.company-detail-rail')),
      layer: Boolean(document.querySelector('.detail-expand-layer')),
    })),
  ),
);
await browser.close();
