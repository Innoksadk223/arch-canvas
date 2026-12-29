/**
 * 画板导航纯函数（无 DOM / 无浏览器依赖，可在 Node 单测与前端共享）
 *
 * 提供：
 *   - searchBoard(doc, query)：全画板搜索节点与连线，按可见文本命中；
 *   - focusNeighborhood(doc, nodeId)：一跳邻域（节点、连线、上游、下游、无向）；
 *   - stepSearchIndex(current, length, delta)：搜索结果索引循环步进。
 *
 * 搜索语义：
 *   - 节点搜索字段：可见标题 → 简介 / 要点（剥离 Markdown 语法）→ 可见标签；
 *   - 连线搜索字段：关系标签 → 两端节点可见标题（端点摘要）；
 *   - 隐藏标记（形态 / 颜色 / 状态）通过 cardTypes.visibleTags 过滤，不参与匹配；
 *   - 多关键词按空白分词，全部命中才返回；同级结果按文档顺序稳定排列。
 */
import { normalizeEdgeDirection, makeEdgeId } from '../../../shared/dsl.mjs';
import { visibleTags } from './cardTypes.js';
import { parseBlocks, parseInline } from './cardMarkdown.js';

const SNIPPET_MAX_CHARS = 80;

function collapseWhitespace(value) {
  return String(value ?? '')
    .replace(/\s+/g, ' ')
    .trim();
}

function visibleNodeTitle(node) {
  return collapseWhitespace(node?.title) || '未命名节点';
}

function cleanQueryTerms(query) {
  const raw = typeof query === 'string' ? query : query == null ? '' : String(query);
  const parts = raw
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean);
  return Array.from(new Set(parts));
}

/** 把行内 AST 还原为纯可见文本（不保留 Markdown 符号与链接地址） */
function inlineToText(tokens) {
  let out = '';
  for (const token of tokens || []) {
    if (!token) continue;
    if (token.type === 'text' || token.type === 'code') {
      out += token.value ?? '';
    } else if (Array.isArray(token.children)) {
      out += inlineToText(token.children);
    }
  }
  return out;
}

/** 卡片简介 / 要点使用 CardRichText 渲染：这里按同一套块级与行内规则还原为可见文本 */
function markdownToPlain(input) {
  const source = String(input ?? '').replace(/\r\n?/g, '\n');
  if (!source.trim()) return '';
  const blocks = parseBlocks(source);
  const parts = [];
  for (const block of blocks) {
    if (block.type === 'heading') {
      parts.push(inlineToText(parseInline(block.text)));
    } else if (block.type === 'paragraph' || block.type === 'quote') {
      parts.push(block.lines.map((line) => inlineToText(parseInline(line))).join(' '));
    } else if (block.type === 'list') {
      for (const item of block.items) {
        parts.push(inlineToText(parseInline(item.text)));
      }
    }
  }
  return collapseWhitespace(parts.filter(Boolean).join(' '));
}

function plainNodeTags(node) {
  const raw = Array.isArray(node?.tags) ? visibleTags(node.tags) : [];
  const out = [];
  const seen = new Set();
  for (const item of raw) {
    const tag = String(item ?? '')
      .trim()
      .replace(/^#+/, '');
    if (!tag || seen.has(tag)) continue;
    seen.add(tag);
    out.push(tag);
  }
  return out;
}

/** 截取命中词附近的可读摘要（按 Unicode 码点截断，附省略号） */
function excerptAround(text, terms) {
  const clean = collapseWhitespace(text);
  if (!clean) return '';
  const chars = Array.from(clean);
  if (chars.length <= SNIPPET_MAX_CHARS) return clean;

  const lower = clean.toLowerCase();
  let matchIndex = -1;
  let matchTerm = '';
  for (const term of terms) {
    const idx = lower.indexOf(term);
    if (idx !== -1 && (matchIndex === -1 || idx < matchIndex)) {
      matchIndex = idx;
      matchTerm = term;
    }
  }

  const available = Math.max(1, SNIPPET_MAX_CHARS - 2);
  let start = 0;
  if (matchIndex >= 0) {
    const matchCharIndex = Array.from(clean.slice(0, matchIndex)).length;
    const matchLen = Array.from(matchTerm).length;
    const before = Math.max(0, Math.floor((available - Math.min(matchLen, available)) / 2));
    start = matchCharIndex - before;
  }
  const maxStart = Math.max(0, chars.length - available);
  if (start > maxStart) start = maxStart;
  if (start < 0) start = 0;
  const end = Math.min(chars.length, start + available);
  const prefix = start > 0 ? '…' : '';
  const suffix = end < chars.length ? '…' : '';
  return `${prefix}${chars.slice(start, end).join('')}${suffix}`;
}

/** 节点可见文本索引 */
function indexNode(node) {
  const title = visibleNodeTitle(node);
  const detail = markdownToPlain(node?.detail);
  const rawDetails = Array.isArray(node?.details) ? node.details : [];
  const details = rawDetails.map(markdownToPlain).filter(Boolean);
  const tags = plainNodeTags(node);
  const titleHay = title.toLowerCase();
  const bodyHay = [detail, ...details].filter(Boolean).join('\n').toLowerCase();
  const tagHay = tags.map((tag) => `#${tag}`).join(' ').toLowerCase();
  return { title, detail, details, tags, titleHay, bodyHay, tagHay };
}

/**
 * 逐词寻找最靠前的命中字段，返回该条目的整体优先级：
 *   0 标题 / 1 正文与要点 / 2 可见标签 / 3 连线关系标签 / 4 连线端点标题
 * 任一关键词在所有字段都未命中时返回 -1。
 */
function matchRank(terms, fields) {
  let worst = 0;
  for (const term of terms) {
    let hit = -1;
    for (let i = 0; i < fields.length; i += 1) {
      if (fields[i].hay.includes(term)) {
        hit = fields[i].rank;
        break;
      }
    }
    if (hit === -1) return -1;
    if (hit > worst) worst = hit;
  }
  return worst;
}

function nodeSnippet(index, terms) {
  const candidates = [];
  if (index.detail) candidates.push(index.detail);
  for (const item of index.details) candidates.push(item);
  for (const tag of index.tags) candidates.push(`#${tag}`);

  let best = '';
  let bestCount = 0;
  for (const text of candidates) {
    const lower = text.toLowerCase();
    let count = 0;
    for (const term of terms) {
      if (lower.includes(term)) count += 1;
    }
    if (count > bestCount) {
      best = text;
      bestCount = count;
    }
  }
  if (best) return excerptAround(best, terms);
  return excerptAround(index.title, terms);
}

function edgeDirectionSymbol(direction) {
  if (direction === 'both') return '<->';
  if (direction === 'none') return '--';
  return '→';
}

/**
 * 全画板搜索。
 *
 * @param {{nodes?: Array, edges?: Array}} doc 画板文档（parseArchMd / store 的 doc 结构）
 * @param {string} query 搜索词；空白返回 []
 * @returns {Array<{kind:'node'|'edge', id:string, title:string, snippet:string}>}
 *
 * 结果按命中优先级排序：节点标题 → 节点正文/要点 → 节点可见标签 → 连线关系标签 →
 * 连线端点标题；同级按文档顺序，且按 kind+id 去重。
 */
export function searchBoard(doc, query) {
  const terms = cleanQueryTerms(query);
  if (!terms.length || !doc || typeof doc !== 'object') return [];

  const rawNodes = Array.isArray(doc.nodes) ? doc.nodes : [];
  const rawEdges = Array.isArray(doc.edges) ? doc.edges : [];

  const titleById = new Map();
  const seenNodes = new Set();
  const matches = [];
  let seq = 0;

  for (const node of rawNodes) {
    if (!node || typeof node !== 'object') continue;
    const id = node.id == null ? '' : String(node.id);
    if (!id) continue;
    const title = visibleNodeTitle(node);
    if (!titleById.has(id)) titleById.set(id, title);
    if (seenNodes.has(id)) continue;
    seenNodes.add(id);

    const index = indexNode(node);
    const rank = matchRank(terms, [
      { rank: 0, hay: index.titleHay },
      { rank: 1, hay: index.bodyHay },
      { rank: 2, hay: index.tagHay },
    ]);
    if (rank === -1) continue;
    matches.push({
      kind: 'node',
      id,
      title,
      snippet: nodeSnippet(index, terms),
      rank,
      seq: seq++,
    });
  }

  const validNodeIds = new Set(titleById.keys());
  const seenEdges = new Set();
  for (const edge of rawEdges) {
    if (!edge || typeof edge !== 'object') continue;
    const source = edge.source == null ? '' : String(edge.source);
    const target = edge.target == null ? '' : String(edge.target);
    if (!source || !target || source === target) continue;
    if (!validNodeIds.has(source) || !validNodeIds.has(target)) continue;
    const id = edge.id != null && String(edge.id).trim() ? String(edge.id) : makeEdgeId(source, target);
    if (seenEdges.has(id)) continue;
    seenEdges.add(id);

    const sourceTitle = titleById.get(source) || source;
    const targetTitle = titleById.get(target) || target;
    const label = collapseWhitespace(edge.label);
    const direction = normalizeEdgeDirection(edge.direction);
    const symbol = edgeDirectionSymbol(direction);
    const labelHay = label.toLowerCase();
    const endpointsHay = `${sourceTitle} ${targetTitle}`.toLowerCase();
    const rank = matchRank(terms, [
      { rank: 3, hay: labelHay },
      { rank: 4, hay: endpointsHay },
    ]);
    if (rank === -1) continue;

    const title = `${sourceTitle} ${symbol} ${targetTitle}`;
    const summary = label
      ? `关系：${label} · ${sourceTitle} ${symbol} ${targetTitle}`
      : `${sourceTitle} ${symbol} ${targetTitle}`;
    matches.push({
      kind: 'edge',
      id,
      title,
      snippet: excerptAround(summary, terms),
      rank,
      seq: seq++,
    });
  }

  matches.sort((a, b) => {
    if (a.rank !== b.rank) return a.rank - b.rank;
    if (a.seq !== b.seq) return a.seq - b.seq;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });

  return matches.map(({ kind, id, title, snippet }) => ({ kind, id, title, snippet }));
}

function emptyNeighborhood() {
  return {
    nodeIds: new Set(),
    edgeIds: new Set(),
    upstream: new Set(),
    downstream: new Set(),
    undirected: new Set(),
  };
}

/**
 * 节点一跳邻域（不扩展二跳，不修改输入 doc）。
 *
 * 方向语义对齐 edgeDirection.js / normalizeEdgeDirection：
 *   - forward（A → B）：站在 A 看 B 在 downstream；站在 B 看 A 在 upstream；
 *   - both（A ↔ B）：对方同时进入 upstream 与 downstream；
 *   - none（A -- B）：对方进入 undirected。
 *
 * 同一对节点若同时存在两条互指的 forward 连线，也会自然得到对方同时在
 * upstream 与 downstream 的结果。重复 / 平行连线各自 id 都进入 edgeIds；
 * 自环、缺端点、端点不在 doc.nodes 中的脏连线一律忽略。
 *
 * @param {{nodes?: Array, edges?: Array}} doc
 * @param {string} nodeId 中心节点 id
 * @returns {{nodeIds:Set<string>, edgeIds:Set<string>, upstream:Set<string>, downstream:Set<string>, undirected:Set<string>}}
 */
export function focusNeighborhood(doc, nodeId) {
  const out = emptyNeighborhood();
  if (!doc || typeof doc !== 'object') return out;
  const centerId = nodeId == null ? '' : String(nodeId);
  if (!centerId) return out;

  const rawNodes = Array.isArray(doc.nodes) ? doc.nodes : [];
  const rawEdges = Array.isArray(doc.edges) ? doc.edges : [];
  const allNodeIds = new Set();
  for (const node of rawNodes) {
    if (!node || typeof node !== 'object') continue;
    if (node.id != null) allNodeIds.add(String(node.id));
  }
  if (!allNodeIds.has(centerId)) return out;

  out.nodeIds.add(centerId);

  for (const edge of rawEdges) {
    if (!edge || typeof edge !== 'object') continue;
    const source = edge.source == null ? '' : String(edge.source);
    const target = edge.target == null ? '' : String(edge.target);
    if (!source || !target || source === target) continue;
    if (!allNodeIds.has(source) || !allNodeIds.has(target)) continue;

    const fromCenter = source === centerId;
    const toCenter = target === centerId;
    if (!fromCenter && !toCenter) continue;

    const edgeId =
      edge.id != null && String(edge.id).trim() ? String(edge.id) : makeEdgeId(source, target);
    out.edgeIds.add(edgeId);

    const neighbor = fromCenter ? target : source;
    const direction = normalizeEdgeDirection(edge.direction);
    out.nodeIds.add(neighbor);

    if (direction === 'none') {
      out.undirected.add(neighbor);
    } else if (direction === 'both') {
      out.upstream.add(neighbor);
      out.downstream.add(neighbor);
    } else if (fromCenter) {
      // forward：中心是源 → 邻居在下游
      out.downstream.add(neighbor);
    } else {
      // forward：中心是目标 → 邻居在上游
      out.upstream.add(neighbor);
    }
  }

  return out;
}

/**
 * 搜索结果索引循环步进（供回车 / Shift+回车）。
 *
 * - length <= 0（或非法）返回 -1；
 * - current 无效（-1 / 越界 / 非整数）时：delta >= 0 落到 0，delta < 0 落到最后一项；
 * - delta 缺省为 1；有效索引按 length 取模循环（可为负 delta）。
 *
 * @param {number} current 当前索引（-1 表示未选中）
 * @param {number} length 结果数量
 * @param {number} [delta=1] 步进方向
 * @returns {number}
 */
export function stepSearchIndex(current, length, delta = 1) {
  const len = Math.trunc(Number(length));
  if (!Number.isFinite(len) || len <= 0) return -1;

  const rawDelta = delta == null || delta === '' ? NaN : Number(delta);
  const step = Number.isFinite(rawDelta) ? Math.trunc(rawDelta) : 1;

  const rawCurrent = current == null || current === '' ? NaN : Number(current);
  const valid =
    Number.isFinite(rawCurrent) &&
    Number.isInteger(rawCurrent) &&
    rawCurrent >= 0 &&
    rawCurrent < len;

  if (!valid) {
    return step < 0 ? len - 1 : 0;
  }
  if (step === 0) return rawCurrent;
  return ((rawCurrent + step) % len + len) % len;
}
