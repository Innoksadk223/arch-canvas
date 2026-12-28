/**
 * 卡面选区格式条定位纯函数（无 DOM 依赖，可在 Node 中单测）
 *
 * 依次尝试：
 * 1) 整卡顶部外侧（与卡顶留 gap，默认 8px）
 * 2) 编辑区下方（与编辑区底留 gap）
 * 3) 编辑区上方（与编辑区顶留 gap）——下方装不下时的就近退路
 * 4) 编辑区左右两侧（长卡/贴边且上下都装不下时，保证不压住编辑区）
 * 5) 最后夹在安全可视区内
 *
 * safeTop / safeBottom 由调用方按顶栏、底栏实测结果传入；所有坐标四舍五入为整像素，
 * 相同几何条件返回同一位置，选区字符范围变化不会引起跳动。
 */
export function computeSelectionToolbarPosition({
  cardRect = null,
  editRect = null,
  toolbarWidth,
  toolbarHeight,
  viewportWidth,
  viewportHeight,
  safeTop = 8,
  safeBottom,
  margin = 8,
  gap = 8,
} = {}) {
  if (
    !editRect ||
    !Number.isFinite(toolbarWidth) ||
    !Number.isFinite(toolbarHeight) ||
    !Number.isFinite(viewportWidth) ||
    !Number.isFinite(viewportHeight)
  ) {
    return null;
  }
  const tw = Math.max(0, toolbarWidth);
  const th = Math.max(0, toolbarHeight);
  const normalizeRect = (rect) => {
    if (!rect) return null;
    const left = Number(rect.left);
    const top = Number(rect.top);
    const width = Number.isFinite(rect.width) ? rect.width : 0;
    const height = Number.isFinite(rect.height) ? rect.height : 0;
    const right = Number.isFinite(rect.right) ? rect.right : left + width;
    const bottom = Number.isFinite(rect.bottom) ? rect.bottom : top + height;
    return { left, top, width, height, right, bottom };
  };
  const card = normalizeRect(cardRect);
  const edit = normalizeRect(editRect);
  if (!edit || !Number.isFinite(edit.left) || !Number.isFinite(edit.top)) return null;
  const topLimit = Math.max(margin, Number.isFinite(safeTop) ? safeTop : margin);
  const bottomLimit = Math.min(
    viewportHeight - margin,
    Number.isFinite(safeBottom) ? safeBottom : viewportHeight - margin,
  );
  const maxLeft = Math.max(margin, viewportWidth - tw - margin);
  const clampLeft = (center) => Math.round(Math.max(margin, Math.min(center - tw / 2, maxLeft)));
  const clampTop = (top) =>
    Math.round(Math.max(topLimit, Math.min(top, Math.max(topLimit, bottomLimit - th))));

  // 1) 整卡顶部外侧
  if (card && Number.isFinite(card.top)) {
    const top = card.top - th - gap;
    if (top >= topLimit) {
      return {
        left: clampLeft(card.left + card.width / 2),
        top: Math.round(top),
        placement: 'top',
        anchor: 'card',
      };
    }
  }

  // 2) 编辑区下方（避免盖住标题时优先走这里）
  const belowTop = edit.bottom + gap;
  if (belowTop + th <= bottomLimit) {
    return {
      left: clampLeft(edit.left + edit.width / 2),
      top: Math.round(belowTop),
      placement: 'bottom',
      anchor: 'edit',
    };
  }

  // 3) 编辑区上方：不压住正在编辑的选区
  const aboveTop = edit.top - th - gap;
  if (aboveTop >= topLimit) {
    return {
      left: clampLeft(edit.left + edit.width / 2),
      top: Math.round(aboveTop),
      placement: 'top',
      anchor: 'edit',
    };
  }

  // 4) 长卡/贴边且上下都装不下：放到编辑区侧边，仍留 gap 并保持就近
  const visibleTop = Math.max(edit.top, topLimit);
  const visibleBottom = Math.min(edit.bottom, bottomLimit);
  const centerY =
    visibleBottom > visibleTop
      ? (visibleTop + visibleBottom) / 2
      : edit.top + edit.height / 2;
  const sideTop = clampTop(centerY - th / 2);
  const rightLeft = edit.right + gap;
  if (rightLeft + tw <= viewportWidth - margin) {
    return { left: Math.round(rightLeft), top: sideTop, placement: 'right', anchor: 'edit' };
  }
  const leftLeft = edit.left - gap - tw;
  if (leftLeft >= margin) {
    return { left: Math.round(leftLeft), top: sideTop, placement: 'left', anchor: 'edit' };
  }

  // 5) 极端窄屏且长卡撑满：夹在安全可视区内，优先放在编辑区上方较远的一侧
  const fallbackTop = edit.top < topLimit + th / 2 ? Math.max(topLimit, bottomLimit - th) : topLimit;
  return {
    left: clampLeft(edit.left + edit.width / 2),
    top: clampTop(fallbackTop),
    placement: 'top',
    anchor: 'fallback',
  };
}
