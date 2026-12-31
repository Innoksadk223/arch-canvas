#!/usr/bin/env node
/**
 * 卡片磁斥防重叠与零重叠收尾 纯函数自测
 * 运行：node web/test-cardRepulsion.mjs
 */
import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import {
  REPULSION_GAP,
  REPULSION_RANGE,
  computeRectsOverlap,
  applyDragRepulsion,
  previewCardDrag,
  resolveCardOverlaps,
  settleDragRelease,
} from './src/utils/cardRepulsion.js';

let passed = 0;
const failures = [];
function test(name, fn) {
  try {
    fn();
    passed += 1;
    console.log(`  ✓ ${name}`);
  } catch (err) {
    failures.push({ name, err });
    console.error(`  ✗ ${name}\n    ${err && err.stack ? err.stack.split('\n').slice(0, 3).join('\n    ') : err}`);
  }
}

const STD = { width: 232, height: 120 };
const WIDE = { width: 372, height: 120 };

function deepFreeze(obj) {
  if (!obj || typeof obj !== 'object' || Object.isFrozen(obj)) return obj;
  Object.freeze(obj);
  for (const value of Object.values(obj)) deepFreeze(value);
  return obj;
}

const slots = deepFreeze({ a: { x: 0, y: 0 }, b: { x: 420, y: 0 }, c: { x: 420, y: 240 } });
const sizes = { a: STD, b: STD, c: WIDE };
test('靠近只预览，原卡不逃走，拖到原位后精确互换', () => {
  for (const x of [180, 220, 300, 350]) {
    const view = previewCardDrag(slots, sizes, 'a', { x, y: 0 }, { x: x + 16, y: 15 });
    assert.deepEqual(view.positions, { ...slots, a: { x, y: 0 } });
    assert.equal(view.swapId, undefined);
  }
  const swap = previewCardDrag(slots, sizes, 'a', slots.b, { x: 436, y: 15 });
  assert.equal(swap.swapId, 'b');
  assert.deepEqual(swap.positions, { a: slots.b, b: slots.a, c: slots.c });
});
test('从角落抓起拖到宽卡中心，换位后不重叠', () => {
  const swap = previewCardDrag(slots, sizes, 'a', { x: 590, y: 285 }, { x: 606, y: 300 });
  assert.equal(swap.swapId, 'c');
  const settled = settleDragRelease(swap.positions, sizes, ['a', 'c']);
  assert.deepEqual(settled.positions, { a: slots.c, b: slots.b, c: slots.a });
  assert.deepEqual(computeRectsOverlap(settled.positions, sizes, 24), []);
});
test('离开换位区恢复目标，移向空白交还普通拖动', () => {
  const back = previewCardDrag(slots, sizes, 'a', { x: 310, y: 0 }, { x: 426, y: 60 });
  assert.deepEqual(back.positions.b, slots.b);
  assert.equal(back.swapId, undefined);
  assert.equal(previewCardDrag(slots, sizes, 'a', { x: -300, y: 20 }), null);
});

function clone(obj) {
  return JSON.parse(JSON.stringify(obj));
}

function assertFinitePositions(positions) {
  for (const [id, p] of Object.entries(positions)) {
    assert.ok(p && Number.isFinite(p.x) && Number.isFinite(p.y), `卡片 ${id} 坐标必须有限: ${JSON.stringify(p)}`);
  }
}

/* ------------------------------------------------------------------ *
 * 1. 空图、单卡、非法坐标、缺尺寸兜底、纯函数不变性
 * ------------------------------------------------------------------ */
test('1. 常量与空图/单卡/非法坐标/缺尺寸兜底/纯函数不变性', () => {
  assert.equal(REPULSION_GAP, 24);
  assert.equal(REPULSION_RANGE, 24);

  // 空图
  assert.deepEqual(computeRectsOverlap({}, {}, 0), []);
  assert.deepEqual(computeRectsOverlap(null, null, 24), []);
  const emptyResolve = resolveCardOverlaps({}, {}, {});
  assert.deepEqual(emptyResolve.positions, {});
  assert.deepEqual(emptyResolve.movedIds, []);
  assert.equal(emptyResolve.remainingOverlaps, 0);
  const emptyDrag = applyDragRepulsion({}, {}, ['a'], { a: { x: 10, y: 20 } });
  assert.deepEqual(emptyDrag.positions, {});
  assert.deepEqual(emptyDrag.pushedIds, []);
  assert.deepEqual(emptyDrag.resistedIds, []);
  assert.equal(emptyDrag.remainingOverlaps, 0);
  const emptyRelease = settleDragRelease({}, {}, ['a']);
  assert.deepEqual(emptyRelease.positions, {});

  // 单卡
  const singlePos = { a: { x: 10, y: 20 } };
  const singleSizes = { a: STD };
  assert.deepEqual(computeRectsOverlap(singlePos, singleSizes, 0), []);
  const singleResolve = resolveCardOverlaps(singlePos, singleSizes);
  assert.deepEqual(singleResolve.positions, singlePos);
  assert.deepEqual(singleResolve.movedIds, []);
  assert.equal(singleResolve.remainingOverlaps, 0);
  const singleDrag = applyDragRepulsion(singlePos, singleSizes, ['a'], { a: { x: 55, y: 66 } });
  assert.deepEqual(singleDrag.positions, { a: { x: 55, y: 66 } });
  assert.deepEqual(singleDrag.pushedIds, []);
  assert.deepEqual(singleDrag.resistedIds, []);
  assert.equal(singleDrag.remainingOverlaps, 0);
  const singleRelease = settleDragRelease(singlePos, singleSizes, ['a']);
  assert.deepEqual(singleRelease.positions, singlePos);
  assert.deepEqual(singleRelease.movedIds, []);

  // 非法 / NaN / Infinity 坐标：直接忽略，不污染结果
  const badPositions = {
    bad1: { x: NaN, y: 0 },
    bad2: { x: 0, y: Infinity },
    good: { x: 100, y: 100 },
  };
  assert.deepEqual(computeRectsOverlap(badPositions, {}, 24), []);
  const badResolve = resolveCardOverlaps(badPositions, {}, {});
  assert.equal(badResolve.remainingOverlaps, 0);
  assert.deepEqual(badResolve.movedIds, []);
  assert.equal(badResolve.positions.good.x, 100);
  const badDrag = applyDragRepulsion(
    { a: { x: NaN, y: 0 }, b: { x: 0, y: 0 } },
    { b: STD },
    ['b'],
    { b: { x: 40, y: 0 } },
  );
  assert.equal(badDrag.remainingOverlaps, 0);
  assert.deepEqual(badDrag.positions.b, { x: 40, y: 0 });

  // 缺尺寸兜底 232×120（含非法尺寸）
  const missingSizes = computeRectsOverlap({ a: { x: 0, y: 0 }, b: { x: 100, y: 50 } }, {}, 0);
  assert.equal(missingSizes.length, 1);
  assert.equal(missingSizes[0].overlapX, 132);
  assert.equal(missingSizes[0].overlapY, 70);
  assert.equal(missingSizes[0].area, 132 * 70);
  const badSizes = computeRectsOverlap(
    { a: { x: 0, y: 0 }, b: { x: 100, y: 50 } },
    { a: { width: NaN, height: -1 }, b: { width: 0, height: Infinity } },
    0,
  );
  assert.deepEqual(badSizes, missingSizes);

  // 纯函数不变性：冻结入参后调用四个导出，不得抛错且输出与入参不共享对象
  const frozenPositions = deepFreeze({
    a: { x: 0, y: 0 },
    b: { x: 300, y: 0 },
    c: { x: -400.123, y: 200.456 },
  });
  const frozenSizes = deepFreeze({ a: STD, b: STD, c: STD });
  const frozenTargets = deepFreeze({ a: { x: 220, y: 0 }, b: { x: 520, y: 0 } });
  const frozenOptions = deepFreeze({ gap: 24, range: 24, damping: 0.68, pushRatio: 0.85, pinnedIds: ['c'] });
  const snapshotPos = clone(frozenPositions);
  const snapshotSizes = clone(frozenSizes);
  const snapshotTargets = clone(frozenTargets);
  const snapshotOptions = clone(frozenOptions);

  computeRectsOverlap(frozenPositions, frozenSizes, 24);
  const purityResolve = resolveCardOverlaps(frozenPositions, frozenSizes, { anchorIds: ['c'] });
  const purityDrag = applyDragRepulsion(frozenPositions, frozenSizes, ['a', 'b'], frozenTargets, frozenOptions);
  const purityRelease = settleDragRelease(frozenPositions, frozenSizes, ['a']);

  assert.deepEqual(frozenPositions, snapshotPos);
  assert.deepEqual(frozenSizes, snapshotSizes);
  assert.deepEqual(frozenTargets, snapshotTargets);
  assert.deepEqual(frozenOptions, snapshotOptions);
  assert.notEqual(purityResolve.positions, frozenPositions);
  assert.notEqual(purityResolve.positions.a, frozenPositions.a);
  assert.notEqual(purityDrag.positions, frozenPositions);
  assert.notEqual(purityRelease.positions, frozenPositions);
  assert.equal(purityDrag.remainingOverlaps, 0);
  assert.equal(purityResolve.remainingOverlaps, 0);
  assert.equal(purityRelease.remainingOverlaps, 0);
});

/* ------------------------------------------------------------------ *
 * 2. computeRectsOverlap 几何判定
 * ------------------------------------------------------------------ */
test('2. computeRectsOverlap：真实重叠、gap=24 贴太紧、边界相切与排序', () => {
  const sizes = { a: STD, b: STD, c: STD };

  // 真实重叠（键顺序打乱仍按字典序输出 a < b）
  const overlap = computeRectsOverlap({ b: { x: 100, y: 20 }, a: { x: 0, y: 0 } }, sizes, 0);
  assert.equal(overlap.length, 1);
  assert.deepEqual(overlap[0], { a: 'a', b: 'b', area: 132 * 100, overlapX: 132, overlapY: 100 });

  // 净距 10 < gap 24：判为贴太紧，但真实相交面积为 0
  const tooClose = { a: { x: 0, y: 0 }, b: { x: 242, y: 0 } };
  const close24 = computeRectsOverlap(tooClose, sizes, 24);
  assert.equal(close24.length, 1);
  assert.equal(close24[0].a, 'a');
  assert.equal(close24[0].b, 'b');
  assert.equal(close24[0].area, 0);
  assert.equal(close24[0].overlapX, 0);
  assert.deepEqual(computeRectsOverlap(tooClose, sizes, 0), []);

  // 边界相切（area=0）：gap=0 不列入；gap=24 列入
  const touching = { a: { x: 0, y: 0 }, b: { x: 232, y: 0 } };
  assert.deepEqual(computeRectsOverlap(touching, sizes, 0), []);
  assert.equal(computeRectsOverlap(touching, sizes, 24).length, 1);
  assert.equal(computeRectsOverlap(touching, sizes, 24)[0].area, 0);

  // 净距恰好等于 gap=24：严格小于才列入
  assert.deepEqual(computeRectsOverlap({ a: { x: 0, y: 0 }, b: { x: 256, y: 0 } }, sizes, 24), []);

  // 对角仅角点相切：gap=0 不算相交
  assert.deepEqual(computeRectsOverlap({ a: { x: 0, y: 0 }, b: { x: 232, y: 120 } }, sizes, 0), []);

  // 多对重叠：结果顺序稳定且每对 a < b
  const multi = computeRectsOverlap(
    { c: { x: 150, y: 0 }, b: { x: 100, y: 10 }, a: { x: 0, y: 0 } },
    sizes,
    0,
  );
  assert.deepEqual(
    multi.map((p) => `${p.a}-${p.b}`),
    ['a-b', 'a-c', 'b-c'],
  );
  for (const pair of multi) assert.ok(pair.a < pair.b);
});

/* ------------------------------------------------------------------ *
 * 3. 磁斥抵抗区：resistedIds、平滑单调递增、不跳变
 * ------------------------------------------------------------------ */
test('3. 拖动磁斥抵抗区：resistedIds 出现、阻力平滑单调递增且不跳变', () => {
  const sizes = { a: STD, b: STD };
  const basePositions = { a: { x: 0, y: 0 }, b: { x: 600, y: 0 } };
  // 目标净距从阻力圈外 48 逐级逼近到 gap=24
  const targetGaps = [48, 44, 40, 36, 32, 28, 24];
  const results = targetGaps.map((tg) => {
    const targetX = 600 - STD.width - tg;
    const res = applyDragRepulsion(basePositions, sizes, ['a'], { a: { x: targetX, y: 0 } });
    const gapActual = res.positions.b.x - (res.positions.a.x + STD.width);
    return {
      targetGap: tg,
      res,
      gapActual,
      resistance: gapActual - tg, // 阻力造成的短距（拖动被拉回 + 邻居被轻推）
      draggedAdvance: res.positions.a.x - basePositions.a.x,
    };
  });

  // 圈外边界 gap+range=48：不产生阻力与 resistedIds
  assert.equal(results[0].res.resistedIds.length, 0);
  assert.equal(results[0].resistance, 0);
  assert.equal(results[0].res.positions.a.x, 600 - STD.width - 48);
  assert.equal(results[0].res.positions.b.x, 600);
  assert.deepEqual(results[0].res.pushedIds, []);

  // 进入阻力圈后：b 被标记 resistedIds，阻力严格单调递增
  for (let i = 1; i < results.length; i += 1) {
    const prev = results[i - 1];
    const cur = results[i];
    assert.ok(cur.res.resistedIds.includes('b'), `目标净距 ${cur.targetGap} 应产生 resistedIds`);
    assert.deepEqual(cur.res.resistedIds, ['b']);
    assert.ok(cur.resistance > prev.resistance, `阻力应随逼近单调递增: ${prev.resistance} -> ${cur.resistance}`);
    assert.ok(cur.resistance - prev.resistance < 3, `每 4px 阻力增量应平滑 (<3px): ${cur.resistance - prev.resistance}`);
    assert.ok(cur.gapActual < prev.gapActual, '实际净距应随目标逼近而单调减小');
    assert.ok(cur.draggedAdvance > prev.draggedAdvance - 1e-6, '被拖卡片应持续向前推进，不能倒退');
    assert.ok(cur.draggedAdvance - prev.draggedAdvance <= 4.01, '相邻目标间不得跳变');
    assert.ok(cur.res.positions.b.x > 600 - 1e-9, '邻居应被轻微弹开');
    assert.ok(cur.res.positions.b.x - 600 <= 4, '轻微弹开幅度应受控');
    assertFinitePositions(cur.res.positions);
    assert.equal(cur.res.remainingOverlaps, 0);
  }
});

/* ------------------------------------------------------------------ *
 * 4. 穿透弹开与级联推开
 * ------------------------------------------------------------------ */
test('4. 拖动穿透弹开与级联推开（A 推 B、B 推 C，全部零重叠）', () => {
  const sizes = { a: STD, b: STD, c: STD };
  const positions = { a: { x: 0, y: 0 }, b: { x: 256, y: 0 }, c: { x: 512, y: 0 } };
  const res = applyDragRepulsion(positions, sizes, ['a'], { a: { x: 320, y: 0 } });

  assertFinitePositions(res.positions);
  assert.ok(res.pushedIds.includes('b'), 'B 应被推开');
  assert.ok(res.pushedIds.includes('c'), 'C 应被级联推开');
  assert.ok(res.positions.b.x > 256, 'B 应向右移动');
  assert.ok(res.positions.c.x > 512, 'C 应向右移动');
  assert.ok(
    res.positions.c.x >= res.positions.b.x + STD.width + 24 - 0.05,
    'B 与 C 之间应保持 ≥24px 净距',
  );
  assert.deepEqual(computeRectsOverlap(res.positions, sizes, 0), []);
  assert.deepEqual(computeRectsOverlap(res.positions, sizes, 24), []);
  assert.equal(res.remainingOverlaps, 0);
});

/* ------------------------------------------------------------------ *
 * 5. 多选刚体拖拽
 * ------------------------------------------------------------------ */
test('5. 多选刚体拖拽：组内相对偏移不变，外部邻居被弹开', () => {
  const sizes = { a1: STD, a2: STD, b: STD };
  const positions = { a1: { x: 0, y: 0 }, a2: { x: 0, y: 200 }, b: { x: 256, y: 200 } };
  const dragged = new Set(['a1', 'a2']);
  const targets = { a1: { x: 110, y: 0 }, a2: { x: 110, y: 200 } };
  const res = applyDragRepulsion(positions, sizes, dragged, targets);

  const relX = res.positions.a2.x - res.positions.a1.x;
  const relY = res.positions.a2.y - res.positions.a1.y;
  assert.ok(Math.abs(relX - 0) < 1e-9, `组内相对 X 应保持 0，实际 ${relX}`);
  assert.ok(Math.abs(relY - 200) < 1e-9, `组内相对 Y 应保持 200，实际 ${relY}`);
  assert.ok(res.positions.b.x > 256, '外部邻居 B 应被弹开');
  assert.ok(res.pushedIds.includes('b'));
  assert.equal(res.remainingOverlaps, 0);
  assert.deepEqual(computeRectsOverlap(res.positions, sizes, 24), []);
  assertFinitePositions(res.positions);
});

/* ------------------------------------------------------------------ *
 * 6. 中心完全重合破平局
 * ------------------------------------------------------------------ */
test('6. 中心完全重合：按 id 排序确定性破平局，无 NaN/0 除', () => {
  const sizes = { a: STD, b: STD };
  const positions = { a: { x: -300, y: 0 }, b: { x: 0, y: 0 } };
  const targets = { a: { x: 0, y: 0 } }; // 目标与 b 左上角/中心完全重合
  const res1 = applyDragRepulsion(positions, sizes, ['a'], targets);
  const res2 = applyDragRepulsion(positions, sizes, ['a'], targets);

  assert.deepEqual(res1, res2, '相同输入必须完全确定');
  assertFinitePositions(res1.positions);
  assert.equal(res1.remainingOverlaps, 0);
  assert.deepEqual(computeRectsOverlap(res1.positions, sizes, 24), []);
  // 同中心时按 id 排序：b > a，b 应被推向正方向（下方）
  assert.ok(res1.positions.b.y > 0, 'id 较大者向正方向让位');
  assert.ok(res1.resistedIds.includes('b'));
});

/* ------------------------------------------------------------------ *
 * 7. 拖动夹击（两侧 pinnedIds）
 * ------------------------------------------------------------------ */
test('7. 拖动夹击（两侧 pinnedIds）：不死锁、不重叠、pinned 原地不动', () => {
  const sizes = { d: STD, p1: STD, p2: STD };
  const positions = { p1: { x: 0, y: 0 }, p2: { x: 300, y: 0 }, d: { x: 34, y: -300 } };
  const res = applyDragRepulsion(positions, sizes, ['d'], { d: { x: 34, y: 0 } }, { pinnedIds: ['p1', 'p2'] });

  assertFinitePositions(res.positions);
  assert.deepEqual(res.positions.p1, positions.p1, 'p1 必须原地不动');
  assert.deepEqual(res.positions.p2, positions.p2, 'p2 必须原地不动');
  assert.notDeepEqual(res.positions.d, positions.d);
  assert.equal(res.remainingOverlaps, 0);
  assert.deepEqual(computeRectsOverlap(res.positions, sizes, 24), []);
  assert.ok(res.resistedIds.includes('p1'));
  assert.ok(res.resistedIds.includes('p2'));
  assert.ok(res.positions.d.y >= 120 + 24 - 0.05, '夹击无法通过时应沿垂直方向让开并保持 ≥24 净距');
});

/* ------------------------------------------------------------------ *
 * 8. 卡片编辑变高（锚点不动、下方连续推开 5 张）
 * ------------------------------------------------------------------ */
test('8. 卡片编辑变高：单锚点原地不动，下方连续推开 5 张卡且零重叠', () => {
  const positions = {
    a: { x: 0, y: 0 },
    b1: { x: 0, y: 144 },
    b2: { x: 0, y: 288 },
    b3: { x: 0, y: 432 },
    b4: { x: 0, y: 576 },
    b5: { x: 0, y: 720 },
  };
  const sizes = {
    a: { width: 232, height: 420 },
    b1: STD,
    b2: STD,
    b3: STD,
    b4: STD,
    b5: STD,
  };
  const res = resolveCardOverlaps(positions, sizes, { anchorIds: ['a'] });

  assert.deepEqual(res.positions.a, positions.a, '锚点 A 必须原地不动');
  for (const id of ['b1', 'b2', 'b3', 'b4', 'b5']) {
    assert.ok(res.movedIds.includes(id), `${id} 应被推开`);
    assert.ok(res.positions[id].y > positions[id].y, `${id} 应被向下推开`);
    assert.equal(res.positions[id].x, positions[id].x, `${id} 不应被横向挪走`);
  }
  assert.ok(res.positions.b1.y >= 420 + 24 - 0.05, '第一张卡应位于变高后的锚点下方 ≥24px');
  assert.equal(res.remainingOverlaps, 0);
  assert.deepEqual(computeRectsOverlap(res.positions, sizes, 24), []);
  assert.ok(res.iterations > 0);
});

/* ------------------------------------------------------------------ *
 * 9. 卡片切对照形态变宽（232→372，右侧推开）
 * ------------------------------------------------------------------ */
test('9. 卡片切对照形态变宽（232→372）：锚点不动、右侧邻居让开', () => {
  const positions = { a: { x: 0, y: 0 }, b: { x: 256, y: 0 } };
  const sizes = { a: { width: 372, height: 120 }, b: STD };
  const res = resolveCardOverlaps(positions, sizes, { anchorIds: ['a'] });

  assert.deepEqual(res.positions.a, positions.a);
  assert.ok(Math.abs(res.positions.b.y - positions.b.y) < 1e-9, '右侧邻居不应上下移动');
  assert.ok(res.positions.b.x >= 372 + 24 - 0.05, '右侧邻居应被向右推开到 ≥24px 净距');
  assert.ok(res.movedIds.includes('b'));
  assert.equal(res.remainingOverlaps, 0);
  assert.deepEqual(computeRectsOverlap(res.positions, sizes, 24), []);
});

/* ------------------------------------------------------------------ *
 * 10. 批量左/顶对齐堆在同一点
 * ------------------------------------------------------------------ */
test('10. 批量左/顶对齐全部堆在同一点：resolveCardOverlaps 全部弹开且零重叠', () => {
  const ids = ['c1', 'c2', 'c3', 'c4', 'c5', 'c6'];
  const positions = {};
  const sizes = {};
  for (const id of ids) {
    positions[id] = { x: 0, y: 0 };
    sizes[id] = STD;
  }
  const res = resolveCardOverlaps(positions, sizes);
  assertFinitePositions(res.positions);
  assert.equal(res.remainingOverlaps, 0);
  assert.deepEqual(computeRectsOverlap(res.positions, sizes, 24), []);
  assert.ok(res.movedIds.length >= ids.length - 1);
  const coords = new Set(ids.map((id) => `${res.positions[id].x},${res.positions[id].y}`));
  assert.equal(coords.size, ids.length, '每张卡落点应各不相同');

  // preferAxis='x' 时沿水平方向弹开
  const resX = resolveCardOverlaps(positions, sizes, { preferAxis: 'x' });
  assert.equal(resX.remainingOverlaps, 0);
  assert.deepEqual(computeRectsOverlap(resX.positions, sizes, 24), []);
  for (const id of ids) {
    assert.equal(resX.positions[id].y, 0, 'preferAxis=x 时应保持同一水平线');
  }
  assert.equal(new Set(ids.map((id) => resX.positions[id].x)).size, ids.length);
});

/* ------------------------------------------------------------------ *
 * 11. 极端压力测试：36 张完全重叠 + 80 张随机密集重叠
 * ------------------------------------------------------------------ */
test('11. 压力测试：36 张完全重叠与 80 张随机密集重叠，均零重叠并记录耗时', () => {
  // 36 张完全重叠（混合尺寸）
  const p36 = {};
  const s36 = {};
  for (let i = 0; i < 36; i += 1) {
    const id = `n${String(i + 1).padStart(2, '0')}`;
    p36[id] = { x: 0, y: 0 };
    s36[id] = i % 3 === 0 ? WIDE : i % 3 === 1 ? STD : { width: 232, height: 180 };
  }
  const t0 = performance.now();
  const r36 = resolveCardOverlaps(p36, s36);
  const ms36 = performance.now() - t0;
  assert.equal(r36.remainingOverlaps, 0);
  assert.deepEqual(computeRectsOverlap(r36.positions, s36, 24), []);
  assertFinitePositions(r36.positions);
  console.log(`    · 36 张完全重叠：${ms36.toFixed(2)} ms（iterations=${r36.iterations}，moved=${r36.movedIds.length}）`);

  // 80 张随机密集重叠（固定种子，可复现）
  let seed = 20240917;
  const rand = () => {
    seed = (seed * 1664525 + 1013904223) % 4294967296;
    return seed / 4294967296;
  };
  const p80 = {};
  const s80 = {};
  for (let i = 0; i < 80; i += 1) {
    const id = `r${String(i + 1).padStart(2, '0')}`;
    p80[id] = { x: Math.round(rand() * 320), y: Math.round(rand() * 220) };
    const kind = i % 3;
    s80[id] = kind === 0 ? WIDE : kind === 1 ? STD : { width: 232, height: 180 };
  }
  assert.ok(computeRectsOverlap(p80, s80, 0).length > 0, '压力样例应确实存在重叠');
  const t1 = performance.now();
  const r80 = resolveCardOverlaps(p80, s80);
  const ms80 = performance.now() - t1;
  assert.equal(r80.remainingOverlaps, 0);
  assert.deepEqual(computeRectsOverlap(r80.positions, s80, 24), []);
  assertFinitePositions(r80.positions);
  console.log(`    · 80 张随机密集重叠：${ms80.toFixed(2)} ms（iterations=${r80.iterations}，moved=${r80.movedIds.length}）`);
  assert.ok(ms36 < 2000, `36 张压力测试耗时过长: ${ms36.toFixed(2)} ms`);
  assert.ok(ms80 < 2000, `80 张压力测试耗时过长: ${ms80.toFixed(2)} ms`);
});

/* ------------------------------------------------------------------ *
 * 12. 负坐标与未碰撞远端卡片逐位保持不动
 * ------------------------------------------------------------------ */
test('12. 负坐标场景正常处理，未碰撞远端卡片坐标逐位保持不动', () => {
  const remote = { x: -1234.567, y: 987.654 };
  const positions = {
    a: { x: -500.25, y: -300.75 },
    b: { x: -250, y: -300.75 },
    remote,
  };
  const sizes = { a: STD, b: STD, remote: STD };
  const res = resolveCardOverlaps(positions, sizes, { anchorIds: ['a'] });

  assert.deepEqual(res.positions.a, positions.a, '锚点负坐标逐位保持');
  assert.deepEqual(res.positions.remote, remote, '远端未碰撞卡片坐标必须逐位不动');
  assert.ok(res.positions.b.x > positions.b.x, '负坐标下碰撞卡仍应被正确推开');
  assert.ok(!res.movedIds.includes('remote'));
  assert.equal(res.remainingOverlaps, 0);
  assert.deepEqual(computeRectsOverlap(res.positions, sizes, 24), []);
  assertFinitePositions(res.positions);

  // 拖动场景下远端未碰撞卡片同样逐位不动
  const dragRes = applyDragRepulsion(
    { a: { x: -500.25, y: -300.75 }, b: { x: -250, y: -300.75 }, remote },
    sizes,
    ['a'],
    { a: { x: -300.25, y: -300.75 } },
  );
  assert.deepEqual(dragRes.positions.remote, remote);
  assert.equal(dragRes.remainingOverlaps, 0);
});

/* ------------------------------------------------------------------ *
 * 13. settleDragRelease 松手收尾
 * ------------------------------------------------------------------ */
test('13. settleDragRelease：锚点尽量不动、挡路邻居被弹开且零重叠', () => {
  const sizes = { a: STD, b: STD, c: STD };
  const positions = { a: { x: 100, y: 0 }, b: { x: 256, y: 0 }, c: { x: 512, y: 0 } };
  const res = settleDragRelease(positions, sizes, ['a']);

  assert.deepEqual(res.positions.a, positions.a, '松手落点（被拖卡）应保持不动');
  assert.ok(!res.movedIds.includes('a'));
  assert.ok(res.movedIds.includes('b'), '挡路邻居 B 应被弹开');
  assert.ok(res.movedIds.includes('c'), '级联挡路邻居 C 应被弹开');
  assert.ok(res.positions.b.x > 256);
  assert.ok(res.positions.c.x > 512);
  assert.equal(res.remainingOverlaps, 0);
  assert.deepEqual(computeRectsOverlap(res.positions, sizes, 0), []);
  assert.deepEqual(computeRectsOverlap(res.positions, sizes, 24), []);
  assertFinitePositions(res.positions);
});

/* ------------------------------------------------------------------ */
if (failures.length) {
  console.error(`\n${failures.length} 项失败，${passed} 项通过`);
  for (const f of failures) console.error(`  - ${f.name}`);
  process.exit(1);
} else {
  console.log(`\n全部 ${passed} 项测试通过`);
}
