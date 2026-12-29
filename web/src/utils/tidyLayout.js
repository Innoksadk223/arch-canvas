import { computeEdgeGeometry, cubicPointAt } from './edgeGeometry.js';
import { estimateEdgeAnchor } from './labelLayout.js';
import { computePortFanout } from './portFanout.js';

// 只在按下整理时评估。使用和画布相同的端口扇出、弯折与曲线，按线对计交叉。
function side(a, b, p) {
  return (b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x);
}

function crosses(a, b) {
  if (a.minX > b.maxX || b.minX > a.maxX || a.minY > b.maxY || b.minY > a.maxY) return false;
  for (let i = 1; i < a.points.length; i++) {
    const p = a.points[i - 1], q = a.points[i];
    for (let j = 1; j < b.points.length; j++) {
      const r = b.points[j - 1], s = b.points[j];
      if (side(p, q, r) * side(p, q, s) <= 0 && side(r, s, p) * side(r, s, q) <= 0 &&
          Math.max(p.x, q.x) >= Math.min(r.x, s.x) && Math.max(r.x, s.x) >= Math.min(p.x, q.x) &&
          Math.max(p.y, q.y) >= Math.min(r.y, s.y) && Math.max(r.y, s.y) >= Math.min(p.y, q.y)) return true;
    }
  }
  return false;
}

// 逐段裁剪到卡片外扩框，避免跨层长线的两个采样点恰好落在卡片两侧。
function hitsBox(points, left, top, right, bottom) {
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1], b = points[i];
    if (Math.max(a.x, b.x) < left || Math.min(a.x, b.x) > right ||
        Math.max(a.y, b.y) < top || Math.min(a.y, b.y) > bottom) continue;
    const dx = b.x - a.x, dy = b.y - a.y;
    const nearX = dx ? ((dx > 0 ? left : right) - a.x) / dx : 0;
    const farX = dx ? ((dx > 0 ? right : left) - a.x) / dx : 1;
    const nearY = dy ? ((dy > 0 ? top : bottom) - a.y) / dy : 0;
    const farY = dy ? ((dy > 0 ? bottom : top) - a.y) / dy : 1;
    if (Math.max(nearX, nearY, 0) <= Math.min(farX, farY, 1)) return true;
  }
  return false;
}

export function measureRoutes({ nodes, edges, nodeSizes, layoutDir, edgeBends }, positions) {
  const nodesById = new Map(nodes.map(n => [n.id, n]));
  const portOffsets = computePortFanout(nodes, edges, { layoutDir, positions, nodeSizes });
  const lines = [];
  let through = 0, crossings = 0, length = 0;
  for (const edge of edges) {
    const bend = edgeBends?.[edge.id];
    const ends = estimateEdgeAnchor({ edge, nodesById, positions, nodeSizes, layoutDir, bend, portOffsets });
    if (!ends) continue;
    const curve = computeEdgeGeometry({ ...ends, bend });
    const points = [];
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (let i = 0; i <= 20; i++) {
      const p = cubicPointAt(curve, i / 20);
      points.push(p);
      minX = Math.min(minX, p.x); maxX = Math.max(maxX, p.x);
      minY = Math.min(minY, p.y); maxY = Math.max(maxY, p.y);
      if (i) length += Math.hypot(p.x - points[i - 1].x, p.y - points[i - 1].y);
    }
    for (const { id } of nodes) {
      if (id === edge.source || id === edge.target) continue;
      const { x, y } = positions[id], { width, height } = nodeSizes[id];
      if (maxX < x - 6 || minX > x + width + 6 || maxY < y - 6 || minY > y + height + 6) continue;
      if (hitsBox(points, x - 6, y - 6, x + width + 6, y + height + 6)) through++;
    }
    const line = { points, minX, minY, maxX, maxY };
    for (const other of lines) if (crosses(line, other)) crossings++;
    lines.push(line);
  }
  return { through, crossings, length };
}

/** 保持分层不变，只尝试层内换位和错开整层。穿卡优先，两项均不超过原始基线。 */
export function refineTidyLayout(input, initial) {
  const { nodes, edges, nodeSizes, layoutDir } = input;
  if (edges.length < 2 || nodes.length < 3) return initial;
  // 确定性预算，避免密集大图上的全排列和按时间截断产生不稳定结果。
  let budget = Math.min(256, Math.floor(160000 / (edges.length * (edges.length + nodes.length))));
  if (!budget) return initial;
  const vertical = layoutDir === 'TB';
  const axis = vertical ? 'x' : 'y';
  const span = id => vertical ? nodeSizes[id].width : nodeSizes[id].height;
  const layers = new Map();
  for (const { id } of nodes) {
    const rank = vertical ? initial[id].y + nodeSizes[id].height / 2 : initial[id].x + nodeSizes[id].width / 2;
    const key = [...layers.keys()].find(center => Math.abs(rank - center) <= 1) ?? rank;
    if (!layers.has(key)) layers.set(key, []);
    layers.get(key).push(id);
  }
  // 非分层兜底布局可能存在横跨多层的宽卡，不强行沿轴移动。
  const ranks = [...layers.entries()].sort(([a], [b]) => a - b);
  let end = -Infinity;
  for (const [, ids] of ranks) {
    const origin = id => vertical ? initial[id].y : initial[id].x;
    if (ids.some(id => origin(id) < end + 24)) return initial;
    end = Math.max(...ids.map(id => origin(id) + (vertical ? nodeSizes[id].height : nodeSizes[id].width)));
  }
  let best = initial;
  let score = measureRoutes(input, best);
  if (!score.through && !score.crossings) return initial;
  const maxCrossings = score.crossings;
  function consider(candidate, requireClearance = false) {
    if (budget-- <= 0) return;
    const next = measureRoutes(input, candidate);
    if (requireClearance && next.through >= score.through) return;
    if (next.through > score.through || next.crossings > maxCrossings) return;
    if (next.crossings > score.crossings + 2 * (score.through - next.through)) return;
    if (next.through === score.through && next.crossings === score.crossings && next.length >= score.length - 1) return;
    best = candidate;
    score = next;
  }
  const move = (id, value) => ({ ...best[id], [axis]: Math.round(value) });
  for (const ids of layers.values()) {
    if (budget <= 0 || (!score.through && !score.crossings)) break;
    ids.sort((a, b) => best[a][axis] - best[b][axis]);
    for (let i = 1; i < ids.length && budget > 0; i++) {
      const a = ids[i - 1], b = ids[i];
      consider({ ...best, [b]: move(b, best[a][axis]), [a]: move(a, best[b][axis] + span(b) - span(a)) });
      if (best[b][axis] < best[a][axis]) [ids[i - 1], ids[i]] = [b, a];
    }
    const start = best;
    const step = Math.round(Math.max(...ids.map(span)) / 2) + 16;
    for (const delta of [-step, step, -2 * step, 2 * step]) {
      const candidate = { ...start };
      for (const id of ids) candidate[id] = move(id, start[id][axis] + delta);
      consider(candidate);
    }
  }
  // 跨层边仍被挡住时，给相邻卡片之间留出通道；再反向细调一次。
  const rows = [...layers.values()];
  for (const ids of [...rows, ...rows.slice().reverse()]) {
    if (budget <= 0 || !score.through) break;
    ids.sort((a, b) => best[a][axis] - best[b][axis]);
    for (let i = 0; i < ids.length && score.through && budget > 0; i++) {
      const start = best;
      const step = Math.ceil(span(ids[i]) / 2) + 12;
      for (const delta of [-step, step, -2 * step, 2 * step]) {
        const candidate = { ...start };
        for (const id of delta < 0 ? ids.slice(0, i + 1) : ids.slice(i)) {
          candidate[id] = move(id, start[id][axis] + delta);
        }
        consider(candidate);
      }
    }
  }
  // 先在层内余白微调，再尝试与相邻卡片对齐。两轮都只移动单卡。
  function adjustRow(ids, align) {
    for (let i = 0; i < ids.length && score.through && budget > 0; i++) {
      const id = ids[i], prev = ids[i - 1], next = ids[i + 1];
      const min = prev ? best[prev][axis] + span(prev) + 24 : -Infinity;
      const max = next ? best[next][axis] - span(id) - 24 : Infinity;
      const start = best[id][axis];
      const step = span(id) / 4;
      const targets = align ? [min, max] : [start - step, start + step, start - 2 * step, start + 2 * step];
      for (const { source, target } of align ? edges : []) {
        const other = source === id ? target : target === id ? source : null;
        if (other) targets.push(best[other][axis] + (span(other) - span(id)) / 2);
      }
      for (const value of new Set(targets)) {
        const pos = Math.max(min, Math.min(max, value));
        if (!Number.isFinite(pos) || pos === start) continue;
        consider({ ...best, [id]: move(id, pos) }, align);
      }
    }
  }
  for (const align of [false, true]) {
    for (const ids of rows) {
      if (budget <= 0 || !score.through) break;
      adjustRow(ids, align);
    }
  }
  if (best === initial) return best;
  const offset = Math.max(0, 24 - Math.min(...nodes.map(n => best[n.id][axis])));
  return Object.fromEntries(nodes.map(({ id }) => [id, move(id, best[id][axis] + offset)]));
}
