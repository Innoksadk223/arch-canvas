/**
 * 卡片形态工具（纯函数，无浏览器依赖，可在 Node 单测与前端共享）
 *
 * 六种卡片形态：
 *   - 通用卡 general：有简介，或只有 1 条细节（安静纸卡，232px）
 *   - 任务卡 task：带勾选框的任务，完成态用隐藏标记 #状态:完成 存回（232px）
 *   - 判断卡 decision：出口复用下游连线及其标签（232px）
 *   - 问题卡 question：无简介，标题是问句或「问题」/「待解问题」（232px）
 *   - 列表卡 points：无简介且非空细节 ≥ 2，可纵列 / 横排（372px）
 *   - 对照卡 compare：左右双栏对比（372px）
 *
 * 形态标记写在 tags 里，只允许一个（写回统一半角冒号，读取兼容全角）：
 *   #形态:通用 / #形态:任务 / #形态:判断 / #形态:问题 / #形态:列表 / #形态:横排 / #形态:对照
 *   永久兼容旧标记：#形态:要点 读取为列表卡（纵列）；#形态:横排 读取为列表卡（横排请求）。
 * 任务完成态隐藏标记：#状态:完成（存在即完成，移除即未完成，与形态/颜色标记互不干扰）。
 * 卡片颜色隐藏标记：#颜色:松绿 / 雾蓝 / 杏黄 / 藕紫 / 陶红 / 青灰。
 * 以上隐藏标记均从卡面与普通标签编辑区隐藏。
 *
 * 对照卡纯文本约定（不新增 DSL 字段，只用 detail + details）：
 *   - details 条目以 `左:` / `左：`（或 `A:` / `A：`）开头归左栏，`右:` / `右：`（或 `B:` / `B：`）归右栏；
 *     去掉前缀后作为该栏正文。若所有条目均无前缀，按顺序前半放左栏、后半放右栏。
 *   - 编辑/写回后统一规范为 `左: 内容` / `右: 内容`（先左栏后右栏）。
 *   - detail 若是两段短标题（≤12 字）用 ` vs ` / ` / ` / `｜` 分隔，则识别为两栏栏头；
 *     否则作为普通简介显示，两栏栏头回落到默认「左栏 / 右栏」。
 */

import { normalizeDetailText } from '../../../shared/dsl.mjs';
import { parseBlocks, parseInline } from './cardMarkdown.js';
import { COLUMN_LABELS, detailLayout } from './detailLayout.js';

export const NODE_WIDTH_STD = 232;
export const NODE_WIDTH_WIDE = 372;
export const NODE_HEIGHT_EST = 122;

export const HORIZONTAL_MIN_POINTS = 2;
export const HORIZONTAL_MAX_POINTS = 3;
export const HORIZONTAL_MAX_CHARS = 14;

/** 6 种形态枚举（Inspector 选择器与渲染均使用这套 key） */
export const CARD_FORMS = Object.freeze(['general', 'task', 'question', 'decision', 'points', 'compare']);

/** 6 种形态的中文短名 */
export const FORM_LABELS = Object.freeze({
  general: '通用',
  task: '任务',
  question: '问题',
  decision: '判断',
  points: '列表',
  compare: '对照',
});

/**
 * 形态标记写回映射（统一半角冒号）。
 * points 写回 `形态:列表`；horizontal 写回 `形态:横排`；旧 `形态:要点` 永久兼容解析。
 */
export const FORM_MARKER_TAGS = Object.freeze({
  general: '形态:通用',
  task: '形态:任务',
  idea: '形态:想法',
  decision: '形态:判断',
  question: '形态:问题',
  points: '形态:列表',
  horizontal: '形态:横排',
  compare: '形态:对照',
});

/** 旧版形态标记：只读兼容，不主动写回 */
export const LEGACY_FORM_MARKER_TAGS = Object.freeze({
  points: '形态:要点',
});

const FORM_MARKER_RE = /^形态\s*[:：]\s*(.*)$/;
const COLOR_MARKER_RE = /^颜色\s*[:：]\s*(.*)$/;
const STATUS_MARKER_RE = /^状态\s*[:：]\s*(.*)$/;
const FULLWIDTH_RE = /[\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe4f\uff00-\uff60\uffe0-\uffe6]/;

const FORM_VALUE_TO_MARKER = new Map([
  ['通用', 'general'],
  ['任务', 'task'],
  ['想法', 'idea'],
  ['判断', 'decision'],
  ['问题', 'question'],
  ['列表', 'points'],
  ['要点', 'points'],
  ['横排', 'horizontal'],
  ['对照', 'compare'],
]);

/** 可选的六种低饱和卡片颜色（key 用于 CSS/data 属性，label 用于中文色名与隐藏标记） */
export const CARD_COLOR_OPTIONS = Object.freeze([
  { key: 'pine', label: '松绿' },
  { key: 'mist', label: '雾蓝' },
  { key: 'apricot', label: '杏黄' },
  { key: 'plum', label: '藕紫' },
  { key: 'clay', label: '陶红' },
  { key: 'slate', label: '青灰' },
]);

const COLOR_KEY_BY_LABEL = new Map(CARD_COLOR_OPTIONS.map((c) => [c.label, c.key]));
const COLOR_LABEL_BY_KEY = new Map(CARD_COLOR_OPTIONS.map((c) => [c.key, c.label]));

/** 去掉标签开头的 # 与首尾空白 */
function cleanTag(tag) {
  return String(tag ?? '')
    .trim()
    .replace(/^#+/, '')
    .trim();
}

/**
 * 校验用户新输入的普通标签（与 .arch.md 行尾 `#标签` 语法及 DTO 标签规范对齐）。
 * 规则：去掉首尾空白与行首 # 前缀后必须非空，且不含空白、#、|；隐藏标记（形态:/颜色:/状态:）同样适用。
 * 返回 { ok, tag, error }，error 为可直接展示的中文提示。
 */
export function validateTagInput(raw) {
  let tag = String(raw ?? '').trim();
  tag = tag.replace(/^#+/, '');
  if (!tag) return { ok: false, tag: '', error: '标签不能为空' };
  if (/\s/.test(tag)) return { ok: false, tag: '', error: '标签不能包含空格或其他空白字符' };
  if (tag.includes('#')) return { ok: false, tag: '', error: '标签不能包含 # 符号（开头的 # 会自动去掉）' };
  if (tag.includes('|')) return { ok: false, tag: '', error: '标签不能包含 | 符号' };
  return { ok: true, tag, error: '' };
}

// ---------------------------------------------------------------------------
// 形态标记

/** 是否是形态标记（含全角冒号、未知形态值）；这类标签永远从可见标签里隐藏 */
export function isFormTag(tag) {
  return FORM_MARKER_RE.test(cleanTag(tag));
}

/**
 * 解析单个形态标记 → 'general' | 'task' | 'idea' | 'question' | 'points' | 'horizontal' | 'compare' | null
 * 旧 `形态:要点` 返回 'points'；`形态:横排` 返回 'horizontal'（列表卡·横排请求）。
 */
export function parseFormTag(tag) {
  const m = FORM_MARKER_RE.exec(cleanTag(tag));
  if (!m) return null;
  return FORM_VALUE_TO_MARKER.get(m[1].trim()) || null;
}

/** 形态标记 token → 最终形态 key（horizontal 归入 points；未知/空返回 null） */
export function markerToForm(marker) {
  if (marker === 'idea') return 'general';
  if (marker === 'horizontal') return 'points';
  if (marker && CARD_FORMS.includes(marker)) return marker;
  return null;
}

function tagsOf(input) {
  if (Array.isArray(input)) return input;
  if (input && typeof input === 'object' && Array.isArray(input.tags)) return input.tags;
  return [];
}

/** 读取首个可识别的隐藏标记（形态/状态/颜色共用扫描规则） */
function readMarker(tags, isMarker, parse) {
  const list = tagsOf(tags);
  let present = false;
  let value = null;
  let index = -1;
  for (let i = 0; i < list.length; i += 1) {
    const t = list[i];
    if (!isMarker(t)) continue;
    present = true;
    if (index === -1) index = i;
    if (value === null) {
      const parsed = parse(t);
      if (parsed) value = parsed;
    }
  }
  return { present, value, index };
}

/** 写回唯一隐藏标记：移除全部同类标记后按原位置插入；canonical 为 null 仅移除，false 原样返回 */
function replaceSingleMarker(tags, isMarker, canonical) {
  const list = tagsOf(tags).map((t) => String(t ?? ''));
  if (canonical === false) return list;
  const out = [];
  let insertAt = -1;
  for (const t of list) {
    if (isMarker(t)) {
      if (insertAt === -1) insertAt = out.length;
      continue;
    }
    out.push(t);
  }
  if (!canonical) return out;
  if (insertAt === -1 || insertAt > out.length) insertAt = out.length;
  out.splice(insertAt, 0, canonical);
  return out;
}

/**
 * 读取标签里的形态标记。
 * 返回 { present, marker, index }：present 表示存在任意形态标记（含未知值/重复），
 * marker 取第一个可识别的标记；未知或没有时为 null。
 */
export function readFormMarker(tags) {
  const info = readMarker(tags, isFormTag, parseFormTag);
  return { present: info.present, marker: info.value, index: info.index };
}

/**
 * 写回唯一的形态标记（统一半角冒号）。
 * marker: 'general' | 'task' | 'idea' | 'question' | 'points' | 'horizontal' | 'compare'；
 * 'auto' / null 表示移除标记。points 写回 `形态:列表`，horizontal 写回 `形态:横排`。
 * 普通标签、颜色标记与状态标记顺序不变；原标记位置被替换（没有标记时追加在末尾）。
 */
export function setFormMarker(tags, marker) {
  if (marker === null || marker === undefined || marker === '' || marker === 'auto') {
    return replaceSingleMarker(tags, isFormTag, null);
  }
  return replaceSingleMarker(tags, isFormTag, FORM_MARKER_TAGS[marker] || false);
}

// ---------------------------------------------------------------------------
// 任务完成态隐藏标记 #状态:完成

/** 是否是状态标记（含全角冒号、未知状态值）；这类标签永远从可见标签里隐藏 */
export function isStatusTag(tag) {
  return STATUS_MARKER_RE.test(cleanTag(tag));
}

/** 解析单个状态标记的文本值（如 '完成' / '未完成'）；非状态标记返回 null */
export function parseStatusTag(tag) {
  const m = STATUS_MARKER_RE.exec(cleanTag(tag));
  if (!m) return null;
  const value = m[1].trim();
  return value || null;
}

/** 读取状态标记：{ present, value, done, index }；值取第一个可识别的非空值 */
export function readStatusMarker(tags) {
  const info = readMarker(tags, t => isStatusTag(t) && !isSolvedTag(t), parseStatusTag);
  return { present: info.present, value: info.value, done: info.value === '完成', index: info.index };
}

/** 任务是否已完成：tags 中存在 #状态:完成（兼容全角冒号）即已完成 */
export function readTaskDone(tags) {
  return readStatusMarker(tags).done;
}

/**
 * 写回任务完成态：done 为真写入唯一 `状态:完成`；为假移除全部状态标记。
 * 普通标签、形态标记与颜色标记顺序不变；原状态标记位置被替换，没有时追加末尾。
 */
export function setTaskDone(tags, done) {
  return replaceSingleMarker(tags, t => isStatusTag(t) && !isSolvedTag(t), done ? '状态:完成' : null);
}

// ---------------------------------------------------------------------------
// 问题与任务的状态独立，切换形态时保留。
const isSolvedTag = tag => parseStatusTag(tag) === '已解';
export function setSolved(tags, solved) {
  return replaceSingleMarker(tags, isSolvedTag, solved ? '状态:已解' : null);
}

export function subtask(text) {
  const match = /^\[([ xX])\][ \t]+([\s\S]+)$/.exec(text);
  return match ? { done: match[1] !== ' ', text: match[2] } : null;
}

export function formatSubtask(text, done) {
  return (done ? '[x] ' : '[ ] ') + text;
}

export function taskProgress(details) {
  const items = details.map(subtask).filter(Boolean);
  return items.length ? { done: items.filter(item => item.done).length, total: items.length } : null;
}

export function withTaskDetails(node, details) {
  const progress = taskProgress(details);
  const tags = progress ? setTaskDone(node.tags, progress.done === progress.total) : node.tags;
  return { ...node, details, tags };
}

export function checkTask(node, done) {
  const details = node.details.map(line => {
    const item = subtask(line);
    return item ? formatSubtask(item.text, done) : line;
  });
  return { ...node, details, tags: setTaskDone(node.tags, done) };
}

// 颜色标记

/** 是否是颜色标记（含全角冒号、未知色名）；这类标签永远从可见标签里隐藏 */
export function isColorTag(tag) {
  return COLOR_MARKER_RE.test(cleanTag(tag));
}

/** 解析单个颜色标记 → 'pine' | 'mist' | 'apricot' | 'plum' | 'clay' | 'slate' | null */
export function parseColorTag(tag) {
  const m = COLOR_MARKER_RE.exec(cleanTag(tag));
  if (!m) return null;
  const label = m[1].trim();
  return COLOR_KEY_BY_LABEL.get(label) || null;
}

/** 颜色 key → 中文色名；未知 key 返回空串 */
export function cardColorLabel(key) {
  return COLOR_LABEL_BY_KEY.get(key) || '';
}

/**
 * 读取标签里的颜色标记。
 * 返回 { present, key, label, index }：present 表示存在任意颜色标记（含未知色名/重复），
 * key 取第一个可识别的颜色；未知或没有时为 null。
 */
export function readCardColor(tags) {
  const info = readMarker(tags, isColorTag, parseColorTag);
  return { present: info.present, key: info.value, label: cardColorLabel(info.value), index: info.index };
}

/**
 * 写回唯一的颜色标记（如 颜色:松绿）。
 * color 为 key（pine/mist/apricot/plum/clay/slate）；null / '' / 'auto' 表示移除标记。
 * 普通标签与形态/状态标记顺序不变；原标记位置被替换（没有标记时追加末尾），写回统一半角冒号。
 */
export function setCardColor(tags, color) {
  const label = color && color !== 'auto' ? cardColorLabel(color) : '';
  return replaceSingleMarker(tags, isColorTag, label ? `颜色:${label}` : null);
}

function columnValue(tag) {
  const label = /^细节分栏[:：](单栏|双栏|三栏)$/.exec(cleanTag(tag))?.[1];
  return COLUMN_LABELS.indexOf(label);
}

export function isColumnTag(tag) {
  return columnValue(tag) > 0;
}

export function setDetailColumns(tags, count) {
  if (!COLUMN_LABELS[count]) return tags;
  return replaceSingleMarker(tags, isColumnTag, count ? '细节分栏:' + COLUMN_LABELS[count] : null);
}

/** 只保留普通标签（保持原顺序与重复项） */
export function visibleTags(input) {
  return tagsOf(input).filter((t) => !isFormTag(t) && !isColorTag(t) && !isStatusTag(t) && !isColumnTag(t));
}

/** visibleTags 的别名：剥离形态/颜色/状态隐藏标记 */
export function stripFormMarkers(input) {
  return visibleTags(input);
}

// ---------------------------------------------------------------------------
// 对照卡双栏纯函数

export const DEFAULT_COMPARE_TITLES = Object.freeze({ left: '左栏', right: '右栏' });
export const COMPARE_MAX_TITLE_CHARS = 12;

const LEFT_ITEM_PREFIX_RE = /^\s*(?:左|[Aa])\s*[:：]\s*/;
const RIGHT_ITEM_PREFIX_RE = /^\s*(?:右|[Bb])\s*[:：]\s*/;

function normalizeCompareSide(side) {
  const s = String(side ?? '').trim().toLowerCase();
  return s === 'right' || s === 'b' || s === '右' ? 'right' : 'left';
}

function cleanCompareTitle(value, fallback) {
  const t = String(value ?? '')
    .replace(/[\r\n]+/g, ' ')
    .trim();
  if (!t) return fallback;
  return Array.from(t).slice(0, COMPARE_MAX_TITLE_CHARS).join('');
}

/**
 * 识别 detail 里的短双栏栏头：`A vs B` / `A / B`（斜杠两侧需空白）/ `A｜B` / `A|B`。
 * 仅当恰好 2 段且每段 1–12 字时生效；否则视为普通简介。
 * 返回 { explicit, leftTitle, rightTitle, separator, intro }。
 */
export function parseCompareHeader(input) {
  const raw = typeof input === 'string' ? input : String(input?.detail ?? '');
  const detail = raw.trim();
  const fallback = {
    explicit: false,
    leftTitle: DEFAULT_COMPARE_TITLES.left,
    rightTitle: DEFAULT_COMPARE_TITLES.right,
    separator: null,
    intro: raw,
  };
  if (!detail || /[\r\n]/.test(detail)) return fallback;

  const candidates = [];
  const vsMatch = /^(.+?)(\s+vs\.?\s+)(.+)$/i.exec(detail);
  if (vsMatch) candidates.push({ left: vsMatch[1], right: vsMatch[3], separator: vsMatch[2] });
  for (const sep of ['｜', '|']) {
    if (detail.includes(sep)) {
      const parts = detail.split(sep);
      if (parts.length === 2) candidates.push({ left: parts[0], right: parts[1], separator: sep });
    }
  }
  const slashMatch = /^(.+?)(\s+\/\s+)(.+)$/.exec(detail);
  if (slashMatch) candidates.push({ left: slashMatch[1], right: slashMatch[3], separator: slashMatch[2] });

  const hasExtraSeparator = (text) =>
    /\s+vs\.?\s+/i.test(text) || text.includes('｜') || text.includes('|') || /\s+\/\s+/.test(text);
  for (const c of candidates) {
    const leftTitle = c.left.trim();
    const rightTitle = c.right.trim();
    if (!leftTitle || !rightTitle) continue;
    if (hasExtraSeparator(leftTitle) || hasExtraSeparator(rightTitle)) continue;
    if (Array.from(leftTitle).length > COMPARE_MAX_TITLE_CHARS) continue;
    if (Array.from(rightTitle).length > COMPARE_MAX_TITLE_CHARS) continue;
    return { explicit: true, leftTitle, rightTitle, separator: c.separator, intro: '' };
  }
  return fallback;
}

/**
 * 解析对照卡左右栏。
 * 输入可传节点对象（读取 detail 与 details）或 details 数组。
 * 返回：
 *   left / right      左右栏条目（已去掉 左:/右:/A:/B: 前缀，保留原文）
 *   leftTitle/rightTitle 栏头（识别自 detail 短双栏头，否则默认「左栏 / 右栏」）
 *   intro             detail 作为普通简介时的原文（识别为栏头时为空串）
 *   rawDetail         原始 detail
 *   hasExplicitTitles detail 是否被识别为短双栏栏头
 *   headerSeparator   原栏头分隔符（写回时保持风格）
 *   hasPrefixes       details 是否至少有一条显式左右前缀
 *   legacySplit       是否采用了无前缀对半拆分
 */
export function parseCompareColumns(input) {
  const isNodeLike = input && typeof input === 'object' && !Array.isArray(input) && !(Array.isArray(input.left) && Array.isArray(input.right));
  const rawDetails = Array.isArray(input)
    ? input
    : isNodeLike && Array.isArray(input.details)
      ? input.details
      : [];
  const header = parseCompareHeader(isNodeLike ? input : { detail: '' });

  const entries = [];
  for (const raw of rawDetails) {
    const text = String(raw ?? '').trim();
    if (!text) continue;
    let side = null;
    let content = text;
    if (LEFT_ITEM_PREFIX_RE.test(text)) {
      side = 'left';
      content = text.replace(LEFT_ITEM_PREFIX_RE, '').trim();
    } else if (RIGHT_ITEM_PREFIX_RE.test(text)) {
      side = 'right';
      content = text.replace(RIGHT_ITEM_PREFIX_RE, '').trim();
    }
    if (!content) continue;
    entries.push({ side, content });
  }

  const hasPrefixes = entries.some((e) => e.side !== null);
  const left = [];
  const right = [];
  if (!hasPrefixes) {
    const leftCount = Math.ceil(entries.length / 2);
    entries.forEach((e, i) => {
      if (i < leftCount) left.push(e.content);
      else right.push(e.content);
    });
  } else {
    for (const e of entries) {
      if (e.side === 'right') right.push(e.content);
      else left.push(e.content); // 显式左栏或无前缀混写时默认入左栏
    }
  }

  return {
    left,
    right,
    leftTitle: header.leftTitle,
    rightTitle: header.rightTitle,
    intro: header.intro,
    rawDetail: String(isNodeLike ? input.detail ?? '' : ''),
    hasExplicitTitles: header.explicit,
    headerSeparator: header.separator,
    hasPrefixes,
    legacySplit: entries.length > 0 && !hasPrefixes,
  };
}

function columnsOf(input) {
  if (
    input &&
    typeof input === 'object' &&
    !Array.isArray(input) &&
    Array.isArray(input.left) &&
    Array.isArray(input.right)
  ) {
    const leftTitle = cleanCompareTitle(input.leftTitle, DEFAULT_COMPARE_TITLES.left);
    const rightTitle = cleanCompareTitle(input.rightTitle, DEFAULT_COMPARE_TITLES.right);
    const hasExplicitTitles =
      typeof input.hasExplicitTitles === 'boolean'
        ? input.hasExplicitTitles
        : leftTitle !== DEFAULT_COMPARE_TITLES.left || rightTitle !== DEFAULT_COMPARE_TITLES.right;
    return {
      left: input.left.map((t) => String(t ?? '').trim()).filter(Boolean),
      right: input.right.map((t) => String(t ?? '').trim()).filter(Boolean),
      leftTitle,
      rightTitle,
      intro: String(input.intro ?? ''),
      hasExplicitTitles,
      headerSeparator: input.headerSeparator || ' vs ',
    };
  }
  const parsed = parseCompareColumns(input);
  return {
    ...parsed,
    leftTitle: cleanCompareTitle(parsed.leftTitle, DEFAULT_COMPARE_TITLES.left),
    rightTitle: cleanCompareTitle(parsed.rightTitle, DEFAULT_COMPARE_TITLES.right),
    headerSeparator: parsed.headerSeparator || ' vs ',
  };
}

/**
 * 把双栏结构写回 .arch.md 语义字段：返回 { detail, details }。
 * details 规范为 `左: 内容`（先左栏）与 `右: 内容`（后右栏）。
 * detail：有显式栏头时写回 `左标题<分隔符>右标题`；否则保留原简介。
 * 输入可传 parseCompareColumns 的结果、{ left, right, ... } 或节点对象。
 */
export function formatCompareDetails(input) {
  const cols = columnsOf(input);
  const details = [];
  for (const item of cols.left) details.push(`左: ${item}`);
  for (const item of cols.right) details.push(`右: ${item}`);
  let detail = '';
  if (cols.hasExplicitTitles) {
    const sep = cols.headerSeparator || ' vs ';
    detail = `${cols.leftTitle}${sep}${cols.rightTitle}`;
  } else {
    detail = String(cols.intro ?? '');
  }
  return { detail, details };
}

/** 互换左右栏（含显式栏头）；返回 { detail, details } */
export function swapCompareColumns(input) {
  const cols = columnsOf(input);
  return formatCompareDetails({
    ...cols,
    left: cols.right.slice(),
    right: cols.left.slice(),
    leftTitle: cols.rightTitle,
    rightTitle: cols.leftTitle,
  });
}

/** 对照条目文本：单行保持既有的 trim 口径；多行保留段内换行与段落空行 */
function normalizeCompareItemText(raw) {
  const unified = String(raw ?? '').replace(/\r\n?/g, '\n');
  if (!unified.includes('\n')) return unified.trim();
  return normalizeDetailText(unified);
}

/** 向指定栏新增一条（默认追加；index 给定时插入该位置）；返回 { detail, details } */
export function addCompareItem(input, side, text, index = null) {
  const cols = columnsOf(input);
  const key = normalizeCompareSide(side);
  const content = normalizeCompareItemText(text);
  if (content) {
    const arr = cols[key].slice();
    const at = Number.isInteger(index) ? Math.max(0, Math.min(arr.length, index)) : arr.length;
    arr.splice(at, 0, content);
    cols[key] = arr;
  }
  return formatCompareDetails(cols);
}

/** 原地更新指定栏第 index 条；文本为空时删除该条；返回 { detail, details } */
export function updateCompareItem(input, side, index, text) {
  const cols = columnsOf(input);
  const key = normalizeCompareSide(side);
  const arr = cols[key].slice();
  if (!Number.isInteger(index) || index < 0 || index >= arr.length) return formatCompareDetails(cols);
  const content = normalizeCompareItemText(text);
  if (!content) arr.splice(index, 1);
  else arr[index] = content;
  cols[key] = arr;
  return formatCompareDetails(cols);
}

/** 删除指定栏第 index 条；越界时原样规范化返回 { detail, details } */
export function removeCompareItem(input, side, index) {
  return updateCompareItem(input, side, index, '');
}

/** 设置两栏栏头（各 ≤12 字；空值回退默认）；返回 { detail, details } */
export function setCompareTitles(input, leftTitle, rightTitle) {
  const cols = columnsOf(input);
  const lt = cleanCompareTitle(leftTitle, DEFAULT_COMPARE_TITLES.left);
  const rt = cleanCompareTitle(rightTitle, DEFAULT_COMPARE_TITLES.right);
  const hasExplicitTitles = !(lt === DEFAULT_COMPARE_TITLES.left && rt === DEFAULT_COMPARE_TITLES.right);
  return formatCompareDetails({
    ...cols,
    leftTitle: lt,
    rightTitle: rt,
    hasExplicitTitles,
    headerSeparator: cols.headerSeparator || ' vs ',
  });
}

// ---------------------------------------------------------------------------
// 形态判定

/** 非空要点（去掉首尾空白，保留原顺序；空行不参与形态判定与卡面渲染） */
export function nonEmptyDetails(input) {
  const list = Array.isArray(input)
    ? input
    : input && typeof input === 'object' && Array.isArray(input.details)
      ? input.details
      : [];
  const out = [];
  for (const d of list) {
    const text = String(d ?? '').trim();
    if (text) out.push(text);
  }
  return out;
}

/** 只看内容（忽略显式形态标记）的自动形态判定 */
export function computeAutoForm(node) {
  const detail = String(node?.detail ?? '').trim();
  if (detail) return 'general';
  const title = String(node?.title ?? '').trim();
  if (/[?？]$/.test(title) || title === '问题' || title === '待解问题') return 'question';
  const points = nonEmptyDetails(node);
  if (points.length >= 2) return 'points';
  return 'general';
}

/** 横排是否适用：2–3 条短要点；第 4 条或超长句回退纵列显示 */
export function canUseHorizontal(points) {
  const list = Array.isArray(points) ? points.map((p) => String(p ?? '').trim()).filter(Boolean) : [];
  if (list.length < HORIZONTAL_MIN_POINTS || list.length > HORIZONTAL_MAX_POINTS) return false;
  for (const p of list) {
    const len = Array.from(p).length;
    if (len > HORIZONTAL_MAX_CHARS) return false;
    if (/[\r\n]/.test(p)) return false;
  }
  return true;
}

/**
 * 解析一张卡片的最终形态。
 * 返回：
 *   form            'general' | 'task' | 'decision' | 'question' | 'points' | 'compare'
 *   layout          'vertical' | 'horizontal' | null（实际渲染排列；列表卡才非空）
 *   requestedLayout 形态标记请求的排列（仅列表卡）
 *   autoForm        忽略标记时按内容应得的形态
 *   marker          可识别形态标记 token（'general' | 'task' | 'decision' | 'question' | 'points' | 'horizontal' | 'compare' | null）
 *   hasMarker       是否存在任意形态标记（含未知/重复）
 *   formChoice      Inspector 形态选择应高亮的值：'auto' | 'general' | 'task' | 'decision' | 'question' | 'points' | 'compare'
 *   width           232 | 372（列表卡与对照卡 372）
 *   points          非空 details 原文数组（对照卡含左右前缀）
 *   detail          原始简介
 *   visibleTags     去掉形态/颜色/状态隐藏标记后的普通标签
 *   color           卡片颜色 key（pine/mist/apricot/plum/clay/slate），默认 null
 *   colorLabel      颜色中文名，默认 ''
 *   hasColorMarker  是否存在任意颜色标记（含未知/重复）
 *   taskDone        任务是否完成（tags 含 #状态:完成）
 *   hasStatusMarker 是否存在任意状态标记（含未知状态值）
 *   compare         对照卡双栏解析结果（仅 form === 'compare' 时非空，其余为 null）
 *   horizontalFallback 标记了横排但实际回退纵列
 *   hiddenPointCount 兼容旧字段：非空要点数（所有形态都会在卡面直接显示要点/细节）
 *   showDetail      是否有可展示的简介（对照卡排除栏头）
 *   compact         仅标题通用卡沿用原想法卡的排版
 */
export function resolveCard(node) {
  const safe = node && typeof node === 'object' ? node : {};
  const tags = Array.isArray(safe.tags) ? safe.tags : [];
  const detailRaw = String(safe.detail ?? '');
  const detail = detailRaw.trim();
  const points = nonEmptyDetails(safe);
  const markerInfo = readFormMarker(tags);
  const marker = markerInfo.marker;
  const colorInfo = readCardColor(tags);
  const statusInfo = readStatusMarker(tags);
  const autoForm = computeAutoForm(safe);
  const markerForm = markerToForm(marker);
  const form = markerForm || autoForm;

  let requestedLayout = 'vertical';
  if (marker === 'horizontal') requestedLayout = 'horizontal';

  let layout = null;
  let horizontalFallback = false;
  if (form === 'points') {
    if (requestedLayout === 'horizontal') {
      if (canUseHorizontal(points)) layout = 'horizontal';
      else {
        layout = 'vertical';
        horizontalFallback = true;
      }
    } else {
      layout = 'vertical';
    }
  }

  const formChoice = markerForm || 'auto';
  const compare = form === 'compare' ? parseCompareColumns(safe) : null;
  const showDetail = compare ? Boolean(compare.intro.trim()) : detail.length > 0;
  const progress = form === 'task' ? taskProgress(points) : null;

  return {
    form,
    layout,
    requestedLayout,
    autoForm,
    marker,
    hasMarker: markerInfo.present,
    formChoice,
    width: form === 'points' || form === 'compare' ? NODE_WIDTH_WIDE : NODE_WIDTH_STD,
    points,
    detail: detailRaw,
    columnChoice: Math.max(0, columnValue(tags.find(isColumnTag))),
    canSplit: form !== 'compare' && layout !== 'horizontal' && points.length >= 2,
    visibleTags: visibleTags(tags),
    color: colorInfo.key,
    colorLabel: colorInfo.label,
    hasColorMarker: colorInfo.present,
    progress,
    taskDone: progress ? progress.done === progress.total : statusInfo.done,
    solved: tags.some(isSolvedTag),
    hasStatusMarker: statusInfo.present,
    compare,
    horizontalFallback,
    hiddenPointCount: points.length,
    showDetail,
    compact: form === 'general' && !showDetail && points.length === 0,
    hideDetail: false,
  };
}

// ---------------------------------------------------------------------------
// 尺寸估算（对齐当前 CSS 实际字号、行高、内边距与 Markdown 块级额外高度）

/** 估算一段文本在给定像素宽度与字号下占几行（中文按全角宽，拉丁字符按约 0.55 宽） */
function wrapLineCount(text, widthPx, fontSize, lineHeight) {
  const src = String(text ?? '');
  const cap = Math.max(1, widthPx / fontSize);
  let lines = 0;
  for (const para of src.split('\n')) {
    let units = 0;
    for (const ch of Array.from(para)) {
      if (ch === ' ') units += 0.32;
      else if (ch === '\t') units += 1.2;
      else units += FULLWIDTH_RE.test(ch) ? 1 : 0.55;
    }
    lines += Math.max(1, Math.ceil(units / cap));
  }
  return Math.max(1, lines);
}

function lineH(lines, fontSize, lineHeight) {
  return lines * fontSize * lineHeight;
}

/** 把行内 Markdown AST 还原为可见文本宽度估算（去掉 ** * ~~ == ` 等标记符号） */
function inlinePlainText(line) {
  const walk = (nodes) => {
    let out = '';
    for (const node of Array.isArray(nodes) ? nodes : []) {
      if (!node) continue;
      if (node.type === 'text' || node.type === 'code') out += String(node.value ?? '');
      else if (Array.isArray(node.children)) out += walk(node.children);
    }
    return out;
  };
  return walk(parseInline(String(line ?? '')));
}

/**
 * 把卡片正文 / 要点 / 对照条目按真实 Markdown 块级规则估算高度：
 * 段落行高 + 段落间距 5px、小标题 13/12.8/12px + 上下距 7/3px、列表上下距 4px、
 * 引用上下距 5px + 左内边距 11px、分割线上下距 8px。
 * 纯单行无标记文本走最轻量的单行估算，结果与旧口径一致。
 */
function markdownPlainBlocks(text) {
  const src = String(text ?? '').replace(/\r\n?/g, '\n');
  if (!src.trim()) return [];
  return parseBlocks(src);
}

function estimateRichTextHeight(text, widthPx, fontSize, lineHeight) {
  const src = String(text ?? '');
  if (!src.trim()) return 0;
  const blocks = markdownPlainBlocks(src);
  if (!blocks.length) return 0;
  // 快速路径：单段落单行纯文本（与旧估算同口径，不引入额外块间距）
  if (
    blocks.length === 1 &&
    blocks[0].type === 'paragraph' &&
    blocks[0].lines.length === 1
  ) {
    const plain = inlinePlainText(blocks[0].lines[0]);
    return lineH(wrapLineCount(plain || ' ', widthPx, fontSize, lineHeight), fontSize, lineHeight);
  }
  let total = 0;
  let prevType = null;
  for (const block of blocks) {
    if (block.type === 'paragraph') {
      if (prevType === 'paragraph') total += 5;
      const plain = block.lines.map((l) => inlinePlainText(l)).join('\n');
      total += lineH(Math.max(1, wrapLineCount(plain || ' ', widthPx, fontSize, lineHeight)), fontSize, lineHeight);
      prevType = 'paragraph';
    } else if (block.type === 'heading') {
      const hFont = block.level === 1 ? 13 : block.level === 2 ? 12.8 : 12;
      const plain = inlinePlainText(block.text);
      const lines = wrapLineCount(plain || ' ', widthPx, hFont, 1.42);
      const topMargin = prevType === null ? 0 : 7;
      total += topMargin + lineH(lines, hFont, 1.42) + 3;
      prevType = 'heading';
    } else if (block.type === 'list') {
      const topMargin = prevType === null ? 0 : 4;
      total += topMargin + 4;
      const markW = block.ordered ? 16 : 12;
      const itemW = Math.max(40, widthPx - markW);
      for (const item of block.items) {
        const plain = inlinePlainText(item.text);
        total += lineH(Math.max(1, wrapLineCount(plain || ' ', itemW, fontSize, lineHeight)), fontSize, lineHeight);
      }
      prevType = 'list';
    } else if (block.type === 'quote') {
      const topMargin = prevType === null ? 0 : 5;
      total += topMargin + 5;
      const innerW = Math.max(40, widthPx - 11);
      const plainLines = block.lines.map((l) => inlinePlainText(l));
      let lines = 0;
      for (const l of plainLines) lines += wrapLineCount(l || ' ', innerW, fontSize, lineHeight);
      total += lineH(Math.max(1, lines), fontSize, lineHeight);
      prevType = 'quote';
    } else if (block.type === 'hr') {
      const topMargin = prevType === null ? 0 : 8;
      total += topMargin + 8;
      prevType = 'hr';
    }
  }
  return total;
}

/** 纵列条目高度：容器 margin-top 4 + border 1 + 每行内边距 15px + 14px/1.55 文本 + 行间 1px */
function verticalPointHeights(points, innerW) {
  const textW = Math.max(40, innerW - 15 - 9 - 18);
  return points.map((p) => 18 + estimateRichTextHeight(p, textW, 14, 1.55));
}

/** 横排条目高度：2–3 条短条目等宽分栏，编号在上、文字在下（14px/1.55） */
function horizontalPointsHeight(points, innerW) {
  const colW = Math.max(40, (innerW - (points.length - 1)) / points.length - 12);
  let maxLines = 1;
  for (const p of points) {
    const plain = inlinePlainText(p);
    maxLines = Math.max(maxLines, wrapLineCount(plain || ' ', colW, 14, 1.55));
  }
  return 4 + 1 + 9 + 14 + 4 + lineH(maxLines, 14, 1.55) + 4;
}

/**
 * 标签区高度：最多显示 3 枚标签 + 超出时「+N」胶囊（按 30px 计），贪婪折行。
 * 全角 10.5px / 半角 5.8px + 左右内边距 15px，枚间 5px；每行 19px、行距 5px、上距 9px。
 */
function tagsEstimateHeight(tags, innerW) {
  const list = Array.isArray(tags) ? tags : [];
  if (!list.length) return 0;
  const widths = [];
  for (const tag of list.slice(0, 3)) {
    let textW = 0;
    for (const ch of Array.from(String(tag ?? ''))) textW += FULLWIDTH_RE.test(ch) ? 10.5 : 5.8;
    widths.push(textW + 15);
  }
  if (list.length > 3) widths.push(30);
  let rows = 1;
  let rowW = 0;
  for (const w of widths) {
    if (rowW === 0) {
      rowW = w;
    } else if (rowW + 5 + w <= innerW) {
      rowW += 5 + w;
    } else {
      rows += 1;
      rowW = w;
    }
  }
  return 9 + rows * 19 + (rows - 1) * 5;
}

/** CSS 实际口径：卡片宽度含 1px 边框与左右 16px 内边距，标准卡正文可用宽 198px、宽卡 338px */
const CARD_PAD_X = 16;
const CARD_BORDER = 2;
/** 保守余量：宁可多留几像素，不让卡片互相压住（Markdown 折行/字体度量误差兜底） */
const SIZE_SAFETY = 9;

/**
 * 估算卡片实际尺寸（用于 dagre 自动排版、新节点落位避让与旧板兼容兜底）。
 * 覆盖 6 种形态：标准宽 232px（通用/任务/判断/问题），加宽 372px（列表/对照）。
 * 字号/行高/内边距对齐当前 CSS：标题 16px/1.3（想法 18px/1.42、问题 17px/1.42），
 * 正文 14px/1.55，Markdown 标题/列表/引用/分割线额外高度计入。
 */
export function estimateNodeSize(node) {
  const safe = node && typeof node === 'object' ? node : {};
  const info = resolveCard(safe);
  const innerW = info.width - CARD_PAD_X * 2 - CARD_BORDER;
  const rows = info.layout === 'horizontal' ? [] : verticalPointHeights(info.points, innerW);
  const single = estimateSingleCard(safe, info, innerW, rows);
  if (!info.canSplit || info.columnChoice === 1) return single;
  const { width, height } = detailLayout(rows, single.width, single.height, info.columnChoice);
  return { ...single, width, height: Math.ceil(height) };
}

function estimateSingleCard(safe, info, innerW, rows) {
  const { form, width } = info;
  const tagsH = tagsEstimateHeight(info.visibleTags, innerW);
  const title = String(safe.title ?? '').trim() || '未命名节点';
  const points = info.points;

  let pointsH = 0;
  if (points.length > 0) {
    pointsH =
      form === 'points' && info.layout === 'horizontal'
        ? horizontalPointsHeight(points, innerW)
        : rows.reduce((a, b) => a + b, 4);
  }

  if ((form === 'general' && !info.compact) || form === 'decision') {
    // .node-card padding 8px 16px；.node-head margin-bottom 6；标题 16px/1.3 + 下距 4；正文 14px/1.55
    const titleH = lineH(wrapLineCount(title, innerW, 16, 1.3), 16, 1.3) + 4;
    const descText = String(safe.detail ?? '').trim();
    const descH = descText ? estimateRichTextHeight(descText, innerW, 14, 1.55) + 4 : 0;
    const height = Math.ceil(8 + 8 + CARD_BORDER + 18 + 6 + titleH + descH + pointsH + tagsH + 4 + SIZE_SAFETY);
    return { width, height: Math.max(NODE_HEIGHT_EST, height + (form === 'decision' ? 76 : 0)), form, layout: null };
  }

  if (form === 'task') {
    // 勾选框 15px + 间距 9px；标题 16px/1.3，margin 2px 0 5px
    const titleW = Math.max(60, innerW - 24);
    const titleH = lineH(wrapLineCount(title, titleW, 16, 1.3), 16, 1.3) + 2 + 5;
    const descText = String(safe.detail ?? '').trim();
    const descH = descText ? estimateRichTextHeight(descText, innerW, 14, 1.55) + 4 : 0;
    const height = Math.ceil(8 + 8 + CARD_BORDER + 18 + 4 + titleH + descH + pointsH + tagsH + 4 + SIZE_SAFETY);
    return { width, height: Math.max(NODE_HEIGHT_EST, height), form, layout: null };
  }

  if (info.compact) {
    // .node-card--idea padding 16px；.node-head margin-bottom 8；标题 18px/1.42 + 下距 4
    // 保留保守常量余量，避免旧画板想法卡压住下方卡片
    const titleW = Math.max(60, innerW - 6);
    const lines = wrapLineCount(title, titleW, 18, 1.42);
    const titleH = lineH(lines, 18, 1.42) + 4;
    const height = Math.ceil(16 + 16 + CARD_BORDER + 18 + 8 + titleH + pointsH + tagsH + SIZE_SAFETY + 10);
    return { width, height: Math.max(100, height), form, layout: null };
  }

  if (form === 'question') {
    // .node-card--question padding-bottom 9；头部 min-height 18 + 下距 4；
    // 标题 17px/1.42 + 左留 24px 问号印记 + 下距 8；保留「补充追问」入口 34px 保守占位
    const titleW = Math.max(60, innerW - 24);
    const titleH = lineH(wrapLineCount(title, titleW, 17, 1.42), 17, 1.42) + 8;
    const descText = String(safe.detail ?? '').trim();
    const descH = descText ? estimateRichTextHeight(descText, innerW, 14, 1.55) + 4 : 0;
    const addH = 8 + 26;
    const height = Math.ceil(
      8 + 9 + CARD_BORDER + 18 + 4 + titleH + descH + pointsH + addH + tagsH + 4 + SIZE_SAFETY,
    );
    return { width, height: Math.max(119, height), form, layout: null };
  }

  if (form === 'compare') {
    // .node-card--compare padding 16px；头部 18 + 8；标题 16px/1.3 + 4；
    // 栏头 min-height 20 + 8；每条 14px/1.55 + 上下 15px 内边距 + 行间 1px；添加入口 8+24
    const titleH = lineH(wrapLineCount(title, innerW, 16, 1.3), 16, 1.3) + 4;
    const compareInfo = info.compare || parseCompareColumns(safe);
    const introText = String(compareInfo.intro ?? '').trim();
    const introH = introText ? estimateRichTextHeight(introText, innerW, 14, 1.55) + 6 : 0;
    const colW = Math.max(40, (innerW - 1 - 12) / 2 - 12);
    const columnHeight = (items) => {
      let rows = 0;
      for (const item of items) {
        rows += 15 + estimateRichTextHeight(item, colW, 14, 1.55);
      }
      rows += Math.max(0, items.length - 1) * 1;
      return 20 + 8 + rows + 8 + 24;
    };
    const columnsH = Math.max(columnHeight(compareInfo.left), columnHeight(compareInfo.right));
    const height = Math.ceil(
      16 + 16 + CARD_BORDER + 18 + 8 + titleH + introH + 8 + columnsH + tagsH + 4 + SIZE_SAFETY,
    );
    return { width, height: Math.max(150, height), form, layout: null };
  }

  // 列表卡（points）：.node-card--points padding 16px；头部 18 + 8；标题 16px/1.3 + 4；
  // 添加入口 8 + 26；正文条目按横排/纵列实际字号 14px/1.55 估算
  const titleH = lineH(wrapLineCount(title, innerW, 16, 1.3), 16, 1.3) + 4;
  const descText = String(safe.detail ?? '').trim();
  const descH = descText ? estimateRichTextHeight(descText, innerW, 14, 1.55) + 4 : 0;
  const addH = 8 + 26;
  const height = Math.ceil(
    16 + 16 + CARD_BORDER + 18 + 8 + titleH + descH + pointsH + addH + tagsH + 4 + SIZE_SAFETY,
  );
  return { width, height: Math.max(120, height), form, layout: info.layout };
}

/** 为整组节点生成尺寸表：{ [id]: { width, height } } */
export function nodeSizesMap(nodes) {
  const out = {};
  for (const n of Array.isArray(nodes) ? nodes : []) {
    if (!n || !n.id) continue;
    const { width, height } = estimateNodeSize(n);
    out[n.id] = { width, height };
  }
  return out;
}
