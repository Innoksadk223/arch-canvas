#!/usr/bin/env node
/**
 * 标签落位 / 连线几何 / 输入序列的性能基准（确定性虚构图，固定输入）。
 * 用法：node scripts/bench-label-perf.mjs [--json] [--samples-scale 1]
 * 统计：每个场景记录样本数与耗时中位数、p95（最近秩法：sorted[ceil(0.95*n)-1]）。
 * 注意：这是纯函数耗时，不含 React 渲染与浏览器帧调度；浏览器帧率另用 ego-browser 实测。
 */
import os from 'node:os';
import { computeBoardLabelLayout, buildPillMeta } from '../web/src/utils/labelLayout.js';
import { computeEdgeGeometry, computeEdgeArrowGeometry, findNearestT, bendFromPointer } from '../web/src/utils/edgeGeometry.js';
import { estimateNodeSize } from '../web/src/utils/cardTypes.js';

const args = process.argv.slice(2);
const asJson = args.includes('--json');
const scaleIdx = args.indexOf('--samples-scale');
const sampleScale = scaleIdx >= 0 ? Math.max(0.2, Number(args[scaleIdx + 1]) || 1) : 1;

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

function makeGraph({ nodeCount, edgeCount, seed = 42 }) {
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
    positions[`n${i}`] = { x: (i % cols) * 320, y: Math.floor(i / cols) * 220 };
  }
  const labels = ['登记候选', '待清路径', '主流程', '旁路', '同步'];
  const edges = [];
  const seen = new Set();
  let guard = 0;
  while (edges.length < edgeCount && guard < edgeCount * 50) {
    guard += 1;
    const a = Math.floor(rand() * nodeCount);
    const b = Math.floor(rand() * nodeCount);
    if (a === b) continue;
    const id = `n${a}->n${b}`;
    if (seen.has(id)) continue;
    seen.add(id);
    edges.push({
      id,
      source: `n${a}`,
      target: `n${b}`,
      label: labels[Math.floor(rand() * labels.length)],
    });
  }
  const nodeSizes = {};
  for (const n of nodes) nodeSizes[n.id] = estimateNodeSize(n);
  return { nodes, edges, positions, nodeSizes, layoutDir: 'LR', edgeBends: {}, pillSizes: {} };
}

function layoutInput(graph, overrides = {}) {
  return {
    edges: graph.edges,
    nodes: graph.nodes,
    positions: graph.positions,
    nodeSizes: graph.nodeSizes,
    layoutDir: graph.layoutDir,
    edgeBends: graph.edgeBends,
    selection: null,
    editingEdgeId: null,
    pillSizes: graph.pillSizes,
    ...overrides,
  };
}

function percentile(sorted, p) {
  if (!sorted.length) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil(p * sorted.length) - 1));
  return sorted[idx];
}

function stats(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const sum = sorted.reduce((a, b) => a + b, 0);
  return {
    samples: sorted.length,
    medianMs: Number(percentile(sorted, 0.5).toFixed(3)),
    p95Ms: Number(percentile(sorted, 0.95).toFixed(3)),
    meanMs: Number((sum / sorted.length).toFixed(3)),
    minMs: Number(sorted[0].toFixed(3)),
    maxMs: Number(sorted[sorted.length - 1].toFixed(3)),
  };
}

const time = (fn) => {
  const t0 = performance.now();
  fn();
  return performance.now() - t0;
};

function benchRepeated({ fn, samples, warmup }) {
  for (let i = 0; i < warmup; i += 1) fn(i, true);
  const times = [];
  for (let i = 0; i < samples; i += 1) times.push(time(() => fn(i, false)));
  return stats(times);
}

const denseSmall = makeGraph({ nodeCount: 120, edgeCount: 360, seed: 42 });
const denseLarge = makeGraph({ nodeCount: 200, edgeCount: 600, seed: 42 });
const dragGraph = makeGraph({ nodeCount: 80, edgeCount: 240, seed: 42 });

const denseSmallOut = computeBoardLabelLayout(layoutInput(denseSmall));
const denseLargeOut = computeBoardLabelLayout(layoutInput(denseLarge));

const scenarios = {};
let numberSink = 0;

// 1) 密集图静态标签全量求解
scenarios.denseSmall = {
  scale: { nodes: 120, edges: 360, visibleItems: denseSmallOut.items.length },
  ...benchRepeated({
    samples: Math.round(15 * sampleScale),
    warmup: 3,
    fn: () => computeBoardLabelLayout(layoutInput(denseSmall)),
  }),
};
scenarios.denseLarge = {
  scale: { nodes: 200, edges: 600, visibleItems: denseLargeOut.items.length },
  ...benchRepeated({
    samples: Math.round(9 * sampleScale),
    warmup: 2,
    fn: () => computeBoardLabelLayout(layoutInput(denseLarge)),
  }),
};

// 2) 每条边重复分组检查（仅胶囊元数据）
scenarios.pillMetaLarge = {
  scale: { nodes: 200, edges: 600 },
  ...benchRepeated({
    samples: Math.round(21 * sampleScale),
    warmup: 3,
    fn: () => buildPillMeta({ edges: denseLarge.edges, positions: denseLarge.positions, selection: null, editingEdgeId: null }),
  }),
};

// 3) 拖动节点：60 步连续位移，每步重算标签落位
{
  const degree = new Map();
  for (const e of dragGraph.edges) {
    degree.set(e.source, (degree.get(e.source) || 0) + 1);
    degree.set(e.target, (degree.get(e.target) || 0) + 1);
  }
  const hubId = [...degree.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0][0];
  const makePositions = () => ({ ...dragGraph.positions, [hubId]: { ...dragGraph.positions[hubId] } });
  const warmPos = makePositions();
  for (let i = 0; i < 8; i += 1) {
    warmPos[hubId].x += 4;
    warmPos[hubId].y += 3;
    computeBoardLabelLayout(layoutInput(dragGraph, { positions: warmPos }));
  }
  const pos = makePositions();
  const times = [];
  let visibleItems = 0;
  for (let step = 0; step < 60; step += 1) {
    pos[hubId] = { x: pos[hubId].x + 6, y: pos[hubId].y + 4 };
    if (step === 0) visibleItems = computeBoardLabelLayout(layoutInput(dragGraph, { positions: pos })).items.length;
    times.push(time(() => computeBoardLabelLayout(layoutInput(dragGraph, { positions: pos }))));
  }
  scenarios.nodeDrag = {
    scale: { nodes: 80, edges: 240, draggedNode: hubId, steps: 60, visibleItems },
    ...stats(times),
  };
}

// 4) 拖线掰弯：40 步连续弯折，每步重算标签落位 + 连线几何 + 箭头
{
  const baseEdge = dragGraph.edges.find((e) => e.label);
  const sPos = dragGraph.positions[baseEdge.source];
  const tPos = dragGraph.positions[baseEdge.target];
  const sSize = dragGraph.nodeSizes[baseEdge.source];
  const tSize = dragGraph.nodeSizes[baseEdge.target];
  const geoBase = {
    sourceX: sPos.x + sSize.width,
    sourceY: sPos.y + sSize.height / 2,
    sourcePosition: 'right',
    targetX: tPos.x,
    targetY: tPos.y + tSize.height / 2,
    targetPosition: 'left',
  };
  const makeBends = (dy0) => ({ [baseEdge.id]: { dx: 0, dy: dy0 } });
  for (let i = 0; i < 6; i += 1) {
    const bend = { dx: 0, dy: 10 + i * 4 };
    computeBoardLabelLayout(layoutInput(dragGraph, { edgeBends: makeBends(bend.dy) }));
    const g = computeEdgeGeometry({ ...geoBase, bend });
    computeEdgeArrowGeometry(g, 'both');
  }
  const times = [];
  for (let step = 0; step < 40; step += 1) {
    const bend = { dx: step * 1.5 - 20, dy: 30 + step * 5 };
    const bends = makeBends(bend.dy);
    bends[baseEdge.id].dx = bend.dx;
    const ms = time(() => {
      computeBoardLabelLayout(layoutInput(dragGraph, { edgeBends: bends }));
      const g = computeEdgeGeometry({ ...geoBase, bend });
      computeEdgeArrowGeometry(g, 'both');
    });
    times.push(ms);
  }
  scenarios.edgeBendDrag = {
    scale: { nodes: 80, edges: 240, steps: 40 },
    ...stats(times),
  };
}

// 5) 输入：卡片标题连续键入 24 字，每步重算估算尺寸 + 标签落位
{
  const baseNodes = dragGraph.nodes;
  const targetId = baseNodes[Math.floor(baseNodes.length / 2)].id;
  const runSteps = (record) => {
    const nodes = baseNodes.map((n) => ({ ...n }));
    const nodeSizes = { ...dragGraph.nodeSizes };
    const times = [];
    for (let step = 0; step < 24; step += 1) {
      const t0 = record ? performance.now() : 0;
      const idx = nodes.findIndex((n) => n.id === targetId);
      const node = { ...nodes[idx], title: `节点${step}新增输入文字` };
      nodes[idx] = node;
      nodeSizes[targetId] = estimateNodeSize(node);
      computeBoardLabelLayout(layoutInput(dragGraph, { nodes, nodeSizes }));
      if (record) times.push(performance.now() - t0);
    }
    return times;
  };
  runSteps(false);
  scenarios.input = {
    scale: { nodes: 80, edges: 240, steps: 24, editedNode: targetId },
    ...stats(runSteps(true)),
  };
}

// 6) 连线几何 + V 形箭头：每一批 200 条边
scenarios.geometryBatch200 = {
  scale: { edgesPerBatch: 200 },
  ...benchRepeated({
    samples: Math.round(31 * sampleScale),
    warmup: 3,
    fn: () => {
      for (let i = 0; i < 200; i += 1) {
        const g = computeEdgeGeometry({
          sourceX: i % 17,
          sourceY: (i * 3) % 23,
          targetX: 300 + (i % 31),
          targetY: 120 + (i % 13),
          sourcePosition: 'right',
          targetPosition: 'left',
          bend: i % 3 === 0 ? { dx: (i % 20) - 10, dy: (i % 30) - 15 } : null,
        });
        computeEdgeArrowGeometry(g, i % 3 === 1 ? 'both' : i % 3 === 2 ? 'none' : 'forward');
      }
    },
  }),
};

// 7) 掰弯指针解算（findNearestT + bendFromPointer）
scenarios.bendPointer = {
  scale: { stepsPerSample: 60 },
  ...benchRepeated({
    samples: Math.round(15 * sampleScale),
    warmup: 3,
    fn: () => {
      const g = computeEdgeGeometry({
        sourceX: 0,
        sourceY: 0,
        targetX: 400,
        targetY: 90,
        sourcePosition: 'right',
        targetPosition: 'left',
        bend: { dx: 30, dy: 88 },
      });
      for (let i = 0; i < 60; i += 1) {
        const t = findNearestT(g, 200 + (i % 10), 80 + (i % 7));
        const b = bendFromPointer({
          sourceX: 0, sourceY: 0, targetX: 400, targetY: 90,
          sourcePosition: 'right', targetPosition: 'left',
          t, x: 200 + (i % 10), y: 80 + (i % 7),
        });
        if (b === null) numberSink += 1;
      }
    },
  }),
};
const result = {
  environment: {
    node: process.version,
    platform: `${process.platform}-${process.arch}`,
    cpus: os.cpus()?.[0]?.model || 'unknown',
    date: new Date().toISOString(),
    sampleScale,
  },
  method: 'performance.now(); warmup then samples; median = nearest-rank p50, p95 = sorted[ceil(0.95*n)-1]; pure functions only',
  scenarios,
};

if (asJson) {
  console.log(JSON.stringify(result, null, 2));
} else {
  console.log(JSON.stringify(result, null, 2));
}
