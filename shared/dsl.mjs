/**
 * arch-canvas 核心 DSL（.arch.md）双向解析 / 序列化器
 *
 * 设计原则：语义与坐标彻底分离。
 * 本文件只处理「节点是什么、做什么、串并联怎么走」，绝不包含 x/y/zoom 等布局信息。
 *
 * 文件语法：
 *   # 方案标题
 *   > 一句话目标说明
 *
 *   ## 节点
 *   - [n1] 标题 | 一句话简介 #标签1 #标签2
 *     - 缩进详情要点（可多条）
 *
 *   ## 连线
 *   n1 -> n2, n3
 *   n2, n3 <-> n4 : 双向对照
 *   n4 -- n5 : 无向关联
 *
 * 统一 JSON 结构：
 *   Node  { id, title, detail, details:[], tags:[] }
 *   Edge  { id:"source->target", source, target, label, direction? }
 */

export const DEFAULT_VIEWPORT = Object.freeze({ x: 0, y: 0, zoom: 1 });

/** 连线方向：forward 单向（默认，省略字段）/ both 双向 / none 无向 */
export const EDGE_DIRECTIONS = Object.freeze(['forward', 'both', 'none']);

/** 规范化连线方向：兼容符号写法与中文别名，非法值一律回退 forward */
export function normalizeEdgeDirection(raw) {
  const s = String(raw ?? '').trim();
  if (s === 'both' || s === '<->' || s === '↔' || s === '双向') return 'both';
  if (s === 'none' || s === '--' || s === '—' || s === '无向') return 'none';
  return 'forward';
}

/** 方向 → 序列化符号 */
function edgeOpForDirection(direction) {
  if (direction === 'both') return '<->';
  if (direction === 'none') return '--';
  return '->';
}

/** 方向符号 → 规范化方向 */
function edgeDirectionForOp(op) {
  if (op === '<->' || op === '↔') return 'both';
  if (op === '--' || op === '—') return 'none';
  return 'forward';
}

// 连线运算符（按最长优先；`--` 需避开 Markdown 分割线 `---`）
const EDGE_OP_RE = /<->|↔|->|→|(?<!-)--(?!-)|—/g;
const HR_LINE_RE = /^\s*([-*_])(?:\s*\1){2,}\s*$/;

/** 导出给服务端/前端使用的空布局（新板或缺少 .layout.json 时的稳定空值） */
export function emptyLayout() {
  return { positions: {}, viewport: null };
}

/** 生成规范化连线 id */
export function makeEdgeId(source, target) {
  return `${source}->${target}`;
}

/** 单行化文本（避免破坏 .arch.md 行结构） */
function oneLine(value) {
  return String(value ?? '')
    .replace(/[\r\n]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * 规范化卡片正文 / 要点文本，允许保留真正的多行：
 * - 统一 \r\n → \n，去除每行尾空白与首尾空白行，保留段内换行与段落间空行；
 * - 单行内容沿用 oneLine 口径（折叠空白并 trim），与既有单行数据 100% 兼容。
 * 首行缩进会与解析器 trim 首行保持一致，续行缩进原样保留。
 */
export function normalizeDetailText(value) {
  const raw = String(value ?? '');
  if (!raw) return '';
  const unified = raw.replace(/\r\n?/g, '\n');
  if (!unified.includes('\n')) return unified.replace(/\s+/g, ' ').trim();
  const lines = unified.split('\n').map((line) => line.replace(/[ \t]+$/g, ''));
  let start = 0;
  let end = lines.length;
  while (start < end && !lines[start].trim()) start += 1;
  while (end > start && !lines[end - 1].trim()) end -= 1;
  if (start >= end) return '';
  const kept = lines.slice(start, end);
  kept[0] = kept[0].replace(/^[ \t]+/, '');
  kept[kept.length - 1] = kept[kept.length - 1].replace(/[ \t]+$/, '');
  return kept.join('\n');
}

// 标签规范（与前端 validateTagInput 一致）：非空、不含空白、不含 #、不含 |
const TAG_FORBIDDEN_RE = /[\s#|]/;
// 行尾标签：空白分隔的 `#标签`，标签体内不允许空白、#、|
const TRAILING_TAG_RE = /\s+#([^\s#|]+)$/;

/** 规范化单个标签：去首尾空白与行首 # 前缀；非法（空/含空白/#/|）返回空串 */
function cleanTagValue(raw) {
  const tag = String(raw ?? '')
    .trim()
    .replace(/^#+/, '');
  if (!tag || TAG_FORBIDDEN_RE.test(tag)) return '';
  return tag;
}

/** 节点标题/简介里的反斜杠转义（\ → \\），保证 \# 字面量可无损往返 */
function escapeDslBackslashes(text) {
  return String(text ?? '').replace(/\\/g, '\\\\');
}

/** 还原节点标题/简介里的转义：\# → #，\\ → \ */
function unescapeDslText(text) {
  return String(text ?? '').replace(/\\([\\#])/g, '$1');
}

/** 简介位于标签之前：只转义行尾最后一个形似标签的 `#文本`（含整段简介以 # 开头），阻止回读时被当作标签剥离 */
function escapeDslDetail(detail) {
  const escaped = escapeDslBackslashes(detail);
  return escaped.replace(/(^|\s)#([^\s#|]+)$/, (_match, lead, token) => `${lead}\\#${token}`);
}

/**
 * 只认行尾、由空白分隔的 `#标签`（支持连续多个），标题中间的 `#` 不当标签。
 * `\#` 是正文里的字面 #，不构成标签；返回剥离行尾标签后的正文与按出现顺序排列的标签（已去掉 `#`、去重）。
 */
function extractTags(input) {
  let text = String(input ?? '')
    .replace(/\s+/g, ' ')
    .trim();
  const tags = [];
  const seen = new Set();
  for (;;) {
    const m = text.match(TRAILING_TAG_RE);
    if (!m) break;
    const tag = cleanTagValue(m[1]);
    if (!tag) break;
    if (!seen.has(tag)) {
      seen.add(tag);
      tags.unshift(tag);
    }
    text = text.slice(0, m.index).trim();
  }
  return { text, tags };
}
/** 规范化节点 id（去掉空白、逗号、冒号、括号等会破坏 DSL 的字符） */
export function sanitizeNodeId(raw) {
  let id = String(raw ?? '').trim();
  if (!id) return '';
  id = id.replace(/[<>,\[\]，:：\s#|]+/g, '-').replace(/-+/g, '-').replace(/^-+|-+$/g, '');
  return id.slice(0, 48);
}

/** 规范化方案 id（用于文件名，禁止路径分隔符与危险字符） */
export function sanitizeBoardId(raw) {
  let s = String(raw ?? '').trim();
  s = s.replace(/\.arch\.md$/i, '');
  s = s.replace(/[\u0000-\u001f/\\:*?"<>|]+/g, '-');
  s = s.replace(/\s+/g, '-');
  s = s.replace(/^\.+|\.+$/g, '');
  s = s.replace(/-+/g, '-').slice(0, 60);
  return s;
}

/** 外部传入节点表 → 标准 Node[]（容忍 data 包装，去重，过滤空节点） */
export function normalizeNodes(raw) {
  const out = [];
  const seen = new Set();
  const list = Array.isArray(raw) ? raw : [];
  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const data = item.data && typeof item.data === 'object' ? item.data : {};
    const id = sanitizeNodeId(item.id ?? data.id);
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const seenTags = new Set();
    const tags = [];
    const pushTag = (t) => {
      const clean = cleanTagValue(oneLine(t));
      if (clean && !seenTags.has(clean)) {
        seenTags.add(clean);
        tags.push(clean);
      }
    };
    const rawTags = item.tags ?? data.tags ?? [];
    for (const t of Array.isArray(rawTags) ? rawTags : String(rawTags ?? '').split(/[\s,，]+/)) pushTag(t);
    // 注意：不在标题/简介正文里重新抽取 `#xxx`（否则 `议题 #1 | 说明` 会把标题里的 #1 误转成标签）；
    // 行尾标签已由 parseArchMd 解析到 tags 中。
    const title = oneLine(item.title ?? data.title ?? item.label ?? data.label).replace(/\|/g, '｜') || '未命名节点';
    const detail = normalizeDetailText(item.detail ?? data.detail ?? data.desc ?? '');
    const rawDetails = item.details ?? data.details ?? [];
    const details = [];
    for (const d of Array.isArray(rawDetails) ? rawDetails : []) {
      const text = normalizeDetailText(typeof d === 'object' && d ? d.text ?? d.content ?? '' : d);
      // 保留详情原序与重复项，避免结构化保存静默删减用户内容
      if (text) details.push(text);
    }
    out.push({ id, title, detail, details, tags });
  }
  return out;
}

/** 外部传入连线表 → 标准 Edge[]（按 source->target 去重，过滤自引用脏数据与悬空边） */
export function normalizeEdges(raw, nodeIds) {
  const allowed = nodeIds ? new Set(nodeIds) : null;
  const out = [];
  const seen = new Set();
  const list = Array.isArray(raw) ? raw : [];
  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const source = sanitizeNodeId(item.source ?? item.from);
    const target = sanitizeNodeId(item.target ?? item.to);
    if (!source || !target || source === target) continue;
    if (allowed && (!allowed.has(source) || !allowed.has(target))) continue;
    const id = makeEdgeId(source, target);
    if (seen.has(id)) continue;
    seen.add(id);
    const label = oneLine(item.label ?? '');
    const direction = normalizeEdgeDirection(item.direction);
    const edge = { id, source, target, label };
    if (direction !== 'forward') edge.direction = direction;
    out.push(edge);
  }
  return out;
}

/** 规范化连线 id（仅接受 `source->target`，两端各为合法节点 id） */
export function normalizeEdgeId(raw) {
  const s = String(raw ?? '').trim();
  const parts = s.split('->');
  if (parts.length !== 2) return '';
  const source = sanitizeNodeId(parts[0]);
  const target = sanitizeNodeId(parts[1]);
  if (!source || !target || source === target) return '';
  if (source !== parts[0] || target !== parts[1]) return '';
  return makeEdgeId(source, target);
}

/**
 * 规范化坐标、视角与手动弯折数据。
 * - edgeBends 是可选的连线弯折表：{ "<source->target>": { dx, dy } }，
 *   dx/dy 表示曲线中点相对默认贝塞尔中点的流坐标偏移；空表时不带该 key，
 *   保证没有弯折的旧布局文件与历史断言完全不变。
 */
export function normalizeLayout(raw) {
  const positions = {};
  const src = raw && typeof raw === 'object' && raw.positions && typeof raw.positions === 'object' ? raw.positions : {};
  const keys = Object.keys(src).sort();
  for (const key of keys) {
    const p = src[key];
    if (!p || typeof p !== 'object') continue;
    const x = Number(p.x);
    const y = Number(p.y);
    if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
    const id = sanitizeNodeId(key);
    if (!id) continue;
    positions[id] = { x: Math.round(x * 100) / 100, y: Math.round(y * 100) / 100 };
  }
  let viewport = null;
  if (raw && raw.viewport && typeof raw.viewport === 'object') {
    const vx = Number(raw.viewport.x);
    const vy = Number(raw.viewport.y);
    const vz = Number(raw.viewport.zoom);
    if (Number.isFinite(vx) && Number.isFinite(vy) && Number.isFinite(vz) && vz > 0) {
      viewport = { x: vx, y: vy, zoom: vz };
    }
  }
  const edgeBends = {};
  const bendSrc =
    raw && typeof raw === 'object' && raw.edgeBends && typeof raw.edgeBends === 'object' && !Array.isArray(raw.edgeBends)
      ? raw.edgeBends
      : {};
  for (const key of Object.keys(bendSrc).sort()) {
    const b = bendSrc[key];
    if (!b || typeof b !== 'object') continue;
    const dx = Number(b.dx);
    const dy = Number(b.dy);
    if (!Number.isFinite(dx) || !Number.isFinite(dy)) continue;
    const rdx = Math.round(dx * 100) / 100;
    const rdy = Math.round(dy * 100) / 100;
    // 极小偏移等同未弯折，避免刷新后残留一条“看不见的弯折”
    if (Math.abs(rdx) < 0.5 && Math.abs(rdy) < 0.5) continue;
    const id = normalizeEdgeId(key);
    if (!id) continue;
    edgeBends[id] = { dx: rdx, dy: rdy };
  }
  const out = { positions, viewport };
  if (Object.keys(edgeBends).length) out.edgeBends = edgeBends;
  return out;
}

/** 只保留当前节点 / 连线集合对应的坐标与弯折（清理已删除节点/连线残留） */
export function pruneLayoutToNodes(layout, nodes, edges) {
  const base = normalizeLayout(layout);
  const ids = new Set((Array.isArray(nodes) ? nodes : []).map((n) => n.id));
  const positions = {};
  for (const [id, p] of Object.entries(base.positions)) {
    if (ids.has(id)) positions[id] = p;
  }
  const out = { positions, viewport: base.viewport };
  if (base.edgeBends) {
    const edgeIds = Array.isArray(edges)
      ? new Set(
          edges
            .map((e) => (e && typeof e === 'object' ? normalizeEdgeId(e.id) || makeEdgeId(sanitizeNodeId(e.source), sanitizeNodeId(e.target)) : ''))
            .filter(Boolean),
        )
      : null;
    const edgeBends = {};
    for (const [id, bend] of Object.entries(base.edgeBends)) {
      if (!edgeIds || edgeIds.has(id)) edgeBends[id] = bend;
    }
    if (Object.keys(edgeBends).length) out.edgeBends = edgeBends;
  }
  return out;
}

/**
 * 解析 .arch.md → { title, desc, nodes, edges }
 * 容错：识别中英文全角箭头/冒号；忽略未知行；悬空连线自动丢弃。
 */
export function parseArchMd(text) {
  // 剥离 UTF-8 BOM，避免首行 `# 标题` 识别失败；统一换行
  const source = String(text ?? '')
    .replace(/^\uFEFF+/, '')
    .replace(/\r\n?/g, '\n');
  const lines = source.split('\n');

  let title = '';
  let desc = '';
  const nodes = [];
  const nodeMap = new Map();
  const edges = [];
  const edgeSeen = new Set();
  let section = ''; // '' | 'nodes' | 'edges' | 'other'
  let lastNode = null;
  // 多行续行目标：`  |` 续节点简介，`    |` 续上一条要点（对照卡条目也是 details 要点）
  let lastCont = null; // { kind: 'detail', node } | { kind: 'point', node, index }
  // Markdown 围栏代码块（``` 或 ~~~）内的内容不是 DSL，整段跳过
  let fence = null; // { char: '`' | '~', length: number }

  for (const rawLine of lines) {
    const line = rawLine.replace(/\s+$/g, '');

    if (fence) {
      const close = line.match(/^\s*(`{3,}|~{3,})\s*$/);
      if (close && close[1][0] === fence.char && close[1].length >= fence.length) {
        fence = null;
        lastNode = null;
        lastCont = null;
      }
      continue;
    }

    // 多行续行：必须在空行/标题/要点解析之前处理，且仅当紧邻的上一项是节点或要点。
    // 续行内容按原文拼接（不做转义与标签提取），保证 Markdown 片段与反斜杠无损往返。
    if (lastCont && section !== 'edges') {
      let cont = null;
      if (lastCont.kind === 'detail') {
        const m = line.match(/^ {2}\|(?: (.*))?$/);
        if (m) cont = m[1] ?? '';
      } else {
        const m = line.match(/^ {4}\|(?: (.*))?$/);
        if (m) cont = m[1] ?? '';
      }
      if (cont !== null) {
        if (lastCont.kind === 'detail') {
          lastCont.node.detail += `\n${cont}`;
        } else {
          const arr = lastCont.node.details;
          arr[lastCont.index] = `${arr[lastCont.index]}\n${cont}`;
        }
        continue;
      }
    }

    if (!line.trim()) {
      lastCont = null;
      continue;
    }

    const fenceOpen = line.match(/^\s*(`{3,}|~{3,})(.*)$/);
    if (fenceOpen) {
      fence = { char: fenceOpen[1][0], length: fenceOpen[1].length };
      lastNode = null;
      lastCont = null;
      continue;
    }

    // 二级标题：## 节点 / ## 连线
    const h2 = line.match(/^##\s+(.+)$/);
    if (h2) {
      const heading = h2[1].trim();
      if (/连线|关系|edge/i.test(heading)) section = 'edges';
      else if (/节点|node/i.test(heading)) section = 'nodes';
      else section = 'other';
      lastNode = null;
      lastCont = null;
      continue;
    }

    // 一级标题：# 标题（排除 ## 与 #标签）
    if (section === '' && /^#\s+/.test(line)) {
      if (!title) title = line.replace(/^#\s+/, '').trim();
      lastCont = null;
      continue;
    }

    // 目标说明：> 一句话
    if (section === '' && /^>\s?/.test(line)) {
      const d = line.replace(/^>\s?/, '').trim();
      if (d) desc = desc ? `${desc} ${d}` : d;
      lastCont = null;
      continue;
    }

    // 缩进详情：附着到上一个节点
    if (lastNode && /^(\s{2,}|\t)/.test(line) && section !== 'edges') {
      const item = line.replace(/^\s+/, '').replace(/^[-*+]\s+/, '').trim();
      if (item) {
        lastNode.details.push(item);
        lastCont = { kind: 'point', node: lastNode, index: lastNode.details.length - 1 };
      }
      continue;
    }

    // 节点行：- [id] 标题 | 简介 #标签（仅限「节点」段或首个二级标题前；未知二级标题段内不解析）
    const nodeMatch = line.match(/^\s*[-*+]\s*\[([^\]]+)\]\s*(.*)$/);
    if (nodeMatch && (section === 'nodes' || section === '')) {
      const id = sanitizeNodeId(nodeMatch[1]);
      if (!id) continue;
      const { text: clean, tags } = extractTags(nodeMatch[2]);
      const pipe = clean.indexOf('|');
      const titlePart = (pipe === -1 ? clean : clean.slice(0, pipe)).trim();
      const detailPart = (pipe === -1 ? '' : clean.slice(pipe + 1)).trim();
      if (nodeMap.has(id)) {
        // 重复 id：忽略，保留首次定义
        lastNode = nodeMap.get(id);
        lastCont = { kind: 'detail', node: lastNode };
        continue;
      }
      const node = {
        id,
        title: unescapeDslText(oneLine(titlePart)) || '未命名节点',
        detail: normalizeDetailText(unescapeDslText(detailPart)),
        details: [],
        tags,
      };
      nodes.push(node);
      nodeMap.set(id, node);
      lastNode = node;
      lastCont = { kind: 'detail', node };
      continue;
    }

    // 连线行：支持单向 -> / →、双向 <-> / ↔、无向 -- / —，支持 : 或 ： 标签；
    // 仅当分割后的两端都是已定义节点 id 时才成边（避免把 `---` 分割线与普通文本误判成连线）。
    if (section !== 'other' && !HR_LINE_RE.test(line) && !/^\s*[-*+]\s/.test(line)) {
      let left = line;
      let label = '';
      const colon = line.search(/[:：]/);
      if (colon !== -1) {
        left = line.slice(0, colon);
        label = oneLine(line.slice(colon + 1));
      }
      const parts = [];
      const ops = [];
      let cursor = 0;
      EDGE_OP_RE.lastIndex = 0;
      let match;
      while ((match = EDGE_OP_RE.exec(left))) {
        parts.push(left.slice(cursor, match.index));
        ops.push(match[0]);
        cursor = EDGE_OP_RE.lastIndex;
      }
      if (ops.length > 0) {
        parts.push(left.slice(cursor));
        const groups = parts.map((seg) =>
          seg
            .split(/[,，]/)
            .map((x) => sanitizeNodeId(x))
            .filter(Boolean),
        );
        if (groups.length >= 2 && !groups.some((g) => g.length === 0)) {
          for (let gi = 0; gi < groups.length - 1; gi++) {
            const direction = edgeDirectionForOp(ops[gi]);
            for (const s of groups[gi]) {
              for (const t of groups[gi + 1]) {
                if (s === t) continue;
                if (!nodeMap.has(s) || !nodeMap.has(t)) continue;
                const edgeId = makeEdgeId(s, t);
                if (edgeSeen.has(edgeId)) continue;
                edgeSeen.add(edgeId);
                const edge = { id: edgeId, source: s, target: t, label };
                if (direction !== 'forward') edge.direction = direction;
                edges.push(edge);
              }
            }
          }
          lastNode = null;
          lastCont = null;
          continue;
        }
      }
    }

    // 未知行：忽略
    lastNode = null;
    lastCont = null;
  }

  // 续行拼接完成后统一规范化：多行保留段内换行与空行，单行要点保持既有解析口径（不改内部空白）
  for (const node of nodes) {
    node.detail = normalizeDetailText(node.detail);
    node.details = node.details.map((d) => (d.includes('\n') ? normalizeDetailText(d) : d));
  }

  return {
    title: oneLine(title) || '',
    desc: oneLine(desc) || '',
    nodes,
    edges,
  };
}

/** 节点组顺序完全一致才算相同（不做集合比较，避免 c,b 与 b,c 互换导致边顺序错乱） */
function sameOrder(a, b) {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

/**
 * 把「同一标签的连续边段」按顺序压成块（steps 为节点组序列）：
 * 优先连续汇合（同目标），其次连续分叉（同源），其余单边。
 * 只在连续范围内合并，保证解析回来的边顺序与输入 edges 原序一致（revision 稳定）。
 */
function buildBlocks(run) {
  const blocks = [];
  let i = 0;
  while (i < run.length) {
    const { s, t } = run[i];

    // 1) 连续汇合：后续同目标的边
    let j = i + 1;
    while (j < run.length && run[j].t === t) j++;
    if (j - i > 1) {
      const sources = [];
      for (let k = i; k < j; k++) if (!sources.includes(run[k].s)) sources.push(run[k].s);
      blocks.push({ steps: [sources, [t]] });
      i = j;
      continue;
    }

    // 2) 连续分叉：后续同源的边
    j = i + 1;
    while (j < run.length && run[j].s === s) j++;
    if (j - i > 1) {
      const targets = [];
      for (let k = i; k < j; k++) if (!targets.includes(run[k].t)) targets.push(run[k].t);
      blocks.push({ steps: [[s], targets] });
      i = j;
      continue;
    }

    // 3) 单边
    blocks.push({ steps: [[s], [t]] });
    i++;
  }
  return blocks;
}

/** 相邻块首尾节点集合相同则串成链：a -> b, c + b, c -> d  ⇒  a -> b, c -> d */
function mergeChains(blocks) {
  const out = [];
  for (const b of blocks) {
    const prev = out[out.length - 1];
    if (prev && sameOrder(prev.steps[prev.steps.length - 1], b.steps[0])) {
      prev.steps = prev.steps.concat(b.steps.slice(1));
    } else {
      out.push({ steps: b.steps.map((g) => g.slice()) });
    }
  }
  return out;
}

/** 把标准边表压缩成极简连线行（保持 edges 原序，语义完全等价） */
export function compactEdgeLines(edges) {
  const list = Array.isArray(edges) ? edges : [];
  const lines = [];
  let i = 0;
  while (i < list.length) {
    const label = oneLine(list[i].label);
    const direction = normalizeEdgeDirection(list[i].direction);
    let end = i + 1;
    while (
      end < list.length &&
      oneLine(list[end].label) === label &&
      normalizeEdgeDirection(list[end].direction) === direction
    ) {
      end++;
    }
    const run = [];
    for (let k = i; k < end; k++) run.push({ s: list[k].source, t: list[k].target });
    const blocks = mergeChains(buildBlocks(run));
    const op = edgeOpForDirection(direction);
    for (const b of blocks) {
      let line = b.steps.map((g) => g.join(', ')).join(` ${op} `);
      if (label) line += ` : ${label}`;
      lines.push(line);
    }
    i = end;
  }
  return lines;
}

/**
 * 序列化 { title, desc, nodes, edges } → .arch.md 纯文本
 * 输出确定、规范化、幂等（serialize(parse(x)) 再跑一遍结果完全一致）。
 */
export function serializeArchMd(board) {
  const safe = board && typeof board === 'object' ? board : {};
  const title = oneLine(safe.title) || '未命名方案';
  const desc = oneLine(safe.desc);
  const nodes = normalizeNodes(safe.nodes);
  const ids = nodes.map((n) => n.id);
  const edges = normalizeEdges(safe.edges, ids);

  const out = [`# ${title}`];
  if (desc) out.push(`> ${desc}`);
  out.push('', '## 节点');
  for (const n of nodes) {
    const title = escapeDslBackslashes(n.title);
    const detailLines = n.detail ? n.detail.split('\n') : [];
    let line = `- [${n.id}] ${title}`;
    if (detailLines.length > 0) {
      // 单行与现行格式完全一致；多行首行留在节点行（仍走既有转义），续行走 `  | 续行`
      line += ` | ${escapeDslDetail(detailLines[0])}`;
    } else if (TRAILING_TAG_RE.test(title)) {
      // 标题末尾形似 `#标签` 时补一个空简介分隔符，防止回读时标题里的 `#xxx` 被当成行尾标签
      line += ' |';
    }
    for (const tag of n.tags) line += ` #${tag}`;
    out.push(line);
    for (let i = 1; i < detailLines.length; i += 1) {
      const cont = detailLines[i];
      out.push(cont ? `  | ${cont}` : '  |');
    }
    for (const d of n.details) {
      const dLines = String(d).split('\n');
      out.push(`  - ${dLines[0]}`);
      for (let i = 1; i < dLines.length; i += 1) {
        const cont = dLines[i];
        out.push(cont ? `    | ${cont}` : '    |');
      }
    }
  }
  if (edges.length) {
    out.push('', '## 连线');
    for (const line of compactEdgeLines(edges)) out.push(line);
  }
  return out.join('\n') + '\n';
}

/** 检测一段 .arch.md 文本是否意外混入坐标/布局信息（供测试与守卫使用） */
export function containsLayoutData(mdText) {
  return /"positions"\s*:|"viewport"\s*:|"zoom"\s*:\s*\d|\b(?:x|y)\s*[:=]\s*-?\d/i.test(String(mdText ?? ''));
}
