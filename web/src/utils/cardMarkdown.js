/**
 * 卡片轻量 Markdown 解析与编辑态格式 toggle（纯函数，无 DOM / 无第三方依赖）。
 *
 * 设计目标：
 * - 只解析卡片内需要的克制语法，输出安全 AST，由 React 渲染为真实节点（不使用 innerHTML）；
 * - 块级：段落（空行分段、单换行 <br>）、#/##/### 小标题、无序列表（- * + • ·）、
 *   有序列表（1.）、任务清单（- [ ] / - [x]）、引用块（> 合并）、分割线（--- / ***）；
 * - 行内：**加粗**、*斜体*、~~删除线~~、`代码`、==高亮==、[文字](http/https 链接)；
 * - 编辑选区格式 toggle：行内包裹的智能包裹/剥除，行级前缀对选中的每一行开关切换。
 */

export const INLINE_FORMAT_MARKERS = Object.freeze({
  bold: '**',
  italic: '*',
  strike: '~~',
  code: '`',
  highlight: '==',
});

export const LINE_FORMAT_DEFS = Object.freeze({
  heading: { add: '### ', test: /^#{1,3}\s+/, strip: /^#{1,3}\s+/ },
  list: { add: '- ', test: /^(?:[-*+]\s+(?:\[[ xX]\]\s*)?|[•·]\s*)/, strip: /^(?:[-*+]\s+(?:\[[ xX]\]\s*)?|[•·]\s*)/ },
  quote: { add: '> ', test: /^>\s?/, strip: /^>\s?/ },
});

const ANY_BLOCK_PREFIX_RE = /^(?:[-*+]\s+(?:\[[ xX]\]\s*)?|[•·]\s*|#{1,3}\s+|>\s?)/;
const HEADING_RE = /^\s*(#{1,3})\s+(.*)$/;
const HR_RE = /^\s*(?:-{3,}|\*{3,})\s*$/;
const QUOTE_RE = /^\s*>\s?(.*)$/;
const TASK_RE = /^\s*[-*+]\s+\[([ xX])\]\s*(.*)$/;
const UL_RE = /^\s*(?:[-*+]\s+(.*)|[•·](?:\s+(.*)|([^\s].*)))$/;
const OL_RE = /^\s*(\d+)\.\s+(.*)$/;

function pushText(nodes, value) {
  if (!value) return;
  const last = nodes[nodes.length - 1];
  if (last && last.type === 'text') {
    last.value += value;
    return;
  }
  nodes.push({ type: 'text', value });
}

/** 在 text 中从 from 起找闭合 marker；内容为空/全空白时继续向后找 */
function findClosingMarker(text, from, marker) {
  let search = from;
  for (;;) {
    const idx = text.indexOf(marker, search);
    if (idx === -1) return -1;
    if (idx > from && text.slice(from, idx).trim()) return idx;
    search = idx + marker.length;
  }
}

/** 为单个 * 斜体寻找闭合：闭合星号前不能是空白、后不能是 *（避免吞掉加粗标记） */
function findItalicClose(text, from) {
  let search = from;
  for (;;) {
    const idx = text.indexOf('*', search);
    if (idx === -1) return -1;
    const prev = text[idx - 1];
    const next = text[idx + 1];
    if (idx > from && prev !== '*' && !/\s/.test(prev) && next !== '*') return idx;
    search = idx + 1;
  }
}

function parseInlineSegment(text, depth) {
  const nodes = [];
  const len = text.length;
  let i = 0;
  while (i < len) {
    const ch = text[i];

    // 反斜杠转义常用 Markdown 标点（不影响 C:\path 这类普通路径）
    if (ch === '\\' && i + 1 < len && '\\`*_{}[]()#+-.!~='.includes(text[i + 1])) {
      pushText(nodes, text[i + 1]);
      i += 2;
      continue;
    }

    // 行内代码：内部原样保留，不再解析
    if (ch === '`') {
      const end = text.indexOf('`', i + 1);
      if (end > i + 1) {
        nodes.push({ type: 'code', value: text.slice(i + 1, end) });
        i = end + 1;
        continue;
      }
    }

    // 链接：仅允许 http:// 与 https://，其余协议按普通文本处理
    if (ch === '[' && depth < 4) {
      const m = /^\[([^\]\n]+)\]\(([^)\s]+)\)/.exec(text.slice(i));
      if (m && /^https?:\/\//i.test(m[2])) {
        nodes.push({
          type: 'link',
          href: m[2],
          children: parseInlineSegment(m[1], depth + 1),
        });
        i += m[0].length;
        continue;
      }
    }

    if (ch === '*' && text[i + 1] === '*') {
      const close = findClosingMarker(text, i + 2, '**');
      if (close > -1) {
        nodes.push({ type: 'strong', children: parseInlineSegment(text.slice(i + 2, close), depth + 1) });
        i = close + 2;
        continue;
      }
    }

    if (ch === '~' && text[i + 1] === '~') {
      const close = findClosingMarker(text, i + 2, '~~');
      if (close > -1) {
        nodes.push({ type: 'del', children: parseInlineSegment(text.slice(i + 2, close), depth + 1) });
        i = close + 2;
        continue;
      }
    }

    if (ch === '=' && text[i + 1] === '=') {
      const close = findClosingMarker(text, i + 2, '==');
      if (close > -1) {
        nodes.push({ type: 'mark', children: parseInlineSegment(text.slice(i + 2, close), depth + 1) });
        i = close + 2;
        continue;
      }
    }

    // 单个 * 斜体：必须成对，开头后不能是空白/星号，避免误伤乘号与孤立星号
    if (ch === '*') {
      const next = text[i + 1];
      const prev = text[i - 1];
      if (next && next !== '*' && !/\s/.test(next) && prev !== '*') {
        const close = findItalicClose(text, i + 1);
        if (close > -1) {
          nodes.push({ type: 'em', children: parseInlineSegment(text.slice(i + 1, close), depth + 1) });
          i = close + 1;
          continue;
        }
      }
    }

    pushText(nodes, ch);
    i += 1;
  }
  return nodes;
}

/** 行内解析：返回安全 AST 数组（text / strong / em / del / code / mark / link） */
export function parseInline(input) {
  return parseInlineSegment(String(input ?? ''), 0);
}

/**
 * 块级解析：返回块数组：
 *   { type:'paragraph', lines:[...] }
 *   { type:'heading', level:1|2|3, text }
 *   { type:'list', ordered:boolean, items:[{ text, task, checked }] }
 *   { type:'quote', lines:[...] }
 *   { type:'hr' }
 */
export function parseBlocks(input) {
  const source = String(input ?? '').replace(/\r\n?/g, '\n');
  const lines = source.split('\n');
  const blocks = [];
  let para = null;
  let list = null;
  let quote = null;

  const endPara = () => {
    para = null;
  };
  const endList = () => {
    list = null;
  };
  const endQuote = () => {
    quote = null;
  };
  const endAll = () => {
    endPara();
    endList();
    endQuote();
  };

  for (const rawLine of lines) {
    const line = rawLine.replace(/[ \t]+$/g, '');
    if (!line.trim()) {
      endAll();
      continue;
    }

    // 分割线必须早于无序列表判断（--- 没有空格，本身不会被认成列表）
    if (HR_RE.test(line)) {
      endAll();
      blocks.push({ type: 'hr' });
      continue;
    }

    const heading = line.match(HEADING_RE);
    if (heading) {
      endAll();
      blocks.push({ type: 'heading', level: heading[1].length, text: heading[2].trim() });
      continue;
    }

    const quoted = line.match(QUOTE_RE);
    if (quoted) {
      endPara();
      endList();
      if (!quote) {
        quote = { type: 'quote', lines: [] };
        blocks.push(quote);
      }
      quote.lines.push(quoted[1].trim());
      continue;
    }

    const task = line.match(TASK_RE);
    if (task) {
      endPara();
      endQuote();
      if (!list || list.ordered) {
        list = { type: 'list', ordered: false, items: [] };
        blocks.push(list);
      }
      list.items.push({ text: task[2].trim(), task: true, checked: task[1].toLowerCase() === 'x' });
      continue;
    }

    const unordered = line.match(UL_RE);
    if (unordered) {
      endPara();
      endQuote();
      if (!list || list.ordered) {
        list = { type: 'list', ordered: false, items: [] };
        blocks.push(list);
      }
      const text = unordered[1] ?? unordered[2] ?? unordered[3] ?? '';
      list.items.push({ text: text.trim(), task: false, checked: false });
      continue;
    }

    const ordered = line.match(OL_RE);
    if (ordered) {
      endPara();
      endQuote();
      if (!list || !list.ordered) {
        list = { type: 'list', ordered: true, items: [] };
        blocks.push(list);
      }
      list.items.push({ text: ordered[2].trim(), task: false, checked: false });
      continue;
    }

    endList();
    endQuote();
    if (!para) {
      para = { type: 'paragraph', lines: [] };
      blocks.push(para);
    }
    para.lines.push(line.trim());
  }

  return blocks;
}

/** 文本是否需要走块级/富文本渲染（纯单行无标记文本返回 false，沿用最轻量的原始文本节点） */
export function hasRichMarkdown(input) {
  const source = String(input ?? '');
  if (!source) return false;
  if (/[\r\n]/.test(source)) return true;
  const blocks = parseBlocks(source);
  if (blocks.length !== 1 || blocks[0].type !== 'paragraph' || blocks[0].lines.length !== 1) return true;
  const tokens = parseInline(blocks[0].lines[0]);
  if (tokens.length !== 1 || tokens[0].type !== 'text') return true;
  return tokens[0].value !== source;
}

// ---------------------------------------------------------------------------
// 选区格式 toggle 与激活态

function clampSelection(value, start, end) {
  const len = value.length;
  let s = Number.isFinite(start) ? Math.trunc(start) : 0;
  let e = Number.isFinite(end) ? Math.trunc(end) : s;
  s = Math.max(0, Math.min(len, s));
  e = Math.max(0, Math.min(len, e));
  if (s > e) [s, e] = [e, s];
  return [s, e];
}

/** 选区覆盖的整行范围（选区结束在下一行行首时，不把下一行算进来） */
function getLineRange(value, start, end) {
  const rangeEndAnchor = end > start && value[end - 1] === '\n' ? end - 1 : end;
  const blockStart = value.lastIndexOf('\n', start - 1) + 1;
  let blockEnd = value.indexOf('\n', Math.max(0, rangeEndAnchor));
  if (blockEnd === -1) blockEnd = value.length;
  // 选区结束在行尾时，blockEnd 就是该行末尾（不含换行）
  const lines = [];
  let pos = blockStart;
  for (;;) {
    const nl = value.indexOf('\n', pos);
    const lineEnd = nl === -1 || nl > blockEnd ? blockEnd : nl;
    lines.push({ start: pos, end: lineEnd, text: value.slice(pos, lineEnd) });
    if (lineEnd >= blockEnd) break;
    pos = lineEnd + 1;
  }
  return { blockStart, blockEnd, lines };
}

function splitIndent(line) {
  const m = /^[ \t]*/.exec(line);
  const indent = m ? m[0] : '';
  return { indent, body: line.slice(indent.length) };
}

function countStarsAtStart(text) {
  let n = 0;
  while (text[n] === '*') n += 1;
  return n;
}

function countStarsAtEnd(text) {
  let n = 0;
  while (text[text.length - 1 - n] === '*') n += 1;
  return n;
}

function countStarsBefore(value, start) {
  let n = 0;
  while (start - 1 - n >= 0 && value[start - 1 - n] === '*') n += 1;
  return n;
}

function countStarsAfter(value, end) {
  let n = 0;
  while (end + n < value.length && value[end + n] === '*') n += 1;
  return n;
}

function getInternalWrappedSelection(selected, marker) {
  if (marker === '*') {
    const left = countStarsAtStart(selected);
    const right = countStarsAtEnd(selected);
    if (left === 0 || right === 0) return null;
    if (selected.length <= left + right) return null; // 全为星号，没有内容
    // 单星号：*斜体* 或 ***加粗+斜体***；**加粗** 的两颗星不算斜体包裹
    if ((left === 1 && right === 1) || (left >= 3 && right >= 3)) {
      const inner = selected.slice(1, selected.length - 1);
      return inner.length > 0 ? inner : null;
    }
    return null;
  }
  if (selected.length < marker.length * 2) return null;
  if (!selected.startsWith(marker) || !selected.endsWith(marker)) return null;
  const inner = selected.slice(marker.length, selected.length - marker.length);
  return inner.length > 0 ? inner : null;
}

function hasOuterMarker(value, start, end, marker) {
  if (marker === '*') {
    if (start < 1 || end >= value.length) return false;
    if (value[start - 1] !== '*' || value[end] !== '*') return false;
    const left = countStarsBefore(value, start);
    const right = countStarsAfter(value, end);
    // 选区外只有一颗星 → *斜体*；三颗星 → **加粗** 内层 *斜体*；两颗星属于加粗，不算斜体
    return (left === 1 && right === 1) || (left >= 3 && right >= 3);
  }
  if (start < marker.length || end + marker.length > value.length) return false;
  if (value.slice(start - marker.length, start) !== marker) return false;
  if (value.slice(end, end + marker.length) !== marker) return false;
  return true;
}

function isInlineActive(value, start, end, kind) {
  const marker = INLINE_FORMAT_MARKERS[kind];
  if (!marker || start >= end) return false;
  const selected = value.slice(start, end);
  return Boolean(getInternalWrappedSelection(selected, marker)) || hasOuterMarker(value, start, end, marker);
}

/**
 * 行内格式智能 toggle：
 * - 选区内容本身带标记（含选中了标记）→ 剥除标记；
 * - 选区两侧正好是对应标记 → 剥除外侧标记；
 * - 否则在选区两侧包裹标记；
 * - 空选区时插入一对标记并把光标放在中间。
 * 返回 { value, start, end }，新选区覆盖被格式化的文字，便于继续叠套。
 */
export function toggleInlineFormat(value, start, end, kind) {
  const marker = INLINE_FORMAT_MARKERS[kind];
  const source = String(value ?? '');
  if (!marker) return { value: source, start, end };
  const [s, e] = clampSelection(source, start, end);

  if (s === e) {
    const next = source.slice(0, s) + marker + marker + source.slice(s);
    const caret = s + marker.length;
    return { value: next, start: caret, end: caret };
  }

  const selected = source.slice(s, e);
  const inner = getInternalWrappedSelection(selected, marker);
  if (inner !== null) {
    const next = source.slice(0, s) + inner + source.slice(e);
    return { value: next, start: s, end: s + inner.length };
  }

  if (hasOuterMarker(source, s, e, marker)) {
    const before = source.slice(0, s - marker.length);
    const after = source.slice(e + marker.length);
    const next = before + selected + after;
    const newStart = s - marker.length;
    return { value: next, start: newStart, end: newStart + selected.length };
  }

  const next = source.slice(0, s) + marker + selected + marker + source.slice(e);
  return { value: next, start: s + marker.length, end: e + marker.length };
}

/** 行级格式智能 toggle：对选区覆盖的每一行开/关切换，并替换冲突的块级前缀 */
export function toggleLineFormat(value, start, end, kind) {
  const def = LINE_FORMAT_DEFS[kind];
  const source = String(value ?? '');
  if (!def) return { value: source, start, end };
  const [s, e] = clampSelection(source, start, end);
  const range = getLineRange(source, s, e);
  const nonEmpty = range.lines.filter((line) => line.text.trim() !== '');
  if (!nonEmpty.length) return { value: source, start: s, end: e };

  const remove = nonEmpty.every((line) => def.test.test(splitIndent(line.text).body));
  const changes = range.lines.map((line) => {
    const { indent, body } = splitIndent(line.text);
    if (!body.trim()) return { ...line, newText: line.text };
    let nextBody = body;
    if (remove) {
      if (def.test.test(body)) nextBody = body.replace(def.strip, '');
    } else {
      nextBody = def.add + body.replace(ANY_BLOCK_PREFIX_RE, '');
    }
    return { ...line, newText: indent + nextBody };
  });

  if (changes.every((c) => c.newText === c.text)) return { value: source, start: s, end: e };

  const lineChanges = [];
  const newTexts = [];
  let newCursor = range.blockStart;
  for (const c of changes) {
    lineChanges.push({
      oldStart: c.start,
      oldEnd: c.end,
      oldText: c.text,
      newText: c.newText,
      newStart: newCursor,
    });
    newTexts.push(c.newText);
    newCursor += c.newText.length + 1;
  }

  const oldBlock = source.slice(range.blockStart, range.blockEnd);
  const newBlock = newTexts.join('\n');
  const nextValue = source.slice(0, range.blockStart) + newBlock + source.slice(range.blockEnd);

  const mapOffset = (pos) => {
    let accumulatedShift = 0;
    for (const c of lineChanges) {
      if (pos < c.oldStart) return pos + accumulatedShift;
      if (pos <= c.oldEnd) {
        const oldLine = c.oldText;
        const newLine = c.newText;
        let suffix = 0;
        const maxSuffix = Math.min(oldLine.length, newLine.length);
        while (suffix < maxSuffix && oldLine[oldLine.length - 1 - suffix] === newLine[newLine.length - 1 - suffix]) {
          suffix += 1;
        }
        const oldPrefixLen = oldLine.length - suffix;
        const newPrefixLen = newLine.length - suffix;
        const rel = pos - c.oldStart;
        const newRel = rel >= oldPrefixLen ? newPrefixLen + (rel - oldPrefixLen) : Math.min(rel, newPrefixLen);
        return c.newStart + newRel;
      }
      accumulatedShift += c.newText.length - c.oldText.length;
    }
    return pos + accumulatedShift;
  };

  const nextStart = Math.max(0, Math.min(nextValue.length, mapOffset(s)));
  const nextEnd = Math.max(nextStart, Math.min(nextValue.length, mapOffset(e)));
  return { value: nextValue, start: nextStart, end: nextEnd };
}

/** 当前选区的格式激活态：行内五种 + 行级三种 */
export function getSelectionFormatState(value, start, end) {
  const source = String(value ?? '');
  const [s, e] = clampSelection(source, start, end);
  const state = {};
  for (const kind of Object.keys(INLINE_FORMAT_MARKERS)) {
    state[kind] = isInlineActive(source, s, e, kind);
  }
  const range = getLineRange(source, s, e);
  const nonEmpty = range.lines.filter((line) => line.text.trim() !== '');
  for (const kind of Object.keys(LINE_FORMAT_DEFS)) {
    state[kind] = nonEmpty.length > 0 && nonEmpty.every((line) => LINE_FORMAT_DEFS[kind].test.test(splitIndent(line.text).body));
  }
  return state;
}
