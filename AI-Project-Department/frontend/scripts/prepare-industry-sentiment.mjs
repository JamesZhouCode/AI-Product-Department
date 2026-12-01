#!/usr/bin/env node
// 算力 / 集成电路行业舆情快照生成器。
//
// 输入：data-sources/{compute,ic}-sentiment-supplement.json（人工检索整理的真实资讯条目，
// 每条附原文链接与人工复核的维度标签）；链上企业清单用于识别舆情涉及客户。
// 输出：public/data/industries/{compute,ic}-weekly-sentiment.json。
//
// 规范化、分类标签、企业命中、聚合口径全部复用 src/features/report/sentimentModel.js，
// 保证与页面「本周研判」的 8 维度展示完全同口径。
//
// 用法：node scripts/prepare-industry-sentiment.mjs [--dry]

import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  buildSentimentDigest,
  categoryMeta,
  CATEGORY_KEYS,
  dedupeItems,
  matchCompanies,
  normalizeItem,
} from '../src/features/report/sentimentModel.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DRY = process.argv.includes('--dry');

const INDUSTRIES = [
  {
    key: 'compute',
    industry: '算力产业',
    chain: 'compute-chain.json',
    supplement: 'compute-sentiment-supplement.json',
    out: 'compute-weekly-sentiment.json',
  },
  {
    key: 'ic',
    industry: '集成电路',
    chain: 'ic-chain.json',
    supplement: 'ic-sentiment-supplement.json',
    out: 'ic-weekly-sentiment.json',
  },
];

const log = (...args) => console.log('[industry-sentiment]', ...args);

async function readJson(relative) {
  return JSON.parse(await readFile(path.join(ROOT, relative), 'utf8'));
}

for (const config of INDUSTRIES) {
  const supplement = await readJson(`data-sources/${config.supplement}`);
  const chain = await readJson(`public/data/industries/${config.chain}`);
  const companies = chain?.companies || [];

  const normalized = [];
  (supplement.items || []).forEach((raw) => {
    const item = normalizeItem(
      { ...raw, sourceId: raw.sourceId || 'search' },
      { companies },
    );
    if (!item) return;
    // 人工复核的维度标签优先，避免规则词典把跨维度新闻误分到别的维度。
    if (CATEGORY_KEYS.includes(raw.category)) {
      const meta = categoryMeta(raw.category);
      item.category = meta.key;
      item.categoryLabel = meta.label;
    }
    // 企业命中同时看标题与摘要，扩大「舆情涉及产业链上的企业」召回。
    const hits = matchCompanies(`${item.title} ${item.summary}`, companies);
    item.companies = hits.map((hit) => hit.name);
    item.companyHits = hits;
    normalized.push(item);
  });

  const items = dedupeItems(normalized).sort(
    (a, b) =>
      String(b.publishedAt || '').localeCompare(String(a.publishedAt || '')) ||
      (b.impact || 0) - (a.impact || 0),
  );
  if (items.length < 12) {
    log(`${config.industry} 有效条目仅 ${items.length} 条，低于阈值 12，跳过写盘。`);
    process.exitCode = 1;
    continue;
  }

  const sourceMap = new Map();
  items.forEach((item) => {
    if (!sourceMap.has(item.source)) {
      sourceMap.set(item.source, {
        id: item.source,
        name: item.source,
        url: '',
        note: '公开资讯检索整理，附原文链接',
      });
    }
  });

  const payload = {
    schemaVersion: 1,
    industry: config.industry,
    generatedAt: new Date().toISOString(),
    note: supplement.note || '公开资讯检索整理，附原文链接；仅作行业舆情方向参考。',
    rawCount: supplement.items.length,
    sources: [...sourceMap.values()],
    items: items.map(({ order, ...item }) => item),
  };

  const digest = buildSentimentDigest(payload, { companies, topLimit: 6 });
  const counts = CATEGORY_KEYS.map((key) => {
    const label = categoryMeta(key).label;
    return `${label}:${items.filter((item) => item.category === key).length}`;
  }).join(' ');
  log(`${config.industry} ${items.length} 条 | ${counts}`);
  log(`  涉及链上企业 ${digest.companies.length} 家 | 窗口 ${digest.meta.windowLabel}`);

  if (DRY) continue;
  const outPath = path.join(ROOT, 'public/data/industries', config.out);
  await mkdir(path.dirname(outPath), { recursive: true });
  await writeFile(outPath, `${JSON.stringify(payload, null, 1)}\n`, 'utf8');
  log(`已写入 ${path.relative(ROOT, outPath)}`);
}
