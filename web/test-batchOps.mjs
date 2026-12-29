#!/usr/bin/env node
/**
 * 多选批量操作纯函数自测：批量改色 / 批量改形态 / 对齐 / 均匀整理
 * 运行：node web/test-batchOps.mjs
 */
import assert from 'node:assert/strict';
import {
  planBatchNodeColor,
  planBatchNodeForm,
  computeBatchAlignment,
} from './src/utils/batchOps.js';
import { readCardColor, readFormMarker } from './src/utils/cardTypes.js';

let passed = 0;
const failures = [];
function test(name, fn) {
  try {
    fn();
    passed += 1;
  } catch (err) {
    failures.push({ name, err });
    console.error(`  ✗ ${name}\n    ${err && err.message}`);
  }
}

test('批量改色：只动选中卡片，未选中保持原对象；已有颜色原位替换', () => {
  const nodes = [
    { id: 'a', tags: ['普通'] },
    { id: 'b', tags: ['颜色:藕紫', '尾'] },
    { id: 'c', tags: ['颜色:青灰'] },
  ];
  const { nodes: next, changed } = planBatchNodeColor(nodes, ['a', 'b'], 'pine');
  assert.equal(changed, true);
  assert.deepEqual(next[0].tags, ['普通', '颜色:松绿']);
  assert.deepEqual(next[1].tags, ['颜色:松绿', '尾']);
  assert.equal(next[2], nodes[2]);
  assert.equal(readCardColor(next[0].tags).key, 'pine');
  assert.equal(readCardColor(next[1].tags).key, 'pine');
});

test('批量改色：default/auto 移除选中卡片颜色标记并保留其它标签', () => {
  const nodes = [
    { id: 'a', tags: ['普通', '颜色:松绿', '尾'] },
    { id: 'b', tags: ['颜色:藕紫'] },
  ];
  const res = planBatchNodeColor(nodes, ['a'], 'default');
  assert.equal(res.changed, true);
  assert.deepEqual(res.nodes[0].tags, ['普通', '尾']);
  assert.deepEqual(res.nodes[1].tags, ['颜色:藕紫']);
  assert.equal(readCardColor(res.nodes[0].tags).key, null);
});

test('批量改色：未知颜色键不产生改动', () => {
  const nodes = [{ id: 'a', tags: ['普通'] }];
  const res = planBatchNodeColor(nodes, ['a'], 'neon');
  assert.equal(res.changed, false);
  assert.equal(res.nodes, nodes);
});

test('批量改形态：选中卡片写回形态标记，其它卡片原样保留', () => {
  const nodes = [
    { id: 'a', tags: ['x', '形态:任务'] },
    { id: 'b', tags: [] },
    { id: 'c', tags: ['形态:对照'] },
  ];
  const { nodes: next, changed } = planBatchNodeForm(nodes, ['a', 'b'], 'question');
  assert.equal(changed, true);
  assert.deepEqual(next[0].tags, ['x', '形态:问题']);
  assert.deepEqual(next[1].tags, ['形态:问题']);
  assert.equal(readFormMarker(next[0].tags).marker, 'question');
  assert.equal(readFormMarker(next[1].tags).marker, 'question');
  assert.equal(next[2], nodes[2]);
});

test('批量改形态：auto 移除选中卡片形态标记；未知形态不产生改动', () => {
  const nodes = [{ id: 'a', tags: ['普通', '形态:想法', '尾'] }];
  const removed = planBatchNodeForm(nodes, ['a'], 'auto');
  assert.equal(removed.changed, true);
  assert.deepEqual(removed.nodes[0].tags, ['普通', '尾']);
  const invalid = planBatchNodeForm(nodes, ['a'], 'bogus');
  assert.equal(invalid.changed, false);
});

test('对齐：left 只对齐选中卡片左边，top 只对齐顶边', () => {
  const positions = {
    a: { x: 100, y: 50 },
    b: { x: 200, y: 120 },
    c: { x: 320, y: 80 },
    z: { x: 999, y: 999 },
  };
  const sizes = { a: { width: 100, height: 60 }, b: { width: 100, height: 60 }, c: { width: 100, height: 60 } };
  const left = computeBatchAlignment({ ids: ['a', 'b', 'c'], positions, sizes, mode: 'left' });
  assert.equal(left.positions.a.x, 100);
  assert.equal(left.positions.b.x, 100);
  assert.equal(left.positions.c.x, 100);
  assert.equal(left.positions.b.y, 120);
  assert.deepEqual(left.positions.z, positions.z);
  assert.deepEqual(left.changedIds.sort(), ['b', 'c']);

  const top = computeBatchAlignment({ ids: ['a', 'b', 'c'], positions, sizes, mode: 'top' });
  assert.equal(top.positions.b.y, 50);
  assert.equal(top.positions.c.y, 50);
  assert.equal(top.positions.b.x, 200);
});

test('均匀整理：LR 沿 x 保持首尾边界与交叉轴坐标，按真实宽度等距分布', () => {
  const positions = { a: { x: 0, y: 10 }, b: { x: 150, y: 30 }, c: { x: 400, y: 50 } };
  const sizes = { a: { width: 100, height: 60 }, b: { width: 80, height: 60 }, c: { width: 60, height: 60 } };
  const res = computeBatchAlignment({ ids: ['c', 'a', 'b'], positions, sizes, mode: 'distribute', direction: 'LR' });
  assert.equal(res.positions.a.x, 0);
  assert.equal(res.positions.b.x, 210);
  assert.equal(res.positions.c.x, 400);
  assert.equal(res.positions.a.y, 10);
  assert.equal(res.positions.b.y, 30);
  assert.equal(res.positions.c.y, 50);
});

test('均匀整理：TB 沿 y 等距分布，x 保持不变', () => {
  const positions = { a: { x: 10, y: 0 }, b: { x: 20, y: 200 }, c: { x: 30, y: 500 } };
  const sizes = { a: { width: 60, height: 100 }, b: { width: 60, height: 60 }, c: { width: 60, height: 80 } };
  const res = computeBatchAlignment({ ids: ['a', 'b', 'c'], positions, sizes, mode: 'distribute', direction: 'TB' });
  assert.equal(res.positions.a.y, 0);
  assert.equal(res.positions.b.y, 270);
  assert.equal(res.positions.c.y, 500);
  assert.equal(res.positions.a.x, 10);
  assert.equal(res.positions.b.x, 20);
  assert.equal(res.positions.c.x, 30);
});

test('对齐后磁斥求解：同列卡片间距保持 REPULSION_GAP=24 且互不重叠', () => {
  const positions = { a: { x: 100, y: 100 }, b: { x: 420, y: 110 }, c: { x: 740, y: 120 }, z: { x: 1100, y: 500 } };
  const sizes = { a: { width: 232, height: 88 }, b: { width: 232, height: 88 }, c: { width: 232, height: 88 }, z: { width: 232, height: 88 } };
  const res = computeBatchAlignment({ ids: ['a', 'b', 'c'], positions, sizes, mode: 'left', overlapGap: 24 });
  assert.equal(res.positions.a.x, 100);
  assert.equal(res.positions.b.x, 100);
  assert.equal(res.positions.c.x, 100);
  const gapAB = res.positions.b.y - (res.positions.a.y + sizes.a.height);
  const gapBC = res.positions.c.y - (res.positions.b.y + sizes.b.height);
  assert.ok(gapAB >= 24 && gapAB <= 24.05, `AB 净距应约为 24，实际 ${gapAB}`);
  assert.ok(gapBC >= 24 && gapBC <= 24.05, `BC 净距应约为 24，实际 ${gapBC}`);
  assert.deepEqual(res.positions.z, { x: 1100, y: 500 });
});

test('边界：少于两张或未知模式返回 null；已经对齐时 changedIds 为空', () => {
  const positions = { a: { x: 10, y: 10 }, b: { x: 10, y: 90 } };
  const sizes = { a: { width: 80, height: 50 }, b: { width: 80, height: 50 } };
  assert.equal(computeBatchAlignment({ ids: ['a'], positions, sizes, mode: 'left' }), null);
  assert.equal(computeBatchAlignment({ ids: ['a', 'b'], positions, sizes, mode: 'weird' }), null);
  const res = computeBatchAlignment({ ids: ['a', 'b'], positions, sizes, mode: 'left' });
  assert.deepEqual(res.changedIds, []);
});

if (failures.length) {
  console.error(`\n${failures.length} 个用例失败，通过 ${passed} 个`);
  process.exit(1);
}
console.log(`test-batchOps 通过：${passed} 个用例全部通过`);
