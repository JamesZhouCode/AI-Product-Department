// 功能验证：有营销契机（IPO / 并购重组 / 再融资 / 重大项目）的企业，点位正上方显示带反光的
// 红色感叹号标记。早期那圈绿色柔光 / 脉冲环已按需求移除，这里同时断言两个光晕图层确实不存在，
// 防止旧图层被样式或重建逻辑重新带回。
import { chromium } from 'playwright-core';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

const outDir = path.resolve(
  path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Z]:)/, '$1')),
  '../outputs/marketing-shots',
);
mkdirSync(outDir, { recursive: true });
const browser = await chromium.launch({ headless: true, channel: 'msedge' });
const page = await browser.newPage({ viewport: { width: 1720, height: 960 } });
const errors = [];
page.on('pageerror', (error) => errors.push(String(error)));
page.on('console', (message) => {
  if (message.type() === 'error') errors.push(message.text());
});

await page.goto('http://127.0.0.1:5199', { waitUntil: 'networkidle' });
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
await page
  .locator('select')
  .first()
  .selectOption({ label: '储能产业' })
  .catch(() => {});
await page.waitForTimeout(5000);

const stats = () =>
  page.evaluate(() => {
    const map = window.__icMap;
    if (!map) return null;
    const features = map.querySourceFeatures('companies') || [];
    const names = new Set();
    const opportunityNames = new Set();
    for (const feature of features) {
      const name = feature.properties?.name;
      if (!name) continue;
      names.add(name);
      if (feature.properties?.hasOpportunity === true) opportunityNames.add(name);
    }
    const marks = map.queryRenderedFeatures({ layers: ['company-opportunity-mark'] }) || [];
    const markNames = new Set(marks.map((f) => f.properties?.name).filter(Boolean));
    return {
      companies: names.size,
      hasOpportunity: opportunityNames.size,
      markLayer: Boolean(map.getLayer('company-opportunity-mark')),
      markImage: Boolean(map.hasImage('opportunity-mark')),
      marksRendered: markNames.size,
      markSample: Array.from(markNames).slice(0, 6),
      // 旧光晕/脉冲图层应已彻底移除
      legacyHaloLayer: Boolean(map.getLayer('company-opportunity-halo')),
      legacyPulseLayer: Boolean(map.getLayer('company-opportunity-pulse')),
      styleHasLegacyHalo: (map.getStyle().layers || []).some(
        (layer) =>
          layer.id === 'company-opportunity-halo' || layer.id === 'company-opportunity-pulse',
      ),
      // 层叠：感叹号要压在最顶上（moveLayer 到图层数组末尾 = 最后绘制）
      markOnTop: (map.getStyle().layers || []).at(-1)?.id === 'company-opportunity-mark',
      topLayerIds: (map.getStyle().layers || []).slice(-4).map((layer) => layer.id),
    };
  });

const national = await stats();
await page.screenshot({ path: path.join(outDir, '63-opportunity-national.png') });

// 感叹号反光：MapLibre 的 getImage 不暴露像素，改成统计 updateImage('opportunity-mark')
// 的调用次数 —— 次数持续增长即说明 rAF 在逐帧重绘高光带；再配合连拍三帧比对像素差异。
await page.evaluate(() => {
  const map = window.__icMap;
  if (!map || map.__markPatched) return;
  const original = map.updateImage.bind(map);
  window.__markUpdates = 0;
  map.updateImage = (id, image, options) => {
    if (id === 'opportunity-mark') window.__markUpdates += 1;
    return original(id, image, options);
  };
  map.__markPatched = true;
});
await page.waitForTimeout(1200);
const markUpdates = await page.evaluate(() => window.__markUpdates || 0);
let sheenAnimated = false;

// 放大到长三角看感叹号与点位的叠加效果。
await page.evaluate(() => {
  window.__icMap?.easeTo({ center: [120.6, 31.4], zoom: 10.2, duration: 0 });
});
await page.waitForTimeout(2500);
const zoomed = await stats();
await page.screenshot({ path: path.join(outDir, '64-opportunity-yangtze.png') });
const closeup = await page.evaluate(() => {
  const map = window.__icMap;
  const rect = map.getCanvas().getBoundingClientRect();
  const cx = rect.left + rect.width / 2;
  const cy = rect.top + rect.height / 2;
  const mark = (map.queryRenderedFeatures({ layers: ['company-opportunity-mark'] }) || [])
    .map((f) => {
      const { x, y } = map.project(f.geometry.coordinates);
      return { x: rect.left + x, y: rect.top + y, name: f.properties.name };
    })
    .sort((a, b) => Math.hypot(a.x - cx, a.y - cy) - Math.hypot(b.x - cx, b.y - cy))[0];
  return mark || null;
});
if (closeup) {
  await page.screenshot({
    path: path.join(outDir, '65-opportunity-closeup.png'),
    clip: { x: closeup.x - 70, y: closeup.y - 70, width: 140, height: 140 },
  });
  // 感叹号特写：连拍三帧，反光带位置不同才说明是「扫过」的反光而不是静态高光。
  const markFrames = [];
  for (let i = 0; i < 3; i += 1) {
    const framePath = path.join(outDir, `78-mark-${i}.png`);
    await page.screenshot({
      path: framePath,
      clip: { x: closeup.x - 16, y: closeup.y - 34, width: 32, height: 40 },
    });
    markFrames.push(createHash('md5').update(readFileSync(framePath)).digest('hex'));
    await page.waitForTimeout(340);
  }
  sheenAnimated = markUpdates > 5 && new Set(markFrames).size > 1;
}

const glowRemoved =
  national &&
  !national.legacyHaloLayer &&
  !national.legacyPulseLayer &&
  !national.styleHasLegacyHalo &&
  !zoomed?.legacyHaloLayer &&
  !zoomed?.legacyPulseLayer;

const markOnTop = Boolean(national?.markOnTop) && Boolean(zoomed?.markOnTop);
console.log(
  JSON.stringify(
    { national, zoomed, markUpdates, sheenAnimated, glowRemoved, markOnTop, closeup, errors },
    null,
    2,
  ),
);
await browser.close();
