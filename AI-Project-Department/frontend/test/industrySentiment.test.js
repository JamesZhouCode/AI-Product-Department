// 算力 / 集成电路舆情快照与三行业统一维度版式的回归单测。
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import { buildSentimentDigest, CATEGORY_META } from '../src/features/report/sentimentModel.js';

const DIMS = CATEGORY_META.filter((meta) => meta.key !== 'capital').map((meta) => meta.label);
const pageSource = readFileSync(
  new URL('../src/features/report/WeeklyReportPage.jsx', import.meta.url),
  'utf8',
);

const INDUSTRIES = [
  { industry: '算力产业', file: 'compute-weekly-sentiment.json', chain: 'compute-chain.json' },
  { industry: '集成电路', file: 'ic-weekly-sentiment.json', chain: 'ic-chain.json' },
];

for (const config of INDUSTRIES) {
  test(`${config.industry} 舆情快照覆盖与储能一致的 8 个维度`, () => {
    const payload = JSON.parse(
      readFileSync(new URL(`../public/data/industries/${config.file}`, import.meta.url), 'utf8'),
    );
    const chain = JSON.parse(
      readFileSync(new URL(`../public/data/industries/${config.chain}`, import.meta.url), 'utf8'),
    );
    assert.equal(payload.industry, config.industry);
    assert.ok(payload.items.length >= 24, '条目数量应够 8 个维度展开');
    assert.ok(payload.sources.length >= 3, '应保留来源清单，供本周研判 lead 按来源统计条数');
    for (const item of payload.items) {
      assert.ok(item.title && item.url && item.category, '每条资讯应有标题、原文链接与维度');
    }
    const digest = buildSentimentDigest(payload, { companies: chain.companies || [] });
    const categoryKeys = new Set(digest.categories.map((row) => row.key));
    for (const key of CATEGORY_META.map((meta) => meta.key)) {
      if (key === 'capital') continue; // 资本运作已并入企业动态
      assert.ok(categoryKeys.has(key), `研判主题分布应包含「${key}」`);
    }
    assert.ok(DIMS.every((label) => pageSource.includes(`label: '${label}'`)));
    assert.ok(!/暂无舆情库|舆情快照未就绪/.test(JSON.stringify(payload)));
  });
}

test('周报按行业加载各自的舆情快照', () => {
  assert.ok(pageSource.includes('SENTIMENT_URL_BY_INDUSTRY'), '应按行业映射舆情快照地址');
  assert.ok(pageSource.includes('useIndustrySentimentData(selectedIndustry, isChainReport)'));
  assert.ok(!pageSource.includes('useStorageSentimentData'));
  for (const config of INDUSTRIES) {
    assert.ok(
      pageSource.includes(`${config.industry}: 'data/industries/${config.file}'`),
      `${config.industry} 应映射到自己的快照文件`,
    );
  }
});
