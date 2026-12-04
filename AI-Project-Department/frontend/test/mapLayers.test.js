// 图层登记契约：新增一个企业图层时，容易漏掉「聚合模式切换时整批重建」或「点击命中」
// 列表，导致切产业后图层消失、或点图标选不中企业。这里把营销契机标记的登记固定下来。
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  COMPANY_INTERACTIVE_MAP_LAYERS,
  COMPANY_SOURCE_LAYER_IDS,
  CURSOR_MAP_LAYERS,
  INTERACTIVE_MAP_LAYERS,
  MAP_LAYER_IDS,
} from '../src/features/map/mapLayers.js';
import { readFileSync } from 'node:fs';

test('营销契机标记：图层 id 挂在 companies 源上并有独立样式 id', () => {
  assert.equal(MAP_LAYER_IDS.companyOpportunityMark, 'company-opportunity-mark');
  assert.equal(
    Object.values(MAP_LAYER_IDS).filter((id) => id === 'company-opportunity-mark').length,
    1,
    '图层 id 不能和其他图层重名',
  );
});

test('营销契机标记：聚合模式切换时随企业图层一起重建', () => {
  assert.ok(COMPANY_SOURCE_LAYER_IDS.includes(MAP_LAYER_IDS.companyOpportunityMark));
});

test('营销契机标记：可点击选中企业，鼠标移上去是手型', () => {
  assert.ok(INTERACTIVE_MAP_LAYERS.includes(MAP_LAYER_IDS.companyOpportunityMark));
  assert.ok(COMPANY_INTERACTIVE_MAP_LAYERS.includes(MAP_LAYER_IDS.companyOpportunityMark));
  const cursor = CURSOR_MAP_LAYERS.find(([id]) => id === MAP_LAYER_IDS.companyOpportunityMark);
  assert.deepEqual(cursor, [MAP_LAYER_IDS.companyOpportunityMark, 'pointer']);
});

// 样式模块依赖 Vite 的 import.meta.env，Node 里跑不起来，所以直接读源码断言「定义顺序」。
// 这个顺序就是绘制顺序（后定义者在前），标记必须在 companyLayerDefs 的最后一个。
function companyLayerDefIds() {
  const source = readFileSync(new URL('../src/mapStyle.js', import.meta.url), 'utf8');
  const start = source.indexOf('export function companyLayerDefs');
  const end = source.indexOf('export function buildMapStyle');
  const body = source.slice(start, end > start ? end : undefined);
  return [...body.matchAll(/id: MAP_LAYER_IDS\.(\w+)/g)].map((match) => match[1]);
}

test('营销契机标记：图层定义排在企业图层最后 = 压住点位 / 标注 / 旗子 / 徽标', () => {
  const ids = companyLayerDefIds();
  assert.ok(ids.length >= 10, `解析到的企业图层偏少（${ids.length}），源码结构可能变了`);
  assert.equal(
    ids.at(-1),
    'companyOpportunityMark',
    '标记必须是企业图层里最后定义的一个（后定义者绘制在上）',
  );
  assert.ok(ids.indexOf('companyLabel') < ids.indexOf('companyOpportunityMark'));
  assert.equal(
    COMPANY_SOURCE_LAYER_IDS.at(-1),
    MAP_LAYER_IDS.companyOpportunityMark,
    '重建顺序也要把它放最后，否则聚合模式切换后会掉到气泡下面',
  );
});

test('营销契机：只留标记图层，旧的光晕 / 脉冲图层不再登记', () => {
  const ids = Object.values(MAP_LAYER_IDS);
  assert.ok(!ids.includes('company-opportunity-halo'), '光晕图层应已移除');
  assert.ok(!ids.includes('company-opportunity-pulse'), '脉冲图层应已移除');
  assert.ok(!COMPANY_SOURCE_LAYER_IDS.some((id) => id.startsWith('company-opportunity-h')));
  assert.ok(!COMPANY_SOURCE_LAYER_IDS.some((id) => id.startsWith('company-opportunity-p')));
});
