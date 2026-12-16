import assert from 'node:assert/strict';
import test from 'node:test';
import {
  headingLevelOf,
  normalizeHeading,
  pageLinesFromItems,
  parseReportPages,
} from '../src/features/analysis/reportPdfParser.js';

test('PDF 文本项按坐标拼行，列间隙用 | 分隔', () => {
  const items = [
    { str: '表1-1', transform: [1, 0, 0, 1, 60, 700], width: 30 },
    { str: '核心结论', transform: [1, 0, 0, 1, 120, 700], width: 50 },
    { str: '正文第一行', transform: [1, 0, 0, 1, 60, 680], width: 80 },
    { str: '续行', transform: [1, 0, 0, 1, 60, 660], width: 80 },
  ];
  const lines = pageLinesFromItems(items);
  assert.equal(lines.length, 3);
  assert.ok(lines[0].includes('表1-1'));
  assert.ok(lines[0].includes('|'));
  assert.equal(lines[1], '正文第一行');
});

test('标题级别识别：篇 / 章 / 节 / 小节', () => {
  assert.equal(headingLevelOf('第一篇 整体分析'), 1);
  assert.equal(headingLevelOf('一、行业研究综述'), 2);
  assert.equal(headingLevelOf('摘要'), 2);
  assert.equal(headingLevelOf('附录：数据说明与免责声明'), 2);
  assert.equal(headingLevelOf('附表1 战略白名单（59户）'), 2);
  assert.equal(headingLevelOf('1.1 研究背景与意义'), 3);
  assert.equal(headingLevelOf('1.1.1 研究背景'), 4);
  assert.equal(headingLevelOf('2026年储能行业保持增长。'), 0);
  assert.equal(headingLevelOf('0.355.80.35'), 0);
  assert.equal(normalizeHeading(' 储能 产业 '), '储能产业');
});

test('解析封面 / 目录 / 正文：生成篇章节段落并剔除页眉页码', () => {
  const pages = [
    ['中国新型储能行业研究报告', '——商业银行授信视角', '对公业务行业研究 · 内部研究资料', '2026.09'],
    ['中国新型储能行业研究报告——商业银行授信视角', '目录', '第一篇整体分析4', '摘要4', '一、行业研究综述5', '1.1 研究背景与意义5', '1.2 产业发展现状6', '二、储能产业链分析7', '第二篇细分领域分析8'],
    ['中国新型储能行业研究报告——商业银行授信视角', '第一篇 整体分析'],
    ['中国新型储能行业研究报告——商业银行授信视角', '摘要', '本报告面向商业银行授信视角，系统研究储能行业。', '一、行业研究综述', '1.1 研究背景与意义', '1.1.1 研究背景', '在双碳目标背景下，储能装机持续增长。', '风电光伏的波动性决定了储能是', '新型电力系统的必选项。', '数据来源：行业协会公开资料。', '4'],
    ['中国新型储能行业研究报告——商业银行授信视角', '第二篇 细分领域分析', '一、上游专题', '上游材料价格波动明显。', '5'],
  ];
  const parsed = parseReportPages(pages, { fileName: '储能行业_行研报告_20261216.pdf' });
  assert.equal(parsed.meta.title, '中国新型储能行业研究报告');
  assert.equal(parsed.meta.subtitle, '——商业银行授信视角');
  assert.equal(parsed.meta.date, '2026.09');
  assert.equal(parsed.meta.pages, 5);
  assert.equal(parsed.parts.length, 2);
  assert.equal(parsed.parts[0].no, '第一篇');
  assert.equal(parsed.parts[0].name, '整体分析');
  const titles = parsed.parts[0].chapters.map((chapter) => chapter.title);
  assert.ok(titles.includes('摘要'));
  assert.ok(titles.includes('一、行业研究综述'));
  const chapter = parsed.parts[0].chapters.find((item) => item.title === '一、行业研究综述');
  const section = chapter.sections.find((item) => item.title === '1.1 研究背景与意义');
  const sub = section.subsections[0];
  assert.equal(sub.title, '1.1.1 研究背景');
  // 折行拼回同一段；来源说明单独成段；页码 / 页眉已剔除。
  const texts = sub.blocks.map((block) => block.text);
  assert.ok(texts.some((text) => text.includes('风电光伏的波动性决定了储能是新型电力系统的必选项。')));
  assert.ok(texts.some((text) => text.includes('数据来源：行业协会公开资料。')));
  assert.ok(!texts.some((text) => text.includes('中国新型储能行业研究报告——商业银行授信视角')));
  assert.ok(!texts.some((text) => /^\d$/.test(text)));
  assert.equal(parsed.parts[1].chapters[0].title, '一、上游专题');
});

test('没有任何结构时兜底为单篇单章正文', () => {
  const parsed = parseReportPages([['标题'], ['纯文本内容，没有任何章节编号。']], {
    fileName: 'report.pdf',
  });
  assert.equal(parsed.parts.length, 1);
  assert.equal(parsed.parts[0].chapters.length, 1);
  assert.ok(parsed.parts[0].chapters[0].blocks.some((block) => block.text.includes('纯文本内容')));
});
