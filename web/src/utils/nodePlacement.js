/**
 * 新增卡片贴身落位、温和定向级联排挤与轻柔视口跟随（纯函数，无 DOM / React 依赖，可在 Node 单测）。
 *
 * 设计要点：
 * - 贴身间距：下游（Tab）LR 向右 88px / TB 向下 72px；并列（Enter）LR 向下 36px / TB 向右 36px；
 * - 排挤：新卡固定在贴身落点，沿推挤轴向（优先向下/向右）把挡路卡片逐张温和推开，直到全部保持 ≥24px 留白；
 * - 只推其它卡片，绝不反向挤走选中卡片（source）；
 * - 视口跟随：只计算屏幕平移量 {dx, dy}，绝不改变 zoom；并集放不下时优先保证新卡完整可见。
 */

export const PLACEMENT_GAP = 24; // 卡片之间舒适安全间隙
export const CHILD_GAP_X = 88; // LR 下游卡与选中卡的水平间距
export const CHILD_GAP_Y = 72; // TB 下游卡与选中卡的垂直间距
export const SIBLING_GAP = 36; // 并列卡间距
export const MAX_PUSH_ITERATIONS = 260;

function toSize(s) {
  const width = Number(s?.width);
  const height = Number(s?.height);
  return {
    width: Number.isFinite(width) && width > 0 ? width : 232,
    height: Number.isFinite(height) && height > 0 ? height : 122,
  };
}

function round2(n) {
  return Math.round(n * 100) / 100;
}

/** 两张卡片（含安全间隙）是否相交 */
export function rectsOverlap(a, b, gap = PLACEMENT_GAP) {
  return (
    a.x < b.x + b.width + gap &&
    a.x + a.width + gap > b.x &&
    a.y < b.y + b.height + gap &&
    a.y + a.height + gap > b.y
  );
}

/** 判断整组卡片是否两两满足 ≥gap 留白（供测试与校验使用） */
export function allCardsClear(positions, sizes, gap = PLACEMENT_GAP) {
  const entries = Object.entries(positions || {});
  for (let i = 0; i < entries.length; i += 1) {
    const [idA, pA] = entries[i];
    if (!pA || !Number.isFinite(pA.x) || !Number.isFinite(pA.y)) continue;
    const a = { x: pA.x, y: pA.y, ...toSize(sizes?.[idA]) };
    for (let j = i + 1; j < entries.length; j += 1) {
      const [idB, pB] = entries[j];
      if (!pB || !Number.isFinite(pB.x) || !Number.isFinite(pB.y)) continue;
      const b = { x: pB.x, y: pB.y, ...toSize(sizes?.[idB]) };
      if (rectsOverlap(a, b, gap)) return false;
    }
  }
  return true;
}

/**
 * 计算新卡首选贴身位置。
 * @returns {{x:number, y:number, axis:'x'|'y'}}
 */
export function preferredSlot({ sourceRect, newNode, direction = 'LR', mode = 'child', preferred = null }) {
  const own = toSize(newNode?.size || newNode);
  const dir = direction === 'TB' ? 'TB' : 'LR';
  if (!sourceRect) {
    const base = preferred && Number.isFinite(preferred.x) && Number.isFinite(preferred.y) ? preferred : { x: 0, y: 0 };
    return { x: round2(base.x), y: round2(base.y), axis: 'y' };
  }
  const src = { x: sourceRect.x, y: sourceRect.y, ...toSize(sourceRect) };
  if (mode === 'child') {
    if (dir === 'TB') {
      return { x: round2(src.x), y: round2(src.y + src.height + CHILD_GAP_Y), axis: 'y' };
    }
    return { x: round2(src.x + src.width + CHILD_GAP_X), y: round2(src.y), axis: 'x' };
  }
  // 并列 / 自由新增（有选中卡时优先贴在下方或右侧顺手位）
  if (dir === 'TB') {
    return { x: round2(src.x + src.width + SIBLING_GAP), y: round2(src.y), axis: 'x' };
  }
  return { x: round2(src.x), y: round2(src.y + src.height + SIBLING_GAP), axis: 'y' };
}

/**
 * 新卡贴身落位 + 温和定向级联排挤。
 *
 * @param {object} args
 * @param {{x:number,y:number,width:number,height:number,id?:string}|null} args.sourceRect 选中卡真实矩形（含 id 时视为固定不推）
 * @param {{id?:string, width?:number, height?:number, size?:{width,height}}} args.newNode 新卡 id/尺寸
 * @param {Record<string,{x:number,y:number}>} args.positions 现有节点坐标
 * @param {Record<string,{width:number,height:number}>} args.sizes 现有节点尺寸（优先实测）
 * @param {'LR'|'TB'} [args.direction]
 * @param {'child'|'sibling'|'free'} [args.mode]
 * @param {{x:number,y:number}|null} [args.preferred] 无 sourceRect 时的首选坐标（如安全区中心）
 * @param {string|null} [args.sourceId] 选中卡 id（固定不推）
 * @param {number} [args.gap]
 * @param {number} [args.maxIterations]
 * @returns {{ newPosition:{x:number,y:number}, displaced:Record<string,{x:number,y:number}>, axis:'x'|'y', iterations:number }}
 */
export function settleNewNodePlacement({
  sourceRect = null,
  newNode,
  positions = {},
  sizes = {},
  direction = 'LR',
  mode = 'child',
  preferred = null,
  sourceId = sourceRect?.id ?? null,
  gap = PLACEMENT_GAP,
  maxIterations = MAX_PUSH_ITERATIONS,
} = {}) {
  const newId = newNode?.id || '__new__';
  const own = toSize(newNode?.size || newNode);
  const slot = preferredSlot({ sourceRect, newNode: { ...own }, direction, mode, preferred });
  const newPosition = { x: slot.x, y: slot.y };
  const axis = slot.axis;

  const initial = {};
  const work = {};
  for (const [id, p] of Object.entries(positions || {})) {
    if (id === newId || !p || !Number.isFinite(p.x) || !Number.isFinite(p.y)) continue;
    const pos = { x: p.x, y: p.y };
    initial[id] = pos;
    work[id] = { x: p.x, y: p.y };
  }
  const sizesOf = (id) => {
    if (sourceId && id === sourceId && sourceRect) return toSize(sourceRect);
    return toSize(sizes?.[id]);
  };
  const rectOf = (id, pos) => ({ x: pos.x, y: pos.y, ...sizesOf(id) });
  const newRect = { x: newPosition.x, y: newPosition.y, width: own.width, height: own.height };
  const displacedIds = new Set();
  const idList = Object.keys(work).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));

  const pushForward = (targetId, obstacleRect) => {
    const pos = work[targetId];
    const size = sizesOf(targetId);
    if (axis === 'x') {
      const required = obstacleRect.x + obstacleRect.width + gap;
      if (pos.x < required) pos.x = round2(required);
    } else {
      const required = obstacleRect.y + obstacleRect.height + gap;
      if (pos.y < required) pos.y = round2(required);
    }
    displacedIds.add(targetId);
  };

  let iterations = 0;
  for (; iterations < maxIterations; iterations += 1) {
    let acted = false;

    // 1) 先清掉新卡与现有卡片的冲突（挡路卡片按轴向/交叉轴/id 确定性排序）
    const blockers = idList
      .filter((id) => id !== sourceId)
      .map((id) => ({ id, rect: rectOf(id, work[id]) }))
      .filter(({ rect }) => rectsOverlap(newRect, rect, gap));
    if (blockers.length > 0) {
      blockers.sort((a, b) => {
        const ca = axis === 'x' ? a.rect.x : a.rect.y;
        const cb = axis === 'x' ? b.rect.x : b.rect.y;
        if (Math.abs(ca - cb) > 0.01) return ca - cb;
        const xa = axis === 'x' ? a.rect.y : a.rect.x;
        const xb = axis === 'x' ? b.rect.y : b.rect.x;
        if (Math.abs(xa - xb) > 0.01) return xa - xb;
        return a.id < b.id ? -1 : 1;
      });
      // 逐张推开（每轮只推第一张，下一轮重算，保证确定性且每次位移最小）
      pushForward(blockers[0].id, newRect);
      acted = true;
      continue;
    }

    // 2) 再处理被推开的卡片与其它卡片之间的冲突，沿推挤轴正向级联推开
    let conflict = null;
    for (let i = 0; i < idList.length && !conflict; i += 1) {
      const aId = idList[i];
      const aRect = rectOf(aId, work[aId]);
      for (let j = i + 1; j < idList.length; j += 1) {
        const bId = idList[j];
        if (!displacedIds.has(aId) && !displacedIds.has(bId)) continue;
        const bRect = rectOf(bId, work[bId]);
        if (!rectsOverlap(aRect, bRect, gap)) continue;
        conflict = { aId, bId, aRect, bRect };
        break;
      }
    }
    if (conflict) {
      const { aId, bId, aRect, bRect } = conflict;
      const aCoord = axis === 'x' ? aRect.x : aRect.y;
      const bCoord = axis === 'x' ? bRect.x : bRect.y;
      let targetId;
      let obstacle;
      if (sourceId && (aId === sourceId || bId === sourceId)) {
        targetId = aId === sourceId ? bId : aId;
        obstacle = targetId === aId ? bRect : aRect;
      } else if (aCoord > bCoord + 0.01) {
        targetId = aId;
        obstacle = bRect;
      } else if (bCoord > aCoord + 0.01) {
        targetId = bId;
        obstacle = aRect;
      } else {
        // 同一起点：按 id 稳定排序，推后者
        targetId = aId < bId ? bId : aId;
        obstacle = targetId === aId ? bRect : aRect;
      }
      pushForward(targetId, obstacle);
      acted = true;
      continue;
    }

    if (!acted) break;
  }

  const displaced = {};
  for (const id of idList) {
    const now = work[id];
    const before = initial[id];
    if (Math.abs(now.x - before.x) > 0.005 || Math.abs(now.y - before.y) > 0.005) {
      displaced[id] = { x: round2(now.x), y: round2(now.y) };
    }
  }
  return { newPosition, displaced, axis, iterations };
}

/**
 * 只平移不缩放的轻柔视口跟随：返回屏幕平移量 {dx, dy}，zoom 绝不改变。
 *
 * @param {object} args
 * @param {{x:number,y:number,width:number,height:number}} args.unionRect 原选中卡 + 新卡的流坐标并集
 * @param {{left:number,top:number,right:number,bottom:number}} args.safeRect 屏幕安全区（已扣除顶栏/底栏/抽屉）
 * @param {{x:number,y:number,zoom:number}} args.viewport 当前视口
 * @param {{x:number,y:number,width:number,height:number}|null} [args.focusRect] 并集放不下时优先保证完整可见的矩形（通常新卡）
 * @param {{x:number,y:number,width:number,height:number}|null} [args.secondaryRect] 次要尽量同屏的矩形（通常原选中卡）
 * @param {number} [args.padding] 安全区内边距（默认 0；放大放不下时 focus 使用此边距）
 * @returns {{dx:number, dy:number, zoom:number, clamped:boolean}}
 */
export function computeGentlePan({
  unionRect,
  safeRect,
  viewport,
  focusRect = null,
  secondaryRect = null,
  padding = 0,
} = {}) {
  const vp = {
    x: Number.isFinite(viewport?.x) ? viewport.x : 0,
    y: Number.isFinite(viewport?.y) ? viewport.y : 0,
    zoom: Number.isFinite(viewport?.zoom) && viewport.zoom > 0 ? viewport.zoom : 1,
  };
  const zoom = vp.zoom;
  if (!unionRect || !safeRect) return { dx: 0, dy: 0, zoom, clamped: false };
  const safe = {
    left: Number(safeRect.left ?? 0),
    top: Number(safeRect.top ?? 0),
    right: Number(safeRect.right ?? 0),
    bottom: Number(safeRect.bottom ?? 0),
  };
  if (safe.right <= safe.left || safe.bottom <= safe.top) return { dx: 0, dy: 0, zoom, clamped: false };

  const toScreen = (r) => ({
    left: r.x * zoom + vp.x,
    top: r.y * zoom + vp.y,
    right: (r.x + r.width) * zoom + vp.x,
    bottom: (r.y + r.height) * zoom + vp.y,
  });

  const u = toScreen(unionRect);
  if (u.left >= safe.left - 0.01 && u.top >= safe.top - 0.01 && u.right <= safe.right + 0.01 && u.bottom <= safe.bottom + 0.01) {
    return { dx: 0, dy: 0, zoom, clamped: false };
  }

  const fitAxis = (min, max, lo, hi) => {
    const size = max - min;
    const area = hi - lo;
    if (size > area + 0.01) return null;
    if (min < lo) return lo - min;
    if (max > hi) return hi - max;
    return 0;
  };

  const dxFit = fitAxis(u.left, u.right, safe.left, safe.right);
  const dyFit = fitAxis(u.top, u.bottom, safe.top, safe.bottom);
  if (dxFit !== null && dyFit !== null) {
    return { dx: round2(dxFit), dy: round2(dyFit), zoom, clamped: false };
  }

  // 当前缩放下并集比安全区大（只平移装不下）：优先保证新卡完整可见并留边距
  const focus = focusRect || unionRect;
  const f = toScreen(focus);
  const pad = Math.max(0, Number(padding) || 0);
  const padX = Math.min(pad, Math.max(0, (safe.right - safe.left - (f.right - f.left)) / 2));
  const padY = Math.min(pad, Math.max(0, (safe.bottom - safe.top - (f.bottom - f.top)) / 2));
  const inner = {
    left: safe.left + padX,
    right: safe.right - padX,
    top: safe.top + padY,
    bottom: safe.bottom - padY,
  };

  const focusAxis = (min, max, lo, hi) => {
    const size = max - min;
    const area = hi - lo;
    if (size > area + 0.01) return lo - min; // 新卡本身也装不下：对齐可视区起始边
    if (min < lo) return lo - min;
    if (max > hi) return hi - max;
    return 0;
  };

  let dx = dxFit !== null ? dxFit : focusAxis(f.left, f.right, inner.left, inner.right);
  let dy = dyFit !== null ? dyFit : focusAxis(f.top, f.bottom, inner.top, inner.bottom);

  // 若 union 某一轴放得下，另一轴需聚焦新卡；尽量在不挤走新卡的前提下把次要卡片也带进画面
  if (secondaryRect) {
    const s = toScreen(secondaryRect);
    if (dxFit === null) {
      const focusLeftAfter = f.left + dx;
      const focusRightAfter = f.right + dx;
      const slackLeft = focusLeftAfter - inner.left;
      const slackRight = inner.right - focusRightAfter;
      if (s.right < safe.left + 1 && slackLeft > 0.5) {
        dx += Math.min(slackLeft, safe.left - s.right);
      } else if (s.left > safe.right - 1 && slackRight > 0.5) {
        dx -= Math.min(slackRight, s.left - safe.right);
      }
    }
    if (dyFit === null) {
      const focusTopAfter = f.top + dy;
      const focusBottomAfter = f.bottom + dy;
      const slackTop = focusTopAfter - inner.top;
      const slackBottom = inner.bottom - focusBottomAfter;
      if (s.bottom < safe.top + 1 && slackTop > 0.5) {
        dy += Math.min(slackTop, safe.top - s.bottom);
      } else if (s.top > safe.bottom - 1 && slackBottom > 0.5) {
        dy -= Math.min(slackBottom, s.top - safe.bottom);
      }
    }
  }

  return { dx: round2(dx), dy: round2(dy), zoom, clamped: true };
}

/**
 * 计算实际可用屏幕安全区（扣除顶栏、底栏与展开/即将展开的右侧抽屉）。
 * 桌面端抽屉从右侧占宽；窄屏（≤760px）抽屉变为底部浮层，从底部扣减。
 */
export function computeCanvasSafeRect({
  width,
  height,
  drawerOpen = false,
  drawerWidth = 344,
  narrow = false,
  topInset = narrow ? 100 : 74,
  bottomInset = narrow ? 68 : 78,
  sideInset = narrow ? 10 : 18,
  dockTop = null,
} = {}) {
  const w = Number.isFinite(width) ? width : 1280;
  const h = Number.isFinite(height) ? height : 800;
  if (!narrow) {
    const right = drawerOpen ? w - sideInset - drawerWidth - 12 : w - sideInset;
    return {
      left: sideInset,
      top: topInset,
      right: Math.max(sideInset + 40, right),
      bottom: Math.max(topInset + 40, h - bottomInset),
    };
  }
  let bottom = dockTop != null && Number.isFinite(dockTop) ? Math.min(h - bottomInset, dockTop) : h - bottomInset;
  if (drawerOpen) {
    // 窄屏底部抽屉：bottom: 66px; max-height: 62vh；上沿之上留 10px 呼吸
    const drawerTop = h - 66 - h * 0.62;
    bottom = Math.min(bottom, drawerTop - 10);
  }
  return {
    left: sideInset,
    top: topInset,
    right: Math.max(sideInset + 40, w - sideInset),
    bottom: Math.max(topInset + 40, bottom),
  };
}

/** 安全区在流坐标下的中心点（用于无选中卡片时的自由新增落点） */
export function safeRectCenterToFlow({ safeRect, viewport }) {
  const vp = {
    x: Number.isFinite(viewport?.x) ? viewport.x : 0,
    y: Number.isFinite(viewport?.y) ? viewport.y : 0,
    zoom: Number.isFinite(viewport?.zoom) && viewport.zoom > 0 ? viewport.zoom : 1,
  };
  const sx = (safeRect.left + safeRect.right) / 2;
  const sy = (safeRect.top + safeRect.bottom) / 2;
  return { x: (sx - vp.x) / vp.zoom, y: (sy - vp.y) / vp.zoom };
}

/** 两张流坐标矩形的并集（忽略无效矩形） */
export function unionRects(rects) {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const r of Array.isArray(rects) ? rects : []) {
    if (!r || !r.width || !r.height) continue;
    if (![r.x, r.y, r.width, r.height].every(Number.isFinite)) continue;
    minX = Math.min(minX, r.x);
    minY = Math.min(minY, r.y);
    maxX = Math.max(maxX, r.x + r.width);
    maxY = Math.max(maxY, r.y + r.height);
  }
  if (!Number.isFinite(minX)) return null;
  return { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
}

/** 根据节点坐标 + 尺寸表生成矩形（尺寸缺失用兜底 232×122） */
export function rectForNode(id, positions, sizes) {
  const p = positions?.[id];
  if (!p || !Number.isFinite(p.x) || !Number.isFinite(p.y)) return null;
  const size = toSize(sizes?.[id]);
  return { id, x: p.x, y: p.y, width: size.width, height: size.height };
}
