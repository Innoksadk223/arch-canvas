#!/usr/bin/env node
/**
 * 连线弯折几何 + 关系标签全局避让 纯函数自测
 * 运行：node web/test-edgeLayout.mjs
 */
import assert from 'node:assert/strict';
import {
  computeEdgeGeometry,
  defaultBezierControls,
  cubicPointAt,
  findNearestT,
  bendFromPointer,
  normalizeBend,
} from './src/utils/edgeGeometry.js';
import {
  buildPillMeta,
  computeLabelPlacements,
  computeBoardLabelLayout,
  buildNodeObstacles,
  estimatePillWidth,
  PILL_GAP,
} from './src/utils/labelLayout.js';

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

// ---------- 1. 几何 ----------
test('无弯折路径与 @xyflow getBezierPath 公式一致', () => {
  const g = computeEdgeGeometry({
    sourceX: 0,
    sourceY: 0,
    targetX: 200,
    targetY: 100,
    sourcePosition: 'right',
    targetPosition: 'left',
  });
  assert.equal(g.path, 'M0,0 C100,0 100,100 200,100');
  assert.equal(g.centerX, 100);
  assert.equal(g.centerY, 50);
  assert.equal(g.bend, null);
});

test('默认控制点：反向距离走 curvature*25*sqrt(-distance)', () => {
  const c = defaultBezierControls({
    sourceX: 100,
    sourceY: 0,
    targetX: 0,
    targetY: 0,
    sourcePosition: 'right',
    targetPosition: 'left',
  });
  assert.equal(c.c1x, 100 + 0.3 * 25 * Math.sqrt(100));
  assert.equal(c.c2x, 0 - 0.3 * 25 * Math.sqrt(100));
});

test('弯折只移动曲线中点，端点不变，t=0.5 恰好穿过 bend 偏移', () => {
  const base = {
    sourceX: 0,
    sourceY: 0,
    targetX: 300,
    targetY: 120,
    sourcePosition: 'right',
    targetPosition: 'left',
  };
  const plain = computeEdgeGeometry(base);
  const bent = computeEdgeGeometry({ ...base, bend: { dx: 42, dy: -30 } });
  assert.equal(bent.centerX, plain.centerX + 42);
  assert.equal(bent.centerY, plain.centerY - 30);
  assert.ok(bent.path.startsWith('M0,0 C'));
  assert.ok(bent.path.endsWith(' 300,120'));
  const mid = cubicPointAt(bent, 0.5);
  assert.ok(Math.abs(mid.x - bent.centerX) < 1e-6);
  assert.ok(Math.abs(mid.y - bent.centerY) < 1e-6);
});

test('bendFromPointer：拖到默认曲线的 t 处 → 无弯折；拖离 → 曲线 t 处穿过指针', () => {
  const base = {
    sourceX: 10,
    sourceY: 20,
    targetX: 260,
    targetY: 180,
    sourcePosition: 'right',
    targetPosition: 'left',
  };
  const plain = computeEdgeGeometry(base);
  const t = 0.42;
  const p0 = cubicPointAt(plain, t);
  const none = bendFromPointer({ ...base, t, x: p0.x, y: p0.y });
  assert.equal(none, null);
  const px = p0.x + 37;
  const py = p0.y - 55;
  const bend = bendFromPointer({ ...base, t, x: px, y: py });
  const bent = computeEdgeGeometry({ ...base, bend });
  const got = cubicPointAt(bent, t);
  assert.ok(Math.abs(got.x - px) < 0.05, `x ${got.x} vs ${px}`);
  assert.ok(Math.abs(got.y - py) < 0.05, `y ${got.y} vs ${py}`);
});

test('findNearestT：能在弯折曲线上找回已知点参数；结果确定性', () => {
  const base = {
    sourceX: 0,
    sourceY: 0,
    targetX: 400,
    targetY: 90,
    sourcePosition: 'right',
    targetPosition: 'left',
    bend: { dx: 30, dy: 88 },
  };
  const g = computeEdgeGeometry(base);
  const targetT = 0.71;
  const p = cubicPointAt(g, targetT);
  const found = findNearestT(g, p.x, p.y);
  assert.ok(Math.abs(found - targetT) < 0.01, `found ${found}`);
  const t1 = findNearestT(g, 210, 140);
  const t2 = findNearestT(g, 210, 140);
  assert.equal(t1, t2);
});

test('normalizeBend：非法/近零返回 null，保留两位小数', () => {
  assert.equal(normalizeBend(null), null);
  assert.equal(normalizeBend({ dx: 0.2, dy: -0.3 }), null);
  assert.equal(normalizeBend({ dx: NaN, dy: 3 }), null);
  assert.deepEqual(normalizeBend({ dx: 12.345, dy: -4.567 }), { dx: 12.35, dy: -4.57 });
});

// ---------- 2. 胶囊分组 ----------
const mkEdges = () => [
  { id: 'n1->n6', source: 'n1', target: 'n6', label: '登记候选' },
  { id: 'n5->n6', source: 'n5', target: 'n6', label: '登记候选' },
  { id: 'n7->n6', source: 'n7', target: 'n6', label: '登记候选' },
  { id: 'n6->n8', source: 'n6', target: 'n8', label: '待清路径' },
  { id: 'n8->n9', source: 'n8', target: 'n9', label: '' },
];
const positions = {
  n1: { x: 0, y: 0 },
  n5: { x: 0, y: 200 },
  n7: { x: 0, y: 400 },
  n6: { x: 400, y: 150 },
  n8: { x: 800, y: 150 },
  n9: { x: 1100, y: 150 },
};

test('汇合组只让跨度最短的代表边显示共用胶囊，其余抑制', () => {
  const meta = buildPillMeta({ edges: mkEdges(), positions, selection: null, editingEdgeId: null });
  const shown = [...meta.entries()].filter(([, m]) => m.showPill).map(([id]) => id);
  // 三条同标签同目标的边里只显示一条（跨度最短的代表边是 n5->n6：dx=400, dy=50）
  assert.equal(shown.filter((id) => id.endsWith('->n6')).length, 1);
  assert.equal(meta.get('n5->n6').showPill, true);
  assert.equal(meta.get('n5->n6').groupCount, 3);
  assert.equal(meta.get('n5->n6').pillKey, 'group:n6:登记候选');
  assert.equal(meta.get('n1->n6').suppress, true);
  assert.equal(meta.get('n7->n6').suppress, true);
  assert.equal(meta.get('n1->n6').showPill, false);
  // 无标签且未选中 → 不显示胶囊
  assert.equal(meta.get('n8->n9').showPill, false);
  // 独立标签边
  assert.equal(meta.get('n6->n8').showPill, true);
  assert.equal(meta.get('n6->n8').pillKey, 'edge:n6->n8');
});

test('任意同组边被选中/编辑 → 其余同组边隐藏，选中边独立显示', () => {
  const edges = mkEdges();
  const meta = buildPillMeta({ edges, positions, selection: { type: 'edge', id: 'n5->n6' }, editingEdgeId: null });
  assert.equal(meta.get('n5->n6').showPill, true);
  assert.equal(meta.get('n5->n6').groupCount, 1);
  assert.equal(meta.get('n1->n6').suppress, true);
  assert.equal(meta.get('n7->n6').suppress, true);
  assert.equal(meta.get('n1->n6').showPill, false);
  const editing = buildPillMeta({ edges, positions, selection: { type: 'edge', id: 'n5->n6' }, editingEdgeId: 'n5->n6' });
  assert.equal(editing.get('n5->n6').showPill, false);
  assert.equal(editing.get('n5->n6').editing, true);
  assert.equal(editing.get('n5->n6').editKey, 'edit:n5->n6');
});

// ---------- 3. 自动避让 ----------
function overlapCount(boxes, gap = 0) {
  let n = 0;
  for (let i = 0; i < boxes.length; i += 1) {
    for (let j = i + 1; j < boxes.length; j += 1) {
      const a = boxes[i];
      const b = boxes[j];
      if (a.x1 < b.x2 + gap && a.x2 > b.x1 - gap && a.y1 < b.y2 + gap && a.y2 > b.y1 - gap) n += 1;
    }
  }
  return n;
}

test('同一锚点的 5 个胶囊全部错开，且确定性可复现', () => {
  const items = ['a', 'b', 'c', 'd', 'e'].map((key) => ({
    key,
    width: 80,
    height: 24,
    anchorX: 300,
    anchorY: 200,
  }));
  const res1 = computeLabelPlacements({ items, obstacles: { rects: [], ports: [] } });
  const res2 = computeLabelPlacements({ items, obstacles: { rects: [], ports: [] } });
  assert.deepEqual([...res1.entries()], [...res2.entries()]);
  assert.equal(res1.size, 5);
  const boxes = [...res1.values()].map((p) => ({
    x1: p.x - 40,
    y1: p.y - 12,
    x2: p.x + 40,
    y2: p.y + 12,
  }));
  assert.equal(overlapCount(boxes, 0), 0, '胶囊两两不得重叠');
  assert.equal(overlapCount(boxes, PILL_GAP - 0.01), 0, '间距至少 PILL_GAP');
  // 第一个仍留在锚点
  assert.equal(res1.get('a').x, 300);
  assert.equal(res1.get('a').y, 200);
});

test('锚点在节点卡片正中时优先让开节点（软约束），且不与其它标签重叠', () => {
  const obstacles = {
    rects: [{ x1: 100, y1: 100, x2: 332, y2: 248 }],
    ports: [
      { x: 100, y: 174 },
      { x: 332, y: 174 },
    ],
  };
  const items = [{ key: 'x', width: 90, height: 24, anchorX: 216, anchorY: 174 }];
  const res = computeLabelPlacements({ items, obstacles });
  const p = res.get('x');
  const box = { x1: p.x - 45, y1: p.y - 12, x2: p.x + 45, y2: p.y + 12 };
  const hitsNode = box.x1 < 332 && box.x2 > 100 && box.y1 < 248 && box.y2 > 100;
  assert.equal(hitsNode, false, '应能找到不压节点的落点');
  assert.equal(p.shifted, true);
  assert.ok(p.leaderDist > 0 && p.leaderDist < 200);
});

test('细节排版：关系与编辑框锚点落在大卡中心时移到卡外，保留原模式输出', () => {
  for (const [w, h] of [[232, 774], [454, 449], [676, 347], [1040, 1100]]) {
    const obstacles = { rects: [{ x1: 0, y1: 0, x2: w, y2: h }], ports: [] };
    const items = [73, 186].map((width, key) => ({ key, width, height: 34, anchorX: w / 2, anchorY: h / 2 }));
    const layout = computeLabelPlacements({ items, obstacles, protectCards: true });
    for (const { key, width } of items) {
      const { x, y } = layout.get(key);
      assert.ok(x + width / 2 <= 0 || x - width / 2 >= w || y + 17 <= 0 || y - 17 >= h);
    }
    const original = computeLabelPlacements({ items, obstacles });
    assert.equal(original.get(0).x, w / 2);
    assert.equal(original.get(0).y, h / 2);
  }
});

test('大量随机拥挤标签压力测试：0 重叠', () => {
  let seed = 123456789;
  const rand = () => {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return seed / 2147483648;
  };
  const items = [];
  for (let i = 0; i < 80; i += 1) {
    items.push({
      key: `k${i}`,
      width: 50 + Math.round(rand() * 80),
      height: 24,
      anchorX: 1000 + Math.round(rand() * 600),
      anchorY: 1000 + Math.round(rand() * 400),
    });
  }
  const res = computeLabelPlacements({ items, obstacles: { rects: [], ports: [] } });
  const boxes = items.map((it) => {
    const p = res.get(it.key);
    return { x1: p.x - it.width / 2, y1: p.y - 12, x2: p.x + it.width / 2, y2: p.y + 12 };
  });
  assert.equal(overlapCount(boxes, PILL_GAP - 0.01), 0);
});

test('computeBoardLabelLayout：含汇合组与编辑态时，所有可见胶囊两两不重叠', () => {
  const nodes = [
    { id: 'n1', title: '一', detail: 'a', details: [], tags: [] },
    { id: 'n5', title: '五', detail: 'a', details: [], tags: [] },
    { id: 'n6', title: '六', detail: 'a', details: [], tags: [] },
    { id: 'n7', title: '七', detail: 'a', details: [], tags: [] },
    { id: 'n8', title: '八', detail: 'a', details: [], tags: [] },
  ];
  const nodeSizes = { n1: { width: 232, height: 148 }, n5: { width: 232, height: 148 }, n6: { width: 232, height: 148 }, n7: { width: 232, height: 148 }, n8: { width: 232, height: 148 } };
  const edges = [
    { id: 'n1->n6', source: 'n1', target: 'n6', label: '登记候选' },
    { id: 'n5->n6', source: 'n5', target: 'n6', label: '登记候选' },
    { id: 'n7->n6', source: 'n7', target: 'n6', label: '登记候选' },
    { id: 'n6->n8', source: 'n6', target: 'n8', label: '登记候选' },
  ];
  const out = computeBoardLabelLayout({
    edges,
    nodes,
    positions,
    nodeSizes,
    layoutDir: 'LR',
    edgeBends: {},
    selection: { type: 'edge', id: 'n8->n9' },
    editingEdgeId: null,
    pillSizes: {},
  });
  const boxes = out.items.map((it) => {
    const p = out.placements.get(it.key);
    return { x1: p.x - it.width / 2, y1: p.y - it.height / 2, x2: p.x + it.width / 2, y2: p.y + it.height / 2 };
  });
  assert.ok(boxes.length >= 2, '至少应有共用胶囊与独立胶囊');
  assert.equal(overlapCount(boxes, 0), 0);
  // 编辑态：编辑器占位也参与避让
  const editing = computeBoardLabelLayout({
    edges,
    nodes,
    positions,
    nodeSizes,
    layoutDir: 'LR',
    edgeBends: {},
    selection: { type: 'edge', id: 'n6->n8' },
    editingEdgeId: 'n6->n8',
    pillSizes: {},
  });
  const editKeys = editing.items.map((i) => i.key);
  assert.ok(editKeys.includes('edit:n6->n8'));
  const editBoxes = editing.items.map((it) => {
    const p = editing.placements.get(it.key);
    return { x1: p.x - it.width / 2, y1: p.y - it.height / 2, x2: p.x + it.width / 2, y2: p.y + it.height / 2 };
  });
  assert.equal(overlapCount(editBoxes, 0), 0);
});

test('弯折后锚点跟着曲线走（标签首选点随线移动）', () => {
  const nodes = [
    { id: 'a', title: 'a', detail: '', details: [], tags: [] },
    { id: 'b', title: 'b', detail: '', details: [], tags: [] },
  ];
  const pos = { a: { x: 0, y: 0 }, b: { x: 400, y: 0 } };
  const sizes = { a: { width: 232, height: 148 }, b: { width: 232, height: 148 } };
  const edges = [{ id: 'a->b', source: 'a', target: 'b', label: '关系' }];
  const plain = computeBoardLabelLayout({
    edges,
    nodes,
    positions: pos,
    nodeSizes: sizes,
    layoutDir: 'LR',
    edgeBends: {},
    selection: null,
    editingEdgeId: null,
    pillSizes: {},
  });
  const bent = computeBoardLabelLayout({
    edges,
    nodes,
    positions: pos,
    nodeSizes: sizes,
    layoutDir: 'LR',
    edgeBends: { 'a->b': { dx: 0, dy: 90 } },
    selection: null,
    editingEdgeId: null,
    pillSizes: {},
  });
  const p1 = plain.placements.get('edge:a->b');
  const p2 = bent.placements.get('edge:a->b');
  assert.ok(Math.abs(p2.y - p1.y - 90) < 0.01, `标签应随弯折下移 90：${p1.y} → ${p2.y}`);
});

test('estimatePillWidth 与分组徽标一致增长', () => {
  const w1 = estimatePillWidth('登记候选', 1);
  const w3 = estimatePillWidth('登记候选', 3);
  assert.equal(w3, w1 + 42);
  assert.ok(estimatePillWidth('添加关系标签', 1) > 40);
});

test('buildNodeObstacles：LR 端口在左右中部，TB 在上下中部', () => {
  const nodes = [{ id: 'a', title: 'a', detail: '', details: [], tags: [] }];
  const sizes = { a: { width: 200, height: 100 } };
  const lr = buildNodeObstacles({ nodes, positions: { a: { x: 10, y: 20 } }, nodeSizes: sizes, layoutDir: 'LR' });
  assert.deepEqual(lr.ports, [
    { x: 10, y: 70 },
    { x: 210, y: 70 },
  ]);
  const tb = buildNodeObstacles({ nodes, positions: { a: { x: 10, y: 20 } }, nodeSizes: sizes, layoutDir: 'TB' });
  assert.deepEqual(tb.ports, [
    { x: 110, y: 20 },
    { x: 110, y: 120 },
  ]);
});

console.log(`\n通过 ${passed} 项，失败 ${failures.length} 项`);
if (failures.length) process.exit(1);
