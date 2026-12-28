/** 方案偏好与切换器的纯函数：初始方案选择优先级、最近打开排序、搜索过滤 */

export const RECENT_BOARD_LIMIT = 30;

function decodePart(value) {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

/**
 * 从 URL query / hash 中解析指定的方案 id。
 * 支持 `?board=<id>`、`?boardId=<id>`、`?id=<id>`、`#board=<id>`、`#board/<id>`、`#boardId=<id>` 与 `#<id>`。
 */
export function parseBoardIdFromLocation(locationLike) {
  if (!locationLike) return null;
  const search = typeof locationLike.search === 'string' ? locationLike.search : '';
  if (search) {
    try {
      const params = new URLSearchParams(search);
      for (const key of ['board', 'boardId', 'id']) {
        const value = params.get(key);
        if (value && value.trim()) return value.trim();
      }
    } catch {
      /* 忽略非法 query */
    }
  }
  const hash = typeof locationLike.hash === 'string' ? locationLike.hash.replace(/^#/, '') : '';
  if (!hash) return null;
  if (hash.startsWith('board/')) {
    const value = decodePart(hash.slice('board/'.length)).trim();
    return value || null;
  }
  if (hash.includes('=')) {
    const clean = hash.startsWith('/') ? hash.slice(1) : hash;
    const eq = clean.indexOf('=');
    const key = clean.slice(0, eq);
    if (key === 'board' || key === 'boardId' || key === 'id') {
      const value = decodePart(clean.slice(eq + 1)).trim();
      return value || null;
    }
    try {
      const params = new URLSearchParams(clean);
      for (const k of ['board', 'boardId', 'id']) {
        const value = params.get(k);
        if (value && value.trim()) return value.trim();
      }
    } catch {
      return null;
    }
    return null;
  }
  if (hash.includes('&')) {
    try {
      const params = new URLSearchParams(hash);
      for (const k of ['board', 'boardId', 'id']) {
        const value = params.get(k);
        if (value && value.trim()) return value.trim();
      }
    } catch {
      /* 忽略 */
    }
    return null;
  }
  const value = decodePart(hash).trim();
  return value || null;
}

/** 规范化服务端/本地 UI 状态，过滤非法条目并去重 */
export function normalizeUiState(raw) {
  const lastBoardId =
    raw && typeof raw.lastBoardId === 'string' && raw.lastBoardId.trim() ? raw.lastBoardId.trim() : null;
  const seen = new Set();
  const recentBoardIds = [];
  if (raw && Array.isArray(raw.recentBoardIds)) {
    for (const item of raw.recentBoardIds) {
      if (typeof item !== 'string') continue;
      const id = item.trim();
      if (!id || seen.has(id)) continue;
      seen.add(id);
      recentBoardIds.push(id);
      if (recentBoardIds.length >= RECENT_BOARD_LIMIT) break;
    }
  }
  return { lastBoardId, recentBoardIds };
}

/**
 * 初始 / 重新加载时选默认方案：
 * URL hash/query（若命中当前列表）→ 服务端 lastBoardId（若命中）→ localStorage（若命中）→ 列表第一张。
 * 已删除的死 ID 会被跳过，由调用方在 loadBoard 成功后立即回写有效 ID。
 */
export function pickInitialBoardId({ boards, urlId, serverState, localId } = {}) {
  const list = Array.isArray(boards) ? boards : [];
  const exists = new Map();
  for (const b of list) {
    if (b && typeof b.id === 'string' && b.id) exists.set(b.id, b);
  }
  const tryId = (id) => (typeof id === 'string' && id && exists.has(id) ? id : null);
  let id = tryId(urlId);
  if (id) return { id, source: 'url' };
  id = tryId(serverState?.lastBoardId);
  if (id) return { id, source: 'server' };
  id = tryId(localId);
  if (id) return { id, source: 'local' };
  const first = list.find((b) => b && typeof b.id === 'string' && b.id);
  return first ? { id: first.id, source: 'first' } : { id: null, source: 'none' };
}

/** 方案切换器排序：当前打开项置顶，其次按最近打开顺序，再按更新时间倒序、标题/id 升序 */
export function sortBoardsForSwitcher(boards, { currentId = null, recentBoardIds = [] } = {}) {
  const list = Array.isArray(boards) ? boards.slice() : [];
  const recentIndex = new Map();
  (Array.isArray(recentBoardIds) ? recentBoardIds : []).forEach((id, index) => {
    if (typeof id === 'string' && id && !recentIndex.has(id)) recentIndex.set(id, index);
  });
  const timeOf = (b) => {
    const t = Date.parse(b?.updatedAt || '');
    return Number.isFinite(t) ? t : 0;
  };
  list.sort((a, b) => {
    if (a?.id === currentId && b?.id !== currentId) return -1;
    if (b?.id === currentId && a?.id !== currentId) return 1;
    const ra = recentIndex.has(a?.id) ? recentIndex.get(a.id) : Number.MAX_SAFE_INTEGER;
    const rb = recentIndex.has(b?.id) ? recentIndex.get(b.id) : Number.MAX_SAFE_INTEGER;
    if (ra !== rb) return ra - rb;
    const ta = timeOf(a);
    const tb = timeOf(b);
    if (ta !== tb) return tb - ta;
    const titleCmp = String(a?.title || '').localeCompare(String(b?.title || ''), 'zh-Hans-CN');
    if (titleCmp !== 0) return titleCmp;
    return String(a?.id || '').localeCompare(String(b?.id || ''));
  });
  return list;
}

/** 按方案标题、ID、描述实时过滤（大小写不敏感，多个关键词按空格分词需全部命中） */
export function filterBoardsForSwitcher(boards, query) {
  const list = Array.isArray(boards) ? boards : [];
  const text = String(query || '').trim().toLowerCase();
  if (!text) return list.slice();
  const tokens = text.split(/\s+/).filter(Boolean);
  return list.filter((b) => {
    const haystack = `${b?.title || ''}\n${b?.id || ''}\n${b?.desc || ''}`.toLowerCase();
    return tokens.every((token) => haystack.includes(token));
  });
}
