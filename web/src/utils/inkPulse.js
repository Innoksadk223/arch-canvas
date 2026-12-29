import { useSyncExternalStore } from 'react';

/**
 * 流墨脉冲（纯视图态调度器，零依赖）：
 * - 默认静止，仅在悬停卡片 / 悬停或键盘聚焦连线 / 连线选中 / 进入局部聚焦时触发；
 * - 全局并发上限 INK_PULSE_MAX_CONCURRENT（默认 10），超出的关联连线排队或退为静态高亮；
 * - 拖动卡片期间：相邻连线按节奏错峰循环轻扫（悬停脉冲不再叠加）；
 * - prefers-reduced-motion: reduce 下不触发任何位移脉冲（静态强调由样式层保留）。
 *
 * 对外只暴露订阅接口 useEdgePulse(edgeId) 与触发函数；每个连线的快照是稳定引用，
 * 只有该连线自身脉冲状态变化时才触发重渲染。
 */

export const INK_PULSE_MAX_CONCURRENT = 10;
export const INK_PULSE_STAGGER_MS = 70;
export const INK_PULSE_HOVER_NODE_MAX = 16;
export const INK_PULSE_LEN = 0.18; // 核心墨迹约占线长 18%（要求 12%–22%）
export const INK_PULSE_HALO_LEN = 0.26;

// SVG pathLength=100，偏移量递减表示沿路径前进。光晕与实芯始终同心。
export function pulseStroke(fraction, reverse = false) {
  const length = 100 * fraction;
  const pad = (length - 100 * INK_PULSE_LEN) / 2;
  const tail = 100 * INK_PULSE_LEN + pad;
  const head = -100 + pad;
  return {
    '--ink-len': length,
    '--ink-gap': 150,
    '--ink-from': reverse ? head : tail,
    '--ink-to': reverse ? tail : head,
  };
}

const REDUCED_QUERY = '(prefers-reduced-motion: reduce)';

export function prefersReducedMotion() {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
  try {
    return window.matchMedia(REDUCED_QUERY).matches;
  } catch {
    return false;
  }
}

const mqListeners = new Set();
let mqMedia = null;
function getMq() {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return null;
  if (!mqMedia) {
    try {
      mqMedia = window.matchMedia(REDUCED_QUERY);
      mqMedia.addEventListener?.('change', () => {
        for (const fn of mqListeners) fn();
      });
    } catch {
      mqMedia = null;
    }
  }
  return mqMedia;
}

function subscribeReduced(listener) {
  getMq();
  mqListeners.add(listener);
  return () => mqListeners.delete(listener);
}

export function usePrefersReducedMotion() {
  return useSyncExternalStore(
    subscribeReduced,
    () => prefersReducedMotion(),
    () => false,
  );
}

/* ---------- 路径纯函数（三次贝塞尔：半段切分、近似长度、时长映射） ---------- */

function lerp(a, b, t) {
  return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
}

/**
 * 把完整三次贝塞尔在 t=0.5 处切成两段，且两段都从「中点」出发指向各自端点：
 * 用于无向连线从路径中点向两侧扩散的墨迹（不暗示因果方向）。
 */
export function splitCubicFromCenter(geometry) {
  if (!geometry) return { left: '', right: '' };
  const p0 = { x: geometry.sourceX, y: geometry.sourceY };
  const p1 = { x: geometry.c1x, y: geometry.c1y };
  const p2 = { x: geometry.c2x, y: geometry.c2y };
  const p3 = { x: geometry.targetX, y: geometry.targetY };
  const a01 = lerp(p0, p1, 0.5);
  const a12 = lerp(p1, p2, 0.5);
  const a23 = lerp(p2, p3, 0.5);
  const a012 = lerp(a01, a12, 0.5);
  const a123 = lerp(a12, a23, 0.5);
  const mid = lerp(a012, a123, 0.5);
  const r2 = (v) => Math.round(v * 100) / 100;
  const left = `M${r2(mid.x)},${r2(mid.y)} C${r2(a012.x)},${r2(a012.y)} ${r2(a01.x)},${r2(a01.y)} ${r2(p0.x)},${r2(p0.y)}`;
  const right = `M${r2(mid.x)},${r2(mid.y)} C${r2(a123.x)},${r2(a123.y)} ${r2(a23.x)},${r2(a23.y)} ${r2(p3.x)},${r2(p3.y)}`;
  return { left, right };
}

/** 三次贝塞尔弧长近似（16 段采样，只在连线渲染时计算一次） */
export function approximateCubicLength(geometry, samples = 16) {
  if (!geometry) return 0;
  let prevX = geometry.sourceX;
  let prevY = geometry.sourceY;
  let total = 0;
  for (let i = 1; i <= samples; i += 1) {
    const t = i / samples;
    const mt = 1 - t;
    const a = mt * mt * mt;
    const b = 3 * mt * mt * t;
    const c = 3 * mt * t * t;
    const d = t * t * t;
    const x = a * geometry.sourceX + b * geometry.c1x + c * geometry.c2x + d * geometry.targetX;
    const y = a * geometry.sourceY + b * geometry.c1y + c * geometry.c2y + d * geometry.targetY;
    total += Math.hypot(x - prevX, y - prevY);
    prevX = x;
    prevY = y;
  }
  return total;
}

/** 单次脉冲时长映射：短边约 0.8s，长边约 1.4s（0.8–1.4s） */
export function pulseDurationMs(lengthPx) {
  const len = Number.isFinite(lengthPx) ? lengthPx : 240;
  const t = Math.min(1, Math.max(0, (len - 140) / (800 - 140)));
  return Math.round(800 + t * 600);
}

/* ---------- 脉冲状态 store 与并发调度 ---------- */

const active = new Map(); // edgeId -> descriptor { token, kind, context, direction }
const activeTimers = new Map(); // edgeId -> timeout id
const listeners = new Set();
let tokenSeq = 0;
let queue = []; // { edgeId, direction, kind, context }
let queueTimer = null;
let queueStagger = INK_PULSE_STAGGER_MS;
let lastStartAt = 0;
let dragging = false;

function emit() {
  for (const fn of listeners) fn();
}

function subscribe(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function clearTimer(edgeId) {
  const t = activeTimers.get(edgeId);
  if (t) {
    clearTimeout(t);
    activeTimers.delete(edgeId);
  }
}

function removeActive(edgeId) {
  if (!active.has(edgeId)) return;
  clearTimer(edgeId);
  active.delete(edgeId);
  emit();
}

function startPulse({ edgeId, direction, kind, context }) {
  if (!edgeId) return;
  clearTimer(edgeId);
  const token = ++tokenSeq;
  active.set(edgeId, { token, kind, context, direction });
  const isBoth = direction === 'both';
  // 双向一道顺、一道逆交替，占位约 3s（实际动画最长 2*1.4s+80ms）；其余单次最长 1.4s + 余量
  const life = isBoth ? 3000 : 1550;
  const timer = setTimeout(() => {
    activeTimers.delete(edgeId);
    const cur = active.get(edgeId);
    if (cur && cur.token === token) {
      active.delete(edgeId);
      emit();
      if (dragging && cur.context === 'drag') {
        // 拖动未结束：同一条边重新排队，形成持续而有节奏的扫动
        queue.push({ edgeId, direction: cur.direction, kind: 'drag', context: 'drag' });
      }
      tick();
    }
  }, life);
  activeTimers.set(edgeId, timer);
  emit();
}

function tick() {
  if (queueTimer) {
    clearTimeout(queueTimer);
    queueTimer = null;
  }
  if (!queue.length) return;
  if (dragging && queue.some((item) => item.context !== 'drag')) {
    // 拖动期间只放行拖动队列，其余（悬停/聚焦）暂缓
    const dragIndex = queue.findIndex((item) => item.context === 'drag');
    if (dragIndex < 0) return;
    queue = queue.filter((item, index) => index === dragIndex || item.context === 'drag');
  }
  const now = Date.now();
  const wait = Math.max(0, lastStartAt + queueStagger - now);
  if (wait > 0) {
    queueTimer = setTimeout(tick, wait);
    return;
  }
  if (active.size >= INK_PULSE_MAX_CONCURRENT) {
    // 等任一活跃脉冲释放后由 remove 回调再次 tick
    return;
  }
  const item = queue.shift();
  lastStartAt = Date.now();
  startPulse(item);
  if (queue.length) {
    queueTimer = setTimeout(tick, queueStagger);
  }
}

function cancelQueue() {
  if (queueTimer) {
    clearTimeout(queueTimer);
    queueTimer = null;
  }
  queue = [];
}

function clearActiveByContext(context) {
  let changed = false;
  for (const [edgeId, desc] of [...active.entries()]) {
    if (desc.context !== context) continue;
    clearTimer(edgeId);
    active.delete(edgeId);
    changed = true;
  }
  if (changed) emit();
}

export function useEdgePulse(edgeId) {
  const key = String(edgeId ?? '');
  return useSyncExternalStore(
    subscribe,
    () => active.get(key) || null,
    () => null,
  );
}

/** 悬停连线 / 键盘 focus-visible：单次轻扫（若有空闲立刻开始） */
export function triggerEdgePulse(edgeId, direction = 'forward') {
  if (!edgeId || dragging || prefersReducedMotion()) return false;
  const id = String(edgeId);
  const dir = direction === 'both' || direction === 'none' ? direction : 'forward';
  if (active.size < INK_PULSE_MAX_CONCURRENT) {
    startPulse({ edgeId: id, direction: dir, kind: 'hoverEdge', context: 'hoverEdge' });
    return true;
  }
  // 并发已满：插入队首，等下一个空位（不打断焦点批次，但优先于排队中的批次项）
  queue.unshift({ edgeId: id, direction: dir, kind: 'hoverEdge', context: 'hoverEdge' });
  lastStartAt = 0;
  tick();
  return true;
}

/** 悬停卡片：与该卡片直接关联的连线错峰轻扫一次（合并上限 16 条） */
export function triggerNodeHoverPulse(nodeId, edges) {
  if (!nodeId || dragging || prefersReducedMotion()) return 0;
  const id = String(nodeId);
  const list = (Array.isArray(edges) ? edges : [])
    .filter((e) => e && (e.source === id || e.target === id))
    .map((e) => ({
      edgeId: String(e.id),
      direction: e.direction === 'both' || e.direction === 'none' ? e.direction : 'forward',
      kind: 'hoverNode',
      context: 'hoverNode',
    }))
    .filter((item, index, arr) => arr.findIndex((x) => x.edgeId === item.edgeId) === index)
    .slice(0, INK_PULSE_HOVER_NODE_MAX);
  if (!list.length) return 0;
  cancelQueue();
  clearActiveByContext('hoverNode');
  queueStagger = INK_PULSE_STAGGER_MS;
  queue = list;
  lastStartAt = 0;
  tick();
  return list.length;
}

/**
 * 局部聚焦波：
 * - 以中心为源头，先下游（流出中心）→ 再上游（流向中心）→ 最后无向；
 * - 最多 10 条同时活跃，其余排队等待空位（视觉上仍保持静态高亮）；
 * - 切换中心时取消上一轮尚未完成的聚焦队列与脉冲。
 */
export function triggerFocusWave(centerId, edges, edgeIds) {
  if (!centerId || dragging || prefersReducedMotion()) return 0;
  const center = String(centerId);
  const wanted = edgeIds instanceof Set ? edgeIds : new Set(Array.isArray(edgeIds) ? edgeIds.map(String) : []);
  const groups = { downstream: [], upstream: [], undirected: [] };
  const all = Array.isArray(edges) ? edges : [];
  for (const e of all) {
    if (!e || e.id == null) continue;
    const id = String(e.id);
    if (wanted.size && !wanted.has(id)) continue;
    if (e.source !== center && e.target !== center) continue;
    const dir = e.direction === 'both' || e.direction === 'none' ? e.direction : 'forward';
    const bucket = dir !== 'forward' ? 'undirected' : e.source === center ? 'downstream' : 'upstream';
    groups[bucket].push({ edgeId: id, direction: dir, kind: 'focus', context: 'focus' });
  }
  const list = [...groups.downstream, ...groups.upstream, ...groups.undirected];
  if (!list.length) return 0;
  cancelQueue();
  clearActiveByContext('focus');
  queueStagger = INK_PULSE_STAGGER_MS;
  queue = list;
  lastStartAt = 0;
  tick();
  return list.length;
}

/** 拖动卡片：暂停悬停脉冲，结束拖动时清理拖动队列与拖动脉冲（选中态由 CSS 自主循环） */
export function setInkPulseDragging(value) {
  const next = Boolean(value);
  if (dragging === next) return;
  dragging = next;
  if (dragging) {
    cancelQueue();
    clearActiveByContext('hoverNode');
    clearActiveByContext('hoverEdge');
  } else {
    queue = queue.filter((item) => item.context !== 'drag');
    if (queueTimer) {
      clearTimeout(queueTimer);
      queueTimer = null;
    }
    clearActiveByContext('drag');
  }
}

/** 拖动卡片：与卡片直接相连的连线错峰轻扫；拖动期间由调度器按节奏循环 */
export function triggerDragPulse(nodeId, edges) {
  if (!nodeId || prefersReducedMotion()) return 0;
  const id = String(nodeId);
  const list = (Array.isArray(edges) ? edges : [])
    .filter((e) => e && (e.source === id || e.target === id))
    .map((e) => ({
      edgeId: String(e.id),
      direction: e.direction === 'both' || e.direction === 'none' ? e.direction : 'forward',
      kind: 'drag',
      context: 'drag',
    }))
    .filter((item, index, arr) => arr.findIndex((x) => x.edgeId === item.edgeId) === index)
    .slice(0, INK_PULSE_HOVER_NODE_MAX);
  if (!list.length) return 0;
  clearActiveByContext('drag');
  queue = [...queue.filter((item) => item.context !== 'drag'), ...list];
  queueStagger = Math.max(50, INK_PULSE_STAGGER_MS - 10);
  lastStartAt = 0;
  tick();
  return list.length;
}

export function isInkPulseDragging() {
  return dragging;
}

/** 退出局部聚焦 / 切换中心：取消尚未开始的聚焦队列与活跃的聚焦脉冲 */
export function clearFocusPulses() {
  cancelQueue();
  clearActiveByContext('focus');
}

/** 切换画板 / 卸载：清空全部脉冲、队列与计时器 */
export function clearAllInkPulses() {
  cancelQueue();
  for (const timer of activeTimers.values()) clearTimeout(timer);
  activeTimers.clear();
  if (active.size) {
    active.clear();
    emit();
  }
}

/** 仅测试/诊断用：当前活跃与排队数量 */
export function inspectInkPulseState() {
  return {
    active: active.size,
    queued: queue.length,
    activeIds: [...active.keys()],
    dragging,
  };
}
