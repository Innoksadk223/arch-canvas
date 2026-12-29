#!/usr/bin/env node
/**
 * 生成浏览器帧率基准用的固定虚构图（60 节点 / 180 连线，种子固定 42）。
 * 用法：node scripts/bench-browser-fixture.mjs .tmp/bench-boards
 * 注意：只写指定临时目录，不读写真实 boards/。
 */
import fs from 'node:fs';
import path from 'node:path';
import { serializeArchMd } from '../shared/dsl.mjs';

const boardsDir = path.resolve(process.argv[2] || '.tmp/bench-boards');
fs.mkdirSync(path.join(boardsDir, '.layout'), { recursive: true });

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

const rand = mulberry32(42);
const nodeCount = 60;
const edgeCount = 180;
const nodes = Array.from({ length: nodeCount }, (_, i) => ({
  id: `n${i + 1}`,
  title: `节点 ${i + 1}`,
  detail: `基准说明 ${i + 1}`,
  details: [],
  tags: [],
}));
const positions = {};
const cols = 8;
for (let i = 0; i < nodeCount; i += 1) {
  positions[`n${i + 1}`] = { x: (i % cols) * 320, y: Math.floor(i / cols) * 220 };
}
const labels = ['登记候选', '待清路径', '主流程', '旁路', '同步'];
const edges = [];
const seen = new Set();
let guard = 0;
while (edges.length < edgeCount && guard < edgeCount * 60) {
  guard += 1;
  const a = Math.floor(rand() * nodeCount);
  const b = Math.floor(rand() * nodeCount);
  if (a === b) continue;
  const id = `n${a + 1}->n${b + 1}`;
  if (seen.has(id)) continue;
  seen.add(id);
  edges.push({
    id,
    source: `n${a + 1}`,
    target: `n${b + 1}`,
    label: labels[Math.floor(rand() * labels.length)],
  });
}
const doc = { title: '性能基准图', desc: '固定虚构图，仅用于性能基线复测', nodes, edges };
fs.writeFileSync(path.join(boardsDir, 'bench-dense.arch.md'), serializeArchMd(doc));
fs.writeFileSync(
  path.join(boardsDir, '.layout', 'bench-dense.layout.json'),
  JSON.stringify({ positions, viewport: { x: 24, y: 56, zoom: 0.42 } }, null, 2),
);
console.log(`[bench] fixture 已写入 ${boardsDir}：${nodeCount} 节点 / ${edgeCount} 连线`);
