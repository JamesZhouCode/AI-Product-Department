// 验证：本周研判新版面 —— 旧模块下线、八维度版块、本周总结+主题分布双栏。
import { chromium } from 'playwright-core';
import { mkdirSync } from 'node:fs';
import path from 'node:path';

const outDir = path.resolve(
  path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Z]:)/, '$1')),
  '../outputs/marketing-shots',
);
mkdirSync(outDir, { recursive: true });
const browser = await chromium.launch({ headless: true, channel: 'msedge' });
const page = await browser.newPage({ viewport: { width: 1720, height: 960 } });
const errors = [];
page.on('pageerror', (err) => errors.push('pageerror: ' + err.message));
await page.goto('http://127.0.0.1:5173', { waitUntil: 'networkidle' });
await page.waitForTimeout(1500);
const enter = page.locator('[data-testid="hub-rail-industry"]').first();
if (await enter.count()) { await enter.click(); await page.waitForTimeout(1200); }
const nav = page.locator('button, a', { hasText: '政策与报告' }).first();
if (await nav.count()) { await nav.click(); await page.waitForTimeout(1000); }
const weekly = page.locator('button, a', { hasText: '每周汇报' }).first();
if (await weekly.count()) { await weekly.click(); await page.waitForTimeout(1000); }
await page.locator('select').first().selectOption({ label: '储能产业' }).catch(() => {});
await page.waitForTimeout(3500);

const check = await page.evaluate(() => {
  const text = document.querySelector('.report-page')?.textContent || '';
  const dims = [...document.querySelectorAll('.readout-dimension')].map((el) => ({
    label: el.querySelector('.dimension-head b')?.textContent,
    count: el.querySelector('.dimension-head span')?.textContent,
    summary: el.querySelector('.dimension-summary')?.textContent?.slice(0, 40),
    news: el.querySelectorAll('.news-row').length,
  }));
  const lead = document.querySelector('.readout-top .report-brief-lead h2');
  return {
    removed: {
      digest: text.includes('抓取内容总结'),
      gauge: text.includes('行业情绪指数'),
      chips: text.includes('舆情涉及的链上上市企业'),
      focus: text.includes('重点关注企业'),
      techSignal: text.includes('技术与产品信号'),
      topNews: text.includes('重点舆情'),
    },
    hasThemeBars: Boolean(document.querySelector('.readout-top .theme-list')),
    headlineFontSize: lead ? getComputedStyle(lead).fontSize : null,
    dimensionCount: dims.length,
    dims,
  };
});
console.log(JSON.stringify(check, null, 2));
console.log('errors:', errors.slice(0, 5));
const shot = path.join(outDir, '13-weekly-readout-v2.png');
await page.screenshot({ path: shot });
const panel = await page.locator('.report-readout').boundingBox();
if (panel) {
  await page.screenshot({
    path: path.join(outDir, '13b-readout-panel.png'),
    clip: { x: panel.x, y: Math.max(0, panel.y), width: panel.width, height: Math.min(panel.height, 2400) },
  });
}
console.log('saved', shot);
await browser.close();
