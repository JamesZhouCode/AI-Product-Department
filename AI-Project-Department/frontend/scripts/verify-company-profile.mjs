// 验证：上传真实 Excel 后，企业详情卡片展示公司简介 / 主营业务 / 实控人 / 高管任职，且刷新后保持。
import { chromium } from 'playwright-core';

const BASE = 'G:/对公经营智能化项目/产业链图谱数据规范化/储能产业链/';
const browser = await chromium.launch({ headless: true, channel: 'msedge' });
const page = await browser.newPage({ viewport: { width: 1720, height: 960 } });
const errors = [];
page.on('pageerror', (error) => errors.push(String(error).slice(0, 180)));
await page.goto('http://127.0.0.1:5173', { waitUntil: 'networkidle' });
await page.waitForTimeout(900);
const enter = async () => {
  const entry = page.locator('[data-testid="hub-rail-industry"]');
  if (await entry.count()) await entry.click();
};
await enter();
await page.waitForTimeout(1400);

await page.locator('[data-testid="admin-entry"]').click();
await page.locator('[data-testid="admin-password"]').fill('112358');
await page.locator('[data-testid="admin-unlock"]').click();
await page
  .locator('[data-testid="admin-excel-file"]')
  .setInputFiles([BASE + '储能__企业信息表_20261127.xlsx', BASE + '储能_企业关系表_20261127.xlsx']);
await page.waitForFunction(
  () => document.querySelector('.admin-success') || document.querySelector('.admin-error'),
  null,
  { timeout: 180000 },
);
const uploadMessage = (await page.locator('.admin-success').allTextContents()).join('|');
await page.locator('.admin-close').click();
await page.waitForTimeout(1600);

const readDetail = async () => {
  const chips = page.locator('.ic-atlas-company-chip');
  const name = (await chips.first().innerText()).trim();
  await chips.first().click();
  await page.waitForTimeout(700);
  const detail = await page.evaluate(() => {
    const card = document.querySelector('[data-testid="company-profile-card"]');
    const field = (key) =>
      document.querySelector(`[data-testid="company-profile-${key}"]`)?.innerText?.trim() || '';
    return {
      visible: Boolean(card),
      headline: card?.innerText?.slice(0, 90).replace(/\n/g, ' ') || '',
      companyProfile: field('companyProfile').slice(0, 90),
      mainBusiness: field('mainBusiness').slice(0, 90),
      actualController: field('actualController').slice(0, 90),
      executives: field('executives').slice(0, 90),
      hasPriority: document.querySelector('.detail-content')?.innerText?.includes('企业拜访优先级'),
    };
  });
  return { name, ...detail };
};

const out = { uploadMessage: uploadMessage.slice(0, 160) };
out.afterUpload = await readDetail();
await page.screenshot({ path: 'outputs/company-profile-uploaded.png' });

// 刷新后从 IndexedDB 补回详情字段。
await page.reload({ waitUntil: 'networkidle' });
await page.waitForTimeout(1000);
await enter();
await page.waitForTimeout(1500);
out.afterReload = await readDetail();

// 模拟早期上传：清掉详情归档，仅保留原件；刷新后应自动从归档 Excel 重建。
await page.evaluate(async () => {
  const db = await new Promise((resolve, reject) => {
    const request = indexedDB.open('baihe-admin-atlas-files', 2);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  await new Promise((resolve, reject) => {
    const transaction = db.transaction('companyDetails', 'readwrite');
    transaction.objectStore('companyDetails').clear();
    transaction.oncomplete = resolve;
    transaction.onerror = () => reject(transaction.error);
  });
  db.close();
});
await page.reload({ waitUntil: 'networkidle' });
await page.waitForTimeout(1000);
await enter();
await page.waitForTimeout(1200);
await page.locator('.ic-atlas-company-chip').first().click();
await page.waitForFunction(
  () => {
    const el = document.querySelector('[data-testid="company-profile-companyProfile"]');
    return el && !el.textContent.includes('待补充');
  },
  null,
  { timeout: 120000 },
);
out.afterMigration = await readDetail();
out.errors = errors;
console.log(JSON.stringify(out, null, 2));
await browser.close();
