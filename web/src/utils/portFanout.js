/**
 * 端口扇出几何（零依赖纯函数，可在 Node 单测中直接运行）：
 * 多条入边 / 出边汇聚到同一卡片时，沿卡片对应边轴把锚点中心对称错开，
 * 让曲线末段与箭头各自落在不同位置，避免叠成一根线。
 *
 * 规则：
 * - 入边按目标节点分组，出边按源节点分组；
 * - 组内按对端节点沿卡片边轴的坐标升序排列（并列时按对端节点 id、边 id 破平局）；
 * - TB 布局端口在顶 / 底边，沿 x 轴错开；LR 布局端口在左 / 右边，沿 y 轴错开；
 * - 名义间距 PORT_FANOUT_SPACING px，整组总跨度不超过卡片对应边长度的 40%；
 * - 组内仅 1 条边时偏移严格为 0；纯函数不修改入参。
 */

export const PORT_FANOUT_SPACING = 11; // 名义相邻端口间距 px（10–12px 区间）
export const PORT_FANOUT_SPAN_RATIO = 0.4; // 单组总跨度上限：卡片对应边长度 × 40%
export const DEFAULT_NODE_WIDTH = 232;
export const DEFAULT_NODE_HEIGHT = 148;

function roundOffset(v) {
  if (!Number.isFinite(v) || Math.abs(v) < 1e-9) return 0;
  const sign = v < 0 ? -1 : 1;
  return (sign * Math.round(Math.abs(v) * 100)) / 100;
}

function finiteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function toIdKey(value) {
  if (typeof value === 'string') return value === '' ? null : value;
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return null;
}

function lookup(collection, rawKey, stringKey) {
  if (!collection || typeof collection !== 'object') return undefined;
  if (collection instanceof Map) {
    if (collection.has(rawKey)) return collection.get(rawKey);
    if (collection.has(stringKey)) return collection.get(stringKey);
    return undefined;
  }
  if (rawKey != null && Object.prototype.hasOwnProperty.call(collection, String(rawKey))) {
    return collection[String(rawKey)];
  }
  if (stringKey != null && Object.prototype.hasOwnProperty.call(collection, stringKey)) {
    return collection[stringKey];
  }
  return undefined;
}

function toNodeList(nodes) {
  if (Array.isArray(nodes)) return nodes;
  if (nodes instanceof Map) return [...nodes.values()];
  return [];
}

function resolvePosition(node, positions) {
  const mapPos = lookup(positions, node.id, toIdKey(node.id));
  const candidates = [mapPos, node.position, node.positionAbsolute, node];
  for (const candidate of candidates) {
    if (!candidate || typeof candidate !== 'object') continue;
    const x = finiteNumber(candidate.x);
    const y = finiteNumber(candidate.y);
    if (x !== null && y !== null) return { x, y };
  }
  return null;
}

function resolveSize(node, nodeSizes) {
  const mapSize = lookup(nodeSizes, node.id, toIdKey(node.id));
  const candidates = [mapSize, node.measured, node.size, node];
  let width = null;
  let height = null;
  for (const candidate of candidates) {
    if (!candidate || typeof candidate !== 'object') continue;
    if (width === null) {
      const w = finiteNumber(candidate.width);
      if (w !== null && w > 0) width = w;
    }
    if (height === null) {
      const h = finiteNumber(candidate.height);
      if (h !== null && h > 0) height = h;
    }
  }
  return {
    width: width === null ? DEFAULT_NODE_WIDTH : width,
    height: height === null ? DEFAULT_NODE_HEIGHT : height,
  };
}

function buildNodeMap(list, positions, nodeSizes) {
  const map = new Map();
  for (const node of list) {
    if (!node || typeof node !== 'object') continue;
    const key = toIdKey(node.id);
    if (key === null || map.has(key)) continue;
    const pos = resolvePosition(node, positions);
    const size = resolveSize(node, nodeSizes);
    map.set(key, {
      id: key,
      cx: pos ? pos.x + size.width / 2 : null,
      cy: pos ? pos.y + size.height / 2 : null,
      width: size.width,
      height: size.height,
    });
  }
  return map;
}

function normalizeLayoutDir(value) {
  if (typeof value !== 'string') return null;
  const up = value.trim().toUpperCase();
  return up === 'TB' || up === 'LR' ? up : null;
}

/** 节点上若携带 layoutDir（如 React Flow 节点 data.layoutDir），优先作为布局方向线索 */
function detectNodeLayoutDir(list) {
  for (const node of list) {
    if (!node || typeof node !== 'object') continue;
    const dir = normalizeLayoutDir(node.layoutDir) || normalizeLayoutDir(node.data && node.data.layoutDir);
    if (dir) return dir;
  }
  return null;
}

/** 根据端点相对位移自动判断布局方向；歧义或无线索时回退 LR（应用默认） */
function detectLayoutDir(nodeMap, edges) {
  let sumDx = 0;
  let sumDy = 0;
  for (const edge of edges) {
    const source = nodeMap.get(edge.sourceKey);
    const target = nodeMap.get(edge.targetKey);
    if (!source || !target || source === target) continue;
    if (source.cx === null || target.cx === null) continue;
    sumDx += Math.abs(target.cx - source.cx);
    sumDy += Math.abs(target.cy - source.cy);
  }
  return sumDy > sumDx ? 'TB' : 'LR';
}

function compareIds(a, b) {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

function sortGroupItems(items, axis, nodeMap) {
  return items.slice().sort((a, b) => {
    const oppA = nodeMap.get(a.oppositeKey);
    const oppB = nodeMap.get(b.oppositeKey);
    const valueA = oppA ? (axis === 'x' ? oppA.cx : oppA.cy) : null;
    const valueB = oppB ? (axis === 'x' ? oppB.cx : oppB.cy) : null;
    const hasA = typeof valueA === 'number' && Number.isFinite(valueA);
    const hasB = typeof valueB === 'number' && Number.isFinite(valueB);
    if (hasA && hasB) {
      if (valueA !== valueB) return valueA - valueB;
    } else if (hasA !== hasB) {
      return hasA ? -1 : 1;
    }
    return compareIds(a.oppositeKey, b.oppositeKey) || compareIds(a.edgeId, b.edgeId);
  });
}

function groupByEndpoint(edges, nodeMap, keyField) {
  const groups = new Map();
  for (const edge of edges) {
    const source = nodeMap.get(edge.sourceKey);
    const target = nodeMap.get(edge.targetKey);
    if (!source || !target) continue;
    const owner = keyField === 'target' ? target : source;
    const opposite = keyField === 'target' ? source : target;
    let bucket = groups.get(owner.id);
    if (!bucket) {
      bucket = [];
      groups.set(owner.id, bucket);
    }
    bucket.push({ edgeId: edge.id, oppositeKey: opposite.id });
  }
  return groups;
}

function applyGroupOffsets({ groups, result, offsetField, nodeMap, axis, layoutDir }) {
  for (const [nodeKey, items] of groups) {
    if (items.length <= 1) continue;
    const node = nodeMap.get(nodeKey);
    if (!node) continue;
    const edgeLength = layoutDir === 'TB' ? node.width : node.height;
    const maxSpan = edgeLength * PORT_FANOUT_SPAN_RATIO;
    const desiredSpan = (items.length - 1) * PORT_FANOUT_SPACING;
    const span = Math.max(0, Math.min(desiredSpan, maxSpan));
    const step = span / (items.length - 1);
    const sorted = sortGroupItems(items, axis, nodeMap);
    const mid = (sorted.length - 1) / 2;
    for (let i = 0; i < sorted.length; i += 1) {
      const row = result[sorted[i].edgeId];
      if (!row) continue;
      row[offsetField] = roundOffset((i - mid) * step);
    }
  }
}

function setKey(target, key, value) {
  Object.defineProperty(target, key, {
    value,
    enumerable: true,
    configurable: true,
    writable: true,
  });
}

/**
 * 计算每条边两端端口的沿边偏移。
 *
 * @param {Array<{id: string|number, position?:{x:number,y:number}, x?:number, y?:number, width?:number, height?:number, measured?:{width:number,height:number}, size?:{width:number,height:number}}>|Map} nodes
 * @param {Array<{id: string|number, source?: string|number, target?: string|number}>} edges
 * @param {{layoutDir?: 'LR'|'TB', direction?: 'LR'|'TB', positions?: Record<string,{x:number,y:number}>|Map, nodeSizes?: Record<string,{width:number,height:number}>|Map}} [options]
 *   可选的坐标 / 尺寸映射与布局方向；不传 layoutDir 时按端点相对位移自动判断，无线索回退 LR。
 * @returns {Record<string, {sourceOffset:number, targetOffset:number}>}
 */
export function computePortFanout(nodes, edges, options = {}) {
  const opts = options && typeof options === 'object' ? options : {};
  const nodeList = toNodeList(nodes);
  const nodeMap = buildNodeMap(
    nodeList,
    opts.positions && typeof opts.positions === 'object' ? opts.positions : null,
    opts.nodeSizes && typeof opts.nodeSizes === 'object' ? opts.nodeSizes : null,
  );
  const list = Array.isArray(edges) ? edges : [];
  const result = {};
  const seenIds = new Set();
  const validEdges = [];

  for (const edge of list) {
    if (!edge || typeof edge !== 'object') continue;
    const id = toIdKey(edge.id);
    if (id === null || seenIds.has(id)) continue;
    seenIds.add(id);
    setKey(result, id, { sourceOffset: 0, targetOffset: 0 });
    const sourceKey = toIdKey(edge.source);
    const targetKey = toIdKey(edge.target);
    if (sourceKey === null || targetKey === null) continue;
    if (!nodeMap.has(sourceKey) || !nodeMap.has(targetKey)) continue;
    validEdges.push({ id, sourceKey, targetKey });
  }

  if (validEdges.length === 0) return result;

  const layoutDir =
    normalizeLayoutDir(opts.layoutDir) ||
    normalizeLayoutDir(opts.direction) ||
    detectNodeLayoutDir(nodeList) ||
    detectLayoutDir(nodeMap, validEdges);
  const axis = layoutDir === 'TB' ? 'x' : 'y';

  applyGroupOffsets({
    groups: groupByEndpoint(validEdges, nodeMap, 'source'),
    result,
    offsetField: 'sourceOffset',
    nodeMap,
    axis,
    layoutDir,
  });
  applyGroupOffsets({
    groups: groupByEndpoint(validEdges, nodeMap, 'target'),
    result,
    offsetField: 'targetOffset',
    nodeMap,
    axis,
    layoutDir,
  });

  return result;
}

/**
 * 把端口偏移应用到锚点：与 edgeGeometry.controlFor 对 side 的判定同一规则。
 * - top / bottom：沿卡片顶 / 底边（x 轴）错开；
 * - left / right：沿卡片左 / 右边（y 轴）错开；
 * - 其它 side 或偏移为 0 / 非法：返回原坐标。
 *
 * @param {{x:number, y:number}} basePoint
 * @param {number} offset 沿边轴偏移（px）
 * @param {'top'|'bottom'|'left'|'right'|string} side
 * @returns {{x:number, y:number}}
 */
export function applyPortOffset(basePoint, offset, side) {
  const x = basePoint && typeof basePoint === 'object' ? basePoint.x : undefined;
  const y = basePoint && typeof basePoint === 'object' ? basePoint.y : undefined;
  const delta = typeof offset === 'number' && Number.isFinite(offset) ? offset : 0;
  if (delta === 0) return { x, y };
  if (side === 'top' || side === 'bottom') {
    const nextX = typeof x === 'number' && Number.isFinite(x) ? x + delta : x;
    return { x: nextX, y };
  }
  if (side === 'left' || side === 'right') {
    const nextY = typeof y === 'number' && Number.isFinite(y) ? y + delta : y;
    return { x, y: nextY };
  }
  return { x, y };
}
