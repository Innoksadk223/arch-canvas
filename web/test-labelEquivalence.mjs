#!/usr/bin/env node
/**
 * 标签落位与连线几何的新旧等价性回归：
 * 用冻结基线（7c79ae5）实现作为参照，在固定图、密集随机图、选中/编辑、弯折、极端输入上
 * 断言新实现输出逐字段完全一致（坐标、顺序、路径字符串、箭头几何）。
 * 运行：node web/test-labelEquivalence.mjs
 */
import assert from 'node:assert/strict';
import * as newGeometry from './src/utils/edgeGeometry.js';
import * as newLabels from './src/utils/labelLayout.js';
import * as oldGeometry from './test-legacy-ref/edgeGeometry.mjs';
import * as oldLabels from './test-legacy-ref/labelLayout.mjs';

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

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function makeGraph({ nodeCount, edgeCount, seed = 42, grid = 320 }) {
  const rand = mulberry32(seed);
  const nodes = Array.from({ length: nodeCount }, (_, i) => ({
    id: `n${i}`,
    title: `节点${i}`,
    detail: `说明 ${i}`,
    details: [],
    tags: [],
  }));
  const positions = {};
  const cols = Math.ceil(Math.sqrt(nodeCount));
  for (let i = 0; i < nodeCount; i += 1) {
    positions[`n${i}`] = { x: (i % cols) * grid, y: Math.floor(i / cols) * 220 };
  }
  const labels = ['登记候选', '待清路径', '主流程', '旁路', '同步', ''];
  const edges = [];
  const seen = new Set();
  let guard = 0;
  while (edges.length < edgeCount && guard < edgeCount * 60) {
    guard += 1;
    const a = Math.floor(rand() * nodeCount);
    const b = Math.floor(rand() * nodeCount);
    if (a === b) continue;
    const id = `n${a}->n${b}`;
    if (seen.has(id)) continue;
    seen.add(id);
    edges.push({ id, source: `n${a}`, target: `n${b}`, label: labels[Math.floor(rand() * labels.length)] });
  }
  const nodeSizes = {};
  for (const n of nodes) nodeSizes[n.id] = { width: 232, height: 148 };
  return { nodes, edges, positions, nodeSizes, layoutDir: 'LR', edgeBends: {}, pillSizes: {} };
}

const POSITIONS = ['left', 'right', 'top', 'bottom', 'unknown'];

test('edgeGeometry：固定与随机输入下新旧输出完全一致（含路径/中心/控制点）', () => {
  const rand = mulberry32(7);
  const cases = [];
  for (let i = 0; i < 120; i += 1) {
    cases.push({
      sourceX: Math.round((rand() * 1200 - 600) * 100) / 100,
      sourceY: Math.round((rand() * 900 - 450) * 100) / 100,
      targetX: Math.round((rand() * 1200 - 600) * 100) / 100,
      targetY: Math.round((rand() * 900 - 450) * 100) / 100,
      sourcePosition: POSITIONS[Math.floor(rand() * POSITIONS.length)],
      targetPosition: POSITIONS[Math.floor(rand() * POSITIONS.length)],
      bend: i % 4 === 0 ? null : i % 4 === 1 ? { dx: (rand() - 0.5) * 180, dy: (rand() - 0.5) * 120 } : { dx: 0.2, dy: -0.3 },
      curvature: i % 5 === 0 ? 0.25 : 0.3,
    });
  }
  cases.push(
    { sourceX: 10, sourceY: 20, targetX: 10, targetY: 20, sourcePosition: 'right', targetPosition: 'left', bend: null },
    { sourceX: 0, sourceY: 0, targetX: 0.01, targetY: 0, sourcePosition: 'right', targetPosition: 'left', bend: { dx: 40, dy: 30 } },
    { sourceX: 0, sourceY: 0, targetX: 5000, targetY: 3000, sourcePosition: 'bottom', targetPosition: 'top', bend: { dx: -123.45, dy: 987.65 } },
  );
  for (const c of cases) {
    const next = newGeometry.computeEdgeGeometry(c);
    const prev = oldGeometry.computeEdgeGeometry(c);
    assert.deepStrictEqual(next, prev);
    assert.deepStrictEqual(newGeometry.computeEdgeCenter(c), { centerX: prev.centerX, centerY: prev.centerY });
  }
});

test('edgeGeometry 箭头几何：forward/both/none 与退化输入完全一致', () => {
  const rand = mulberry32(11);
  const cases = [];
  for (let i = 0; i < 80; i += 1) {
    cases.push({
      sourceX: (rand() - 0.5) * 800,
      sourceY: (rand() - 0.5) * 600,
      targetX: (rand() - 0.5) * 800,
      targetY: (rand() - 0.5) * 600,
      sourcePosition: POSITIONS[Math.floor(rand() * POSITIONS.length)],
      targetPosition: POSITIONS[Math.floor(rand() * POSITIONS.length)],
      bend: i % 3 === 0 ? { dx: (rand() - 0.5) * 240, dy: (rand() - 0.5) * 160 } : null,
    });
  }
  // 短连线 / 零长度 / 极小距离，覆盖不做截断与退化回退分支
  cases.push(
    { sourceX: 0, sourceY: 0, targetX: 0.5, targetY: 0.5, sourcePosition: 'right', targetPosition: 'left', bend: null },
    { sourceX: 50, sourceY: 70, targetX: 50, targetY: 70, sourcePosition: 'right', targetPosition: 'left', bend: null },
    { sourceX: 0, sourceY: 0, targetX: 6, targetY: 0, sourcePosition: 'right', targetPosition: 'left', bend: null },
  );
  for (const c of cases) {
    const g = newGeometry.computeEdgeGeometry(c);
    const legacyG = oldGeometry.computeEdgeGeometry(c);
    for (const dir of ['forward', 'both', 'none', 'weird']) {
      assert.deepStrictEqual(
        newGeometry.computeEdgeArrowGeometry(g, dir),
        oldGeometry.computeEdgeArrowGeometry(legacyG, dir),
      );
    }
    assert.deepStrictEqual(newGeometry.computeEdgeArrowGeometry(null, 'both'), oldGeometry.computeEdgeArrowGeometry(null, 'both'));
  }
});

test('edgeGeometry 拖拽解算：findNearestT / bendFromPointer / normalizeBend 完全一致', () => {
  const rand = mulberry32(13);
  for (let i = 0; i < 40; i += 1) {
    const base = {
      sourceX: (rand() - 0.5) * 400,
      sourceY: (rand() - 0.5) * 300,
      targetX: (rand() - 0.5) * 700,
      targetY: (rand() - 0.5) * 500,
      sourcePosition: POSITIONS[Math.floor(rand() * POSITIONS.length)],
      targetPosition: POSITIONS[Math.floor(rand() * POSITIONS.length)],
      bend: { dx: (rand() - 0.5) * 200, dy: (rand() - 0.5) * 200 },
    };
    const g = newGeometry.computeEdgeGeometry(base);
    const lg = oldGeometry.computeEdgeGeometry(base);
    const px = (rand() - 0.5) * 700;
    const py = (rand() - 0.5) * 500;
    assert.equal(newGeometry.findNearestT(g, px, py), oldGeometry.findNearestT(lg, px, py));
    const t = rand();
    const x = (rand() - 0.5) * 700;
    const y = (rand() - 0.5) * 500;
    assert.deepStrictEqual(
      newGeometry.bendFromPointer({ ...base, t, x, y }),
      oldGeometry.bendFromPointer({ ...base, t, x, y }),
    );
    assert.deepStrictEqual(newGeometry.normalizeBend(base.bend), oldGeometry.normalizeBend(base.bend));
  }
});

test('buildPillMeta：与旧实现条目顺序、字段逐项一致（含选中/编辑/空白标签/平局）', () => {
  const base = makeGraph({ nodeCount: 14, edgeCount: 46, seed: 3 });
  // 追加空白标签、重复目标平局边、缺失位置的边，覆盖各分支
  base.edges.push(
    { id: 'n1->n2', source: 'n1', target: 'n2', label: '  ' },
    { id: 'n2->n2x', source: 'n2', target: 'n2x', label: '平局' },
    { id: 'n3->n2x', source: 'n3', target: 'n2x', label: '平局' },
    { id: 'n4->n2x', source: 'n4', target: 'n2x', label: ' 平局 ' },
    { id: 'n9->n9', source: 'n9', target: 'n9', label: '' },
    { id: 'missing->n1', source: 'missing', target: 'n1', label: '缺位' },
    { id: 'n1->missing', source: 'n1', target: 'missing', label: '缺位' },
  );
  const selections = [
    null,
    { type: 'edge', id: 'n1->n2' },
    { type: 'node', id: 'n1' },
    { type: 'edge', id: 'n3->n2x' },
  ];
  for (const selection of selections) {
    for (const editingEdgeId of [null, 'n1->n2', 'n3->n2x', 'missing']) {
      const next = newLabels.buildPillMeta({ edges: base.edges, positions: base.positions, selection, editingEdgeId });
      const prev = oldLabels.buildPillMeta({ edges: base.edges, positions: base.positions, selection, editingEdgeId });
      assert.deepStrictEqual([...next.entries()], [...prev.entries()]);
    }
  }
});

test('computeLabelPlacements：固定拥挤输入与旧实现坐标、顺序、四舍五入完全一致', () => {
  const rand = mulberry32(19);
  for (let round = 0; round < 6; round += 1) {
    const items = [];
    const count = round < 2 ? 12 : 45 + round * 5;
    for (let i = 0; i < count; i += 1) {
      items.push({
        key: `k${i}`,
        width: 40 + Math.round(rand() * 150),
        height: round % 2 ? 26 : 30 + Math.round(rand() * 12),
        anchorX: 500 + Math.round(rand() * 260),
        anchorY: 500 + Math.round(rand() * 180),
      });
    }
    const obstacles = {
      rects: Array.from({ length: 6 }, (_, i) => ({
        x1: 380 + i * 90,
        y1: 420 + (i % 3) * 70,
        x2: 560 + i * 90,
        y2: 560 + (i % 3) * 70,
      })),
      ports: Array.from({ length: 12 }, (_, i) => ({ x: 460 + i * 45, y: 520 + (i % 4) * 60 })),
    };
    const next = newLabels.computeLabelPlacements({ items, obstacles });
    const prev = oldLabels.computeLabelPlacements({ items, obstacles });
    assert.deepStrictEqual([...next.entries()], [...prev.entries()]);
  }
  // 极端落位：主搜索半径内放不下，必须走 WIDE_CANDIDATES 兜底
  const hugeItems = Array.from({ length: 3 }, (_, i) => ({
    key: `h${i}`,
    width: 900,
    height: 900,
    anchorX: 100,
    anchorY: 100,
  }));
  assert.deepStrictEqual(
    [...newLabels.computeLabelPlacements({ items: hugeItems, obstacles: { rects: [], ports: [] } }).entries()],
    [...oldLabels.computeLabelPlacements({ items: hugeItems, obstacles: { rects: [], ports: [] } }).entries()],
  );
});

test('computeLabelPlacements：负坐标区域与旧实现完全一致', () => {
  const rand = mulberry32(23);
  const items = Array.from({ length: 100 }, (_, i) => ({
    key: `neg-${i}`,
    width: 40 + Math.round(rand() * 160),
    height: 26,
    anchorX: -3000 + Math.round(rand() * 300),
    anchorY: -2000 + Math.round(rand() * 300),
  }));
  const obstacles = {
    rects: [{ x1: -3200, y1: -2200, x2: -2900, y2: -2000 }],
    ports: [{ x: -3100, y: -2100 }, { x: -2950, y: -2050 }],
  };
  assert.deepStrictEqual(
    [...newLabels.computeLabelPlacements({ items, obstacles }).entries()],
    [...oldLabels.computeLabelPlacements({ items, obstacles }).entries()],
  );
});

test('computeBoardLabelLayout：密集图 + 弯折 + 选中/编辑/自定义胶囊尺寸与旧实现完全一致', () => {
  const graph = makeGraph({ nodeCount: 100, edgeCount: 280, seed: 42 });
  // 混合 TB/LR、弯折、实测胶囊尺寸与缺失尺寸
  const bends = {};
  for (let i = 0; i < graph.edges.length; i += 9) {
    bends[graph.edges[i].id] = { dx: (i % 5) * 12 - 20, dy: (i % 7) * 9 - 15 };
  }
  const pillSizes = {};
  for (let i = 0; i < graph.edges.length; i += 13) {
    pillSizes[`edge:${graph.edges[i].id}`] = { w: 64 + (i % 90), h: 24 + (i % 5) };
  }
  const scenarios = [
    { layoutDir: 'LR', selection: null, editingEdgeId: null },
    { layoutDir: 'TB', selection: null, editingEdgeId: null },
    { layoutDir: 'LR', selection: { type: 'edge', id: graph.edges[3].id }, editingEdgeId: null },
    { layoutDir: 'LR', selection: { type: 'edge', id: graph.edges[5].id }, editingEdgeId: graph.edges[5].id },
    { layoutDir: 'TB', selection: { type: 'node', id: 'n1' }, editingEdgeId: graph.edges[1].id },
  ];
  for (const sc of scenarios) {
    const input = {
      edges: graph.edges,
      nodes: graph.nodes,
      positions: graph.positions,
      nodeSizes: graph.nodeSizes,
      edgeBends: bends,
      pillSizes,
      ...sc,
    };
    const next = newLabels.computeBoardLabelLayout(input);
    const prev = oldLabels.computeBoardLabelLayout(input);
    assert.deepStrictEqual([...next.meta.entries()], [...prev.meta.entries()]);
    assert.deepStrictEqual(next.items, prev.items);
    assert.deepStrictEqual([...next.placements.entries()], [...prev.placements.entries()]);
  }
});

test('computeBoardLabelLayout：节点缺位置 / 极密共锚点 / 参考尺寸缺失时与旧实现一致', () => {
  const nodes = [
    { id: 'a', title: '甲', detail: '一', details: [], tags: [] },
    { id: 'b', title: '乙', detail: '', details: [], tags: [] },
    { id: 'c', title: '丙', detail: '', details: [], tags: [] },
    { id: 'd', title: '丁', detail: '', details: [], tags: [] },
  ];
  const positions = { a: { x: 0, y: 0 }, b: { x: 400, y: 0 }, c: { x: 400, y: 0 } };
  const edges = [
    { id: 'a->b', source: 'a', target: 'b', label: '同一关系' },
    { id: 'c->b', source: 'c', target: 'b', label: '同一关系' },
    { id: 'a->b2', source: 'a', target: 'b', label: '同一关系' },
    { id: 'c->d', source: 'c', target: 'd', label: '缺位节点' },
    { id: 'b->a', source: 'b', target: 'a', label: '第二' },
    { id: 'c->a', source: 'c', target: 'a', label: '第二' },
    { id: 'b->c', source: 'b', target: 'c', label: '' },
    { id: 'a->c', source: 'a', target: 'c', label: '第三' },
  ];
  // 故意不传 nodeSizes，迫使 estimateNodeSize 回退分支参与计算
  const input = {
    edges,
    nodes,
    positions,
    layoutDir: 'LR',
    edgeBends: { 'a->b': { dx: 12, dy: -30 } },
    selection: { type: 'edge', id: 'c->d' },
    editingEdgeId: 'c->d',
    pillSizes: {},
  };
  const next = newLabels.computeBoardLabelLayout(input);
  const prev = oldLabels.computeBoardLabelLayout(input);
  assert.deepStrictEqual([...next.meta.entries()], [...prev.meta.entries()]);
  assert.deepStrictEqual(next.items, prev.items);
  assert.deepStrictEqual([...next.placements.entries()], [...prev.placements.entries()]);
});

console.log(`\n标签/几何新旧等价性：通过 ${passed} 项，失败 ${failures.length} 项`);
if (failures.length) process.exit(1);
