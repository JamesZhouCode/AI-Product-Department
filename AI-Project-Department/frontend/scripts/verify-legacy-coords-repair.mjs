import { chromium } from 'playwright-core';
const BASE = 'G:/对公经营智能化项目/产业链图谱数据规范化/储能产业链/';
const browser = await chromium.launch({ headless: true, channel: 'msedge' });
const page = await browser.newPage({ viewport: { width: 1720, height: 960 } });
const errors = [];
page.on('pageerror', (e) => errors.push(String(e).slice(0, 180)));
const readCount = () =>
  page.evaluate(() => {
    const m = window.__industryMap;
    const src = m?.getSource?.('companies');
    try {
      return src?._data?.features?.length ?? src?.serialize?.().data?.features?.length ?? -1;
    } catch (e) {
      return -1;
    }
  });
await page.goto('http://127.0.0.1:5173', { waitUntil: 'domcontentloaded' });
await page.waitForTimeout(700);
await page.locator('[data-testid="hub-rail-industry"]').click();
await page.waitForTimeout(1200);
// 1) 真实上传两份 Excel（原件归档进 IndexedDB）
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
await page.locator('.admin-close').click();
await page.waitForTimeout(600);
// 2) 模拟早期存档：清掉 localStorage 存档的 g 字段 + 清掉详情归档里的 location，但保留 IndexedDB 原件归档
await page.evaluate(() => {
  const key = Object.keys(localStorage).find((k) => k.startsWith('baihe-admin-atlas:'));
  const payload = JSON.parse(localStorage.getItem(key));
  (payload.data?.companies || []).forEach((c) => {
    delete c.g;
  });
  localStorage.setItem(key, JSON.stringify(payload));
});
// 清掉 IndexedDB 详情归档里的坐标，模拟"详情已存但无坐标"
await page.evaluate(
  () =>
    new Promise((resolve) => {
      const req = indexedDB.open('baihe-admin-atlas-files', 2);
      req.onsuccess = () => {
        const db = req.result;
        const tx = db.transaction('companyDetails', 'readwrite');
        const store = tx.objectStore('companyDetails');
        const g = store.get('storage');
        g.onsuccess = () => {
          const rec = g.result;
          if (rec?.details)
            Object.values(rec.details).forEach((d) => {
              delete d.location;
              delete d.address;
            });
          store.put(rec);
        };
        tx.oncomplete = () => {
          db.close();
          resolve();
        };
      };
      req.onerror = () => resolve();
    }),
);
// 3) reload，走修复后的 ensureCompanyDetails 从原件补坐标
await page.reload({ waitUntil: 'domcontentloaded' });
await page.waitForTimeout(1000);
await page.waitForTimeout(1500);
const tabCount = await page.locator('button, a', { hasText: '地图拓客' }).count();
if (!tabCount) {
  await page.locator('[data-testid="hub-rail-industry"]').click();
  await page.waitForTimeout(1200);
}
await page.locator('button, a', { hasText: '地图拓客' }).first().click();
await page.waitForTimeout(6000);
const out = {};
out.featureCount = await readCount();
out.hasMarketing = await page.evaluate(() =>
  Boolean(document.querySelector('.map-stage.has-marketing')),
);
out.geoInDetails = await page.evaluate(
  () =>
    new Promise((resolve) => {
      const req = indexedDB.open('baihe-admin-atlas-files', 2);
      req.onsuccess = () => {
        const db = req.result;
        const tx = db.transaction('companyDetails', 'readonly');
        const g = tx.objectStore('companyDetails').get('storage');
        g.onsuccess = () => {
          const rec = g.result;
          const vals = Object.values(rec?.details || {});
          resolve({ total: vals.length, withGeo: vals.filter((d) => d?.location).length });
        };
        tx.oncomplete = () => db.close();
      };
      req.onerror = () => resolve({ error: 'open fail' });
    }),
);
out.errors = errors;
console.log(JSON.stringify(out, null, 2));
await browser.close();
