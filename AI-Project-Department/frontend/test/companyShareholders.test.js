// 股东信息取数单测：按持股比例降序、最多 10 条、只认「股东 / 股权」且企业端在 to。
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  SHAREHOLDER_LIMIT,
  buildShareholderIndex,
  shareholderEntriesFor,
  shareholderEntriesFromIndex,
} from '../src/features/company/companyShareholders.js';

const ANCHOR = '示例新能源科技股份有限公司';

function relationsFixture() {
  const rows = [];
  // 12 个股东：持股比例乱序，验证排序而不是按原顺序截断。
  for (let i = 1; i <= 12; i += 1) {
    rows.push({
      from: `股东${i}`,
      to: ANCHOR,
      relationType: '股东',
      sharePct: `${i * 3}%`,
      amount: `${i * 100}`,
    });
  }
  // 企业自身对外投资（from=企业）不算本企业股东。
  rows.push({ from: ANCHOR, to: '被投企业A', relationType: '股东', sharePct: '60%' });
  // 非股东类关系不参与。
  rows.push({ from: '客户A', to: ANCHOR, relationType: '客户' });
  // 股权类口径同样计入（默认分片数据的十大股东明细）。
  rows.push({ from: '股权股东', to: ANCHOR, relationType: '股权', sharePct: '50%' });
  return rows;
}

test('股东信息：按持股比例降序，最多 10 条', () => {
  const rows = shareholderEntriesFor({ name: ANCHOR }, relationsFixture());
  assert.equal(rows.length, SHAREHOLDER_LIMIT);
  const pcts = rows.map((row) => Number(String(row.sharePct).replace('%', '')));
  assert.deepEqual(
    pcts,
    [...pcts].sort((a, b) => b - a),
  );
  // 最高的两个应为 50%（股权）与 36%（股东12）。
  assert.equal(rows[0].name, '股权股东');
  assert.equal(rows[1].name, '股东12');
  // 自己投出去的（被投企业A）不能混进来。
  assert.ok(!rows.some((row) => row.name === '被投企业A'));
});

test('股东索引：一次遍历建索引，结果与逐条扫描一致', () => {
  const relations = relationsFixture();
  const index = buildShareholderIndex(relations);
  const viaIndex = shareholderEntriesFromIndex({ name: ANCHOR }, index);
  const viaScan = shareholderEntriesFor({ name: ANCHOR }, relations);
  assert.deepEqual(viaIndex, viaScan);
  // 索引只收「股东 / 股权」关系。
  assert.equal(index.get(ANCHOR).length, 13);
  assert.equal(shareholderEntriesFromIndex({ name: '不存在的企业' }, index).length, 0);
});
