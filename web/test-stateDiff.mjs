#!/usr/bin/env node
/**
 * 状态去重纯函数自测：等价判定与拖动坐标应用规则（两位小数舍入、无效项过滤、净变化才返回新表）。
 * 运行：node web/test-stateDiff.mjs
 */
import assert from 'node:assert/strict';
import {
  afterViewportSave,
  sameSelection,
  sameValueList,
  samePositionMap,
  sameEdgeBends,
  sanitizeSelectionForDoc,
  applyPositionChanges,
} from './src/utils/stateDiff.js';

let passed = 0;
function test(name, fn) {
  fn();
  passed += 1;
  console.log(`  ✓ ${name}`);
}

test('平移、缩放静默保存；与正文保存交错时不提前报成功', () => {
  for (const state of ['idle', 'saved', 'saving', 'error']) {
    assert.equal(afterViewportSave(state, true), state);
  }
});

test('视角失败可提示和恢复，不能覆盖或清除正文错误', () => {
  const failed = afterViewportSave('saved', false);
  assert.equal(failed, 'viewport-error');
  assert.equal(afterViewportSave(failed, false), failed);
  assert.equal(afterViewportSave(failed, true), 'saved');
  assert.equal(afterViewportSave('error', false), 'error');
});

test('sameSelection：null、同值不同引用、不同 type/id', () => {
  assert.equal(sameSelection(null, null), true);
  assert.equal(sameSelection({ type: 'node', id: 'n1' }, { type: 'node', id: 'n1' }), true);
  assert.equal(sameSelection({ type: 'node', id: 'n1' }, { type: 'edge', id: 'n1' }), false);
  assert.equal(sameSelection({ type: 'node', id: 'n1' }, { type: 'node', id: 'n2' }), false);
  assert.equal(sameSelection(null, { type: 'node', id: 'n1' }), false);
});

test('sanitizeSelectionForDoc：保留仍存在的选区，节点/连线被删则清空', () => {
  const doc = { nodes: [{ id: 'n1' }], edges: [{ id: 'n1->n2' }] };
  const nodeSel = { type: 'node', id: 'n1' };
  const edgeSel = { type: 'edge', id: 'n1->n2' };
  assert.equal(sanitizeSelectionForDoc(nodeSel, doc), nodeSel);
  assert.equal(sanitizeSelectionForDoc(edgeSel, doc), edgeSel);
  assert.equal(sanitizeSelectionForDoc({ type: 'node', id: 'n9' }, doc), null);
  assert.equal(sanitizeSelectionForDoc({ type: 'edge', id: 'n1->n9' }, doc), null);
  assert.equal(sanitizeSelectionForDoc(null, doc), null);
});

test('sameValueList：顺序敏感、长度敏感、非数组安全', () => {
  assert.equal(sameValueList([], []), true);
  assert.equal(sameValueList(['n1', 'n2'], ['n1', 'n2']), true);
  assert.equal(sameValueList(['n1', 'n2'], ['n2', 'n1']), false);
  assert.equal(sameValueList(['n1'], ['n1', 'n2']), false);
  assert.equal(sameValueList([], null), false);
  assert.equal(sameValueList(['a'], 'a'), false);
});

test('samePositionMap：与键顺序无关，值严格比较', () => {
  assert.equal(samePositionMap({ a: { x: 1, y: 2 }, b: { x: 3, y: 4 } }, { b: { x: 3, y: 4 }, a: { x: 1, y: 2 } }), true);
  assert.equal(samePositionMap({ a: { x: 1, y: 2 } }, { a: { x: 1, y: 2.01 } }), false);
  assert.equal(samePositionMap({ a: { x: 1, y: 2 } }, { a: { x: 1, y: 2 }, b: { x: 0, y: 0 } }), false);
  assert.equal(samePositionMap(null, {}), true);
});

test('sameEdgeBends：与键顺序无关，值严格比较', () => {
  assert.equal(sameEdgeBends({ e1: { dx: 1, dy: -2 } }, { e1: { dx: 1, dy: -2 } }), true);
  assert.equal(sameEdgeBends({ e1: { dx: 1, dy: -2 } }, { e1: { dx: 1, dy: -2.01 } }), false);
  assert.equal(sameEdgeBends({}, null), true);
  assert.equal(sameEdgeBends({ e1: { dx: 1, dy: 2 } }, {}), false);
});

test('applyPositionChanges：无变化 / 亚像素舍入相同 / 无效项 → null', () => {
  const positions = { n1: { x: 10, y: 20 }, n2: { x: 30, y: 40 } };
  assert.equal(applyPositionChanges(positions, []), null);
  assert.equal(applyPositionChanges(positions, [{ type: 'position', id: 'n1', position: { x: 10.004, y: 20.004 } }]), null);
  assert.equal(applyPositionChanges(positions, [{ type: 'position', id: 'n1', position: { x: NaN, y: 1 } }]), null);
  assert.equal(applyPositionChanges(positions, [{ type: 'dimensions', id: 'n1', position: { x: 99, y: 99 } }]), null);
  assert.equal(applyPositionChanges(positions, [null, { type: 'position', id: 'n1', position: { x: '5', y: 6 } }]), null);
});

test('applyPositionChanges：真实位移保留两位小数、只拷贝一次且不改原表', () => {
  const positions = { n1: { x: 10, y: 20 }, n2: { x: 30, y: 40 } };
  const next = applyPositionChanges(positions, [
    { type: 'position', id: 'n1', position: { x: 10.126, y: 20.124 } },
    { type: 'position', id: 'n2', position: { x: 30, y: 40 } },
    { type: 'dimensions', id: 'n2', position: { x: 999, y: 999 } },
  ]);
  assert.deepEqual(next, { n1: { x: 10.13, y: 20.12 }, n2: { x: 30, y: 40 } });
  assert.deepEqual(positions, { n1: { x: 10, y: 20 }, n2: { x: 30, y: 40 } });
  assert.notEqual(next, positions);
});

test('applyPositionChanges：同一节点多次变更以最后一次为准；净结果回到原点返回 null', () => {
  const positions = { n1: { x: 10, y: 20 } };
  const moved = applyPositionChanges(positions, [
    { type: 'position', id: 'n1', position: { x: 15, y: 25 } },
    { type: 'position', id: 'n1', position: { x: 18, y: 28 } },
  ]);
  assert.deepEqual(moved, { n1: { x: 18, y: 28 } });
  const back = applyPositionChanges(positions, [
    { type: 'position', id: 'n1', position: { x: 15, y: 25 } },
    { type: 'position', id: 'n1', position: { x: 10, y: 20 } },
  ]);
  assert.equal(back, null);
});

test('applyPositionChanges：新节点坐标可写入，未列出节点保持不变', () => {
  const positions = { n1: { x: 10, y: 20 } };
  const next = applyPositionChanges(positions, [{ type: 'position', id: 'n9', position: { x: 5.5, y: 6.5 } }]);
  assert.deepEqual(next, { n1: { x: 10, y: 20 }, n9: { x: 5.5, y: 6.5 } });
  // 空坐标表也可用
  assert.deepEqual(applyPositionChanges({}, [{ type: 'position', id: 'n1', position: { x: 1, y: 2 } }]), { n1: { x: 1, y: 2 } });
});

console.log(`\n状态去重自测通过：${passed} 项`);
