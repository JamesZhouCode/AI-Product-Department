// 验证：储能每周汇报 —— 口径标签/副标题/统计卡/情绪判断/来源描述的修改生效。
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
// 顶部导航 → 政策与报告 → 每周汇报
const nav = page.locator('button, a', { hasText: '政策与报告' }).first();
if (await nav.count()) { await nav.click(); await page.waitForTimeout(1000); }
const weekly = page.locator('button, a', { hasText: '每周汇报' }).first();
if (await weekly.count()) { await weekly.click(); await page.waitForTimeout(1000); }
// 行业切到储能产业
const headerSelect = page.locator('select').first();
await headerSelect.selectOption({ label: '储能产业' }).catch(() => console.log('WARN: 选择储能产业失败'));
await page.waitForTimeout(3500);

const check = await page.evaluate(() => {
  const text = document.querySelector('.report-page')?.textContent || '';
  const statLabels = [...document.querySelectorAll('.report-stat span')].map((el) => el.textContent);
  const statValues = [...document.querySelectorAll('.report-stat b')].map((el) => el.textContent.trim());
  return {
    hasScopeBadge: text.includes('链口径'),
    hasChainObservation: text.includes('链上观察') || text.includes('大一级环节 /'),
    hasEmotionLabel: text.includes('情绪判断'),
    hasMoodWord: text.includes('情绪中性'),
    hasLongLead: text.includes('本期研判基于') || text.includes('情绪指数'),
    hasShortSource: /国际储能网 17 条、行业检索补充 17 条、中国储能网 11 条/.test(text),
    statLabels,
    statValues,
    headline: document.querySelector('.report-brief-lead h2')?.textContent?.slice(0, 60) || '',
  };
});
console.log(JSON.stringify(check, null, 2));
console.log('errors:', errors.slice(0, 5));
const shot = path.join(outDir, '12-weekly-report-cleaned.png');
await page.screenshot({ path: shot, fullPage: false });
console.log('saved', shot);
await browser.close();
