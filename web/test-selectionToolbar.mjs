#!/usr/bin/env node
/**
 * 卡面选区格式条定位纯函数自测
 * 运行：node web/test-selectionToolbar.mjs
 */
import assert from 'node:assert/strict';
import { computeSelectionToolbarPosition } from './src/utils/selectionToolbar.js';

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

const BASE = {
  toolbarWidth: 245,
  toolbarHeight: 37,
  viewportWidth: 1458,
  viewportHeight: 870,
  safeTop: 66,
  safeBottom: 803,
};

test('有空间时优先放整卡顶部外 8px，水平居中于整卡', () => {
  const cardRect = { left: 100, top: 130, width: 255, height: 276 };
  const editRect = { left: 124, top: 224, width: 305, height: 117 };
  const pos = computeSelectionToolbarPosition({ ...BASE, cardRect, editRect });
  assert.equal(pos.anchor, 'card');
  assert.equal(pos.placement, 'top');
  assert.equal(pos.top, 130 - 37 - 8);
  assert.equal(pos.left, 105);
});

test('贴顶放不下整卡顶部时回退到编辑区下方 8px', () => {
  const cardRect = { left: 100, top: 80, width: 255, height: 276 };
  const editRect = { left: 124, top: 174, width: 305, height: 117 };
  const pos = computeSelectionToolbarPosition({ ...BASE, cardRect, editRect });
  assert.equal(pos.anchor, 'edit');
  assert.equal(pos.placement, 'bottom');
  assert.equal(pos.top, 174 + 117 + 8);
  assert.equal(pos.left, 154);
});

test('下方也装不下时取编辑区上方 8px，不遮挡编辑区', () => {
  const cardRect = { left: 100, top: 30, width: 255, height: 800 };
  const editRect = { left: 124, top: 120, width: 305, height: 700 };
  const pos = computeSelectionToolbarPosition({ ...BASE, cardRect, editRect });
  assert.equal(pos.anchor, 'edit');
  assert.equal(pos.placement, 'top');
  assert.equal(pos.top, 120 - 37 - 8);
});

test('长卡上下都装不下时走侧边退路，仍留 8px 且不压编辑区', () => {
  const cardRect = { left: 100, top: 10, width: 305, height: 830 };
  const editRect = { left: 124, top: 80, width: 305, height: 740 };
  const pos = computeSelectionToolbarPosition({
    ...BASE,
    cardRect,
    editRect,
    safeTop: 66,
    safeBottom: 803,
  });
  assert.equal(pos.anchor, 'edit');
  assert.ok(pos.placement === 'right' || pos.placement === 'left');
  assert.ok(pos.left >= editRect.left + editRect.width + 8 || pos.left + 245 <= editRect.left - 8);
  assert.ok(pos.top >= 66 && pos.top + 37 <= 803);
});

test('窄屏 390：贴顶回退到编辑区下方且不横向溢出', () => {
  const pos = computeSelectionToolbarPosition({
    cardRect: { left: 15, top: 80, width: 232, height: 320 },
    editRect: { left: 15, top: 130, width: 305, height: 200 },
    toolbarWidth: 245,
    toolbarHeight: 37,
    viewportWidth: 390,
    viewportHeight: 844,
    safeTop: 100,
    safeBottom: 780,
  });
  assert.equal(pos.placement, 'bottom');
  assert.ok(pos.left >= 8 && pos.left + 245 <= 390 - 8);
  assert.ok(pos.top >= 100 && pos.top + 37 <= 780);
});

test('窄屏极端长卡：没有外部空间时仍夹在安全可视区内', () => {
  const pos = computeSelectionToolbarPosition({
    cardRect: { left: 10, top: 0, width: 370, height: 1100 },
    editRect: { left: 15, top: 110, width: 360, height: 900 },
    toolbarWidth: 245,
    toolbarHeight: 37,
    viewportWidth: 390,
    viewportHeight: 844,
    safeTop: 100,
    safeBottom: 780,
  });
  assert.equal(pos.anchor, 'fallback');
  assert.ok(pos.left >= 8 && pos.left + 245 <= 390 - 8);
  assert.ok(pos.top >= 100 && pos.top + 37 <= 780);
});

test('左右边界夹紧，几何相同重复计算结果稳定', () => {
  const a = computeSelectionToolbarPosition({
    ...BASE,
    cardRect: { left: -200, top: 200, width: 255, height: 200 },
    editRect: { left: -180, top: 260, width: 255, height: 100 },
  });
  assert.equal(a.left, 8);
  const b = computeSelectionToolbarPosition({
    ...BASE,
    cardRect: { left: 1300, top: 200, width: 255, height: 200 },
    editRect: { left: 1310, top: 260, width: 255, height: 100 },
  });
  assert.ok(b.left + 245 <= 1458 - 8);
  const c1 = computeSelectionToolbarPosition({ ...BASE, cardRect: { left: 100, top: 130, width: 255, height: 276 }, editRect: { left: 124, top: 224, width: 305, height: 117 } });
  const c2 = computeSelectionToolbarPosition({ ...BASE, cardRect: { left: 100, top: 130, width: 255, height: 276 }, editRect: { left: 124, top: 224, width: 305, height: 117 } });
  assert.deepEqual(c1, c2);
});

if (failures.length) {
  console.error(`\n${failures.length} 个用例失败，通过 ${passed} 个`);
  process.exit(1);
}
console.log(`test-selectionToolbar 通过：${passed} 个用例全部通过`);
