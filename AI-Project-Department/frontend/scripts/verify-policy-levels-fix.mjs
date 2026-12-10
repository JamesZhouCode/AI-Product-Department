// 验证 02 区域监管层级整改：储能保留 r3/r4；算力/集成电路 02 层消失，错放归位。
import { chromium } from 'playwright-core';

const BASE = 'http://127.0.0.1:5174';
const browser = await chromium.launch({ headless: true, channel: 'msedge' });
const page = await browser.newPage({ viewport: { width: 1720, height: 960 } });
const errors = [];
page.on('pageerror', (e) => errors.push(String(e).slice(0, 160)));

async function clickText(text, wait = 500) {
  const el = page.locator('button, a, [role="tab"], [role="button"]', { hasText: text }).first();
  if (await el.count()) { await el.click(); await page.waitForTimeout(wait); return true; }
  return false;
}

await page.goto(BASE, { waitUntil: 'networkidle' });
await page.waitForTimeout(800);
await clickText('产业链', 1000);          // 落地页 → 工作空间
await clickText('政策与报告', 700);        // 二级页签
await clickText('政策分析', 700);          // 三级页签

const results = {};
for (const industry of ['储能产业', '算力产业', '集成电路']) {
  const sel = page.locator('select').first();
  if (await sel.count()) {
    await sel.selectOption({ label: industry }).catch(() => {});
    await page.waitForTimeout(700);
  }
  const info = await page.evaluate(() => ({
    groups: [...document.querySelectorAll('.pn-level-head > b')].map((e) => e.textContent.trim()),
    cards: [...document.querySelectorAll('.pn-policy-card')].map((c) => ({
      title: c.querySelector('.pn-policy-main b')?.textContent.trim() || '',
      meta: c.querySelector('.pn-policy-meta')?.textContent.trim() || '',
    })),
    total: document.querySelector('.pn-canvas-metrics b')?.textContent.trim() || '',
  }));
  results[industry] = info;
  console.log(`\n=== ${industry} ===`);
  console.log('groups:', info.groups.join(' | '));
  console.log('cards:', info.cards.length, '| total metric:', info.total);
}

console.log('\n=== assertions ===');
function assert(name, ok) {
  console.log((ok ? 'PASS ' : 'FAIL ') + name);
  if (!ok) process.exitCode = 1;
}
const storage = results['储能产业'];
const compute = results['算力产业'];
const ic = results['集成电路'];

assert('进入政策分析页', storage.groups.length > 0);
assert('储能保留 02 区域监管细则', storage.groups.some((g) => g.includes('区域监管细则')));
assert('算力有 02 区域监管细则（C26 复用长三角创新联合体规则）', compute.groups.some((g) => g.includes('区域监管细则')));
assert('集成电路有 02 区域监管细则（R04）', ic.groups.some((g) => g.includes('区域监管细则')));

const icTitles = ic.cards.map((c) => c.title);
const computeTitles = compute.cards.map((c) => c.title);
assert('节能审查/环评/危废出现在集成电路国家顶层', ['固定资产投资项目节能审查办法', '建设项目环境影响评价分类管理名录', '危险废物转移管理办法'].every((t) => icTitles.some((x) => x.includes(t))));
assert('数据中心健康意见出现在算力省市配套', computeTitles.some((t) => t.includes('数据中心健康有序发展')));

// 集成电路层内核对：节能审查应在 01 组，不在 02；02 组已不存在
const icGroups = await page.evaluate(() => [...document.querySelectorAll('.pn-level-group')].map((g) => ({
  head: g.querySelector('.pn-level-head > b')?.textContent.trim(),
  titles: [...g.querySelectorAll('.pn-policy-main b')].map((e) => e.textContent.trim()),
})));
for (const g of icGroups) {
  if (g.head?.includes('国家顶层')) {
    assert('节能审查位于集成电路 01 组', g.titles.some((t) => t.includes('节能审查')));
  }
  if (g.head?.includes('区域监管')) {
    assert('长三角创新联合体指引在集成电路 02 组', g.titles.some((t) => t.includes('创新联合体')));
  }
}

// 算力 02 层内核对 C26
await page.locator('select').first().selectOption({ label: '算力产业' }).catch(() => {});
await page.waitForTimeout(600);
const calcGroups = await page.evaluate(() => [...document.querySelectorAll('.pn-level-group')].map((g) => ({
  head: g.querySelector('.pn-level-head > b')?.textContent.trim(),
  titles: [...g.querySelectorAll('.pn-policy-main b')].map((e) => e.textContent.trim()),
})));
for (const g of calcGroups) {
  if (g.head?.includes('区域监管')) {
    assert('长三角创新联合体指引在算力 02 组（C26）', g.titles.some((t) => t.includes('创新联合体')));
  }
}

// 原文 PDF 可达
const pdfResp = await page.request.get(`${BASE}/policies/${encodeURIComponent('集成电路区域监管_R04_长三角创新联合体建设指引.pdf')}`);
const pdfBuf = await pdfResp.body();
assert('R04 原文 PDF 可访问且为真 PDF', pdfResp.ok() && pdfBuf.slice(0, 5).toString() === '%PDF-');

console.log('pageerrors:', errors.length ? errors.join(' | ') : 'none');
if (errors.length) process.exitCode = 1;
await browser.close();
