// 验证地图第一行标签改为 5 个占位标签，第二行营销标签不变，点选可高亮且不误过滤企业。
import { chromium } from 'playwright-core';
const EXPECTED = ['上市公司', '行业龙头', '资本市场波动', '参与重大项目', '参与展会'];
const browser = await chromium.launch({ headless: true, channel: 'msedge' });
const page = await browser.newPage({ viewport: { width: 1720, height: 960 } });
const errors = [];
page.on('pageerror', (e) => errors.push(String(e).slice(0, 120)));
await page.goto('http://127.0.0.1:5173', { waitUntil: 'networkidle' });
await page.waitForTimeout(1500);
const enter = page.locator('[data-testid="hub-rail-industry"]').first();
if (await enter.count()) { await enter.click(); await page.waitForTimeout(1200); }
const mapTab = page.locator('button, a', { hasText: '地图' }).first();
if (await mapTab.count()) { await mapTab.click(); await page.waitForTimeout(2000); }
await page.locator('select').first().selectOption({ label: '算力产业' }).catch(() => {});
await page.waitForTimeout(3000);

const row1 = page.locator('.map-tag-strip:not(.marketing-strip)');
const row2 = page.locator('.map-tag-strip.marketing-strip');
const labels1 = await row1.locator('button').allTextContents();
const labels2 = await row2.locator('button').allTextContents();
const match = JSON.stringify(labels1.map((s) => s.trim())) === JSON.stringify(EXPECTED);

// 点选第一个标签，确认高亮且 available（可点）
await row1.locator('button').first().click();
await page.waitForTimeout(600);
const activeCount = await row1.locator('button.active').count();
const firstDisabled = await row1.locator('button').first().isDisabled();

console.log(JSON.stringify({
  row1Match: match,
  row1: labels1.map((s) => s.trim()),
  row2Count: labels2.length,
  row2: labels2.map((s) => s.trim()),
  activeAfterClick: activeCount,
  firstDisabled,
  errors,
}, null, 2));
await browser.close();
