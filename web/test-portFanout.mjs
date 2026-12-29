#!/usr/bin/env node
/**
 * 端口扇出几何与标签锚点纯函数自测
 * 运行：node web/test-portFanout.mjs
 */
import assert from 'node:assert/strict';
import {
  computePortFanout,
  applyPortOffset,
  PORT_FANOUT_SPACING,
  PORT_FANOUT_SPAN_RATIO,
  DEFAULT_NODE_WIDTH,
  DEFAULT_NODE_HEIGHT,
} from './src/utils/portFanout.js';
import {
  computeEdgeGeometry,
  computeEdgeArrowGeometry,
  computeEdgeCenter,
  defaultBezierControls,
  bendFromPointer,
  cubicPointAt,
  EDGE_ARROW_WING,
} from './src/utils/edgeGeometry.js';
import { estimateEdgeAnchor, computeBoardLabelLayout } from './src/utils/labelLayout.js';

let passed = 0;
const failures = [];
function test(name, fn) {
  try {
    fn();
    passed += 1;
    console.log(`  ✓ ${name}`);
  } catch (err) {
    failures.push({ name, err });
    console.error(`  ✗ ${name}\n    ${err && err.message}`);
  }
}

function section(title) {
  console.log(`\n▶ ${title}`);
}

function deepFreeze(value) {
  if (!value || typeof value !== 'object' || Object.isFrozen(value)) return value;
  Object.freeze(value);
  for (const child of Object.values(value)) deepFreeze(child);
  return value;
}

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

function round2(v) {
  return Math.round(v * 100) / 100;
}

function mkNode(id, x, y, width = 232, height = 148) {
  return { id, position: { x, y }, width, height };
}

function positionsOf(nodes) {
  const out = {};
  for (const n of nodes) out[n.id] = { x: n.position.x, y: n.position.y };
  return out;
}

function sizesOf(nodes) {
  const out = {};
  for (const n of nodes) out[n.id] = { width: n.width, height: n.height };
  return out;
}

function spanOf(offsets) {
  return round2(Math.max(...offsets) - Math.min(...offsets));
}

function assertSymmetric(offsets, label) {
  const sorted = [...offsets].sort((a, b) => a - b);
  for (let i = 0; i < sorted.length; i += 1) {
    const mirror = sorted[sorted.length - 1 - i];
    assert.ok(Math.abs(sorted[i] + mirror) < 1e-9, `${label} 应中心对称：${sorted[i]} vs ${mirror}`);
  }
}

function assertDistinctWithMinGap(offsets, minGap, label) {
  const sorted = [...offsets].sort((a, b) => a - b);
  for (let i = 1; i < sorted.length; i += 1) {
    const gap = sorted[i] - sorted[i - 1];
    assert.ok(gap >= minGap - 1e-9, `${label} 相邻端口间距不足：${gap}`);
  }
}

/* ------------------------------------------------------------------ *
 * 1. 基础容错、纯函数不变性与 applyPortOffset
 * ------------------------------------------------------------------ */
section('基础容错与纯函数');

test('空输入 / 脏边（无 id、空 id、悬空端点）容错，不抛错且不产生 undefined 键', () => {
  assert.deepEqual(computePortFanout([], []), {});
  assert.deepEqual(computePortFanout(null, null), {});
  assert.deepEqual(computePortFanout(undefined, undefined), {});
  assert.deepEqual(computePortFanout({}, 'not-array'), {});

  const nodes = [
    null,
    42,
    { id: '' },
    mkNode('a', 0, 0),
    mkNode('b', 0, 400),
    mkNode('t', 400, 200),
  ];
  const edges = [
    null,
    42,
    {},
    { id: '', source: 'a', target: 't' },
    { source: 'a', target: 't' }, // 无 id 的脏边：跳过
    { id: 'ghost-source', source: 'missing', target: 't' },
    { id: 'ghost-target', source: 'a', target: 'missing' },
    { id: 'ghost-empty' },
    { id: 'a->t', source: 'a', target: 't' },
    { id: 'b->t', source: 'b', target: 't' },
  ];
  const fan = computePortFanout(nodes, edges, { layoutDir: 'TB' });
  assert.deepEqual(Object.keys(fan).sort(), ['a->t', 'b->t', 'ghost-empty', 'ghost-source', 'ghost-target']);
  assert.deepEqual(fan['ghost-source'], { sourceOffset: 0, targetOffset: 0 });
  assert.deepEqual(fan['ghost-target'], { sourceOffset: 0, targetOffset: 0 });
  assert.deepEqual(fan['ghost-empty'], { sourceOffset: 0, targetOffset: 0 });
  assert.equal('undefined' in fan, false);
  // 悬空边不参与汇聚分组，但有效边仍按 2 条汇聚对称分布
  assert.equal(fan['a->t'].targetOffset, -5.5);
  assert.equal(fan['b->t'].targetOffset, 5.5);
  assert.equal(fan['a->t'].sourceOffset, 0);
});

test('纯函数不变性：冻结入参不抛错、不改入参、多次调用结果一致', () => {
  const nodes = deepFreeze([
    mkNode('t', 400, 600),
    mkNode('a', 100, 100),
    mkNode('b', 400, 100),
    mkNode('c', 700, 100),
    mkNode('d', 1000, 100),
  ]);
  const edges = deepFreeze([
    { id: 'c->t', source: 'c', target: 't' },
    { id: 'a->t', source: 'a', target: 't' },
    { id: 'd->t', source: 'd', target: 't' },
    { id: 'b->t', source: 'b', target: 't' },
  ]);
  const options = deepFreeze({ layoutDir: 'TB', positions: positionsOf(nodes), nodeSizes: sizesOf(nodes) });
  const nodesSnap = clone(nodes);
  const edgesSnap = clone(edges);
  const optionsSnap = clone(options);

  const r1 = computePortFanout(nodes, edges, options);
  const r2 = computePortFanout(nodes, edges, options);
  assert.deepEqual(r1, r2);
  assert.deepEqual(clone(nodes), nodesSnap);
  assert.deepEqual(clone(edges), edgesSnap);
  assert.deepEqual(clone(options), optionsSnap);
  assert.equal(Object.getPrototypeOf(r1), Object.prototype);
  assert.notEqual(r1['c->t'], r1['a->t'], '结果每条边应有独立对象');

  r1['a->t'].targetOffset = 999;
  const r3 = computePortFanout(nodes, edges, options);
  assert.deepEqual(r3['a->t'], { sourceOffset: 0, targetOffset: -16.5 });
});

test('applyPortOffset：与 controlFor 对 side 的判定同规则，零/非法偏移原样返回，不改入参', () => {
  const base = Object.freeze({ x: 100, y: 200 });
  assert.deepEqual(applyPortOffset(base, 11, 'top'), { x: 111, y: 200 });
  assert.deepEqual(applyPortOffset(base, 11, 'bottom'), { x: 111, y: 200 });
  assert.deepEqual(applyPortOffset(base, -11, 'left'), { x: 100, y: 189 });
  assert.deepEqual(applyPortOffset(base, -11, 'right'), { x: 100, y: 189 });
  assert.deepEqual(applyPortOffset(base, 0, 'top'), { x: 100, y: 200 });
  assert.deepEqual(applyPortOffset(base, NaN, 'top'), { x: 100, y: 200 });
  assert.deepEqual(applyPortOffset(base, 11, 'diagonal'), { x: 100, y: 200 });
  assert.deepEqual(base, { x: 100, y: 200 });
});

/* ------------------------------------------------------------------ *
 * 2. 单边零偏移、对称分布、6 条汇聚、排序确定性与布局
 * ------------------------------------------------------------------ */
section('端口扇出规则');

test('单边（组内仅 1 条）两端偏移严格为 0（LR / TB 皆然）', () => {
  const nodes = [mkNode('a', 0, 0), mkNode('b', 400, 0)];
  const edges = [{ id: 'a->b', source: 'a', target: 'b' }];
  for (const layoutDir of ['LR', 'TB']) {
    const fan = computePortFanout(nodes, edges, { layoutDir });
    assert.deepEqual(fan, { 'a->b': { sourceOffset: 0, targetOffset: 0 } });
    assert.equal(Object.is(fan['a->b'].sourceOffset, 0), true);
    assert.equal(Object.is(fan['a->b'].targetOffset, 0), true);
  }
});

test('TB 3 条汇聚：按源节点 x 排序并中心对称错开，间距落在 10–12px', () => {
  const nodes = [
    mkNode('t', 400, 600),
    mkNode('s1', 100, 100),
    mkNode('s2', 400, 100),
    mkNode('s3', 700, 100),
  ];
  // 故意打乱输入顺序，验证排序不依赖边顺序
  const edges = [
    { id: 's3->t', source: 's3', target: 't' },
    { id: 's1->t', source: 's1', target: 't' },
    { id: 's2->t', source: 's2', target: 't' },
  ];
  const fan = computePortFanout(nodes, edges); // 自动识别为 TB（纵向位移占优）
  assert.equal(fan['s1->t'].targetOffset, -PORT_FANOUT_SPACING);
  assert.equal(fan['s2->t'].targetOffset, 0);
  assert.equal(fan['s3->t'].targetOffset, PORT_FANOUT_SPACING);
  assert.equal(fan['s1->t'].sourceOffset, 0);
  assert.equal(fan['s2->t'].sourceOffset, 0);
  assert.equal(fan['s3->t'].sourceOffset, 0);
  const offsets = ['s1->t', 's2->t', 's3->t'].map((id) => fan[id].targetOffset);
  assertSymmetric(offsets, 'TB 3 条');
  assertDistinctWithMinGap(offsets, 10, 'TB 3 条');
  const sorted = [...offsets].sort((a, b) => a - b);
  assert.ok(sorted[1] - sorted[0] >= 10 && sorted[1] - sorted[0] <= 12, '名义间距需在 10–12px');
});

test('LR 3 条汇聚：沿 y 轴按源节点 y 排序，自动识别 LR，间距 10–12px', () => {
  const nodes = [
    mkNode('t', 800, 400),
    mkNode('top', 100, 100),
    mkNode('mid', 100, 300),
    mkNode('bottom', 100, 500),
  ];
  const edges = [
    { id: 'mid->t', source: 'mid', target: 't' },
    { id: 'bottom->t', source: 'bottom', target: 't' },
    { id: 'top->t', source: 'top', target: 't' },
  ];
  const fan = computePortFanout(nodes, edges);
  assert.equal(fan['top->t'].targetOffset, -11);
  assert.equal(fan['mid->t'].targetOffset, 0);
  assert.equal(fan['bottom->t'].targetOffset, 11);
  const offsets = ['top->t', 'mid->t', 'bottom->t'].map((id) => fan[id].targetOffset);
  assertSymmetric(offsets, 'LR 3 条');
  assertDistinctWithMinGap(offsets, 10, 'LR 3 条');
});

test('6 条汇聚（TB）：互不重叠、中心对称、总跨度 ≤ 卡边 40%', () => {
  const sources = Array.from({ length: 6 }, (_, i) => mkNode(`s${i}`, 80 + i * 100, 100));
  const target = mkNode('t', 400, 800, 232, 148);
  const edges = [3, 0, 5, 2, 4, 1].map((i) => ({ id: `s${i}->t`, source: `s${i}`, target: 't' }));
  const fan = computePortFanout([target, ...sources], edges);
  const offsets = sources.map((s) => fan[`${s.id}->t`].targetOffset);
  assert.equal(new Set(offsets).size, 6);
  assert.equal(offsets.join(','), '-27.5,-16.5,-5.5,5.5,16.5,27.5');
  assertSymmetric(offsets, 'TB 6 条');
  assertDistinctWithMinGap(offsets, 10, 'TB 6 条');
  assert.ok(spanOf(offsets) <= 232 * PORT_FANOUT_SPAN_RATIO + 1e-9, '跨度不得超卡宽 40%');
  assert.ok(spanOf(offsets) === 55);
});

test('6 条汇聚（LR）：沿 y 轴分布、互不重叠、总跨度 ≤ 卡边 40%', () => {
  const sources = Array.from({ length: 6 }, (_, i) => mkNode(`s${i}`, 100, 60 + i * 60));
  const target = mkNode('t', 900, 300, 232, 148);
  const edges = [4, 1, 5, 0, 3, 2].map((i) => ({ id: `s${i}->t`, source: `s${i}`, target: 't' }));
  const fan = computePortFanout([target, ...sources], edges);
  const offsets = sources.map((s) => fan[`${s.id}->t`].targetOffset);
  assert.equal(new Set(offsets).size, 6);
  assert.equal(offsets.join(','), '-27.5,-16.5,-5.5,5.5,16.5,27.5');
  assertSymmetric(offsets, 'LR 6 条');
  assertDistinctWithMinGap(offsets, 10, 'LR 6 条');
  const span = spanOf(offsets);
  assert.ok(span <= 148 * PORT_FANOUT_SPAN_RATIO + 1e-9, `跨度 ${span} 不得超卡高 40%`);
});

test('总跨度封顶：卡边很短时压缩组内间距，仍保持对称且不重叠', () => {
  const sources = Array.from({ length: 6 }, (_, i) => mkNode(`s${i}`, 100, 60 + i * 60));
  const target = mkNode('t', 900, 300, 232, 110);
  const edges = sources.map((s) => ({ id: `${s.id}->t`, source: s.id, target: 't' }));
  const fan = computePortFanout([target, ...sources], edges, { layoutDir: 'LR' });
  const offsets = sources.map((s) => fan[`${s.id}->t`].targetOffset);
  const span = spanOf(offsets);
  assert.ok(span <= 110 * PORT_FANOUT_SPAN_RATIO + 1e-9, `跨度 ${span} 应被 40% 封顶`);
  assert.ok(Math.abs(span - 44) < 1e-9);
  assert.equal(new Set(offsets).size, 6);
  assertSymmetric(offsets, '短边 6 条');
  assertDistinctWithMinGap(offsets, 0.001, '短边 6 条');
  assert.equal(offsets.join(','), '-22,-13.2,-4.4,4.4,13.2,22');
});

test('排序确定性：输入边顺序打乱结果一致；并列按对端节点 id / 边 id 破平局', () => {
  // 相同 x 坐标的两个源节点：按对端节点 id 排序
  const sameXNodes = [mkNode('t', 400, 600), mkNode('s-b', 250, 100), mkNode('s-a', 250, 100)];
  const sameXEdgesA = [
    { id: 's-b->t', source: 's-b', target: 't' },
    { id: 's-a->t', source: 's-a', target: 't' },
  ];
  const sameXEdgesB = [...sameXEdgesA].reverse();
  const fanA = computePortFanout(sameXNodes, sameXEdgesA, { layoutDir: 'TB' });
  const fanB = computePortFanout(sameXNodes, sameXEdgesB, { layoutDir: 'TB' });
  assert.deepEqual(fanA, fanB);
  assert.equal(fanA['s-a->t'].targetOffset, -5.5);
  assert.equal(fanA['s-b->t'].targetOffset, 5.5);

  // 同一对节点间的平行边：按边 id 排序
  const parallelNodes = [mkNode('s', 100, 100), mkNode('t', 400, 600)];
  const parallelEdgesA = [
    { id: 'z-edge', source: 's', target: 't' },
    { id: 'a-edge', source: 's', target: 't' },
  ];
  const parallelEdgesB = [...parallelEdgesA].reverse();
  const pA = computePortFanout(parallelNodes, parallelEdgesA, { layoutDir: 'TB' });
  const pB = computePortFanout(parallelNodes, parallelEdgesB, { layoutDir: 'TB' });
  assert.deepEqual(pA, pB);
  assert.equal(pA['a-edge'].sourceOffset, -5.5);
  assert.equal(pA['a-edge'].targetOffset, -5.5);
  assert.equal(pA['z-edge'].sourceOffset, 5.5);
  assert.equal(pA['z-edge'].targetOffset, 5.5);

  // 缺少坐标的节点：回退 LR，按节点 id 稳定破平局
  const noPosNodes = [{ id: 't' }, { id: 'b' }, { id: 'a' }];
  const noPosEdgesA = [
    { id: 'b->t', source: 'b', target: 't' },
    { id: 'a->t', source: 'a', target: 't' },
  ];
  const npA = computePortFanout(noPosNodes, noPosEdgesA);
  const npB = computePortFanout(noPosNodes, [...noPosEdgesA].reverse());
  assert.deepEqual(npA, npB);
  assert.equal(npA['a->t'].targetOffset, -5.5);
  assert.equal(npA['b->t'].targetOffset, 5.5);
});

test('节点缺尺寸兜底 232；显式尺寸 / measured / options 映射均生效', () => {
  const nodesNoSize = [
    { id: 't', position: { x: 400, y: 800 } },
    ...Array.from({ length: 6 }, (_, i) => ({ id: `s${i}`, position: { x: 80 + i * 100, y: 100 } })),
  ];
  const edges = Array.from({ length: 6 }, (_, i) => ({ id: `s${i}->t`, source: `s${i}`, target: 't' }));
  const fanNoSize = computePortFanout(nodesNoSize, edges, { layoutDir: 'TB' });
  const offsets = Array.from({ length: 6 }, (_, i) => fanNoSize[`s${i}->t`].targetOffset);
  assert.equal(new Set(offsets).size, 6);
  assert.ok(spanOf(offsets) <= DEFAULT_NODE_WIDTH * PORT_FANOUT_SPAN_RATIO + 1e-9);

  // options 传 positions / nodeSizes 与直接写在节点上结果一致
  const sizedNodes = [mkNode('t', 400, 800), ...Array.from({ length: 6 }, (_, i) => mkNode(`s${i}`, 80 + i * 100, 100))];
  const fanEmbedded = computePortFanout(sizedNodes, edges, { layoutDir: 'TB' });
  const fanOptions = computePortFanout(
    sizedNodes.map((n) => ({ id: n.id })),
    edges,
    { layoutDir: 'TB', positions: positionsOf(sizedNodes), nodeSizes: sizesOf(sizedNodes) },
  );
  assert.deepEqual(fanOptions, fanEmbedded);

  // measured 尺寸（React Flow 实测结构）也被采用
  const measuredTarget = {
    id: 't',
    position: { x: 900, y: 300 },
    measured: { width: 232, height: DEFAULT_NODE_HEIGHT },
  };
  const sources = Array.from({ length: 6 }, (_, i) => ({
    id: `s${i}`,
    position: { x: 100, y: 60 + i * 60 },
    size: { width: 232, height: 148 },
  }));
  const measuredFan = computePortFanout([measuredTarget, ...sources], edges, { layoutDir: 'LR' });
  assert.equal(measuredFan['s0->t'].targetOffset, -27.5);

  // 真实卡宽参与 40% 封顶：16 条汇入宽卡比标准卡跨度更大且各自不超 40%
  const wideFan = computePortFanout(
    [
      { id: 't', position: { x: 1000, y: 1000 }, width: 372, height: 148 },
      ...Array.from({ length: 16 }, (_, i) => mkNode(`s${i}`, i * 40, 0)),
    ],
    Array.from({ length: 16 }, (_, i) => ({ id: `s${i}->t`, source: `s${i}`, target: 't' })),
    { layoutDir: 'TB' },
  );
  const wideOffsets = Array.from({ length: 16 }, (_, i) => wideFan[`s${i}->t`].targetOffset);
  assert.ok(spanOf(wideOffsets) <= 372 * PORT_FANOUT_SPAN_RATIO + 1e-9);
  assert.ok(spanOf(wideOffsets) > spanOf(offsets), '宽卡应允许更大跨度，证明使用真实宽度');
});

test('同一节点同时有出边与入边：sourceOffset / targetOffset 各自分组独立计算', () => {
  const center = mkNode('c', 700, 400, 232, 148);
  const sources = [mkNode('s1', 100, 100), mkNode('s2', 100, 400), mkNode('s3', 100, 700)];
  const targets = [mkNode('t1', 1300, 100), mkNode('t2', 1300, 400), mkNode('t3', 1300, 700)];
  const edges = [
    { id: 's1->c', source: 's1', target: 'c' },
    { id: 's2->c', source: 's2', target: 'c' },
    { id: 's3->c', source: 's3', target: 'c' },
    { id: 'c->t1', source: 'c', target: 't1' },
    { id: 'c->t2', source: 'c', target: 't2' },
    { id: 'c->t3', source: 'c', target: 't3' },
  ];
  const fan = computePortFanout([center, ...sources, ...targets], edges, { layoutDir: 'LR' });
  assert.equal(fan['s1->c'].targetOffset, -11);
  assert.equal(fan['s2->c'].targetOffset, 0);
  assert.equal(fan['s3->c'].targetOffset, 11);
  assert.equal(fan['c->t1'].sourceOffset, -11);
  assert.equal(fan['c->t2'].sourceOffset, 0);
  assert.equal(fan['c->t3'].sourceOffset, 11);
  assert.equal(fan['s1->c'].sourceOffset, 0);
  assert.equal(fan['c->t1'].targetOffset, 0);
});

test('偏移方向与布局一致：TB 沿 x 轴、LR 沿 y 轴', () => {
  const basePoint = { x: 300, y: 500 };
  const tb = applyPortOffset(basePoint, 11, 'top');
  const tbBottom = applyPortOffset(basePoint, -11, 'bottom');
  assert.deepEqual(tb, { x: 311, y: 500 });
  assert.deepEqual(tbBottom, { x: 289, y: 500 });

  const lrLeft = applyPortOffset(basePoint, 11, 'left');
  const lrRight = applyPortOffset(basePoint, -11, 'right');
  assert.deepEqual(lrLeft, { x: 300, y: 511 });
  assert.deepEqual(lrRight, { x: 300, y: 489 });
});

/* ------------------------------------------------------------------ *
 * 3. 几何偏移、箭头不重合且落在卡片边上、标签锚点同步
 * ------------------------------------------------------------------ */
section('连线几何与标签锚点');

test('edgeGeometry：未传 portOffsets 与传 0 偏移输出逐位一致', () => {
  const cases = [
    { sourceX: 0, sourceY: 0, targetX: 200, targetY: 100, sourcePosition: 'right', targetPosition: 'left', bend: null },
    {
      sourceX: 300,
      sourceY: 400,
      targetX: 520,
      targetY: 900,
      sourcePosition: 'bottom',
      targetPosition: 'top',
      bend: { dx: 35, dy: -20 },
    },
    {
      sourceX: -10.5,
      sourceY: 22.25,
      targetX: 400.75,
      targetY: 88.5,
      sourcePosition: 'right',
      targetPosition: 'left',
      bend: { dx: -12.3, dy: 7.8 },
      curvature: 0.25,
    },
  ];
  for (const c of cases) {
    const plain = computeEdgeGeometry(c);
    const zero = computeEdgeGeometry({ ...c, portOffsets: { sourceOffset: 0, targetOffset: 0 } });
    assert.deepStrictEqual(zero, plain);
    assert.deepStrictEqual(
      computeEdgeCenter({ ...c, portOffsets: { sourceOffset: 0, targetOffset: 0 } }),
      computeEdgeCenter(c),
    );
    assert.deepStrictEqual(
      defaultBezierControls({ ...c, portOffsets: { sourceOffset: 0, targetOffset: 0 } }),
      defaultBezierControls(c),
    );
    const t = 0.4;
    const pointer = cubicPointAt(plain, t);
    assert.deepStrictEqual(
      bendFromPointer({ ...c, t, x: pointer.x, y: pointer.y, portOffsets: { sourceOffset: 0, targetOffset: 0 } }),
      bendFromPointer({ ...c, t, x: pointer.x, y: pointer.y }),
    );
  }
  assert.deepStrictEqual(
    computeEdgeGeometry({ ...cases[0], portOffsets: null }),
    computeEdgeGeometry(cases[0]),
  );
});

test('带偏移的几何：TB 锚点与控制点沿 x 偏移、切线仍垂直，弯折解算同步', () => {
  const base = {
    sourceX: 500,
    sourceY: 248,
    targetX: 516,
    targetY: 600,
    sourcePosition: 'bottom',
    targetPosition: 'top',
  };
  const portOffsets = { sourceOffset: -11, targetOffset: 16.5 };
  const plain = computeEdgeGeometry(base);
  const g = computeEdgeGeometry({ ...base, portOffsets });
  assert.equal(g.sourceX, base.sourceX + portOffsets.sourceOffset);
  assert.equal(g.sourceY, base.sourceY);
  assert.equal(g.targetX, base.targetX + portOffsets.targetOffset);
  assert.equal(g.targetY, base.targetY);
  assert.equal(g.c1x, g.sourceX, 'TB 起点切线应保持垂直');
  assert.ok(g.c1y > g.sourceY);
  assert.equal(g.c2x, g.targetX, 'TB 终点切线应保持垂直');
  assert.ok(g.c2y < g.targetY);
  assert.notEqual(g.centerX, plain.centerX);
  assert.equal(g.centerY, plain.centerY);

  // 在偏移后的几何上取样点，bendFromPointer 应能解算出同样穿过该点的弯折
  const t = 0.42;
  const p = cubicPointAt(g, t);
  const bend = bendFromPointer({ ...base, portOffsets, t, x: p.x, y: p.y });
  const bent = computeEdgeGeometry({ ...base, portOffsets, bend });
  const got = cubicPointAt(bent, t);
  assert.ok(Math.abs(got.x - p.x) < 0.05, `x ${got.x} vs ${p.x}`);
  assert.ok(Math.abs(got.y - p.y) < 0.05, `y ${got.y} vs ${p.y}`);
});

test('带偏移的几何：LR 锚点与控制点沿 y 偏移、切线仍水平', () => {
  const base = {
    sourceX: 332,
    sourceY: 174,
    targetX: 900,
    targetY: 474,
    sourcePosition: 'right',
    targetPosition: 'left',
  };
  const portOffsets = { sourceOffset: -16.5, targetOffset: 22 };
  const g = computeEdgeGeometry({ ...base, portOffsets });
  assert.equal(g.sourceX, base.sourceX);
  assert.equal(g.sourceY, base.sourceY + portOffsets.sourceOffset);
  assert.equal(g.targetX, base.targetX);
  assert.equal(g.targetY, base.targetY + portOffsets.targetOffset);
  assert.equal(g.c1y, g.sourceY, 'LR 起点切线应保持水平');
  assert.ok(g.c1x > g.sourceX);
  assert.equal(g.c2y, g.targetY, 'LR 终点切线应保持水平');
  assert.ok(g.c2x < g.targetX);
});

test('6 条汇聚（TB）带偏移：箭头终点互不重合、各自落在卡片顶边上，方向语义不变', () => {
  const target = mkNode('t', 400, 600, 232, 148);
  const sources = Array.from({ length: 6 }, (_, i) => mkNode(`s${i}`, 80 + i * 90, 100, 232, 148));
  const edges = sources.map((s) => ({ id: `${s.id}->t`, source: s.id, target: 't' }));
  const fan = computePortFanout([target, ...sources], edges, { layoutDir: 'TB' });
  const baseTargetX = target.position.x + target.width / 2;
  const baseTargetY = target.position.y;
  const tips = [];

  for (const edge of edges) {
    const s = sources.find((n) => n.id === edge.source);
    const baseSourceX = s.position.x + s.width / 2;
    const baseSourceY = s.position.y + s.height;
    const offsets = fan[edge.id];
    const g = computeEdgeGeometry({
      sourceX: baseSourceX,
      sourceY: baseSourceY,
      targetX: baseTargetX,
      targetY: baseTargetY,
      sourcePosition: 'bottom',
      targetPosition: 'top',
      portOffsets: offsets,
    });
    assert.equal(g.sourceX, baseSourceX);
    assert.equal(g.sourceY, baseSourceY);
    assert.equal(g.targetX, baseTargetX + offsets.targetOffset);
    assert.equal(g.targetY, baseTargetY);
    assert.ok(g.targetX >= target.position.x && g.targetX <= target.position.x + target.width);
    assert.equal(g.targetY, target.position.y, '锚点应落在卡片顶边上');
    assert.equal(g.c2x, g.targetX);
    assert.equal(g.c2y < g.targetY, true);

    const forward = computeEdgeArrowGeometry(g, 'forward');
    assert.equal(forward.direction, 'forward');
    assert.equal(forward.arrows.length, 1);
    const arrow = forward.arrows[0];
    assert.equal(arrow.end, 'target');
    assert.ok(Math.abs(arrow.tip.x - g.targetX) < 1e-9, '箭头应垂直指向卡面');
    assert.ok(Math.abs(arrow.tip.y - (baseTargetY - 1)) < 1e-9);
    assert.ok(arrow.tip.x >= target.position.x && arrow.tip.x <= target.position.x + target.width);
    for (const wing of arrow.wings) {
      const wingLen = Math.hypot(wing.x - arrow.tip.x, wing.y - arrow.tip.y);
      assert.ok(Math.abs(wingLen - EDGE_ARROW_WING) < 0.02, `翼长应保持不变: ${wingLen}`);
    }
    tips.push(arrow.tip);

    const both = computeEdgeArrowGeometry(g, 'both');
    assert.equal(both.arrows.length, 2);
    const none = computeEdgeArrowGeometry(g, 'none');
    assert.equal(none.arrows.length, 0);
    assert.equal(none.trimmedPath, g.path);
  }

  assert.equal(new Set(tips.map((p) => `${p.x},${p.y}`)).size, 6, '6 个箭头终点不得重合');
  const xs = tips.map((p) => p.x).sort((a, b) => a - b);
  for (let i = 1; i < xs.length; i += 1) {
    assert.ok(xs[i] - xs[i - 1] >= 10, `相邻箭头间距不足: ${xs[i] - xs[i - 1]}`);
  }
});

test('6 条汇聚（LR）带偏移：箭头终点互不重合、各自落在卡片左边上', () => {
  const target = mkNode('t', 900, 400, 232, 148);
  const sources = Array.from({ length: 6 }, (_, i) => mkNode(`s${i}`, 100, 60 + i * 60, 232, 148));
  const edges = sources.map((s) => ({ id: `${s.id}->t`, source: s.id, target: 't' }));
  const fan = computePortFanout([target, ...sources], edges, { layoutDir: 'LR' });
  const baseTargetX = target.position.x;
  const baseTargetY = target.position.y + target.height / 2;
  const tips = [];

  for (const edge of edges) {
    const s = sources.find((n) => n.id === edge.source);
    const baseSourceX = s.position.x + s.width;
    const baseSourceY = s.position.y + s.height / 2;
    const offsets = fan[edge.id];
    const g = computeEdgeGeometry({
      sourceX: baseSourceX,
      sourceY: baseSourceY,
      targetX: baseTargetX,
      targetY: baseTargetY,
      sourcePosition: 'right',
      targetPosition: 'left',
      portOffsets: offsets,
    });
    assert.equal(g.sourceX, baseSourceX);
    assert.equal(g.sourceY, baseSourceY + offsets.sourceOffset);
    assert.equal(g.targetX, baseTargetX);
    assert.equal(g.targetY, baseTargetY + offsets.targetOffset);
    assert.equal(g.targetX, target.position.x, '锚点应落在卡片左边上');
    assert.ok(g.targetY >= target.position.y && g.targetY <= target.position.y + target.height);
    assert.equal(g.c2y, g.targetY);
    assert.equal(g.c2x < g.targetX, true);

    const arrow = computeEdgeArrowGeometry(g, 'forward').arrows[0];
    assert.ok(Math.abs(arrow.tip.y - g.targetY) < 1e-9, '箭头应水平指向卡面');
    assert.ok(Math.abs(arrow.tip.x - (baseTargetX - 1)) < 1e-9);
    assert.ok(arrow.tip.y >= target.position.y && arrow.tip.y <= target.position.y + target.height);
    for (const wing of arrow.wings) {
      const wingLen = Math.hypot(wing.x - arrow.tip.x, wing.y - arrow.tip.y);
      assert.ok(Math.abs(wingLen - EDGE_ARROW_WING) < 0.02);
    }
    tips.push(arrow.tip);
  }

  assert.equal(new Set(tips.map((p) => `${p.x},${p.y}`)).size, 6, '6 个箭头终点不得重合');
  const ys = tips.map((p) => p.y).sort((a, b) => a - b);
  for (let i = 1; i < ys.length; i += 1) {
    assert.ok(ys[i] - ys[i - 1] >= 10, `相邻箭头间距不足: ${ys[i] - ys[i - 1]}`);
  }
});

test('labelLayout：estimateEdgeAnchor 默认不变，传入偏移后锚点与几何中心一致', () => {
  const nodes = [
    mkNode('t', 400, 600),
    mkNode('s1', 100, 100),
    mkNode('s2', 400, 100),
    mkNode('s3', 700, 100),
  ];
  const edges = [
    { id: 's1->t', source: 's1', target: 't', label: '甲' },
    { id: 's2->t', source: 's2', target: 't', label: '乙' },
    { id: 's3->t', source: 's3', target: 't', label: '丙' },
  ];
  const positions = positionsOf(nodes);
  const nodeSizes = sizesOf(nodes);
  const nodesById = new Map(nodes.map((n) => [n.id, n]));
  const fan = computePortFanout(nodes, edges, { layoutDir: 'TB' });
  const edge = edges[0];
  const baseArgs = {
    edge,
    nodesById,
    positions,
    nodeSizes,
    layoutDir: 'TB',
    bend: null,
  };
  const plain = estimateEdgeAnchor(baseArgs);
  const zero = estimateEdgeAnchor({ ...baseArgs, portOffsets: { sourceOffset: 0, targetOffset: 0 } });
  assert.deepStrictEqual(zero, plain);

  const shifted = estimateEdgeAnchor({ ...baseArgs, portOffsets: fan[edge.id] });
  assert.equal(shifted.targetX, plain.targetX + fan[edge.id].targetOffset);
  assert.equal(shifted.targetY, plain.targetY);
  assert.equal(shifted.sourceX, plain.sourceX);
  assert.equal(shifted.sourceY, plain.sourceY);

  const geometry = computeEdgeGeometry({
    sourceX: plain.sourceX,
    sourceY: plain.sourceY,
    targetX: plain.targetX,
    targetY: plain.targetY,
    sourcePosition: plain.sourcePosition,
    targetPosition: plain.targetPosition,
    bend: null,
    portOffsets: fan[edge.id],
  });
  assert.equal(shifted.x, geometry.centerX);
  assert.equal(shifted.y, geometry.centerY);
  assert.equal(shifted.x, computeEdgeCenter({ ...plain, bend: null, portOffsets: fan[edge.id] }).centerX);

  // computeBoardLabelLayout 支持可选 portFanout 透传
  const layoutArgs = {
    edges,
    nodes,
    positions,
    nodeSizes,
    layoutDir: 'TB',
    edgeBends: {},
    selection: null,
    editingEdgeId: null,
    pillSizes: {},
  };
  const layoutPlain = computeBoardLabelLayout(layoutArgs);
  const layoutWithFan = computeBoardLabelLayout({ ...layoutArgs, portFanout: fan });
  const itemPlain = layoutPlain.items.find((item) => item.edgeId === edge.id);
  const itemWithFan = layoutWithFan.items.find((item) => item.edgeId === edge.id);
  assert.equal(itemPlain.anchorX, plain.x);
  assert.equal(itemPlain.anchorY, plain.y);
  assert.equal(itemWithFan.anchorX, shifted.x);
  assert.equal(itemWithFan.anchorY, shifted.y);
});

/* ------------------------------------------------------------------ */
console.log(`\n通过 ${passed} 项，失败 ${failures.length} 项`);
if (failures.length > 0) {
  process.exitCode = 1;
}
