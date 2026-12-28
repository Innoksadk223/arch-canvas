#!/usr/bin/env node
/**
 * 连线方向 DSL（-> / <-> / -- + 中文符号）+ normalizeEdges + 开放 V 形箭头几何 + 反转纯函数自测
 * 运行：node web/test-edgeDirection.mjs
 */
import assert from 'node:assert/strict';
import {
  parseArchMd,
  serializeArchMd,
  compactEdgeLines,
  normalizeEdges,
  normalizeEdgeDirection,
} from '../shared/dsl.mjs';
import {
  computeEdgeGeometry,
  computeEdgeArrowGeometry,
  cubicDerivativeAt,
  EDGE_ARROW_WING,
  EDGE_ARROW_ANGLE_DEG,
} from './src/utils/edgeGeometry.js';
import { setEdgeDirectionInList, reverseEdgeInList } from './src/utils/edgeDirection.js';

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

const NODES = `## 节点
- [a] A
- [b] B
- [c] C
- [d] D
`;

test('解析三种方向语法与标签：-> / <-> / --（含中文 → ↔ —）', () => {
  const md = `# 方向

${NODES}
## 连线
a -> b : 推动
b <-> c : 互相制约
c -- d : 同属阵营
a → b, c
b ↔ d
c — a
`;
  const p = parseArchMd(md);
  assert.deepEqual(
    p.edges.map((e) => [e.id, e.label, e.direction || 'forward']),
    [
      ['a->b', '推动', 'forward'],
      ['b->c', '互相制约', 'both'],
      ['c->d', '同属阵营', 'none'],
      ['a->c', '', 'forward'],
      ['b->d', '', 'both'],
      ['c->a', '', 'none'],
    ],
  );
  // 默认 forward 不写入 direction 字段
  assert.equal('direction' in p.edges[0], false);
  assert.equal(p.edges[1].direction, 'both');
  assert.equal(p.edges[2].direction, 'none');
});

test('分组与链式：a <-> b, c 与 a -- b, c 展开，混合方向链逐段保留方向', () => {
  const md = `# 链

## 节点
- [a] A
- [b] B
- [c] C
- [d] D
- [e] E

## 连线
a <-> b, c : 双向组
d -- b, c : 同属阵营
a -> e <-> c -- d
a -> d -> e
`;
  const p = parseArchMd(md);
  assert.deepEqual(
    p.edges.map((e) => [e.source, e.target, e.label, e.direction || 'forward']),
    [
      ['a', 'b', '双向组', 'both'],
      ['a', 'c', '双向组', 'both'],
      ['d', 'b', '同属阵营', 'none'],
      ['d', 'c', '同属阵营', 'none'],
      ['a', 'e', '', 'forward'],
      ['e', 'c', '', 'both'],
      ['c', 'd', '', 'none'],
      ['a', 'd', '', 'forward'],
      ['d', 'e', '', 'forward'],
    ],
  );
});

test('--- 分割线、Markdown 列表行、未知节点与普通文字不误判为 -- 连线', () => {
  const md = `# 防误判

## 节点
- [a] A
- [b] B
- [c] C
- [d] D

## 连线
a -> b
---
a -- c
---
a -- ghost
- 普通列表 -- 说明
这不是连线 -- 只是文字
`;
  const p = parseArchMd(md);
  assert.deepEqual(
    p.edges.map((e) => [e.source, e.target, e.direction || 'forward']),
    [
      ['a', 'b', 'forward'],
      ['a', 'c', 'none'],
    ],
  );
  // serialize 输出不会产生孤立 --- 或把标签混并
  const out = serializeArchMd(p);
  assert.ok(out.includes('a -> b'));
  assert.ok(out.includes('a -- c'));
  assert.equal(out.includes('ghost'), false);
});

test('序列化：forward 逐字节保持旧格式；三种方向分别输出且不混并；往返幂等', () => {
  const forwardOnly = serializeArchMd({
    title: 'T',
    nodes: [
      { id: 'a', title: 'A', detail: '', details: [], tags: [] },
      { id: 'b', title: 'B', detail: '', details: [], tags: [] },
      { id: 'c', title: 'C', detail: '', details: [], tags: [] },
    ],
    edges: [
      { source: 'a', target: 'b', label: '同标签' },
      { source: 'b', target: 'c', label: '同标签' },
    ],
  });
  assert.ok(forwardOnly.includes('\n## 连线\na -> b -> c : 同标签\n'), forwardOnly);

  assert.deepEqual(
    compactEdgeLines([
      { source: 'a', target: 'b', label: 'x', direction: 'both' },
      { source: 'b', target: 'c', label: 'x', direction: 'both' },
      { source: 'c', target: 'd', label: 'x', direction: 'none' },
      { source: 'd', target: 'a', label: 'x', direction: 'forward' },
    ]),
    ['a <-> b <-> c : x', 'c -- d : x', 'd -> a : x'],
  );

  const structured = {
    title: '往返',
    desc: '方向',
    nodes: ['a', 'b', 'c', 'd'].map((id) => ({ id, title: id.toUpperCase(), detail: '', details: [], tags: [] })),
    edges: [
      { source: 'a', target: 'b', label: '单向' },
      { source: 'b', target: 'c', label: '双向', direction: 'both' },
      { source: 'c', target: 'd', label: '无向', direction: 'none' },
      { source: 'a', target: 'c', label: '双向', direction: 'both' },
    ],
  };
  const md1 = serializeArchMd(structured);
  const p1 = parseArchMd(md1);
  assert.deepEqual(
    p1.edges.map((e) => [e.id, e.label, e.direction || 'forward']),
    [
      ['a->b', '单向', 'forward'],
      ['b->c', '双向', 'both'],
      ['c->d', '无向', 'none'],
      ['a->c', '双向', 'both'],
    ],
  );
  const md2 = serializeArchMd(p1);
  assert.equal(md2, md1, '三种方向往返应幂等');
  const p2 = parseArchMd(md2);
  assert.deepEqual(p2, p1);
});

test('normalizeEdges：合法方向保留、forward 省略字段、符号/中文别名兼容、非法回退 forward', () => {
  assert.equal(normalizeEdgeDirection('both'), 'both');
  assert.equal(normalizeEdgeDirection('↔'), 'both');
  assert.equal(normalizeEdgeDirection('<->'), 'both');
  assert.equal(normalizeEdgeDirection('none'), 'none');
  assert.equal(normalizeEdgeDirection('—'), 'none');
  assert.equal(normalizeEdgeDirection('--'), 'none');
  assert.equal(normalizeEdgeDirection('weird'), 'forward');
  assert.equal(normalizeEdgeDirection(undefined), 'forward');

  const edges = normalizeEdges(
    [
      { source: 'a', target: 'b', label: 'f', direction: 'forward' },
      { source: 'b', target: 'c', label: 'b', direction: '<->' },
      { source: 'c', target: 'd', label: 'n', direction: '--' },
      { source: 'd', target: 'a', label: 'x', direction: 'bogus' },
      { source: 'a', target: 'ghost', direction: 'both' },
    ],
    ['a', 'b', 'c', 'd'],
  );
  assert.deepEqual(edges, [
    { id: 'a->b', source: 'a', target: 'b', label: 'f' },
    { id: 'b->c', source: 'b', target: 'c', label: 'b', direction: 'both' },
    { id: 'c->d', source: 'c', target: 'd', label: 'n', direction: 'none' },
    { id: 'd->a', source: 'd', target: 'a', label: 'x' },
  ]);
  assert.equal('direction' in edges[0], false);
  assert.equal('direction' in edges[3], false);
});

test('setEdgeDirectionInList / reverseEdgeInList：切换、反转、非单向拒绝、重复反向边拒绝', () => {
  const base = [
    { id: 'a->b', source: 'a', target: 'b', label: 'x' },
    { id: 'b->c', source: 'b', target: 'c', label: 'y', direction: 'both' },
  ];
  const toBoth = setEdgeDirectionInList(base, 'a->b', 'both');
  assert.equal(toBoth.changed, true);
  assert.equal(toBoth.edges[0].direction, 'both');
  const back = setEdgeDirectionInList(toBoth.edges, 'a->b', 'forward');
  assert.equal(back.changed, true);
  assert.equal('direction' in back.edges[0], false);
  const noop = setEdgeDirectionInList(back.edges, 'a->b', 'forward');
  assert.equal(noop.changed, false);

  const rev = reverseEdgeInList(base, 'a->b');
  assert.equal(rev.ok, true);
  assert.equal(rev.newId, 'b->a');
  assert.deepEqual(rev.edges[0], { id: 'b->a', source: 'b', target: 'a', label: 'x' });

  assert.equal(reverseEdgeInList(base, 'b->c').reason, 'not-forward');
  const dup = reverseEdgeInList([...base, { id: 'b->a', source: 'b', target: 'a', label: '' }], 'a->b');
  assert.equal(dup.ok, false);
  assert.equal(dup.reason, 'duplicate');
  assert.equal(dup.source, 'b');
  assert.equal(dup.target, 'a');
});

function pathPoints(d) {
  return [...d.matchAll(/-?\d+(?:\.\d+)?/g)].map((m) => Number(m[0]));
}

test('开放 V 形箭头：forward 单端 / both 双端 / none 无箭头；翼长与张角符合制图比例', () => {
  const geom = computeEdgeGeometry({
    sourceX: 0,
    sourceY: 0,
    targetX: 240,
    targetY: 40,
    sourcePosition: 'right',
    targetPosition: 'left',
  });
  const fwd = computeEdgeArrowGeometry(geom, 'forward');
  assert.equal(fwd.arrows.length, 1);
  assert.equal(fwd.arrows[0].end, 'target');
  const both = computeEdgeArrowGeometry(geom, 'both');
  assert.equal(both.arrows.length, 2);
  assert.deepEqual(
    both.arrows.map((a) => a.end),
    ['source', 'target'],
  );
  const none = computeEdgeArrowGeometry(geom, 'none');
  assert.equal(none.arrows.length, 0);
  assert.equal(none.trimmedPath, geom.path);

  // 箭头尖位于端口内侧 1px（相对行进方向）
  assert.ok(Math.abs(both.arrows[1].tip.x - (geom.targetX - 1)) < 0.6);
  // 翼长 ≈ 8.5，两翼相对轴线夹角 ≈ 28°
  const arrow = both.arrows[1];
  const [w1, w2] = arrow.wings;
  const len1 = Math.hypot(w1.x - arrow.tip.x, w1.y - arrow.tip.y);
  const len2 = Math.hypot(w2.x - arrow.tip.x, w2.y - arrow.tip.y);
  assert.ok(Math.abs(len1 - EDGE_ARROW_WING) < 0.05, `wing1=${len1}`);
  assert.ok(Math.abs(len2 - EDGE_ARROW_WING) < 0.05, `wing2=${len2}`);
  const d = cubicDerivativeAt(geom, 1);
  const dl = Math.hypot(d.x, d.y);
  const ux = d.x / dl;
  const uy = d.y / dl;
  const cosHalf = ((w1.x - arrow.tip.x) * -ux + (w1.y - arrow.tip.y) * -uy) / len1;
  const angle = (Math.acos(Math.max(-1, Math.min(1, cosHalf))) * 180) / Math.PI;
  assert.ok(Math.abs(angle - EDGE_ARROW_ANGLE_DEG) < 0.5, `angle=${angle}`);

  // 线身回缩约 2.75px（尖 1px + 回缩 1.75px）：解析 trimmedPath 的终点靠近目标但略短
  const nums = pathPoints(fwd.trimmedPath);
  const endX = nums[nums.length - 2];
  const endY = nums[nums.length - 1];
  const distToTarget = Math.hypot(endX - geom.targetX, endY - geom.targetY);
  assert.ok(distToTarget > 2.2 && distToTarget < 3.4, `trimEnd=${distToTarget}`);
  // forward 起点不截断
  assert.ok(Math.hypot(nums[0] - geom.sourceX, nums[1] - geom.sourceY) < 0.05);
  const bothNums = pathPoints(both.trimmedPath);
  const startTrim = Math.hypot(bothNums[0] - geom.sourceX, bothNums[1] - geom.sourceY);
  assert.ok(startTrim > 2.2 && startTrim < 3.4, `trimStart=${startTrim}`);
});

test('弯折曲线箭头切线贴合真实曲线末端切线（不是固定水平方向）', () => {
  const geom = computeEdgeGeometry({
    sourceX: 0,
    sourceY: 0,
    targetX: 260,
    targetY: 120,
    sourcePosition: 'right',
    targetPosition: 'left',
    bend: { dx: 20, dy: -90 },
  });
  const both = computeEdgeArrowGeometry(geom, 'both');
  const target = both.arrows.find((a) => a.end === 'target');
  const d1 = cubicDerivativeAt(geom, 1);
  const l1 = Math.hypot(d1.x, d1.y);
  const u1 = { x: d1.x / l1, y: d1.y / l1 };
  // 两翼中点到 tip 的方向的反向，应平分轴线，与切线方向一致
  const mid = { x: (target.wings[0].x + target.wings[1].x) / 2, y: (target.wings[0].y + target.wings[1].y) / 2 };
  const axis = { x: target.tip.x - mid.x, y: target.tip.y - mid.y };
  const al = Math.hypot(axis.x, axis.y);
  const dot = (axis.x / al) * u1.x + (axis.y / al) * u1.y;
  assert.ok(dot > 0.999, `target arrow axis should follow tangent, dot=${dot}`);

  const source = both.arrows.find((a) => a.end === 'source');
  const d0 = cubicDerivativeAt(geom, 0);
  const l0 = Math.hypot(d0.x, d0.y);
  const u0 = { x: d0.x / l0, y: d0.y / l0 };
  const mid0 = { x: (source.wings[0].x + source.wings[1].x) / 2, y: (source.wings[0].y + source.wings[1].y) / 2 };
  const axis0 = { x: source.tip.x - mid0.x, y: source.tip.y - mid0.y };
  const al0 = Math.hypot(axis0.x, axis0.y);
  // 起点箭头指向曲线外侧（与起点切线相反）
  const dot0 = (axis0.x / al0) * u0.x + (axis0.y / al0) * u0.y;
  assert.ok(dot0 < -0.999, `source arrow should point outward, dot=${dot0}`);
});

console.log(`\n连线方向与箭头几何：${passed} 项通过${failures.length ? `，${failures.length} 项失败` : ''}`);
if (failures.length) {
  process.exitCode = 1;
} else {
  console.log('全部通过 ✅');
}
