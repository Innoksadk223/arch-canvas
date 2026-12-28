#!/usr/bin/env node
/**
 * 新增卡片贴身落位、温和级联排挤与轻柔视口跟随 纯函数自测
 * 运行：node web/test-nodePlacement.mjs
 */
import assert from 'node:assert/strict';
import {
  settleNewNodePlacement,
  preferredSlot,
  computeGentlePan,
  computeCanvasSafeRect,
  safeRectCenterToFlow,
  unionRects,
  rectForNode,
  allCardsClear,
  rectsOverlap,
  PLACEMENT_GAP,
  CHILD_GAP_X,
  CHILD_GAP_Y,
  SIBLING_GAP,
} from './src/utils/nodePlacement.js';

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

const STD = { width: 232, height: 122 };

test('贴身首选落位：下游 LR 右 88 / TB 下 72；并列 LR 下 36 / TB 右 36', () => {
  const sourceRect = { id: 's', x: 100, y: 200, width: 372, height: 160 };
  const lrChild = preferredSlot({ sourceRect, newNode: STD, direction: 'LR', mode: 'child' });
  assert.deepEqual(lrChild, { x: 100 + 372 + CHILD_GAP_X, y: 200, axis: 'x' });
  const tbChild = preferredSlot({ sourceRect, newNode: STD, direction: 'TB', mode: 'child' });
  assert.deepEqual(tbChild, { x: 100, y: 200 + 160 + CHILD_GAP_Y, axis: 'y' });
  const lrSib = preferredSlot({ sourceRect, newNode: STD, direction: 'LR', mode: 'sibling' });
  assert.deepEqual(lrSib, { x: 100, y: 200 + 160 + SIBLING_GAP, axis: 'y' });
  const tbSib = preferredSlot({ sourceRect, newNode: STD, direction: 'TB', mode: 'sibling' });
  assert.deepEqual(tbSib, { x: 100 + 372 + SIBLING_GAP, y: 200, axis: 'x' });
});

test('无碰撞：新卡精准贴身落位，displaced 为空，所有卡片保持 ≥24px 留白', () => {
  const sourceRect = { id: 'a', x: 0, y: 0, ...STD };
  const positions = { a: { x: 0, y: 0 } };
  const res = settleNewNodePlacement({
    sourceRect,
    sourceId: 'a',
    newNode: { id: 'n', ...STD },
    positions,
    sizes: { a: STD },
    direction: 'LR',
    mode: 'child',
  });
  assert.deepEqual(res.newPosition, { x: 232 + CHILD_GAP_X, y: 0 });
  assert.deepEqual(res.displaced, {});
  const merged = { ...positions, n: res.newPosition };
  assert.equal(allCardsClear(merged, { a: STD, n: STD }), true);
});

test('单卡挡路：新卡安安静静留在贴身位，挡路卡沿推挤轴右移刚好 24px 留白', () => {
  const sourceRect = { id: 'a', x: 0, y: 0, ...STD };
  const positions = { a: { x: 0, y: 0 }, b: { x: 320, y: 0 } };
  const res = settleNewNodePlacement({
    sourceRect,
    sourceId: 'a',
    newNode: { id: 'n', ...STD },
    positions,
    sizes: { a: STD, b: STD },
    direction: 'LR',
    mode: 'child',
  });
  assert.deepEqual(res.newPosition, { x: 320, y: 0 });
  const newRight = 320 + STD.width;
  assert.deepEqual(res.displaced, { b: { x: newRight + PLACEMENT_GAP, y: 0 } });
  const finalPos = { a: { x: 0, y: 0 }, b: res.displaced.b, n: res.newPosition };
  assert.equal(allCardsClear(finalPos, { a: STD, b: STD, n: STD }), true);
  // 选中卡永不被推
  assert.equal('a' in res.displaced, false);
});

test('多卡级联排挤：挡路卡被推开后继续推开前方卡片，最终全板两两 ≥24px 且结果确定', () => {
  const sourceRect = { id: 'a', x: 0, y: 0, ...STD };
  const positions = {
    a: { x: 0, y: 0 },
    b: { x: 310, y: 0 },
    c: { x: 310 + 232 + 20, y: 0 },
    d: { x: 310 + (232 + 20) * 2, y: 0 },
    far: { x: 310, y: 600 },
  };
  const sizes = { a: STD, b: STD, c: STD, d: STD, far: STD };
  const args = {
    sourceRect,
    sourceId: 'a',
    newNode: { id: 'n', ...STD },
    positions,
    sizes,
    direction: 'LR',
    mode: 'child',
  };
  const res1 = settleNewNodePlacement(args);
  const res2 = settleNewNodePlacement(args);
  assert.deepEqual(res1, res2, '排挤必须确定性无抖动');
  assert.equal(res1.iterations < 260, true);
  const finalPos = {
    ...positions,
    ...res1.displaced,
    n: res1.newPosition,
  };
  assert.equal(allCardsClear(finalPos, { ...sizes, n: STD }), true, '排挤后全板不得重叠');
  assert.equal('a' in res1.displaced, false, '选中卡绝不移动');
  assert.equal('far' in res1.displaced, false, '无关卡片不被牵连');
  assert.ok(Object.keys(res1.displaced).length >= 2, '应发生级联推移');
  assert.deepEqual(res1.newPosition, { x: 320, y: 0 });
  // 所有被推卡片只沿 +X 前进，幅度最小且足够
  for (const id of ['b', 'c', 'd']) {
    if (res1.displaced[id]) assert.ok(res1.displaced[id].x > positions[id].x);
  }
});

test('真实尺寸优先：列表/对照卡 372 宽挡路时按真实宽度推开', () => {
  const sourceRect = { id: 'a', x: 0, y: 0, ...STD };
  const wide = { width: 372, height: 140 };
  const positions = { a: { x: 0, y: 0 }, wideCard: { x: 300, y: 0 } };
  const res = settleNewNodePlacement({
    sourceRect,
    sourceId: 'a',
    newNode: { id: 'n', ...STD },
    positions,
    sizes: { a: STD, wideCard: wide },
    direction: 'LR',
    mode: 'sibling',
  });
  // 并列 LR 在下方：y 方向推开，宽度按 372 影响交叉轴
  assert.equal(res.newPosition.y, 122 + SIBLING_GAP);
  const finalPos = { ...positions, ...res.displaced, n: res.newPosition };
  assert.equal(allCardsClear(finalPos, { a: STD, wideCard: wide, n: STD }), true);
});

test('撤销快照对称性：快照前坐标 → 落地并排挤 → 一步还原所有卡片坐标', () => {
  const positions = {
    a: { x: 0, y: 0 },
    b: { x: 320, y: 0 },
    c: { x: 580, y: 0 },
  };
  const sizes = { a: STD, b: STD, c: STD };
  const sourceRect = { id: 'a', x: 0, y: 0, ...STD };
  const snapshot = JSON.parse(JSON.stringify({ positions, nodes: ['a', 'b', 'c'] }));
  const res = settleNewNodePlacement({
    sourceRect,
    sourceId: 'a',
    newNode: { id: 'n', ...STD },
    positions,
    sizes,
    direction: 'LR',
    mode: 'child',
  });
  const after = { ...positions, ...res.displaced, n: res.newPosition };
  assert.ok(after.b.x !== positions.b.x || after.c.x !== positions.c.x, '应发生排挤');
  // 模拟撤销：按快照恢复 positions 并移除新节点（prunePositions 语义）
  const restored = {};
  for (const id of snapshot.nodes) restored[id] = snapshot.positions[id];
  assert.deepEqual(restored, positions, '一次撤销应完整还原含被推开卡片');
  assert.deepEqual(Object.keys(restored).sort(), ['a', 'b', 'c']);
});

test('自由新增（无选中）：安全区中心流坐标换算', () => {
  const center = safeRectCenterToFlow({
    safeRect: { left: 18, top: 74, right: 1000, bottom: 700 },
    viewport: { x: 40, y: -20, zoom: 1.5 },
  });
  assert.equal(center.x, ((18 + 1000) / 2 - 40) / 1.5);
  assert.equal(center.y, ((74 + 700) / 2 + 20) / 1.5);
  const res = settleNewNodePlacement({
    sourceRect: null,
    newNode: { id: 'n', ...STD },
    positions: { a: { x: 0, y: 0 } },
    sizes: { a: STD },
    direction: 'LR',
    mode: 'free',
    preferred: { x: 120, y: 60 },
  });
  assert.deepEqual(res.newPosition, { x: 120, y: 60 });
});

test('视口跟随：完全落在安全区内 → 镜头纹丝不动', () => {
  const pan = computeGentlePan({
    unionRect: { x: 100, y: 100, width: 400, height: 200 },
    safeRect: { left: 20, top: 80, right: 1200, bottom: 760 },
    viewport: { x: 0, y: 0, zoom: 1 },
  });
  assert.equal(pan.dx, 0);
  assert.equal(pan.dy, 0);
  assert.equal(pan.zoom, 1);
});

test('视口跟随：仅最小必要平移且 zoom 不变（放大 1.6×）', () => {
  // 流坐标并集：x 100..400 (宽300)，y 100..200；zoom 1.6 → 屏幕宽 480、高 160
  // 视口偏移 x=0 y=0 → 屏幕 160..640；安全区 right=500 → 超出 140，需向左平移 140
  const vp = { x: 0, y: 0, zoom: 1.6 };
  const pan = computeGentlePan({
    unionRect: { x: 100, y: 100, width: 300, height: 100 },
    safeRect: { left: 20, top: 80, right: 500, bottom: 600 },
    viewport: vp,
  });
  assert.equal(pan.zoom, vp.zoom, '绝不改变缩放');
  assert.ok(Math.abs(pan.dx - (500 - 640)) < 0.01, `dx=${pan.dx}`);
  assert.equal(pan.dy, 0);
  // 应用后的屏幕右边刚好落进安全区
  assert.ok(400 * vp.zoom + (vp.x + pan.dx) <= 500.01);
  assert.ok(160 + pan.dx >= 19.99);
});

test('视口跟随：并集比安全区大（放大视图）→ 优先保证新卡完整可见并留边距', () => {
  const vp = { x: 0, y: 0, zoom: 2 };
  const newRect = { x: 600, y: 300, width: 232, height: 122 };
  const oldRect = { x: 200, y: 300, width: 232, height: 122 };
  const union = unionRects([newRect, oldRect]);
  // 安全区宽 900：并集屏幕宽 (664-200)*2 = 928 > 900，只平移装不下
  const safeRect = { left: 20, top: 80, right: 920, bottom: 760 };
  const pan = computeGentlePan({
    unionRect: union,
    safeRect,
    viewport: vp,
    focusRect: newRect,
    secondaryRect: oldRect,
    padding: 12,
  });
  assert.equal(pan.zoom, 2);
  const newScreenLeft = newRect.x * vp.zoom + vp.x + pan.dx;
  const newScreenRight = (newRect.x + newRect.width) * vp.zoom + vp.x + pan.dx;
  assert.ok(newScreenLeft >= safeRect.left + 12 - 0.05, `newLeft=${newScreenLeft}`);
  assert.ok(newScreenRight <= safeRect.right - 12 + 0.05, `newRight=${newScreenRight}`);
});

test('安全区：抽屉展开时右侧减宽 344+12；窄屏底部抽屉扣减底部', () => {
  const closed = computeCanvasSafeRect({ width: 1440, height: 900, drawerOpen: false });
  const open = computeCanvasSafeRect({ width: 1440, height: 900, drawerOpen: true });
  assert.equal(closed.right, 1440 - 18);
  assert.equal(open.right, 1440 - 18 - 344 - 12);
  assert.equal(open.top, 74);
  assert.equal(open.bottom, 900 - 78);

  const narrowOpen = computeCanvasSafeRect({ width: 390, height: 844, drawerOpen: true, narrow: true });
  assert.equal(narrowOpen.left, 10);
  assert.equal(narrowOpen.right, 380);
  assert.ok(narrowOpen.bottom < 844 - 68, '窄屏底部抽屉应压缩安全区底部');
  assert.ok(narrowOpen.bottom > narrowOpen.top);

  // 同一新卡在抽屉展开安全区下需要额外左移（证明抽屉宽度真实计入平移）
  const unionRect = { x: 900, y: 100, width: 232, height: 122 };
  const vp = { x: 0, y: 0, zoom: 1.2 };
  const panClosed = computeGentlePan({
    unionRect,
    safeRect: closed,
    viewport: vp,
    focusRect: unionRect,
  });
  const panOpen = computeGentlePan({
    unionRect,
    safeRect: open,
    viewport: vp,
    focusRect: unionRect,
  });
  assert.ok(panOpen.dx < panClosed.dx, '抽屉展开后需要向左平移更多');
  assert.equal(panClosed.zoom, panOpen.zoom);
  // 最终新卡完整落在抽屉左侧安全区
  const rightScreen = (unionRect.x + unionRect.width) * vp.zoom + panOpen.dx;
  assert.ok(rightScreen <= open.right + 0.01);
});

test('rectForNode / unionRects / rectsOverlap 边界', () => {
  const rect = rectForNode('a', { a: { x: 10, y: 20 } }, { a: { width: 300, height: 99 } });
  assert.deepEqual(rect, { id: 'a', x: 10, y: 20, width: 300, height: 99 });
  const fallback = rectForNode('b', { b: { x: 0, y: 0 } }, {});
  assert.deepEqual(fallback, { id: 'b', x: 0, y: 0, width: 232, height: 122 });
  assert.equal(rectForNode('x', {}, {}), null);
  const u = unionRects([
    { x: 10, y: 20, width: 100, height: 50 },
    { x: 200, y: 0, width: 80, height: 30 },
    null,
  ]);
  assert.deepEqual(u, { x: 10, y: 0, width: 270, height: 70 });
  assert.equal(
    rectsOverlap({ x: 0, y: 0, width: 100, height: 100 }, { x: 123, y: 0, width: 100, height: 100 }, 24),
    true,
  );
  assert.equal(
    rectsOverlap({ x: 0, y: 0, width: 100, height: 100 }, { x: 125, y: 0, width: 100, height: 100 }, 24),
    false,
  );
});

console.log(`\n卡片落位与视口跟随：${passed} 项通过${failures.length ? `，${failures.length} 项失败` : ''}`);
if (failures.length) process.exitCode = 1;
else console.log('全部通过 ✅');
