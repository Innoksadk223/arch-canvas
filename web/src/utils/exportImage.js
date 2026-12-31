/**
 * 画布图片导出（无第三方依赖）
 *
 * 思路：
 * 1. 直接从实时 DOM 读取几何：React Flow 视口变换、卡片外框、逐行文字（Range 逐字测量）、
 *    标签胶囊、连线 path 的 d 属性、关系标签胶囊及避让后的真实位置；颜色/字体全部读当前主题计算样式。
 * 2. 在「画布世界坐标」里拼出一份原生 SVG（仅 rect / path / text / line / circle / pattern / filter），
 *    不包含 foreignObject、端口、悬停快捷按钮、选中框、空占位与输入框。
 * 3. SVG 直接作为文件下载；PNG 由同一份 SVG 字符串经 Image + canvas 光栅化，默认 2×（超大画布自动降比例）。
 */

import { getCanvasBgConfig, getCanvasBgMode } from './canvasBackground.js';

const EXPORT_PADDING = 56;
const DOT_GAP = 22;
const DOT_RADIUS = 0.7;
const PNG_BASE_SCALE = 2;
const PNG_SOFT_LIMIT = 12000;
const PNG_MAX_SIDE = 16000;
const RASTER_TIMEOUT = 30000;

/* ---------- 字符串与数值工具 ---------- */

function escapeText(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function escapeAttr(value) {
  return escapeText(value).replace(/"/g, '&quot;').replace(/'/g, '&apos;');
}

function fmt(value, digits = 2) {
  if (!Number.isFinite(value)) return '0';
  const factor = 10 ** digits;
  const rounded = Math.round(value * factor) / factor;
  return Object.is(rounded, -0) ? '0' : String(rounded);
}

function px(value, fallback = 0) {
  const n = parseFloat(value);
  return Number.isFinite(n) ? n : fallback;
}

function readToken(style, name, fallback = '') {
  const value = style.getPropertyValue(name);
  return value ? value.trim() : fallback;
}

/** 解析 #rrggbb / rgb() 的粗略亮度，用来决定投影浓度 */
function colorLuminance(color) {
  const value = String(color || '').trim();
  let r = 255;
  let g = 255;
  let b = 255;
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(value);
  if (hex) {
    let raw = hex[1];
    if (raw.length === 3) raw = raw.split('').map((c) => c + c).join('');
    r = parseInt(raw.slice(0, 2), 16);
    g = parseInt(raw.slice(2, 4), 16);
    b = parseInt(raw.slice(4, 6), 16);
  } else {
    const rgb = /rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)/i.exec(value);
    if (rgb) {
      r = Number(rgb[1]);
      g = Number(rgb[2]);
      b = Number(rgb[3]);
    } else {
      return 1;
    }
  }
  return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
}

function readTranslate(el) {
  const inline = el?.style?.transform || '';
  const match = /translate\(\s*(-?[\d.]+)px\s*,\s*(-?[\d.]+)px\s*\)/.exec(inline);
  if (match) return { x: Number(match[1]), y: Number(match[2]) };
  try {
    const computed = getComputedStyle(el).transform;
    if (computed && computed !== 'none') {
      const matrix = new DOMMatrixReadOnly(computed);
      return { x: matrix.e, y: matrix.f };
    }
  } catch {
    /* 忽略并退回 0 */
  }
  return { x: 0, y: 0 };
}

function readViewport(vpEl) {
  const inline = vpEl?.style?.transform || '';
  const translate = /translate\(\s*(-?[\d.]+)px\s*,\s*(-?[\d.]+)px\s*\)/.exec(inline);
  const scale = /scale\(\s*(-?[\d.]+)\s*\)/.exec(inline);
  let x = translate ? Number(translate[1]) : 0;
  let y = translate ? Number(translate[2]) : 0;
  let zoom = scale ? Number(scale[1]) : 1;
  if (!translate || !scale) {
    try {
      const computed = getComputedStyle(vpEl).transform;
      if (computed && computed !== 'none') {
        const matrix = new DOMMatrixReadOnly(computed);
        if (!translate) {
          x = matrix.e;
          y = matrix.f;
        }
        if (!scale) zoom = matrix.a;
      }
    } catch {
      /* 忽略并保持默认 */
    }
  }
  if (!Number.isFinite(zoom) || zoom <= 0) zoom = 1;
  if (!Number.isFinite(x)) x = 0;
  if (!Number.isFinite(y)) y = 0;
  return { x, y, zoom };
}

/**
 * 读取当前底纹的真实几何（pattern 已按视口缩放），换算回画布世界坐标；
 * 读取失败时回退到 canvasBackground 的配置常量，保证导出底纹与页面所选模式一致。
 */
function readBackgroundPattern(flowEl, zoom, cfg) {
  const safeZoom = Number.isFinite(zoom) && zoom > 0 ? zoom : 1;
  const fallback = {
    key: cfg.key,
    variant: cfg.variant,
    gap: cfg.gap,
    radius: cfg.size / 2,
    lineWidth: cfg.lineWidth / safeZoom,
    arm: cfg.size / 2,
  };
  if (cfg.variant === 'solid') return { ...fallback, gap: 0, radius: 0, lineWidth: 0, arm: 0 };
  try {
    const background = flowEl.querySelector('.react-flow__background');
    const pattern = background ? background.querySelector('pattern') : flowEl.querySelector('pattern');
    if (!pattern) return fallback;
    const width = px(pattern.getAttribute('width'), NaN);
    const height = px(pattern.getAttribute('height'), NaN);
    const rawGap = Number.isFinite(width) && width > 0 ? width : height;
    const gap = Number.isFinite(rawGap) && rawGap > 0 ? rawGap / safeZoom : fallback.gap;
    const circle = pattern.querySelector('circle.react-flow__background-pattern, circle');
    const pathEl = pattern.querySelector('path.react-flow__background-pattern, path');
    let radius = fallback.radius;
    let lineWidth = fallback.lineWidth;
    if (circle) {
      const rawRadius = px(circle.getAttribute('r'), NaN);
      if (Number.isFinite(rawRadius) && rawRadius > 0) radius = rawRadius / safeZoom;
    }
    if (pathEl) {
      const rawStroke = px(pathEl.getAttribute('stroke-width'), NaN);
      if (Number.isFinite(rawStroke) && rawStroke > 0) lineWidth = rawStroke / safeZoom;
    }
    return { ...fallback, gap, radius, lineWidth };
  } catch {
    return fallback;
  }
}

function resolveRadius(borderRadius, width, height) {
  const value = px(borderRadius, NaN);
  const limit = Math.min(width, height) / 2;
  if (!Number.isFinite(value)) return limit;
  return Math.max(0, Math.min(value, limit));
}

function mapScreenRect(rect, mapPoint, zoom) {
  const a = mapPoint(rect.left, rect.top);
  const b = mapPoint(rect.right, rect.bottom);
  return { x: a.x, y: a.y, width: Math.max(0, b.x - a.x), height: Math.max(0, b.y - a.y) };
}

function readTextStyle(el) {
  const style = getComputedStyle(el);
  return {
    fontFamily: style.fontFamily || 'sans-serif',
    fontSize: px(style.fontSize, 12),
    fontWeight: String(style.fontWeight || '400'),
    fontStyle: style.fontStyle || 'normal',
    color: style.color || '#000000',
    letterSpacing: style.letterSpacing || 'normal',
    fontVariantNumeric: style.fontVariantNumeric || 'normal',
    textDecorationLine: style.textDecorationLine || 'none',
  };
}

function isTransparentColor(value) {
  const s = String(value || '').trim();
  if (!s || s === 'transparent' || s === 'rgba(0, 0, 0, 0)' || s === 'rgb(0 0 0 / 0)') return true;
  const m = /^rgba?\(([^)]+)\)$/i.exec(s);
  if (m) {
    const parts = m[1].split(/[,\s/]+/).filter(Boolean);
    if (parts.length >= 4 && Number(parts[3]) === 0) return true;
  }
  return false;
}

/** 行内元素（高亮 mark / 行内 code / 删除线）的底色、边框与圆角 */
function readInlineBoxStyle(el) {
  if (!el) return { background: null, border: null, radius: 0 };
  const style = getComputedStyle(el);
  const background = isTransparentColor(style.backgroundColor) ? null : style.backgroundColor;
  const bw = px(style.borderTopWidth, 0);
  let border = null;
  if (bw > 0 && style.borderTopStyle !== 'none' && !isTransparentColor(style.borderTopColor)) {
    border = { width: bw, color: style.borderTopColor };
  }
  const radius = Math.max(0, px(style.borderRadius, 0) || px(style.borderTopLeftRadius, 0));
  return { background, border, radius };
}

/**
 * 用 Range 逐字/逐码点测量，按行聚合出文字内容与行框（屏幕坐标）。
 * 支持自动换行与 pre-wrap 换行、嵌套标签（strong / em / mark / code / del / a）与
 * 块级结构（标题 / 列表 / 引用 / 分割线）；同一行按计算样式拆成 runs，保证加粗、斜体、
 * 删除线、颜色、高亮与代码底色在导出图里完整保留。
 */
function collectScreenLines(el) {
  if (!el || typeof document.createTreeWalker !== 'function') return [];
  const lines = [];
  let currentChars = null;
  let currentTop = 0;
  let currentThreshold = 2;

  const flush = () => {
    if (!currentChars || !currentChars.length) {
      currentChars = null;
      return;
    }
    let start = 0;
    let end = currentChars.length;
    while (start < end && /^[\s\u00A0]$/u.test(currentChars[start].ch)) start += 1;
    while (end > start && /^[\s\u00A0]$/u.test(currentChars[end - 1].ch)) end -= 1;
    const visible = currentChars.slice(start, end);
    if (visible.length) {
      const text = visible.map((c) => c.ch).join('');
      let left = Infinity;
      let right = -Infinity;
      let top = Infinity;
      let bottom = -Infinity;
      const runs = [];
      let run = null;
      for (const c of visible) {
        left = Math.min(left, c.rect.left);
        right = Math.max(right, c.rect.right);
        top = Math.min(top, c.rect.top);
        bottom = Math.max(bottom, c.rect.bottom);
        if (!run || run.key !== c.key) {
          if (run) runs.push(run);
          run = {
            key: c.key,
            text: c.ch,
            left: c.rect.left,
            right: c.rect.right,
            top: c.rect.top,
            bottom: c.rect.bottom,
            style: c.style,
            background: c.box.background,
            border: c.box.border,
            radius: c.box.radius,
          };
        } else {
          run.text += c.ch;
          run.left = Math.min(run.left, c.rect.left);
          run.right = Math.max(run.right, c.rect.right);
          run.top = Math.min(run.top, c.rect.top);
          run.bottom = Math.max(run.bottom, c.rect.bottom);
        }
      }
      if (run) runs.push(run);
      for (const r of runs) delete r.key;
      lines.push({ text, left, right, top, bottom, style: visible[0].style, runs });
    }
    currentChars = null;
  };

  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      if (!node.nodeValue) return NodeFilter.FILTER_REJECT;
      const parent = node.parentElement;
      if (parent && parent.closest('svg, .node-quick, .edge-label-editor, .edge-label-input')) {
        return NodeFilter.FILTER_REJECT;
      }
      return NodeFilter.FILTER_ACCEPT;
    },
  });

  let node = walker.nextNode();
  while (node) {
    const parent = node.parentElement;
    const text = node.nodeValue || '';
    const style = readTextStyle(parent || el);
    const box =
      parent && typeof parent.closest === 'function' && parent.closest('.card-md-check')
        ? { background: null, border: null, radius: 0 }
        : readInlineBoxStyle(parent || el);
    const styleKey = [
      style.fontFamily,
      style.fontSize,
      style.fontWeight,
      style.fontStyle,
      style.color,
      style.letterSpacing,
      style.fontVariantNumeric,
      style.textDecorationLine,
      box.background || '',
      box.border ? `${box.border.width}|${box.border.color}` : '',
      box.radius || 0,
    ].join('|');
    let offset = 0;
    for (const ch of text) {
      const start = offset;
      offset += ch.length;
      if (ch === '\n' || ch === '\r') {
        flush();
        continue;
      }
      let rect = null;
      try {
        const range = document.createRange();
        range.setStart(node, start);
        range.setEnd(node, offset);
        const rects = range.getClientRects();
        if (rects && rects.length) rect = rects[0];
        if (!rect || (!rect.width && !rect.height)) {
          const boxRect = range.getBoundingClientRect();
          if (boxRect && (boxRect.width > 0 || boxRect.height > 0)) rect = boxRect;
        }
      } catch {
        rect = null;
      }
      if (!rect) continue;

      if (currentChars && Math.abs(rect.top - currentTop) > currentThreshold) {
        flush();
      }
      if (!currentChars) {
        currentChars = [];
        currentTop = rect.top;
        currentThreshold = Math.max(2, rect.height * 0.45);
      }
      currentChars.push({
        ch,
        rect: { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom },
        style,
        box,
        key: styleKey,
      });
    }
    node = walker.nextNode();
  }
  flush();
  return lines;
}

/** 把屏幕坐标行转换为画布世界坐标行（x 为左缘，centerY 为行框中线；runs 保留行内富文本分段） */
function mapLinesToWorld(lines, mapPoint, zoom) {
  return lines.map((line) => {
    const center = mapPoint(line.left, (line.top + line.bottom) / 2);
    const topPoint = mapPoint(line.left, line.top);
    const bottomPoint = mapPoint(line.left, line.bottom);
    return {
      text: line.text,
      x: center.x,
      centerY: center.y,
      width: Math.max(0, (line.right - line.left) / zoom),
      top: topPoint.y,
      height: Math.max(0, bottomPoint.y - topPoint.y),
      style: line.style,
      runs: (line.runs || []).map((run) => {
        const runCenter = mapPoint((run.left + run.right) / 2, (run.top + run.bottom) / 2);
        const runTop = mapPoint(run.left, run.top).y;
        const runBottom = mapPoint(run.left, run.bottom).y;
        return {
          text: run.text,
          x: mapPoint(run.left, (run.top + run.bottom) / 2).x,
          centerY: runCenter.y,
          width: Math.max(0, (run.right - run.left) / zoom),
          top: runTop,
          height: Math.max(0, runBottom - runTop),
          style: run.style,
          background: run.background,
          border: run.border,
          radius: run.radius,
        };
      }),
    };
  });
}

/** 采集卡片富文本里的装饰盒：引用左侧竖线、分割线、任务勾选框 */
function collectMarkdownDecor(el, rectInCard) {
  if (!el) return [];
  const out = [];
  for (const quoteEl of Array.from(el.querySelectorAll('.card-md-quote'))) {
    const box = rectInCard(quoteEl);
    const cs = getComputedStyle(quoteEl);
    const bw = px(cs.borderLeftWidth, 0);
    if (bw > 0 && cs.borderLeftStyle !== 'none') {
      out.push({ kind: 'rect', x: box.x, y: box.y, width: bw, height: box.height, fill: cs.borderLeftColor || 'currentColor' });
    }
  }
  for (const hrEl of Array.from(el.querySelectorAll('.card-md-hr'))) {
    const box = rectInCard(hrEl);
    const cs = getComputedStyle(hrEl);
    const bw = px(cs.borderTopWidth, 0);
    if (bw > 0 && cs.borderTopStyle !== 'none') {
      out.push({ kind: 'rect', x: box.x, y: box.y, width: box.width, height: bw, fill: cs.borderTopColor || 'currentColor' });
    }
  }
  for (const checkEl of Array.from(el.querySelectorAll('.card-md-check'))) {
    const box = rectInCard(checkEl);
    const cs = getComputedStyle(checkEl);
    const bw = px(cs.borderTopWidth, 0);
    const fill = isTransparentColor(cs.backgroundColor) ? 'none' : cs.backgroundColor;
    const stroke = bw > 0 && cs.borderTopStyle !== 'none' ? cs.borderTopColor : null;
    out.push({
      kind: 'box',
      x: box.x,
      y: box.y,
      width: box.width,
      height: box.height,
      radius: resolveRadius(cs.borderRadius, box.width, box.height),
      fill,
      stroke,
      strokeWidth: bw,
    });
  }
  return out;
}

/* ---------- DOM 采集 ---------- */

function collectSnapshot(root) {
  const scope = root && typeof root.querySelector === 'function' ? root : document;
  const flowEl = scope.querySelector('.react-flow');
  if (!flowEl) throw new Error('未找到画布，请稍后重试');

  const vpEl = flowEl.querySelector('.react-flow__viewport');
  if (!vpEl) throw new Error('画布尚未渲染完成，请稍后重试');

  const flowRect = flowEl.getBoundingClientRect();
  const vp = readViewport(vpEl);
  const zoom = vp.zoom;
  const bgConfig = getCanvasBgConfig(getCanvasBgMode());
  const bgPattern = readBackgroundPattern(flowEl, zoom, bgConfig);

  const mapViewportPoint = (sx, sy) => ({
    x: (sx - flowRect.left - vp.x) / zoom,
    y: (sy - flowRect.top - vp.y) / zoom,
  });

  const rootStyle = getComputedStyle(document.documentElement);
  const tokens = {
    bgCanvas: readToken(rootStyle, '--bg-canvas', '#f3efe6'),
    bgDot: readToken(rootStyle, '--bg-dot', 'rgba(48, 43, 35, 0.145)'),
    bgGrid: readToken(rootStyle, '--bg-grid', 'rgba(48, 43, 35, 0.085)'),
    bgCross: readToken(rootStyle, '--bg-cross', 'rgba(48, 43, 35, 0.2)'),
    surfaceCard: readToken(rootStyle, '--surface-card', '#fcfaf5'),
    surfaceCardHover: readToken(rootStyle, '--surface-card-hover', '#fffefb'),
    surfaceChromeSolid: readToken(rootStyle, '--surface-chrome-solid', '#fcfaf5'),
    borderHair: readToken(rootStyle, '--border-hair', 'rgba(45, 41, 34, 0.105)'),
    borderMid: readToken(rootStyle, '--border-mid', 'rgba(45, 41, 34, 0.17)'),
    ink1: readToken(rootStyle, '--ink-1', '#1f1d19'),
    ink2: readToken(rootStyle, '--ink-2', '#555047'),
    ink3: readToken(rootStyle, '--ink-3', '#837c70'),
    accent: readToken(rootStyle, '--accent', '#2c5f5d'),
    accentSoft: readToken(rootStyle, '--accent-soft', 'rgba(44, 95, 93, 0.105)'),
    ok: readToken(rootStyle, '--ok', '#38694a'),
    okSoft: readToken(rootStyle, '--ok-soft', 'rgba(56, 105, 74, 0.115)'),
    questionBorderInner: readToken(rootStyle, '--question-border-inner', 'rgba(195, 154, 109, 0.36)'),
    edge: readToken(rootStyle, '--edge', '#8a8479'),
    edgeHover: readToken(rootStyle, '--edge-hover', 'rgba(45, 41, 34, 0.56)'),
  };
  const dark = colorLuminance(tokens.bgCanvas) < 0.35;
  const shadowColor = dark ? '#000000' : tokens.ink1;
  const cardShadowOpacity = dark ? 0.5 : 0.15;
  const pillShadowOpacity = dark ? 0.38 : 0.1;

  /* ---- 节点卡片 ---- */
  const nodes = [];
  const nodeEls = Array.from(flowEl.querySelectorAll('.react-flow__node'));
  for (const nodeEl of nodeEls) {
    const card = nodeEl.querySelector('.node-card');
    if (!card) continue;
    const colorKey = card.getAttribute('data-card-color') || '';
    const colorBg = colorKey ? readToken(rootStyle, `--card-${colorKey}-bg`, '') : '';
    const colorBorder = colorKey ? readToken(rootStyle, `--card-${colorKey}-border`, '') : '';
    const nodeId = nodeEl.getAttribute('data-id') || card.getAttribute('data-node-id') || '';
    const pos = readTranslate(nodeEl);
    const cardScreen = card.getBoundingClientRect();
    const width = (cardScreen.width || nodeEl.offsetWidth || card.offsetWidth || 232) / zoom;
    const height = (cardScreen.height || nodeEl.offsetHeight || card.offsetHeight || 148) / zoom;
    const anchor = { x: pos.x, y: pos.y, screenLeft: cardScreen.left, screenTop: cardScreen.top };
    const mapAnchoredPoint = (sx, sy) => ({
      x: anchor.x + (sx - anchor.screenLeft) / zoom,
      y: anchor.y + (sy - anchor.screenTop) / zoom,
    });
    const rectInCard = (el) => mapScreenRect(el.getBoundingClientRect(), mapAnchoredPoint, zoom);
    const linesInCard = (el) => mapLinesToWorld(collectScreenLines(el), mapAnchoredPoint, zoom);

    const cardStyle = getComputedStyle(card);
    const cardRadius = resolveRadius(cardStyle.borderRadius, width, height);
    const borderWidth = px(cardStyle.borderTopWidth, 1);

    const idEl = card.querySelector('.node-id');
    let idPill = null;
    if (idEl) {
      const box = rectInCard(idEl);
      const style = getComputedStyle(idEl);
      idPill = {
        ...box,
        radius: resolveRadius(style.borderRadius, box.width, box.height),
        fill: style.backgroundColor || 'transparent',
        lines: linesInCard(idEl),
      };
    }

    const cardForm = card.getAttribute('data-card-form') || '';
    const cardBg = cardStyle.backgroundColor;
    const cardFill = cardBg && cardBg !== 'transparent' && cardBg !== 'rgba(0, 0, 0, 0)' ? cardBg : tokens.surfaceCard;
    const cardStroke = cardStyle.borderTopColor || tokens.borderHair;

    const badgeEl = card.querySelector('.node-type-badge');
    let badgePill = null;
    let badgeIcon = null;
    if (badgeEl) {
      const box = rectInCard(badgeEl);
      const style = getComputedStyle(badgeEl);
      const bw = px(style.borderTopWidth, 0);
      const bFill = style.backgroundColor;
      badgePill = {
        ...box,
        radius: resolveRadius(style.borderRadius, box.width, box.height),
        fill: bFill && bFill !== 'rgba(0, 0, 0, 0)' ? bFill : 'none',
        stroke: bw > 0 && style.borderTopStyle !== 'none' ? style.borderTopColor : null,
        strokeWidth: bw,
        lines: linesInCard(badgeEl),
      };
      const iconEl = badgeEl.querySelector('svg');
      if (iconEl) {
        const iconBox = rectInCard(iconEl);
        const iconStyle = getComputedStyle(iconEl);
        badgeIcon = { box: iconBox, color: iconStyle.color || style.color || tokens.ink2 };
      }
    }

    const titleEl = card.querySelector('.node-title');
    const titleLines = titleEl ? linesInCard(titleEl) : [];
    let titleStrike = null;
    if (titleEl && titleLines.length) {
      const ts = getComputedStyle(titleEl);
      if (String(ts.textDecorationLine || '').includes('line-through')) {
        const decoColor = ts.textDecorationColor;
        titleStrike = {
          color: decoColor && decoColor !== 'currentcolor' ? decoColor : ts.color || tokens.ink1,
          width: Math.max(1, px(ts.textDecorationThickness, 1.2) || 1.2),
        };
      }
    }

    // 任务卡：勾选框（15×15 圆角方框 + 完成时勾线）
    let taskCheck = null;
    const checkEl = card.querySelector('.task-check');
    if (checkEl) {
      const box = rectInCard(checkEl);
      const cs = getComputedStyle(checkEl);
      const completed = checkEl.getAttribute('aria-checked') === 'true';
      taskCheck = {
        ...box,
        radius: resolveRadius(cs.borderRadius, box.width, box.height),
        fill: cs.backgroundColor || tokens.surfaceCard,
        stroke: cs.borderTopColor || tokens.borderStrong,
        strokeWidth: px(cs.borderTopWidth, 1.5),
        completed,
        markColor: completed ? cs.color : 'transparent',
      };
    }

    // 问题卡：左侧线条问号印记 + 默认材质的内缩双线
    let questionMark = null;
    const qmarkEl = card.querySelector('.node-question-mark');
    if (qmarkEl) {
      const box = rectInCard(qmarkEl);
      const qs = getComputedStyle(qmarkEl);
      questionMark = { box, color: qs.color || tokens.warn || tokens.ink2 };
    }
    const questionInner = cardForm === 'question' && !colorKey ? tokens.questionBorderInner : null;

    const descEl = card.querySelector('.node-desc');
    let descLines = [];
    let descDecor = [];
    if (descEl && !descEl.classList.contains('is-empty')) {
      descLines = linesInCard(descEl);
      descDecor = collectMarkdownDecor(descEl, rectInCard);
    }

    for (const item of card.querySelectorAll('.card-meta')) descLines.push(...linesInCard(item));

    const tags = [];
    for (const tagEl of Array.from(card.querySelectorAll('.node-tag'))) {
      const box = rectInCard(tagEl);
      const style = getComputedStyle(tagEl);
      tags.push({
        ...box,
        radius: resolveRadius(style.borderRadius, box.width, box.height),
        fill: style.backgroundColor || 'transparent',
        lines: linesInCard(tagEl),
      });
    }

    // 要点卡：读取 .node-points 排列与每条 .node-point 的编号/文字；
    // 分隔线来自真实计算样式（纵列读 border-top，横排读 border-left），编辑中控件不入图。
    const pointsEl = card.querySelector('.node-points');
    let points = null;
    if (pointsEl) {
      const pointsStyle = getComputedStyle(pointsEl);
      const layout = pointsEl.classList.contains('is-horizontal') ? 'horizontal' : 'vertical';
      const dividers = [];
      const pointsBox = rectInCard(pointsEl);

      const topW = px(pointsStyle.borderTopWidth, 0);
      if (topW > 0 && pointsStyle.borderTopStyle !== 'none') {
        dividers.push({
          kind: 'top',
          x1: pointsBox.x,
          y1: pointsBox.y + topW / 2,
          x2: pointsBox.x + pointsBox.width,
          y2: pointsBox.y + topW / 2,
          width: topW,
          color: pointsStyle.borderTopColor || tokens.borderMid,
        });
      }

      for (const column of pointsEl.querySelectorAll('.detail-column + .detail-column')) {
        const box = rectInCard(column);
        const rule = getComputedStyle(column, '::before');
        const width = px(rule.width, 1);
        const x = box.x + px(rule.left, 0) + width / 2;
        dividers.push({
          kind: 'col', x1: x, x2: x, width, color: rule.backgroundColor,
          y1: box.y + px(rule.top, 0), y2: box.y + box.height - px(rule.bottom, 0),
        });
      }

      const pointRows = [];
      for (const pointEl of Array.from(pointsEl.querySelectorAll('.node-point'))) {
        const pointStyle = getComputedStyle(pointEl);
        const pointBox = rectInCard(pointEl);
        if (layout === 'vertical') {
          const bw = px(pointStyle.borderTopWidth, 0);
          if (bw > 0 && pointStyle.borderTopStyle !== 'none') {
            dividers.push({
              kind: 'row',
              x1: pointBox.x,
              y1: pointBox.y + bw / 2,
              x2: pointBox.x + pointBox.width,
              y2: pointBox.y + bw / 2,
              width: bw,
              color: pointStyle.borderTopColor || tokens.borderMid,
            });
          }
        } else {
          const bw = px(pointStyle.borderLeftWidth, 0);
          if (bw > 0 && pointStyle.borderLeftStyle !== 'none') {
            dividers.push({
              kind: 'col',
              x1: pointBox.x + bw / 2,
              y1: pointBox.y,
              x2: pointBox.x + bw / 2,
              y2: pointBox.y + pointBox.height,
              width: bw,
              color: pointStyle.borderLeftColor || tokens.borderMid,
            });
          }
        }

        // 编辑中的输入框与空行不进入导出
        if (pointEl.querySelector('.node-point-input')) continue;
        const textEl = pointEl.querySelector('.node-point-text');
        if (!textEl) continue;
        const textLines = linesInCard(textEl);
        if (!textLines.length) continue;
        const noEl = pointEl.querySelector('.node-point-no');
        let answerDot = null;
        const dotEl = pointEl.querySelector('.node-answer-dot');
        if (dotEl) {
          const db = rectInCard(dotEl);
          const ds = getComputedStyle(dotEl);
          answerDot = { ...db, fill: ds.backgroundColor || tokens.ok };
        }
        pointRows.push({
          box: pointBox,
          noLines: noEl ? linesInCard(noEl) : [],
          textLines,
          decor: collectMarkdownDecor(textEl, rectInCard),
          answerDot,
        });
      }
      points = { layout, dividers, points: pointRows };
    }

    // 对照卡：左右双栏（中缝、栏头胶囊、分栏条目与发丝分隔线）
    let compare = null;
    if (cardForm === 'compare') {
      const colsEl = card.querySelector('.node-compare-cols');
      if (colsEl) {
        const colsBox = rectInCard(colsEl);
        let seam = null;
        const columns = [];
        for (const colEl of Array.from(colsEl.querySelectorAll('.node-compare-col'))) {
          const side = colEl.getAttribute('data-side') || (colEl.classList.contains('is-right') ? 'right' : 'left');
          const colBox = rectInCard(colEl);
          const cs = getComputedStyle(colEl);
          if (side === 'right') {
            const bw = px(cs.borderLeftWidth, 0);
            if (bw > 0 && cs.borderLeftStyle !== 'none') {
              seam = {
                x: colBox.x + bw / 2,
                y1: colsBox.y,
                y2: colsBox.y + colsBox.height,
                width: bw,
                color: cs.borderLeftColor || tokens.borderMid,
              };
            }
          }
          const headEl = colEl.querySelector('.node-compare-head');
          let head = null;
          if (headEl) {
            const hb = rectInCard(headEl);
            const hs = getComputedStyle(headEl);
            const hbw = px(hs.borderTopWidth, 0);
            const hFill = hs.backgroundColor;
            head = {
              ...hb,
              radius: resolveRadius(hs.borderRadius, hb.width, hb.height),
              fill: hFill && hFill !== 'rgba(0, 0, 0, 0)' ? hFill : 'none',
              stroke: hbw > 0 && hs.borderTopStyle !== 'none' ? hs.borderTopColor : null,
              strokeWidth: hbw,
              lines: linesInCard(headEl),
            };
          }
          const dividers = [];
          const items = [];
          for (const itemEl of Array.from(colEl.querySelectorAll('.node-compare-item'))) {
            const ib = rectInCard(itemEl);
            const is = getComputedStyle(itemEl);
            const bw = px(is.borderTopWidth, 0);
            if (bw > 0 && is.borderTopStyle !== 'none') {
              dividers.push({
                x1: ib.x,
                y1: ib.y + bw / 2,
                x2: ib.x + ib.width,
                y2: ib.y + bw / 2,
                width: bw,
                color: is.borderTopColor || tokens.borderMid,
              });
            }
            if (itemEl.querySelector('.node-point-input')) continue;
            const textEl = itemEl.querySelector('.node-point-text');
            if (!textEl) continue;
            const textLines = linesInCard(textEl);
            if (textLines.length) items.push({ textLines, decor: collectMarkdownDecor(textEl, rectInCard) });
          }
          columns.push({ side, head, items, dividers });
        }
        compare = { seam, columns };
      }
    }

    nodes.push({
      id: nodeId,
      form: cardForm,
      x: pos.x,
      y: pos.y,
      width,
      height,
      radius: cardRadius,
      borderWidth,
      fill: cardFill,
      stroke: cardStroke,
      idPill,
      badgePill,
      badgeIcon,
      titleLines,
      titleStrike,
      descLines,
      descDecor,
      taskCheck,
      questionMark,
      questionInner,
      points,
      compare,
      tags,
    });
  }

  if (!nodes.length) throw new Error('当前画布没有可导出的卡片');

  /* ---- 连线与引导线（path d 已是画布世界坐标） ---- */
  const edges = [];
  for (const edgeEl of Array.from(flowEl.querySelectorAll('.react-flow__edge'))) {
    const basePath = edgeEl.querySelector('path.arch-edge-path');
    if (!basePath) continue;
    const d = basePath.getAttribute('d') || '';
    if (!d) continue;
    const baseStyle = getComputedStyle(basePath);
    const stroke = baseStyle.stroke || tokens.edge;
    const strokeWidth = px(baseStyle.strokeWidth, 1.75);
    const strokeLinecap = baseStyle.strokeLinecap || 'round';

    // 流墨脉冲层（.arch-ink-pulse）、聚焦标记与搜索高亮均为临时视图态，不进入静态导出

    // 开放 V 形箭头：按渲染后的真实 path 导出，保证方向、切线角度与三主题颜色一致
    const arrows = Array.from(edgeEl.querySelectorAll('path.arch-edge-arrow')).map((arrowEl) => {
      const arrowStyle = getComputedStyle(arrowEl);
      return {
        d: arrowEl.getAttribute('d') || '',
        stroke: arrowStyle.stroke || tokens.edge,
        strokeWidth: px(arrowStyle.strokeWidth, 1.75),
        strokeLinecap: arrowStyle.strokeLinecap || 'round',
        strokeLinejoin: arrowStyle.strokeLinejoin || 'round',
      };
    }).filter((a) => a.d);

    let leader = null;
    const leaderEl = edgeEl.querySelector('.arch-edge-leader');
    if (leaderEl) {
      const lineEl = leaderEl.querySelector('line');
      const circleEl = leaderEl.querySelector('circle');
      if (lineEl) {
        const lineStyle = getComputedStyle(lineEl);
        const circleStyle = circleEl ? getComputedStyle(circleEl) : null;
        leader = {
          x1: px(lineEl.getAttribute('x1')),
          y1: px(lineEl.getAttribute('y1')),
          x2: px(lineEl.getAttribute('x2')),
          y2: px(lineEl.getAttribute('y2')),
          cx: circleEl ? px(circleEl.getAttribute('cx')) : 0,
          cy: circleEl ? px(circleEl.getAttribute('cy')) : 0,
          r: circleEl ? px(circleEl.getAttribute('r'), 2.4) : 0,
          hasCircle: Boolean(circleEl),
          lineColor: lineStyle.stroke || tokens.edge,
          lineOpacity: px(lineStyle.opacity, 0.72),
          circleFill: (circleStyle && circleStyle.fill) || tokens.surfaceCard,
          circleStroke: (circleStyle && circleStyle.stroke) || tokens.edgeHover,
        };
      }
    }

    edges.push({
      id: edgeEl.getAttribute('data-id') || '',
      d,
      stroke,
      strokeWidth,
      strokeLinecap,
      arrows,
      leader,
    });
  }

  /* ---- 关系标签胶囊（读取避让后的真实 DOM 外框） ---- */
  const labels = [];
  const labelEls = Array.from(flowEl.querySelectorAll('.edge-label-pill'));
  for (const pillEl of labelEls) {
    if (pillEl.classList.contains('is-empty')) continue;
    if (pillEl.closest('.edge-label-editor')) continue;
    const box = mapScreenRect(pillEl.getBoundingClientRect(), mapViewportPoint, zoom);
    if (box.width < 1 || box.height < 1) continue;
    const style = getComputedStyle(pillEl);
    const fill = style.backgroundColor || tokens.surfaceChromeSolid;
    const borderColor = style.borderTopColor || tokens.borderMid;
    const borderWidth = px(style.borderTopWidth, 1);
    const radius = resolveRadius(style.borderRadius, box.width, box.height);

    const textEl = pillEl.querySelector('.edge-label-text') || pillEl;
    const textLines = mapLinesToWorld(collectScreenLines(textEl), mapViewportPoint, zoom);

    const countEl = pillEl.querySelector('.edge-label-count');
    let count = null;
    if (countEl) {
      const countBox = mapScreenRect(countEl.getBoundingClientRect(), mapViewportPoint, zoom);
      const countStyle = getComputedStyle(countEl);
      const countLines = mapLinesToWorld(collectScreenLines(countEl), mapViewportPoint, zoom);
      count = {
        ...countBox,
        radius: resolveRadius(countStyle.borderRadius, countBox.width, countBox.height),
        fill: countStyle.backgroundColor || tokens.accentSoft,
        lines: countLines,
      };
    }

    labels.push({
      ...box,
      radius,
      fill,
      borderColor,
      borderWidth,
      borderStyle: style.borderTopStyle || 'solid',
      textLines,
      count,
    });
  }

  /* ---- 导出范围：所有卡片 + 关系标签胶囊外框并集，四周留白 56px ---- */
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  const include = (x, y, w, h) => {
    if (![x, y, w, h].every(Number.isFinite)) return;
    minX = Math.min(minX, x);
    minY = Math.min(minY, y);
    maxX = Math.max(maxX, x + w);
    maxY = Math.max(maxY, y + h);
  };
  for (const node of nodes) include(node.x, node.y, node.width, node.height);
  for (const label of labels) include(label.x, label.y, label.width, label.height);
  if (!Number.isFinite(minX)) throw new Error('当前画布没有可导出的内容');

  const bounds = {
    x: minX - EXPORT_PADDING,
    y: minY - EXPORT_PADDING,
    width: maxX - minX + EXPORT_PADDING * 2,
    height: maxY - minY + EXPORT_PADDING * 2,
  };

  return {
    tokens,
    bounds,
    nodes,
    edges,
    labels,
    theme: {
      dark,
      shadowColor,
      cardShadowOpacity,
      pillShadowOpacity,
      bg: bgPattern,
    },
  };
}

/* ---------- 原生 SVG 生成 ---------- */

function renderTextElement({ x, centerY, style = {}, text }) {
  const attrs = [
    `x="${fmt(x)}"`,
    `y="${fmt(centerY)}"`,
    'dominant-baseline="central"',
    `font-family="${escapeAttr(style.fontFamily || 'sans-serif')}"`,
    `font-size="${fmt(style.fontSize || 12)}"`,
    `font-weight="${escapeAttr(style.fontWeight || '400')}"`,
  ];
  if (style.fontStyle && style.fontStyle !== 'normal') attrs.push(`font-style="${escapeAttr(style.fontStyle)}"`);
  if (style.letterSpacing && style.letterSpacing !== 'normal' && px(style.letterSpacing, 0) !== 0) {
    attrs.push(`letter-spacing="${escapeAttr(style.letterSpacing)}"`);
  }
  if (style.fontVariantNumeric && style.fontVariantNumeric !== 'normal') {
    attrs.push(`font-variant-numeric="${escapeAttr(style.fontVariantNumeric)}"`);
  }
  attrs.push(`fill="${escapeAttr(style.color || '#000000')}"`);
  attrs.push('xml:space="preserve"');
  return `<text ${attrs.join(' ')}>${escapeText(text)}</text>`;
}

function renderTextLine(line, options = {}) {
  const runs = Array.isArray(line.runs) ? line.runs : null;
  if (!runs || !runs.length) {
    return renderTextElement({ x: line.x, centerY: line.centerY, style: line.style, text: line.text });
  }
  const parts = [];
  for (const run of runs) {
    if (run.background || run.border) {
      const padX = run.border ? 2 : 1;
      const padY = 1;
      const rx = Math.max(1, run.radius || (run.border ? 3 : 2));
      const rectAttrs = `x="${fmt(run.x - padX)}" y="${fmt((run.top ?? run.centerY - 7) - padY)}" width="${fmt(Math.max(0, run.width + padX * 2))}" height="${fmt(Math.max(0, (run.height ?? 14) + padY * 2))}" rx="${fmt(rx)}"`;
      if (run.background) {
        parts.push(`<rect class="arch-export-md-bg" ${rectAttrs} fill="${escapeAttr(run.background)}"/>`);
      }
      if (run.border) {
        parts.push(
          `<rect class="arch-export-md-border" ${rectAttrs} fill="none" stroke="${escapeAttr(run.border.color)}" stroke-width="${fmt(run.border.width || 1)}"/>`,
        );
      }
    }
    parts.push(renderTextElement({ x: run.x, centerY: run.centerY, style: run.style, text: run.text }));
    if (
      !options.skipDecoration &&
      run.style &&
      String(run.style.textDecorationLine || '').includes('line-through')
    ) {
      const y = run.centerY + 0.5;
      parts.push(
        `<line class="arch-export-strike" x1="${fmt(run.x)}" y1="${fmt(y)}" x2="${fmt(run.x + run.width)}" y2="${fmt(y)}" stroke="${escapeAttr(run.style.color || '#000000')}" stroke-width="1"/>`,
      );
    }
  }
  return parts.join('');
}

/** 导出卡片富文本里的结构性装饰（引用竖线 / 分割线 / 任务勾框） */
function renderMarkdownDecor(decor) {
  if (!Array.isArray(decor) || !decor.length) return '';
  const parts = [];
  for (const d of decor) {
    if (d.kind === 'rect') {
      parts.push(
        `<rect class="arch-export-md-decor" x="${fmt(d.x)}" y="${fmt(d.y)}" width="${fmt(d.width)}" height="${fmt(d.height)}" fill="${escapeAttr(d.fill)}"/>`,
      );
    } else if (d.kind === 'box') {
      const strokeAttr = d.stroke ? ` stroke="${escapeAttr(d.stroke)}" stroke-width="${fmt(d.strokeWidth || 1)}"` : '';
      parts.push(
        `<rect class="arch-export-md-decor" x="${fmt(d.x)}" y="${fmt(d.y)}" width="${fmt(d.width)}" height="${fmt(d.height)}" rx="${fmt(d.radius || 0)}" fill="${escapeAttr(d.fill)}"${strokeAttr}/>`,
      );
    }
  }
  return parts.join('');
}

/* 与 Icons.jsx 同源的线条图标路径（24×24 / 1.75px 描边），直接以内联矢量写入导出 SVG，避免 foreignObject */
const EXPORT_ICON_SHAPES = {
  general: () => `
    <rect x="3.6" y="4.6" width="16.8" height="14.8" rx="2.6"/>
    <path d="M7.2 9.2h8.6"/>
    <path d="M7.2 13.2h10.4"/>`,
  task: () => `
    <rect x="4" y="4.6" width="5.6" height="5.6" rx="1.5"/>
    <path d="m5.4 7.4 1.4 1.4 2.1-2.5"/>
    <path d="M13 7.4h7"/>
    <path d="M4 14.2h16"/>
    <path d="M4 17.6h10"/>`,
  decision: () => '<path d="M12 2 22 12 12 22 2 12Z"/>',
  question: (c) => `
    <circle cx="12" cy="12" r="8.2"/>
    <path d="M9.5 9.3a2.55 2.55 0 1 1 3.9 2.2c-.9.6-1.4 1.1-1.4 2.2"/>
    <circle cx="12" cy="16.6" r="0.95" fill="${c}" stroke="none"/>`,
  points: (c) => `
    <path d="M8.6 7.2h10.2M8.6 12h10.2M8.6 16.8h10.2"/>
    <circle cx="4.8" cy="7.2" r="0.95" fill="${c}" stroke="none"/>
    <circle cx="4.8" cy="12" r="0.95" fill="${c}" stroke="none"/>
    <circle cx="4.8" cy="16.8" r="0.95" fill="${c}" stroke="none"/>`,
  compare: () => `
    <rect x="3.6" y="4.6" width="16.8" height="14.8" rx="2.6"/>
    <path d="M12 5.4v13.2"/>
    <path d="M6.4 8.8h3M6.4 12.2h3M14.6 8.8h3M14.6 12.2h3"/>`,
};

function renderExportIcon(shapeKey, box, color, className = '') {
  const builder = EXPORT_ICON_SHAPES[shapeKey];
  if (!builder || !box || !(box.width > 0) || !(box.height > 0)) return '';
  const scale = Math.max(box.width, box.height) / 24;
  const c = escapeAttr(color || '#000000');
  const cls = className ? ` class="${escapeAttr(className)}"` : '';
  return `<g${cls} transform="translate(${fmt(box.x)} ${fmt(box.y)}) scale(${fmt(scale, 4)})" fill="none" stroke="${c}" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round">${builder(c)}</g>`;
}

function renderNode(node, tokens) {
  const parts = [];
  parts.push(
    `<rect x="${fmt(node.x)}" y="${fmt(node.y)}" width="${fmt(node.width)}" height="${fmt(node.height)}" rx="${fmt(node.radius)}" fill="${escapeAttr(node.fill)}" stroke="${escapeAttr(node.stroke)}" stroke-width="${fmt(node.borderWidth)}" filter="url(#arch-export-card-shadow)"/>`,
  );

  if (node.questionInner) {
    parts.push(
      `<rect class="arch-export-question-inner" x="${fmt(node.x + 4)}" y="${fmt(node.y + 4)}" width="${fmt(Math.max(0, node.width - 8))}" height="${fmt(Math.max(0, node.height - 8))}" rx="${fmt(Math.max(0, node.radius - 4))}" fill="none" stroke="${escapeAttr(node.questionInner)}" stroke-width="1"/>`,
    );
  }

  if (node.idPill) {
    const p = node.idPill;
    parts.push(`<rect x="${fmt(p.x)}" y="${fmt(p.y)}" width="${fmt(p.width)}" height="${fmt(p.height)}" rx="${fmt(p.radius)}" fill="${escapeAttr(p.fill)}"/>`);
    for (const line of p.lines) parts.push(renderTextLine(line));
  }

  if (node.badgePill) {
    const p = node.badgePill;
    const strokeAttr = p.stroke ? ` stroke="${escapeAttr(p.stroke)}" stroke-width="${fmt(p.strokeWidth || 1)}"` : '';
    parts.push(
      `<g class="arch-export-badge" data-role="type-badge"><rect x="${fmt(p.x)}" y="${fmt(p.y)}" width="${fmt(p.width)}" height="${fmt(p.height)}" rx="${fmt(p.radius)}" fill="${escapeAttr(p.fill)}"${strokeAttr}/>${p.lines.map(renderTextLine).join('')}</g>`,
    );
    if (node.badgeIcon) {
      parts.push(renderExportIcon(node.form, node.badgeIcon.box, node.badgeIcon.color, 'arch-export-badge-icon'));
    }
  }

  if (node.taskCheck) {
    const t = node.taskCheck;
    parts.push(
      `<rect class="arch-export-task-check" x="${fmt(t.x)}" y="${fmt(t.y)}" width="${fmt(t.width)}" height="${fmt(t.height)}" rx="${fmt(t.radius)}" fill="${escapeAttr(t.fill)}" stroke="${escapeAttr(t.stroke)}" stroke-width="${fmt(t.strokeWidth)}"/>`,
    );
    if (t.completed) {
      const k = t.width / 16;
      parts.push(
        `<g class="arch-export-task-mark" transform="translate(${fmt(t.x)} ${fmt(t.y)}) scale(${fmt(k, 4)})" fill="none" stroke="${escapeAttr(t.markColor)}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3.6 8.4 6.6 11.2 12.4 4.8"/></g>`,
      );
    }
  }

  if (node.questionMark) {
    parts.push(renderExportIcon('question', node.questionMark.box, node.questionMark.color, 'arch-export-question-mark'));
  }

  for (const line of node.titleLines) parts.push(renderTextLine(line, { skipDecoration: true }));
  if (node.titleStrike && node.titleLines.length) {
    for (const line of node.titleLines) {
      parts.push(
        `<line class="arch-export-strike" x1="${fmt(line.x)}" y1="${fmt(line.centerY + 0.5)}" x2="${fmt(line.x + line.width)}" y2="${fmt(line.centerY + 0.5)}" stroke="${escapeAttr(node.titleStrike.color)}" stroke-width="${fmt(node.titleStrike.width)}"/>`,
      );
    }
  }
  if (node.descDecor && node.descDecor.length) parts.push(renderMarkdownDecor(node.descDecor));
  for (const line of node.descLines) parts.push(renderTextLine(line));

  if (node.compare) {
    const cp = [];
    if (node.compare.seam) {
      const sm = node.compare.seam;
      cp.push(
        `<line class="arch-export-compare-seam" x1="${fmt(sm.x)}" y1="${fmt(sm.y1)}" x2="${fmt(sm.x)}" y2="${fmt(sm.y2)}" stroke="${escapeAttr(sm.color)}" stroke-width="${fmt(sm.width)}"/>`,
      );
    }
    for (const col of node.compare.columns) {
      const colParts = [];
      if (col.head) {
        const h = col.head;
        const strokeAttr = h.stroke ? ` stroke="${escapeAttr(h.stroke)}" stroke-width="${fmt(h.strokeWidth || 1)}"` : '';
        colParts.push(
          `<rect x="${fmt(h.x)}" y="${fmt(h.y)}" width="${fmt(h.width)}" height="${fmt(h.height)}" rx="${fmt(h.radius)}" fill="${escapeAttr(h.fill)}"${strokeAttr}/>`,
        );
        for (const line of h.lines) colParts.push(renderTextLine(line));
      }
      for (const d of col.dividers) {
        colParts.push(
          `<line class="arch-export-compare-divider" x1="${fmt(d.x1)}" y1="${fmt(d.y1)}" x2="${fmt(d.x2)}" y2="${fmt(d.y2)}" stroke="${escapeAttr(d.color)}" stroke-width="${fmt(d.width)}"/>`,
        );
      }
      for (const item of col.items) {
        if (item.decor && item.decor.length) colParts.push(renderMarkdownDecor(item.decor));
        for (const line of item.textLines) colParts.push(renderTextLine(line));
      }
      cp.push(`<g class="arch-export-compare-col" data-side="${escapeAttr(col.side)}">${colParts.join('')}</g>`);
    }
    parts.push(`<g class="arch-export-compare">${cp.join('')}</g>`);
  }

  if (node.points) {
    const pointsParts = [];
    for (const d of node.points.dividers) {
      pointsParts.push(
        `<line class="arch-export-point-divider" data-divider="${escapeAttr(d.kind)}" x1="${fmt(d.x1)}" y1="${fmt(d.y1)}" x2="${fmt(d.x2)}" y2="${fmt(d.y2)}" stroke="${escapeAttr(d.color)}" stroke-width="${fmt(d.width)}"/>`,
      );
    }
    for (const point of node.points.points) {
      const dot = point.answerDot
        ? (() => {
            const r = Math.max(1.5, Math.min(point.answerDot.width, point.answerDot.height) / 2);
            const cx = point.answerDot.x + point.answerDot.width / 2;
            const cy = point.answerDot.y + point.answerDot.height / 2;
            return `<circle cx="${fmt(cx)}" cy="${fmt(cy)}" r="${fmt(r + 3)}" fill="${escapeAttr(tokens.okSoft)}"/><circle cx="${fmt(cx)}" cy="${fmt(cy)}" r="${fmt(r)}" fill="${escapeAttr(point.answerDot.fill)}"/>`;
          })()
        : '';
      const lines = [
        ...point.noLines.map((line) => renderTextLine(line)),
        dot,
        renderMarkdownDecor(point.decor),
        ...point.textLines.map((line) => renderTextLine(line)),
      ].join('');
      pointsParts.push(`<g class="arch-export-point">${lines}</g>`);
    }
    parts.push(`<g class="arch-export-points" data-layout="${escapeAttr(node.points.layout)}">${pointsParts.join('')}</g>`);
  }

  for (const tag of node.tags) {
    parts.push(`<rect x="${fmt(tag.x)}" y="${fmt(tag.y)}" width="${fmt(tag.width)}" height="${fmt(tag.height)}" rx="${fmt(tag.radius)}" fill="${escapeAttr(tag.fill)}"/>`);
    for (const line of tag.lines) parts.push(renderTextLine(line));
  }

  return `<g class="arch-export-node" data-node-id="${escapeAttr(node.id)}" data-node-form="${escapeAttr(node.form || '')}">${parts.join('')}</g>`;
}

function renderEdge(edge) {
  const parts = [];
  parts.push(
    `<path class="arch-export-edge-path" d="${escapeAttr(edge.d)}" fill="none" stroke="${escapeAttr(edge.stroke)}" stroke-width="${fmt(edge.strokeWidth)}" stroke-linecap="${escapeAttr(edge.strokeLinecap)}"/>`,
  );
  for (const arrow of Array.isArray(edge.arrows) ? edge.arrows : []) {
    parts.push(
      `<path class="arch-export-edge-arrow" d="${escapeAttr(arrow.d)}" fill="none" stroke="${escapeAttr(arrow.stroke)}" stroke-width="${fmt(arrow.strokeWidth)}" stroke-linecap="${escapeAttr(arrow.strokeLinecap)}" stroke-linejoin="${escapeAttr(arrow.strokeLinejoin)}"/>`,
    );
  }
  if (edge.leader) {
    const l = edge.leader;
    const circle = l.hasCircle
      ? `<circle cx="${fmt(l.cx)}" cy="${fmt(l.cy)}" r="${fmt(l.r)}" fill="${escapeAttr(l.circleFill)}" stroke="${escapeAttr(l.circleStroke)}" stroke-width="1.3"/>`
      : '';
    parts.push(
      `<g class="arch-export-leader"><line x1="${fmt(l.x1)}" y1="${fmt(l.y1)}" x2="${fmt(l.x2)}" y2="${fmt(l.y2)}" stroke="${escapeAttr(l.lineColor)}" stroke-width="1.1" stroke-dasharray="2.5 3" opacity="${fmt(l.lineOpacity)}"/>${circle}</g>`,
    );
  }
  return `<g class="arch-export-edge" data-edge-id="${escapeAttr(edge.id)}">${parts.join('')}</g>`;
}

function buildSvg(snapshot, outputSize) {
  const { bounds, tokens, nodes, edges, labels, theme } = snapshot;
  const width = outputSize ? outputSize.width : bounds.width;
  const height = outputSize ? outputSize.height : bounds.height;
  const bg = theme.bg || { key: 'dots', variant: 'dots', gap: DOT_GAP, radius: DOT_RADIUS, lineWidth: 0, arm: 0 };
  const bgGap = bg.gap > 0 ? bg.gap : DOT_GAP;
  const bgHalf = bgGap / 2;
  let bgPatternDef = '';
  if (bg.variant === 'dots') {
    bgPatternDef = `<pattern id="arch-export-bg" width="${fmt(bgGap)}" height="${fmt(bgGap)}" patternUnits="userSpaceOnUse"><circle cx="${fmt(bgHalf)}" cy="${fmt(bgHalf)}" r="${fmt(bg.radius)}" fill="${escapeAttr(tokens.bgDot)}"/></pattern>`;
  } else if (bg.variant === 'lines') {
    bgPatternDef = `<pattern id="arch-export-bg" width="${fmt(bgGap)}" height="${fmt(bgGap)}" patternUnits="userSpaceOnUse"><path d="M${fmt(bgHalf)} 0V${fmt(bgGap)}M0 ${fmt(bgHalf)}H${fmt(bgGap)}" fill="none" stroke="${escapeAttr(tokens.bgGrid)}" stroke-width="${fmt(bg.lineWidth)}"/></pattern>`;
  } else if (bg.variant === 'cross') {
    const arm = Math.max(1, bg.arm || 2.5);
    bgPatternDef = `<pattern id="arch-export-bg" width="${fmt(bgGap)}" height="${fmt(bgGap)}" patternUnits="userSpaceOnUse"><path d="M${fmt(bgHalf)} ${fmt(bgHalf - arm)}V${fmt(bgHalf + arm)}M${fmt(bgHalf - arm)} ${fmt(bgHalf)}H${fmt(bgHalf + arm)}" fill="none" stroke="${escapeAttr(tokens.bgCross)}" stroke-width="${fmt(bg.lineWidth)}" stroke-linecap="round"/></pattern>`;
  }
  const defs = [
    `<filter id="arch-export-card-shadow" x="-30%" y="-30%" width="160%" height="190%" color-interpolation-filters="sRGB"><feDropShadow dx="0" dy="6" stdDeviation="9" flood-color="${escapeAttr(theme.shadowColor)}" flood-opacity="${fmt(theme.cardShadowOpacity)}"/></filter>`,
    `<filter id="arch-export-pill-shadow" x="-30%" y="-40%" width="160%" height="200%" color-interpolation-filters="sRGB"><feDropShadow dx="0" dy="2" stdDeviation="2.5" flood-color="${escapeAttr(theme.shadowColor)}" flood-opacity="${fmt(theme.pillShadowOpacity)}"/></filter>`,
    ...(bgPatternDef ? [bgPatternDef] : []),
  ];

  const parts = [];
  parts.push(
    `<rect x="${fmt(bounds.x)}" y="${fmt(bounds.y)}" width="${fmt(bounds.width)}" height="${fmt(bounds.height)}" fill="${escapeAttr(tokens.bgCanvas)}"/>`,
  );
  if (bgPatternDef) {
    parts.push(
      `<rect x="${fmt(bounds.x)}" y="${fmt(bounds.y)}" width="${fmt(bounds.width)}" height="${fmt(bounds.height)}" fill="url(#arch-export-bg)"/>`,
    );
  }
  parts.push(`<g class="arch-export-edges">${edges.map(renderEdge).join('')}</g>`);
  parts.push(`<g class="arch-export-nodes">${nodes.map((node) => renderNode(node, tokens)).join('')}</g>`);

  const labelNodes = labels.map((label) => {
    const parts = [];
    parts.push(
      `<rect x="${fmt(label.x)}" y="${fmt(label.y)}" width="${fmt(label.width)}" height="${fmt(label.height)}" rx="${fmt(label.radius)}" fill="${escapeAttr(label.fill)}" stroke="${escapeAttr(label.borderColor)}" stroke-width="${fmt(label.borderWidth)}"${label.borderStyle === 'dashed' ? ' stroke-dasharray="4 3"' : ''} filter="url(#arch-export-pill-shadow)"/>`,
    );
    for (const line of label.textLines) parts.push(renderTextLine(line));
    if (label.count) {
      const c = label.count;
      parts.push(`<rect x="${fmt(c.x)}" y="${fmt(c.y)}" width="${fmt(c.width)}" height="${fmt(c.height)}" rx="${fmt(c.radius)}" fill="${escapeAttr(c.fill)}"/>`);
      for (const line of c.lines) parts.push(renderTextLine(line));
    }
    return `<g class="arch-export-label">${parts.join('')}</g>`;
  });
  parts.push(`<g class="arch-export-labels">${labelNodes.join('')}</g>`);

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${fmt(width)}" height="${fmt(height)}" viewBox="${fmt(bounds.x)} ${fmt(bounds.y)} ${fmt(bounds.width)} ${fmt(bounds.height)}">`,
    `<defs>${defs.join('')}</defs>`,
    ...parts,
    '</svg>',
  ].join('');
}

/* ---------- PNG 光栅化与下载 ---------- */

/** PNG 输出比例：默认 2×；若最长边在 2× 下超过 12000px，则降到不超过 16000px 的最大可用比例 */
export function computePngScale(width, height) {
  const longest = Math.max(width, height);
  if (!Number.isFinite(longest) || longest <= 0) return PNG_BASE_SCALE;
  let scale = PNG_BASE_SCALE;
  if (longest * scale > PNG_SOFT_LIMIT) {
    scale = Math.min(scale, PNG_MAX_SIDE / longest);
  }
  return scale;
}

function loadSvgImage(url) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      reject(new Error('生成图片超时，请重试'));
    }, RASTER_TIMEOUT);
    img.onload = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(img);
    };
    img.onerror = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(new Error('生成图片失败，请重试'));
    };
    img.src = url;
  });
}

function canvasToBlob(canvas) {
  return new Promise((resolve, reject) => {
    try {
      canvas.toBlob((blob) => {
        if (blob) resolve(blob);
        else reject(new Error('生成图片失败，请重试'));
      }, 'image/png');
    } catch {
      reject(new Error('生成图片失败，请重试'));
    }
  });
}

async function rasterizeSvgToPng(svgString, width, height) {
  const svgBlob = new Blob([svgString], { type: 'image/svg+xml;charset=utf-8' });
  const url = URL.createObjectURL(svgBlob);
  try {
    const img = await loadSvgImage(url);
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('当前浏览器无法生成图片，请改用 SVG 导出');
    ctx.drawImage(img, 0, 0, width, height);
    return await canvasToBlob(canvas);
  } finally {
    URL.revokeObjectURL(url);
  }
}

function triggerDownload(blob, filename) {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  anchor.rel = 'noopener';
  anchor.style.display = 'none';
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}

function friendlyMessage(err) {
  const message = err && typeof err.message === 'string' ? err.message : '';
  if (/[\u4e00-\u9fff]/.test(message)) return message;
  return '生成图片失败，请重试';
}

/**
 * 导出当前画布。
 * @param {{ format: 'png' | 'svg', fileName: string, root?: ParentNode }} options
 * @returns {Promise<{ format: string, filename: string, width: number, height: number, pixelWidth: number, pixelHeight: number, scale: number }>}
 */
export async function exportCanvasImage({ format, fileName, root } = {}) {
  const kind = format === 'svg' ? 'svg' : 'png';
  const id = String(fileName || '').trim();
  if (!id) throw new Error('尚未载入方案，无法导出');
  if (kind !== 'png' && kind !== 'svg') throw new Error('不支持导出这种格式');

  let snapshot;
  const flowEl =
    (root && typeof root.querySelector === 'function' ? root : document).querySelector?.('.react-flow') ||
    document.querySelector('.react-flow');
  const transientNodes = [];
  try {
    // 导出期间临时摘掉局部聚焦、搜索高亮、悬停与脉冲等纯视图态的视觉覆盖，只输出静态图纸；
    // 磁斥的 is-repelling / is-resisting 也是拖动瞬时态，导出采样时一并摘除并在结束后还原
    if (flowEl) {
      flowEl.classList.add('is-export-static');
      for (const el of flowEl.querySelectorAll('.react-flow__node.is-repelling, .react-flow__node.is-resisting')) {
        transientNodes.push({
          el,
          repelling: el.classList.contains('is-repelling'),
          resisting: el.classList.contains('is-resisting'),
        });
        el.classList.remove('is-repelling', 'is-resisting');
      }
    }
    snapshot = collectSnapshot(root);
  } catch (err) {
    throw new Error(friendlyMessage(err));
  } finally {
    if (flowEl) flowEl.classList.remove('is-export-static');
    for (const item of transientNodes) {
      if (item.repelling) item.el.classList.add('is-repelling');
      if (item.resisting) item.el.classList.add('is-resisting');
    }
  }

  const filename = `${id}.${kind}`;
  const { bounds } = snapshot;

  try {
    if (kind === 'svg') {
      const svg = buildSvg(snapshot);
      triggerDownload(new Blob([svg], { type: 'image/svg+xml;charset=utf-8' }), filename);
      return {
        format: kind,
        filename,
        width: bounds.width,
        height: bounds.height,
        pixelWidth: Math.round(bounds.width),
        pixelHeight: Math.round(bounds.height),
        scale: 1,
      };
    }

    const scale = computePngScale(bounds.width, bounds.height);
    const pixelWidth = Math.max(1, Math.round(bounds.width * scale));
    const pixelHeight = Math.max(1, Math.round(bounds.height * scale));
    const svg = buildSvg(snapshot, { width: pixelWidth, height: pixelHeight });
    const blob = await rasterizeSvgToPng(svg, pixelWidth, pixelHeight);
    triggerDownload(blob, filename);
    return {
      format: kind,
      filename,
      width: bounds.width,
      height: bounds.height,
      pixelWidth,
      pixelHeight,
      scale,
    };
  } catch (err) {
    throw new Error(friendlyMessage(err));
  }
}
