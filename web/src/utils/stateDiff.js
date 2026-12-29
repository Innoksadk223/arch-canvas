/**
 * 状态去重纯函数：用于 useBoardStore/Canvas 在写入 React 状态前判断值是否真的变化，
 * 跳过等值写入以避免无意义重渲染；全部保持原值语义、无副作用，便于脱离 React 单测。
 */

/** 保存视角不代表保存了正文。成功只清除视角自己的错误，不覆盖文档失败或在途保存。 */
export function afterViewportSave(current, ok) {
  if (current === 'error') return current;
  if (!ok) return 'viewport-error';
  return current === 'viewport-error' ? 'saved' : current;
}

/** 选区对象等价：都为 null 或 type/id 完全一致 */
export function sameSelection(a, b) {
  if (a === b) return true;
  if (!a || !b) return false;
  return a.type === b.type && a.id === b.id;
}

/** 文档替换后清理已不存在的选区（未失效时原样返回原对象引用） */
export function sanitizeSelectionForDoc(selection, doc) {
  const nodes = (doc && doc.nodes) || [];
  const edges = (doc && doc.edges) || [];
  if (selection?.type === 'node' && !nodes.some((n) => n.id === selection.id)) return null;
  if (selection?.type === 'edge' && !edges.some((e) => e.id === selection.id)) return null;
  return selection;
}

/** 字符/节点 id 列表等价（按顺序逐项严格比较） */
export function sameValueList(a, b) {
  if (a === b) return true;
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function sameRecordMap(a, b, sameEntry) {
  const left = a || {};
  const right = b || {};
  const leftKeys = Object.keys(left);
  if (leftKeys.length !== Object.keys(right).length) return false;
  for (const key of leftKeys) {
    const p = left[key];
    const q = right[key];
    if (!q || !p || !sameEntry(p, q)) return false;
  }
  return true;
}

/** 节点坐标表等价（键集合与 x/y 严格一致，与键顺序无关） */
export function samePositionMap(a, b) {
  return sameRecordMap(a, b, (p, q) => p.x === q.x && p.y === q.y);
}

/** 连线弯折表等价（键集合与 dx/dy 严格一致，与键顺序无关） */
export function sameEdgeBends(a, b) {
  return sameRecordMap(a, b, (p, q) => p.dx === q.dx && p.dy === q.dy);
}

/**
 * 应用一次拖动坐标变更列表，返回新坐标表；若舍入后的净结果与原表完全一致则返回 null。
 * 与原 applyPositionChanges 的校验、两位小数舍入规则保持一致；同一事件里多次修改同一节点以最后一次为准。
 */
export function applyPositionChanges(positions, changes) {
  const base = positions || {};
  let next = null;
  const touched = new Set();
  for (const ch of changes || []) {
    if (!ch || ch.type !== 'position' || !ch.position) continue;
    const p = ch.position;
    if (!(typeof p.x === 'number' && typeof p.y === 'number' && Number.isFinite(p.x) && Number.isFinite(p.y))) continue;
    const x = Math.round(p.x * 100) / 100;
    const y = Math.round(p.y * 100) / 100;
    const cur = next ? next[ch.id] : base[ch.id];
    if (cur && cur.x === x && cur.y === y) continue;
    if (!next) next = { ...base };
    next[ch.id] = { x, y };
    touched.add(ch.id);
  }
  if (!next) return null;
  for (const id of touched) {
    const old = base[id];
    const cur = next[id];
    if (!old || old.x !== cur.x || old.y !== cur.y) return next;
  }
  return null;
}
