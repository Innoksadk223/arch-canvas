import { useEffect, useMemo, useRef, useState } from 'react';
import {
  listBoards,
  getHealth,
  getBoard,
  createBoard as apiCreateBoard,
  updateBoard as apiUpdateBoard,
  deleteBoard as apiDeleteBoard,
  shutdownService,
  getUiState,
  updateUiState,
} from '../api/client.js';
import { serializeDoc, parseArchMd, normalizeDetailText, normalizeEdgeDirection } from '../utils/archDsl.js';
import { estimateTokens } from '../utils/tokens.js';
import {
  parseBoardIdFromLocation,
  pickInitialBoardId,
  normalizeUiState,
  RECENT_BOARD_LIMIT,
} from '../utils/boardPrefs.js';
import { FIT_PADDING } from '../utils/viewport.js';
import { copyText } from '../utils/dom.js';
import { normalizeBend } from '../utils/edgeGeometry.js';
import { setEdgeDirectionInList, reverseEdgeInList } from '../utils/edgeDirection.js';
import {
  settleNewNodePlacement,
  computeGentlePan,
  computeCanvasSafeRect,
  safeRectCenterToFlow,
  unionRects,
  rectForNode,
} from '../utils/nodePlacement.js';
import {
  planBatchNodeColor,
  planBatchNodeForm,
  computeBatchAlignment,
} from '../utils/batchOps.js';
import {
  REPULSION_GAP,
  REPULSION_RANGE,
  computeRectsOverlap,
  applyDragRepulsion,
  previewCardDrag,
  resolveCardOverlaps,
  settleDragRelease,
} from '../utils/cardRepulsion.js';
import {
  DEFAULT_DIR,
  isFinitePos,
  clonePositions,
  cloneNodes,
  cloneEdges,
  cloneEdgeBends,
  prunePositions,
  pruneEdgeBends,
  findNextNodeId,
  createNode,
  sameNodeContent,
  computeDagreLayout,
  computeTidyLayout,
  reconcilePositions,
  fillMissingPositions,
  normalizeConnection,
  estimateNodeSize,
  nodeSizesMap,
} from '../utils/graph.js';
import {
  isFormTag,
  isColorTag,
  isColumnTag,
  setDetailColumns,
  setFormMarker,
  setCardColor,
  validateTagInput,
  CARD_FORMS,
  checkTask,
  resolveCard,
  withTaskDetails,
  parseCompareColumns,
  formatCompareDetails,
  swapCompareColumns as swapCompareColumnsPure,
  addCompareItem as addCompareItemPure,
  updateCompareItem as updateCompareItemPure,
  removeCompareItem as removeCompareItemPure,
  setCompareTitles as setCompareTitlesPure,
} from '../utils/cardTypes.js';
import { useSse } from './useSse.js';
import {
  afterViewportSave,
  sameSelection,
  sameValueList,
  samePositionMap,
  sameEdgeBends,
  sanitizeSelectionForDoc as sanitizeSelectionAfterDoc,
  applyPositionChanges as applyPositionChangesPure,
} from '../utils/stateDiff.js';

const STORAGE_KEYS = {
  board: 'arch-canvas:last-board',
  theme: 'arch-canvas:theme',
  dir: 'arch-canvas:layout-dir',
};
const THEME_KEYS = ['atelier', 'aluminum', 'nocturne'];

const EMPTY_DOC = Object.freeze({
  id: null,
  title: '',
  desc: '',
  nodes: [],
  edges: [],
  revision: '',
  updatedAt: '',
  archMd: '',
});

function getClientId() {
  try {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  } catch {
    /* 忽略并走降级 */
  }
  return `c-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

function readStorage(key) {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeStorage(key, value) {
  try {
    if (value === null || value === undefined) window.localStorage.removeItem(key);
    else window.localStorage.setItem(key, value);
  } catch {
    /* 本地存储不可用时忽略 */
  }
}

function readSavedBoardId() {
  return readStorage(STORAGE_KEYS.board);
}

function initialTheme() {
  const v = readStorage(STORAGE_KEYS.theme);
  return THEME_KEYS.includes(v) ? v : 'atelier';
}

function initialDir() {
  const v = readStorage(STORAGE_KEYS.dir);
  return v === 'TB' ? 'TB' : DEFAULT_DIR;
}

/** 清理单飞保存的定时器；resetSavePending 同时丢弃尚未发送的三类保存标记 */
function clearSaveTimer(s) {
  if (s.timer) {
    clearTimeout(s.timer);
    s.timer = null;
    s.timerDue = 0;
  }
}

function resetSavePending(s) {
  s.semantic = false;
  s.positions = false;
  s.viewport = null;
}

/** 用服务端返回的方案构造文档、坐标、选区、列表摘要与弯折（加载/外部同步/源码保存共用） */
function buildBoardSyncState({ board, prevDoc, prevPositions, prevSelection, prevBoards, direction }) {
  const prevIdSet = new Set(prevDoc.nodes.map((n) => n.id));
  const serverPos = board.layout?.positions || {};
  const partial = {};
  for (const n of board.nodes) {
    const sp = serverPos[n.id];
    if (isFinitePos(sp)) partial[n.id] = { x: Math.round(sp.x), y: Math.round(sp.y) };
    else if (prevIdSet.has(n.id) && isFinitePos(prevPositions[n.id])) {
      partial[n.id] = { x: Math.round(prevPositions[n.id].x), y: Math.round(prevPositions[n.id].y) };
    }
  }
  const { positions: nextPositions, changed: filled } = fillMissingPositions(
    board.nodes,
    board.edges,
    partial,
    direction,
  );
  const prevMap = new Map(prevDoc.nodes.map((n) => [n.id, n]));
  const changedIds = [];
  for (const n of board.nodes) {
    const p = prevMap.get(n.id);
    if (!p || !sameNodeContent(p, n)) changedIds.push(n.id);
  }
  const nextDoc = {
    id: board.id,
    title: board.title,
    desc: board.desc,
    nodes: cloneNodes(board.nodes),
    edges: cloneEdges(board.edges),
    revision: board.revision,
    updatedAt: board.updatedAt,
    archMd: board.archMd,
  };
  const nextEdgeBends = pruneEdgeBends(cloneEdgeBends(board.layout?.edgeBends), nextDoc.edges);
  const nextSel = sanitizeSelectionAfterDoc(nextDoc, prevSelection);
  const nextBoards = prevBoards.map((b) =>
    b.id === board.id
      ? {
          ...b,
          title: board.title,
          desc: board.desc,
          nodeCount: board.nodes.length,
          edgeCount: board.edges.length,
          revision: board.revision,
          updatedAt: board.updatedAt,
        }
      : b,
  );
  return { nextDoc, nextPositions, nextEdgeBends, nextSel, nextBoards, prevMap, changedIds, filled };
}

function sameIdSet(a, b) {
  if (a === b) return true;
  if (!a || !b || a.size !== b.size) return false;
  for (const id of a) if (!b.has(id)) return false;
  return true;
}

function roundPositionMap(raw, nodes) {
  const ids = new Set((nodes || []).map((n) => n.id));
  const out = {};
  for (const [id, p] of Object.entries(raw || {})) {
    if (!ids.has(id) || !isFinitePos(p)) continue;
    out[id] = { x: Math.round(p.x * 100) / 100, y: Math.round(p.y * 100) / 100 };
  }
  return out;
}

/** 调用磁斥重叠求解并兜底复算，返回严格满足 gap 的坐标表（不修改入参） */
function resolveZeroOverlap(positions, sizes, options = {}) {
  const gap = Number.isFinite(options.gap) ? options.gap : REPULSION_GAP;
  const { gap: _g, ...rest } = options || {};
  let current = positions || {};
  let res = resolveCardOverlaps(current, sizes, { ...rest, gap }) || {};
  let out = res.positions || current;
  let movedIds = Array.isArray(res.movedIds) ? res.movedIds.slice() : [];
  let remaining = Array.isArray(res.remainingOverlaps)
    ? res.remainingOverlaps
    : computeRectsOverlap(out, sizes, gap);
  for (let extra = 0; extra < 2 && remaining.length > 0; extra += 1) {
    res = resolveCardOverlaps(out, sizes, { ...rest, gap, maxIterations: 600 }) || {};
    out = res.positions || out;
    if (Array.isArray(res.movedIds)) {
      for (const id of res.movedIds) if (!movedIds.includes(id)) movedIds.push(id);
    }
    remaining = Array.isArray(res.remainingOverlaps)
      ? res.remainingOverlaps
      : computeRectsOverlap(out, sizes, gap);
  }
  return { positions: out, movedIds, remainingOverlaps: remaining };
}

/** 画布状态与持久化中心：乐观更新、单飞保存队列、失败回滚、撤销重做、SSE 热同步 */
export function useBoardStore() {
  // ---------- 基础界面状态 ----------
  const [boards, setBoards] = useState([]);
  const [recentBoardIds, setRecentBoardIds] = useState([]);
  const [listLoaded, setListLoaded] = useState(false);
  const [currentId, setCurrentId] = useState(null);
  const [doc, setDoc] = useState(EMPTY_DOC);
  const [positions, setPositions] = useState({});
  const [edgeBends, setEdgeBends] = useState({});
  const [selection, setSelection] = useState(null);
  const [multiSelection, setMultiSelectionState] = useState([]);
  const [layoutSettling, setLayoutSettling] = useState(false);
  const [repellingIds, setRepellingIds] = useState(() => new Set());
  const [resistingIds, setResistingIds] = useState(() => new Set());
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [drawerTab, setDrawerTab] = useState('inspect');
  const [saving, setSaving] = useState('idle'); // idle | saving | saved | error | viewport-error
  const [externalPending, setExternalPendingState] = useState(false);
  const [lastSyncedAt, setLastSyncedAt] = useState(null);
  const [toasts, setToasts] = useState([]);
  const [dialog, setDialog] = useState(null);
  const [theme, setThemeState] = useState(initialTheme);
  const [layoutDir, setLayoutDir] = useState(initialDir);
  // 画布交互模式：选取 select（默认）/ 框选 marquee / 移动 pan（防误触抓手）
  const [canvasMode, setCanvasModeState] = useState('select');
  const [spacePanning, setSpacePanningState] = useState(false);
  const [boardsDir, setBoardsDir] = useState('');
  const [editingEdgeId, setEditingEdgeId] = useState(null);
  const [inspectorFocus, setInspectorFocus] = useState(null);
  const [sourceDraft, setSourceDraftRaw] = useState(null); // null = 与画布一致
  const [sourceSaving, setSourceSaving] = useState(false);
  const [highlightIds, setHighlightIds] = useState(() => new Set());
  const [viewportTarget, setViewportTarget] = useState(null);
  const [fitRequest, setFitRequest] = useState({ nonce: 0, options: null });
  const [loadingBoard, setLoadingBoard] = useState(true);
  const [loadError, setLoadError] = useState(null); // null | { boardId, message }：读取方案失败并等待重试
  const [shutdownState, setShutdownState] = useState('idle'); // idle | saving | stopping | closing | closed
  const [, setHistoryVersion] = useState(0);

  // ---------- 引用（异步回调里始终读取最新值） ----------
  const liveRef = useRef({
    doc: EMPTY_DOC,
    positions: {},
    edgeBends: {},
    selection: null,
    multiSelection: [],
    boards: [],
    currentId: null,
    drawerOpen: false,
    drawerTab: 'inspect',
    editingEdgeId: null,
    canvasMode: 'select',
    spacePanning: false,
    sourceDraft: null,
    saving: 'idle',
    liveArchMd: '',
  });
  const aliveRef = useRef(true);
  const clientIdRef = useRef(getClientId());
  const layoutDirRef = useRef(layoutDir);
  layoutDirRef.current = layoutDir;
  const listLoadedRef = useRef(false);
  listLoadedRef.current = listLoaded;
  const loadErrorRef = useRef(null);
  loadErrorRef.current = loadError;
  const savingRef = useRef('idle');
  const healthInFlightRef = useRef(false);

  const canvasApiRef = useRef(null);
  const saveRef = useRef({ timer: null, timerDue: 0, semantic: false, positions: false, viewport: null, running: null, disposed: false, failureSeq: 0, lastError: null });
  const confirmedRef = useRef(null);
  const pendingExternalRef = useRef(null);
  const externalNoticeRef = useRef(false);
  const syncLoopRef = useRef(null);
  const switchingRef = useRef(false);
  const inlineEditingRef = useRef(0);
  const sourceDirtyRef = useRef(false);
  const dragBaselineRef = useRef(null);
  const draggingRef = useRef(false);
  const dragIdsRef = useRef([]);
  const bendBaselineRef = useRef(null);
  const bendingRef = useRef(false);
  const helloSeenRef = useRef(false);
  const lastSavedViewportRef = useRef(null);
  const boardsRefreshTimerRef = useRef(null);
  const highlightTimerRef = useRef(null);
  const viewportSeqRef = useRef(0);
  const fitSeqRef = useRef(0);
  const historyRef = useRef({ past: [], future: [], lastCoalesce: null, coalesceAt: 0 });
  const toastSeqRef = useRef(0);
  const toastTimersRef = useRef(new Map());
  const shutdownStateRef = useRef('idle');
  const shutdownTimerRef = useRef(null);
  const serverUiStateRef = useRef({ lastBoardId: null, recentBoardIds: [] });
  const uiStateWriteRef = useRef(Promise.resolve());
  const lastPersistedBoardIdRef = useRef(null);
  const pendingPlacementRef = useRef(new Map());
  const initialMeasureRef = useRef(null);
  const repellingRef = useRef(new Set());
  const resistingRef = useRef(new Set());
  const repulsionFeedbackTimerRef = useRef(null);
  const followSeqRef = useRef(0);
  const layoutSettleTimerRef = useRef(null);

  // ---------- 派生值 ----------
  const liveArchMd = useMemo(
    () => serializeDoc({ title: doc.title, desc: doc.desc, nodes: doc.nodes, edges: doc.edges }),
    [doc.title, doc.desc, doc.nodes, doc.edges],
  );
  const tokenEstimate = useMemo(() => estimateTokens(liveArchMd), [liveArchMd]);
  // 当前方案的真实保存位置：由 /api/health 返回的 boardsDir 拼出，不硬编码目录
  const saveLocation = useMemo(() => {
    const dir = String(boardsDir || '').trim();
    if (!dir) return '';
    if (!doc.id) return dir;
    const sep = dir.includes('\\') && !dir.includes('/') ? '\\' : '/';
    const base = dir.replace(/[\\/]+$/, '');
    return `${base}${sep}${doc.id}.arch.md`;
  }, [boardsDir, doc.id]);
  const saveLocationRef = useRef('');
  saveLocationRef.current = saveLocation;

  // 每次渲染把最新状态镜像进 liveRef（同步方法会即时更新 liveRef，避免连续操作读到旧值）
  liveRef.current = {
    ...liveRef.current,
    doc,
    positions,
    edgeBends,
    selection,
    multiSelection,
    boards,
    currentId,
    drawerOpen,
    drawerTab,
    editingEdgeId,
    canvasMode,
    spacePanning,
    sourceDraft,
    saving,
    liveArchMd,
  };
  sourceDirtyRef.current = sourceDraft !== null && sourceDraft !== liveArchMd;

  const selectedNode = selection?.type === 'node' ? doc.nodes.find((n) => n.id === selection.id) || null : null;
  const selectedEdge = selection?.type === 'edge' ? doc.edges.find((e) => e.id === selection.id) || null : null;
  const canUndo = historyRef.current.past.length > 0;
  const canRedo = historyRef.current.future.length > 0;
  const effectiveMode = spacePanning ? 'pan' : canvasMode;
  const isPanMode = effectiveMode === 'pan';
  const sourceDirty = sourceDirtyRef.current;

  // ---------- 主题 / 排版方向 ----------
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    writeStorage(STORAGE_KEYS.theme, theme);
  }, [theme]);

  function setTheme(next) {
    if (THEME_KEYS.includes(next)) setThemeState(next);
  }

  function changeLayoutDir(next) {
    const dir = next === 'TB' ? 'TB' : 'LR';
    layoutDirRef.current = dir;
    setLayoutDir(dir);
    writeStorage(STORAGE_KEYS.dir, dir);
  }

  // ---------- 选取 / 移动模式 ----------
  /** 切换画布模式：'select' 选取（默认） / 'marquee' 框选 / 'pan' 移动（防误触抓手）；不持久化 */
  function setCanvasMode(mode) {
    const next = mode === 'pan' ? 'pan' : mode === 'marquee' ? 'marquee' : 'select';
    if (liveRef.current.canvasMode === next) return false;
    syncState({ canvasMode: next });
    return true;
  }

  /** 空格临时抓手：按住 Space 期间切到移动模式，松开/失焦自动复位 */
  function setSpacePanning(active) {
    const next = Boolean(active);
    if (liveRef.current.spacePanning === next) return false;
    syncState({ spacePanning: next });
    return true;
  }

  // ---------- 提示气泡 ----------
  function dismissToast(id) {
    const timer = toastTimersRef.current.get(id);
    if (timer) {
      clearTimeout(timer);
      toastTimersRef.current.delete(id);
    }
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }

  function pushToast(kind, text, duration = 3200) {
    const id = ++toastSeqRef.current;
    setToasts((prev) => [...prev.slice(-3), { id, kind, text }]);
    const timer = setTimeout(() => {
      toastTimersRef.current.delete(id);
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, duration);
    toastTimersRef.current.set(id, timer);
    return id;
  }

  /** 磁斥反馈类名：被推开的卡短暂挂 is-repelling 走阻尼过渡，受力拖动卡短暂挂 is-resisting */
  function setRepulsionFeedback(pushedIds = [], resisting = []) {
    const nextP = new Set((pushedIds || []).filter(Boolean));
    const nextR = new Set((resisting || []).filter(Boolean));
    if (!sameIdSet(repellingRef.current, nextP)) {
      repellingRef.current = nextP;
      if (aliveRef.current) setRepellingIds(nextP);
    }
    if (!sameIdSet(resistingRef.current, nextR)) {
      resistingRef.current = nextR;
      if (aliveRef.current) setResistingIds(nextR);
    }
    if (!nextP.size && !nextR.size) return;
    if (repulsionFeedbackTimerRef.current) clearTimeout(repulsionFeedbackTimerRef.current);
    repulsionFeedbackTimerRef.current = setTimeout(() => {
      repulsionFeedbackTimerRef.current = null;
      repellingRef.current = new Set();
      resistingRef.current = new Set();
      if (aliveRef.current) {
        setRepellingIds(new Set());
        setResistingIds(new Set());
      }
    }, 320);
  }

  function clearRepulsionFeedback() {
    if (repulsionFeedbackTimerRef.current) {
      clearTimeout(repulsionFeedbackTimerRef.current);
      repulsionFeedbackTimerRef.current = null;
    }
    if (repellingRef.current.size) {
      repellingRef.current = new Set();
      if (aliveRef.current) setRepellingIds(new Set());
    }
    if (resistingRef.current.size) {
      resistingRef.current = new Set();
      if (aliveRef.current) setResistingIds(new Set());
    }
  }

  // ---------- 统一状态同步（同步更新 ref + React 状态） ----------
  function syncState(patch) {
    const prev = liveRef.current;
    liveRef.current = { ...prev, ...patch };
    if ('doc' in patch && patch.doc !== prev.doc) setDoc(patch.doc);
    if ('positions' in patch && patch.positions !== prev.positions) setPositions(patch.positions);
    if ('edgeBends' in patch && patch.edgeBends !== prev.edgeBends) setEdgeBends(patch.edgeBends);
    if ('selection' in patch && !sameSelection(prev.selection, patch.selection)) setSelection(patch.selection);
    if ('multiSelection' in patch) {
      const next = Array.isArray(patch.multiSelection) ? patch.multiSelection : [];
      if (!sameValueList(prev.multiSelection, next)) setMultiSelectionState(next);
    }
    if ('boards' in patch && patch.boards !== prev.boards) setBoards(patch.boards);
    if ('currentId' in patch && patch.currentId !== prev.currentId) setCurrentId(patch.currentId);
    if ('editingEdgeId' in patch && patch.editingEdgeId !== prev.editingEdgeId) setEditingEdgeId(patch.editingEdgeId);
    if ('canvasMode' in patch && patch.canvasMode !== prev.canvasMode) setCanvasModeState(patch.canvasMode);
    if ('spacePanning' in patch && patch.spacePanning !== prev.spacePanning) setSpacePanningState(patch.spacePanning);
    if ('sourceDraft' in patch && patch.sourceDraft !== prev.sourceDraft) setSourceDraftRaw(patch.sourceDraft);
    if ('drawerOpen' in patch && patch.drawerOpen !== prev.drawerOpen) setDrawerOpen(patch.drawerOpen);
    if ('drawerTab' in patch && patch.drawerTab !== prev.drawerTab) setDrawerTab(patch.drawerTab);
    if ('saving' in patch) {
      savingRef.current = patch.saving;
      if (patch.saving !== prev.saving) setSaving(patch.saving);
    }
  }

  /** 按 id 更新方案列表摘要项（仅目标项生成新对象） */
  function patchBoardSummary(boards, id, patch) {
    return boards.map((b) => (b.id === id ? { ...b, ...patch } : b));
  }

  /** 记录服务端已确认快照（保存成功/回滚对齐共用） */
  function setConfirmed(snap) {
    confirmedRef.current = {
      boardId: snap.boardId,
      title: snap.title,
      desc: snap.desc,
      nodes: cloneNodes(snap.nodes),
      edges: cloneEdges(snap.edges),
      positions: clonePositions(snap.positions),
      edgeBends: cloneEdgeBends(snap.edgeBends),
    };
  }

  function confirmBoardSnapshot(record, positions, edgeBends, boardId = record.id) {
    setConfirmed({
      boardId,
      title: record.title,
      desc: record.desc,
      nodes: record.nodes,
      edges: record.edges,
      positions,
      edgeBends,
    });
  }

  // ---------- 上次打开的方案：localStorage + 服务端 UI 状态双保险 ----------
  function applyUiStateSnapshot(next) {
    const normalized = normalizeUiState(next);
    serverUiStateRef.current = normalized;
    if (aliveRef.current) setRecentBoardIds((prev) => (sameValueList(prev, normalized.recentBoardIds) ? prev : normalized.recentBoardIds));
    return normalized;
  }

  /**
   * 统一的「上次打开方案」写入点：同步写 localStorage，并按队列上报服务端，
   * 保证快速切换时请求顺序与用户操作顺序一致；服务端暂不可用时仍保留本地兜底。
   */
  function persistLastBoard(id) {
    const normalized = typeof id === 'string' && id ? id : null;
    writeStorage(STORAGE_KEYS.board, normalized);
    lastPersistedBoardIdRef.current = normalized;
    if (normalized) {
      const prev = serverUiStateRef.current;
      const recent = [normalized, ...(prev.recentBoardIds || []).filter((x) => x !== normalized)].slice(
        0,
        RECENT_BOARD_LIMIT,
      );
      serverUiStateRef.current = { lastBoardId: normalized, recentBoardIds: recent };
      if (aliveRef.current) setRecentBoardIds((prev) => (sameValueList(prev, recent) ? prev : recent));
    }
    const task = async () => {
      try {
        const next = await updateUiState({ lastBoardId: normalized });
        if (!aliveRef.current) return;
        // 仅当本次仍是最后一次写入意图时才用服务端应答覆盖本地顺序，避免旧响应回滚新选择
        if (lastPersistedBoardIdRef.current === normalized) applyUiStateSnapshot(next);
      } catch {
        /* 服务端 UI 状态暂不可用时保留 localStorage 兜底，下次加载再对齐 */
      }
    };
    uiStateWriteRef.current = uiStateWriteRef.current.then(task, task);
    return uiStateWriteRef.current;
  }

  // ---------- 历史栈（撤销 / 重做） ----------
  function bumpHistory() {
    setHistoryVersion((v) => v + 1);
  }

  function resetHistory() {
    historyRef.current = { past: [], future: [], lastCoalesce: null, coalesceAt: 0 };
    bumpHistory();
  }

  function snapshotNow() {
    const lr = liveRef.current;
    return {
      title: lr.doc.title,
      desc: lr.doc.desc,
      nodes: cloneNodes(lr.doc.nodes),
      edges: cloneEdges(lr.doc.edges),
      positions: prunePositions(lr.positions, lr.doc.nodes),
      edgeBends: pruneEdgeBends(lr.edgeBends, lr.doc.edges),
    };
  }

  function pushPast(snapshot, coalesceKey = null) {
    const h = historyRef.current;
    const now = Date.now();
    if (coalesceKey && h.lastCoalesce === coalesceKey && now - h.coalesceAt < 900 && h.past.length > 0) {
      const hadFuture = h.future.length > 0;
      h.coalesceAt = now;
      h.future = [];
      if (hadFuture) bumpHistory();
      return;
    }
    h.past.push(snapshot);
    if (h.past.length > 60) h.past.shift();
    h.future = [];
    h.lastCoalesce = coalesceKey || null;
    h.coalesceAt = now;
    bumpHistory();
  }

  function applyHistorySnapshot(snap) {
    const lr = liveRef.current;
    const nextDoc = {
      ...lr.doc,
      title: snap.title,
      desc: snap.desc,
      nodes: cloneNodes(snap.nodes),
      edges: cloneEdges(snap.edges),
    };
    const nextPositions = prunePositions(clonePositions(snap.positions), nextDoc.nodes);
    const nextEdgeBends = pruneEdgeBends(cloneEdgeBends(snap.edgeBends), nextDoc.edges);
    const nextSel = sanitizeSelectionAfterDoc(nextDoc, lr.selection);
    const nextMulti = lr.multiSelection.filter((id) => nextDoc.nodes.some((n) => n.id === id));
    syncState({
      doc: nextDoc,
      positions: nextPositions,
      edgeBends: nextEdgeBends,
      selection: nextSel,
      multiSelection: nextMulti.length >= 2 ? nextMulti : [],
      editingEdgeId: null,
      sourceDraft: null,
    });
    scheduleSave({ semantic: true, delay: 80 });
  }

  function undo() {
    const h = historyRef.current;
    const lr = liveRef.current;
    if (draggingRef.current || !lr.doc.id || !h.past.length) return false;
    const snap = h.past.pop();
    h.future.push(snapshotNow());
    h.lastCoalesce = null;
    bumpHistory();
    applyHistorySnapshot(snap);
    return true;
  }

  function redo() {
    const h = historyRef.current;
    const lr = liveRef.current;
    if (draggingRef.current || !lr.doc.id || !h.future.length) return false;
    const snap = h.future.pop();
    h.past.push(snapshotNow());
    h.lastCoalesce = null;
    bumpHistory();
    applyHistorySnapshot(snap);
    return true;
  }

  // ---------- 保存队列：乐观更新 + 单飞 PUT + 失败回滚 ----------
  function scheduleSave(opts = {}) {
    const s = saveRef.current;
    if (s.disposed || !liveRef.current.doc.id) return;
    if (opts.semantic) s.semantic = true;
    if (opts.positions) s.positions = true;
    if (opts.viewport) s.viewport = opts.viewport;
    if (s.running) return; // 当前保存结束后循环会继续消费新标记
    const defaultDelay = opts.viewport && !opts.semantic && !opts.positions ? 700 : 280;
    const delay = Math.max(0, opts.delay ?? defaultDelay);
    const due = Date.now() + delay;
    if (s.timer) {
      if (due >= s.timerDue) return; // 已有更早的闹钟
      clearTimeout(s.timer);
    }
    s.timerDue = due;
    s.timer = setTimeout(() => {
      s.timer = null;
      s.timerDue = 0;
      void runSaveLoop();
    }, delay);
  }

  function onSaveSuccess(kind, sent, board) {
    const boardId = sent.boardId;
    const lr = liveRef.current;
    if (Array.isArray(lr.boards) && lr.boards.length) {
      const nextBoards = patchBoardSummary(lr.boards, boardId, {
        title: board.title,
        desc: board.desc,
        ...(Array.isArray(board.nodes) ? { nodeCount: board.nodes.length } : {}),
        ...(Array.isArray(board.edges) ? { edgeCount: board.edges.length } : {}),
        revision: board.revision,
        updatedAt: board.updatedAt,
      });
      syncState({ boards: nextBoards });
    }
    if (kind === 'semantic' || kind === 'positions') {
      confirmBoardSnapshot(
        board,
        board.layout?.positions || sent.positions,
        pruneEdgeBends(board.layout?.edgeBends || sent.edgeBends || {}, board.edges),
        boardId,
      );
    } else if (kind === 'viewport') {
      lastSavedViewportRef.current = sent.viewport;
    }
    if (liveRef.current.doc.id === boardId) {
      const cur = liveRef.current.doc;
      const sameContent =
        serializeDoc({ title: board.title, desc: board.desc, nodes: board.nodes, edges: board.edges }) ===
        serializeDoc({ title: cur.title, desc: cur.desc, nodes: cur.nodes, edges: cur.edges });
      // 坐标/视角保存不回传语义内容：若服务端已有外部语义更新，不能把它的 revision 当成本地已同步，
      // 否则拖拽结束后延迟应用的外部同步会被误判为“自己已覆盖”而丢掉。
      if (sameContent || kind === 'semantic') {
        syncState({
          doc: { ...cur, revision: board.revision, updatedAt: board.updatedAt, archMd: board.archMd },
        });
      }
    }
  }

  function onSaveFailure(kind, sent, err) {
    const s = saveRef.current;
    const lr = liveRef.current;
    const conf = confirmedRef.current;
    const message = err && err.message ? err.message : '未知错误';
    s.failureSeq += 1;
    s.lastError = message;
    const sameBoard = lr.doc.id === sent.boardId;
    const sameConf = Boolean(conf && conf.boardId === sent.boardId);

    if (kind === 'semantic') {
      // 语义保存失败：文档、坐标以及请求发出后排队的新语义变更一并回滚到上次已确认快照，明确提示
      clearSaveTimer(s);
      s.semantic = false;
      s.positions = false;
      if (sameBoard && sameConf) {
        const nextDoc = {
          ...lr.doc,
          title: conf.title,
          desc: conf.desc,
          nodes: cloneNodes(conf.nodes),
          edges: cloneEdges(conf.edges),
        };
        const nextPositions = prunePositions(clonePositions(conf.positions), nextDoc.nodes);
        const nextEdgeBends = pruneEdgeBends(cloneEdgeBends(conf.edgeBends), nextDoc.edges);
        const nextSel = sanitizeSelectionAfterDoc(nextDoc, lr.selection);
        const nextBoards = patchBoardSummary(lr.boards, sent.boardId, { title: conf.title, desc: conf.desc });
        syncState({
          doc: nextDoc,
          positions: nextPositions,
          edgeBends: nextEdgeBends,
          selection: nextSel,
          boards: nextBoards,
          editingEdgeId: null,
          sourceDraft: null,
          saving: 'error',
        });
        resetHistory();
        pushToast('error', `保存失败，已回滚到上次同步内容：${message}`, 5600);
      } else {
        if (sameBoard) syncState({ saving: 'error' });
        pushToast('error', `保存失败：${message}`, 5000);
      }
      setTimeout(() => maybeApplyPendingExternal(), 0);
      return { continueLoop: false };
    }

    if (kind === 'positions') {
      // 坐标保存失败：只回滚坐标本身，绝不清空请求发出后新增的语义保存队列。
      // 已确认快照里的节点恢复上次确认坐标；之后新增的节点保留自己的本地坐标，
      // 由继续进行的语义保存连同节点与连线一起落盘。
      s.positions = false;
      const continueSemantic = Boolean(s.semantic);
      if (sameBoard && sameConf) {
        const nextPositions = {};
        for (const n of lr.doc.nodes) {
          const confirmedPos = conf.positions ? conf.positions[n.id] : null;
          const localPos = lr.positions ? lr.positions[n.id] : null;
          if (isFinitePos(confirmedPos)) {
            nextPositions[n.id] = { x: Math.round(confirmedPos.x), y: Math.round(confirmedPos.y) };
          } else if (isFinitePos(localPos)) {
            nextPositions[n.id] = { x: Math.round(localPos.x), y: Math.round(localPos.y) };
          }
        }
        const nextEdgeBends = pruneEdgeBends(cloneEdgeBends(conf.edgeBends), lr.doc.edges);
        syncState({
          positions: nextPositions,
          edgeBends: nextEdgeBends,
          saving: continueSemantic ? 'saving' : 'error',
        });
        if (continueSemantic) {
          pushToast('warning', `坐标保存失败，已恢复上次位置；后续新增修改将继续保存：${message}`, 4600);
        } else {
          pushToast('error', `坐标保存失败，已恢复上次位置：${message}`, 5200);
        }
        setTimeout(() => maybeApplyPendingExternal(), 0);
        return { continueLoop: continueSemantic };
      }
      if (sameBoard) {
        if (!continueSemantic) syncState({ saving: 'error' });
        pushToast('error', `坐标保存失败：${message}`, 5000);
        return { continueLoop: continueSemantic };
      }
      pushToast('error', `保存失败：${message}`, 5000);
      return { continueLoop: false };
    }

    // 视角等独立布局项失败：不影响语义/坐标队列；同步状态在 catch 中单独标记
    pushToast('warning', `视角位置保存失败：${message}`, 3200);
    return { continueLoop: false };
  }

  function runSaveLoop() {
    const s = saveRef.current;
    if (s.running) return s.running;
    clearSaveTimer(s);
    let stoppedByFailure = false;
    const loop = (async () => {
      while (!s.disposed) {
        const lr = liveRef.current;
        const boardId = lr.doc.id;
        if (!boardId) {
          resetSavePending(s);
          break;
        }
        // 上一次操作的延迟保存可能在下一次拖动中触发。松手前只保存起拖时的位置。
        const positions = dragBaselineRef.current?.positions || lr.positions;
        if (s.semantic) {
          s.semantic = false;
          s.positions = false;
          const sent = {
            boardId,
            title: String(lr.doc.title || '').trim() || '未命名方案',
            desc: lr.doc.desc,
            nodes: cloneNodes(lr.doc.nodes),
            edges: cloneEdges(lr.doc.edges),
            positions: prunePositions(positions, lr.doc.nodes),
            edgeBends: pruneEdgeBends(lr.edgeBends, lr.doc.edges),
          };
          syncState({ saving: 'saving' });
          try {
            const board = await apiUpdateBoard(boardId, {
              title: sent.title,
              desc: sent.desc,
              nodes: sent.nodes,
              edges: sent.edges,
              layout: { positions: sent.positions, edgeBends: sent.edgeBends },
              clientId: clientIdRef.current,
            });
            onSaveSuccess('semantic', sent, board);
          } catch (err) {
            const res = onSaveFailure('semantic', sent, err);
            if (!res.continueLoop) {
              stoppedByFailure = true;
              break;
            }
          }
        } else if (s.positions) {
          s.positions = false;
          const sent = {
            boardId,
            positions: prunePositions(positions, lr.doc.nodes),
            edgeBends: pruneEdgeBends(lr.edgeBends, lr.doc.edges),
          };
          syncState({ saving: 'saving' });
          try {
            const board = await apiUpdateBoard(boardId, {
              layout: { positions: sent.positions, edgeBends: sent.edgeBends },
              clientId: clientIdRef.current,
            });
            onSaveSuccess('positions', sent, board);
          } catch (err) {
            const res = onSaveFailure('positions', sent, err);
            if (!res.continueLoop) {
              stoppedByFailure = true;
              break;
            }
            // 坐标失败已回滚坐标，但请求期间新增的语义修改保留在 s.semantic 中：
            // 继续下一轮语义保存，在成功前不把状态置为“已同步”。
          }
        } else if (s.viewport) {
          const vp = s.viewport;
          s.viewport = null;
          // 平移和缩放只记住视角，不切换文件同步文案或重播成功动画。
          const finishViewport = (ok) => {
            if (liveRef.current.doc.id !== boardId) return;
            const saving = afterViewportSave(savingRef.current, ok);
            if (saving !== savingRef.current) syncState({ saving });
          };
          try {
            const board = await apiUpdateBoard(boardId, {
              layout: { viewport: vp },
              clientId: clientIdRef.current,
            });
            onSaveSuccess('viewport', { boardId, viewport: vp }, board);
            finishViewport(true);
          } catch (err) {
            // 视角失败不回滚画布，但同步状态如实标为失败，待后续成功保存再恢复
            lastSavedViewportRef.current = null;
            finishViewport(false);
            pushToast('warning', `视角位置保存失败：${err.message}`, 3200);
          }
        } else {
          break;
        }
      }
    })();

    s.running = loop;
    loop
      .catch((err) => {
        stoppedByFailure = true;
        s.failureSeq += 1;
        s.lastError = err && err.message ? err.message : '保存异常';
        if (savingRef.current === 'saving') syncState({ saving: 'error' });
      })
      .finally(() => {
        s.running = null;
        if (s.disposed) return;
        const pending = s.semantic || s.positions || s.viewport;
        if (pending && !s.timer) {
          s.timer = setTimeout(() => {
            s.timer = null;
            s.timerDue = 0;
            void runSaveLoop();
          }, 60);
          s.timerDue = Date.now() + 60;
        }
        if (!stoppedByFailure && !pending) {
          if (savingRef.current === 'saving') {
            syncState({ saving: 'saved' });
            if (aliveRef.current) setLastSyncedAt(Date.now());
          }
        }
        setTimeout(() => maybeApplyPendingExternal(), 0);
      });
    return loop;
  }

  async function flushSave() {
    const s = saveRef.current;
    clearSaveTimer(s);
    const failureSeqBefore = s.failureSeq;
    for (let i = 0; i < 4; i += 1) {
      if (s.running) {
        try {
          await s.running;
        } catch {
          /* 已在循环内处理 */
        }
      } else if (s.semantic || s.positions || s.viewport) {
        try {
          await runSaveLoop();
        } catch {
          /* 已在循环内处理 */
        }
      } else {
        break;
      }
    }
    if (s.failureSeq > failureSeqBefore) {
      return { ok: false, error: s.lastError || '保存失败' };
    }
    if (s.running || s.semantic || s.positions || s.viewport) {
      return { ok: false, error: '保存尚未完成，请稍后重试' };
    }
    return { ok: true };
  }

  // ---------- 关闭本地服务：先保存未落盘修改，再请求服务退出，最后尝试关闭页面 ----------
  function applyShutdownState(next) {
    shutdownStateRef.current = next;
    if (aliveRef.current) setShutdownState(next);
  }

  async function confirmShutdown() {
    if (shutdownStateRef.current !== 'idle') return false;
    applyShutdownState('saving');
    let saved;
    try {
      saved = await flushSave();
    } catch (err) {
      saved = { ok: false, error: err && err.message ? err.message : '保存失败' };
    }
    if (!saved || !saved.ok) {
      applyShutdownState('idle');
      closeDialog();
      pushToast(
        'error',
        `保存失败，已取消关闭服务：${(saved && saved.error) || '未知错误'}；服务仍在运行`,
        5600,
      );
      return false;
    }
    applyShutdownState('stopping');
    try {
      await shutdownService();
    } catch (err) {
      applyShutdownState('idle');
      closeDialog();
      const msg = err && err.message ? err.message : '未知错误';
      pushToast('error', `关闭服务失败：${msg}；服务仍在运行，请稍后重试`, 5400);
      return false;
    }
    // 后端已确认优雅退出：先切到「关闭中」状态以抑制断线重连提示，再停止 SSE 并关确认框
    applyShutdownState('closing');
    closeDialog();
    try {
      haltSse();
    } catch {
      /* 忽略停止 SSE 异常 */
    }
    try {
      window.close();
    } catch {
      /* 浏览器阻止脚本关闭标签时忽略，稍后显示全屏已关闭页 */
    }
    if (shutdownTimerRef.current) clearTimeout(shutdownTimerRef.current);
    shutdownTimerRef.current = setTimeout(() => {
      shutdownTimerRef.current = null;
      if (aliveRef.current) applyShutdownState('closed');
    }, 260);
    return true;
  }

  // ---------- 外部更新（SSE） ----------
  function isBusy() {
    const s = saveRef.current;
    if (s.running || s.timer || s.semantic || s.positions || s.viewport) return true;
    if (savingRef.current === 'saving') return true;
    if (draggingRef.current) return true;
    if (bendingRef.current) return true;
    if (inlineEditingRef.current > 0) return true;
    const lr = liveRef.current;
    if (lr.editingEdgeId) return true;
    if (sourceDirtyRef.current) return true;
    const ae = typeof document !== 'undefined' ? document.activeElement : null;
    if (ae && ae !== document.body) {
      const tag = ae.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || ae.isContentEditable) return true;
    }
    return false;
  }

  function setPendingExternal(next) {
    pendingExternalRef.current = next;
    setExternalPendingState(Boolean(next));
    if (!next) externalNoticeRef.current = false;
  }

  function flashHighlight(ids) {
    if (!ids || !ids.length) return;
    setHighlightIds(new Set(ids));
    if (highlightTimerRef.current) clearTimeout(highlightTimerRef.current);
    highlightTimerRef.current = setTimeout(() => {
      highlightTimerRef.current = null;
      setHighlightIds(new Set());
    }, 2600);
  }

  function applyExternalBoard(board, opts = {}) {
    const lr = liveRef.current;
    const prevDoc = lr.doc;
    const {
      nextDoc,
      nextPositions,
      nextEdgeBends,
      nextSel,
      nextBoards,
      prevMap,
      changedIds,
      filled,
    } = buildBoardSyncState({
      board,
      prevDoc,
      prevPositions: lr.positions,
      prevSelection: lr.selection,
      prevBoards: lr.boards,
      direction: layoutDirRef.current,
    });
    syncState({
      doc: nextDoc,
      positions: nextPositions,
      edgeBends: nextEdgeBends,
      selection: nextSel,
      editingEdgeId: null,
      sourceDraft: null,
      boards: nextBoards,
      saving: 'saved',
    });
    confirmBoardSnapshot(board, nextPositions, nextEdgeBends);
    if (aliveRef.current) setLastSyncedAt(Date.now());
    resetHistory();
    if (changedIds.length) flashHighlight(changedIds);
    if (prevDoc.nodes.length === 0 && board.nodes.length > 0) {
      requestFit({ duration: 260 });
    } else if (prevDoc.nodes.length === 0 && board.nodes.length === 0) {
      // 空画布保持当前视角
    }
    if (filled) scheduleSave({ positions: true, delay: 600 });
    const removedCount = prevDoc.nodes.filter((n) => !nextDoc.nodes.some((m) => m.id === n.id)).length;
    const addedCount = nextDoc.nodes.filter((n) => !prevMap.has(n.id)).length;
    const parts = [];
    if (addedCount) parts.push(`新增 ${addedCount} 张`);
    if (changedIds.length > addedCount) parts.push(`更新 ${changedIds.length - addedCount} 张`);
    if (removedCount) parts.push(`移除 ${removedCount} 张`);
    if (opts.silent) return;
    if (parts.length) {
      pushToast('sync', `外部修改已同步 · ${parts.join('、')}`, 3400);
    } else {
      pushToast('sync', '外部修改已同步到画布', 2800);
    }
  }

  function drainExternalSync() {
    if (syncLoopRef.current) return syncLoopRef.current;
    const loop = (async () => {
      try {
        while (pendingExternalRef.current) {
          if (switchingRef.current) break;
          if (isBusy()) break;
          const target = pendingExternalRef.current;
          const curId = liveRef.current.doc.id;
          if (!curId || !target || target.id !== curId) {
            setPendingExternal(null);
            break;
          }
          let board;
          try {
            board = await getBoard(target.id);
          } catch (err) {
            if (err && err.status === 404) {
              setPendingExternal(null);
              void refreshBoardsAndRecover();
            } else {
              pushToast('error', `获取外部更新失败：${err.message}`, 4200);
            }
            break;
          }
          if (liveRef.current.doc.id !== target.id) break;
          if (isBusy()) break; // 拉取期间用户开始编辑，保留挂起，稍后再应用
          if (!pendingExternalRef.current) break;
          if (board.revision === liveRef.current.doc.revision) {
            // 服务器版本与本地一致（例如自己的保存已覆盖），无需刷新
            setPendingExternal(null);
            break;
          }
          applyExternalBoard(board, { silent: false });
          if (
            pendingExternalRef.current &&
            (!pendingExternalRef.current.revision || pendingExternalRef.current.revision === board.revision)
          ) {
            setPendingExternal(null);
          }
        }
      } finally {
        syncLoopRef.current = null;
        if (!pendingExternalRef.current) setExternalPendingState(false);
      }
    })();
    syncLoopRef.current = loop;
    return loop;
  }

  function maybeApplyPendingExternal() {
    if (!aliveRef.current) return;
    if (switchingRef.current) return;
    if (!pendingExternalRef.current) return;
    if (isBusy()) return;
    void drainExternalSync();
  }

  function handleExternalUpdate(evt) {
    const curId = liveRef.current.doc.id;
    if (!curId || evt.id !== curId) return;
    setPendingExternal({ id: evt.id, revision: evt.revision });
    if (isBusy()) {
      if (!externalNoticeRef.current) {
        externalNoticeRef.current = true;
        pushToast('info', '检测到外部修改，将在当前操作保存后自动同步', 3400);
      }
      return;
    }
    void drainExternalSync();
  }

  function debounceRefreshBoards() {
    if (boardsRefreshTimerRef.current) clearTimeout(boardsRefreshTimerRef.current);
    boardsRefreshTimerRef.current = setTimeout(() => {
      boardsRefreshTimerRef.current = null;
      void refreshBoards();
    }, 240);
  }

  /** 断线重连后的静默核对：只有服务端 revision 确实变化时才进入外部更新流程，避免服务重启/网络抖动误闪黄灯 */
  async function checkExternalOnReconnect(id) {
    try {
      const board = await getBoard(id);
      if (!aliveRef.current || liveRef.current.doc.id !== id) return;
      if (!board || board.revision === liveRef.current.doc.revision) return;
      handleExternalUpdate({ id, revision: board.revision });
    } catch (err) {
      if (err && err.status === 404) {
        void refreshBoardsAndRecover();
      }
      // 其他错误静默：若确为外部修改，后续 SSE 事件或再次重连会补上
    }
  }

  function handleSseEvent(evt) {
    if (!evt || typeof evt !== 'object') return;
    if (evt.type === 'hello') {
      void refreshHealth();
      const first = !helloSeenRef.current;
      helloSeenRef.current = true;
      if (!first) {
        // 断线重连后补一次核对，防止漏掉断线期间的修改
        const curId = liveRef.current.doc.id;
        if (curId) {
          void checkExternalOnReconnect(curId);
        } else {
          void refreshBoards();
        }
      }
      return;
    }
    if (evt.type === 'board.updated') {
      if (evt.clientId && evt.clientId === clientIdRef.current) return; // 自己的回声忽略
      const curId = liveRef.current.doc.id;
      if (!curId || evt.id !== curId) {
        debounceRefreshBoards();
        return;
      }
      handleExternalUpdate(evt);
      return;
    }
    if (evt.type === 'board.created') {
      void refreshBoards().then(async (list) => {
        if (list && list.length && !liveRef.current.doc.id && !switchingRef.current) {
          const created = list.find((b) => b.id === evt.id) || list[0];
          if (!created) return;
          switchingRef.current = true;
          try {
            await loadBoard(created.id);
          } finally {
            switchingRef.current = false;
          }
        }
      });
      return;
    }
    if (evt.type === 'board.deleted') {
      if (evt.clientId && evt.clientId === clientIdRef.current) return;
      void refreshBoardsAndRecover();
    }
  }

  // ---------- 方案列表 / 加载 / 切换 / 新建 / 复制 / 删除 ----------
  async function refreshBoards() {
    try {
      const list = await listBoards();
      if (!aliveRef.current) return list;
      syncState({ boards: list });
      return list;
    } catch {
      return null;
    }
  }

  async function refreshHealth() {
    if (healthInFlightRef.current) return;
    healthInFlightRef.current = true;
    try {
      const health = await getHealth();
      if (!aliveRef.current) return;
      if (health && typeof health.boardsDir === 'string' && health.boardsDir.trim()) {
        setBoardsDir(health.boardsDir.trim());
      }
    } catch {
      /* 服务暂时不可用时保留上一次已知保存位置，重连后 hello 会再次刷新 */
    } finally {
      healthInFlightRef.current = false;
    }
  }

  async function copySavePath() {
    const target = saveLocationRef.current;
    if (!target) {
      pushToast('warning', '保存位置尚未获取，请稍后重试', 2600);
      return false;
    }
    const ok = await copyText(target);
    if (ok) pushToast('success', '已复制保存路径', 2800);
    else pushToast('error', '复制保存路径失败，请手动选中路径复制', 3600);
    return ok;
  }

  /** 当前方案已从服务器消失（外部删除 / 404）时恢复：优先切到其他方案，空列表则新建空白「新方案」 */
  async function recoverRemovedCurrentBoard(list) {
    if (!list) return;
    const curId = liveRef.current.doc.id;
    if (!curId || list.some((b) => b.id === curId)) return;
    if (switchingRef.current) return;
    switchingRef.current = true;
    try {
      if (list.length) {
        pushToast('warning', '当前方案已被外部删除，已自动切换', 3600);
        const recent = (serverUiStateRef.current.recentBoardIds || []).filter((rid) =>
          list.some((b) => b.id === rid),
        );
        await loadBoard(recent[0] || list[0].id);
      } else {
        await createBlankBoardWhenEmpty({
          success: '当前方案已被外部删除，已新建空白方案「新方案」并选中',
          failurePrefix: '当前方案已被外部删除，但新建空白方案失败',
        });
      }
    } finally {
      switchingRef.current = false;
      setTimeout(() => maybeApplyPendingExternal(), 0);
    }
  }

  async function refreshBoardsAndRecover() {
    const list = await refreshBoards();
    if (!list) {
      pushToast('warning', '当前方案已被外部删除，正在刷新列表', 3600);
      return;
    }
    await recoverRemovedCurrentBoard(list);
  }

  function clearBoardState() {
    confirmedRef.current = null;
    setPendingExternal(null);
    setLoadError(null);
    draggingRef.current = false;
    dragBaselineRef.current = null;
    dragIdsRef.current = [];
    pendingPlacementRef.current.clear();
    clearRepulsionFeedback();
    if (initialMeasureRef.current?.timer) clearTimeout(initialMeasureRef.current.timer);
    initialMeasureRef.current = null;
    const s = saveRef.current;
    clearSaveTimer(s);
    resetSavePending(s);
    syncState({
      doc: { ...EMPTY_DOC },
      positions: {},
      edgeBends: {},
      selection: null,
      multiSelection: [],
      editingEdgeId: null,
      sourceDraft: null,
      drawerOpen: false,
      drawerTab: 'inspect',
      currentId: null,
      saving: 'idle',
    });
    resetHistory();
    setLoadingBoard(false);
    setViewportTarget(null);
    persistLastBoard(null);
  }

  /** 按 URL → 服务端上次打开 → 本地记忆 → 第一张的优先级选择初始方案 */
  function pickInitialBoard(boards, serverState) {
    return pickInitialBoardId({
      boards,
      urlId: parseBoardIdFromLocation(typeof window !== 'undefined' ? window.location : null),
      serverState,
      localId: readSavedBoardId(),
    });
  }

  async function loadBoard(id, opts = {}) {
    setLoadingBoard(true);
    setLoadError(null);
    try {
      const board = opts.board || (await getBoard(id));
      if (!aliveRef.current) return false;
      const lr = liveRef.current;
      const { positions: nextPositions, changed } = reconcilePositions(
        board.nodes || [],
        board.edges || [],
        board.layout?.positions || {},
        {},
        layoutDirRef.current,
      );
      const nextDoc = {
        id: board.id,
        title: board.title || '',
        desc: board.desc || '',
        nodes: cloneNodes(board.nodes),
        edges: cloneEdges(board.edges),
        revision: board.revision || '',
        updatedAt: board.updatedAt || '',
        archMd: board.archMd || '',
      };
      const nextEdgeBends = pruneEdgeBends(cloneEdgeBends(board.layout?.edgeBends), nextDoc.edges);
      confirmBoardSnapshot(nextDoc, nextPositions, nextEdgeBends);
      setPendingExternal(null);
      syncState({
        doc: nextDoc,
        positions: nextPositions,
        edgeBends: nextEdgeBends,
        selection: null,
        multiSelection: [],
        editingEdgeId: null,
        sourceDraft: null,
        drawerOpen: false,
        drawerTab: 'inspect',
        currentId: board.id,
        saving: 'saved',
      });
      const s = saveRef.current;
      clearSaveTimer(s);
      resetSavePending(s);
      lastSavedViewportRef.current = board.layout?.viewport || null;
      resetHistory();
      persistLastBoard(board.id);
      draggingRef.current = false;
      dragBaselineRef.current = null;
      dragIdsRef.current = [];
      pendingPlacementRef.current.clear();
      clearRepulsionFeedback();
      if (initialMeasureRef.current?.timer) clearTimeout(initialMeasureRef.current.timer);
      initialMeasureRef.current = null;
      if (nextDoc.nodes.length > 0) {
        const boardId = board.id;
        initialMeasureRef.current = {
          boardId,
          expectedIds: new Set(nextDoc.nodes.map((n) => n.id)),
          received: new Map(),
          done: false,
          timer: setTimeout(() => {
            const recNow = initialMeasureRef.current;
            if (recNow && recNow.boardId === boardId && !recNow.done) finishInitialMeasureCheck(true);
          }, 300),
        };
      }
      bendingRef.current = false;
      bendBaselineRef.current = null;
      setLoadError(null);
      setLoadingBoard(false);
      setLastSyncedAt(Date.now());
      setViewportTarget({ nonce: ++viewportSeqRef.current, boardId: board.id, viewport: board.layout?.viewport || null });
      if (changed) scheduleSave({ positions: true, delay: 800 });
      return true;
    } catch (err) {
      if (!aliveRef.current) return false;
      const status = err && err.status;
      const detail = err && err.message ? err.message : '未知错误';
      const message = status === 404 ? `方案不存在或已被删除：${id}` : `读取方案失败：${detail}`;
      setLoadingBoard(false);
      setLoadError({ boardId: id, message });
      if (status === 404) {
        pushToast('warning', message, 3400);
      } else {
        pushToast('error', `加载方案失败：${detail}`, 4200);
      }
      return false;
    }
  }

  async function reloadBoards() {
    void refreshHealth();
    let uiState = serverUiStateRef.current;
    try {
      uiState = applyUiStateSnapshot(await getUiState());
    } catch {
      /* 沿用最近一次服务端状态快照 */
    }
    try {
      const list = await listBoards();
      if (!aliveRef.current) return;
      syncState({ boards: list });
      setListLoaded(true);
      listLoadedRef.current = true;
      const curDocId = liveRef.current.doc.id;
      if (!list.length) {
        if (curDocId) clearBoardState();
        else {
          setLoadingBoard(false);
          setLoadError(null);
          persistLastBoard(null);
        }
        return;
      }
      if (!curDocId || !list.some((b) => b.id === curDocId)) {
        const pick = pickInitialBoard(list, uiState);
        if (pick.id) await loadBoard(pick.id);
        else setLoadingBoard(false);
      } else {
        setLoadError(null);
        // 画布是 A 图时持久化必须也是 A，避免「界面 A、记录停在旧图 B」
        if (lastPersistedBoardIdRef.current !== curDocId || readSavedBoardId() !== curDocId) {
          persistLastBoard(curDocId);
        }
      }
    } catch (err) {
      if (!aliveRef.current) return;
      setListLoaded(true);
      setLoadingBoard(false);
      pushToast('error', `无法获取方案列表：${err.message}`, 4600);
    }
  }

  /** 重试读取失败的方案：成功即恢复；若目标已不在列表则按最新列表恢复，绝不主动丢弃当前可用方案 */
  async function retryLoad() {
    const target = loadErrorRef.current?.boardId || liveRef.current.doc.id;
    if (target) {
      const ok = await loadBoard(target);
      if (ok) return true;
      const list = await refreshBoards();
      if (!list) return false;
      if (!list.length) {
        setLoadError(null);
        clearBoardState();
        return false;
      }
      if (list.some((b) => b.id === target)) return false; // 目标仍存在但读取仍失败，保留错误态与重试按钮
      const curId = liveRef.current.doc.id;
      if (curId && list.some((b) => b.id === curId)) {
        setLoadError(null);
        return true;
      }
      let uiState = serverUiStateRef.current;
      try {
        uiState = applyUiStateSnapshot(await getUiState());
      } catch {
        /* 沿用最近一次服务端状态快照 */
      }
      const pick = pickInitialBoard(list, uiState);
      return pick.id ? await loadBoard(pick.id) : false;
    }
    await reloadBoards();
    return !loadErrorRef.current;
  }

  function dismissLoadError() {
    setLoadError(null);
  }

  async function switchBoard(id) {
    const lr = liveRef.current;
    if (!id || id === lr.doc.id || switchingRef.current) return false;
    const hadSourceDraft = sourceDirtyRef.current;
    switchingRef.current = true;
    let ok = false;
    try {
      await flushSave();
      ok = await loadBoard(id);
      if (ok && hadSourceDraft) {
        pushToast('info', '已切换方案，上一份未保存的源码草稿已丢弃', 3200);
      }
      if (!ok) {
        const list = await refreshBoards();
        if (list && liveRef.current.doc.id && !list.some((b) => b.id === liveRef.current.doc.id)) {
          if (list.length) await loadBoard(list[0].id);
          else clearBoardState();
        }
      }
      return ok;
    } finally {
      switchingRef.current = false;
      setTimeout(() => maybeApplyPendingExternal(), 0);
    }
  }

  function suggestBoardTitle() {
    const lr = liveRef.current;
    const taken = new Set((lr.boards || []).map((b) => b.title));
    if (!taken.has('新方案')) return '新方案';
    for (let i = 2; i < 999; i += 1) {
      const candidate = `新方案 ${i}`;
      if (!taken.has(candidate)) return candidate;
    }
    return `新方案 ${Date.now().toString(36).slice(-4)}`;
  }

  async function createBoard(title) {
    if (switchingRef.current) return false;
    switchingRef.current = true;
    try {
      await flushSave();
      const clean = String(title ?? '').replace(/\s+/g, ' ').trim() || '未命名方案';
      const board = await apiCreateBoard({ title: clean, clientId: clientIdRef.current });
      await refreshBoards();
      await loadBoard(board.id, { board });
      pushToast('success', `已新建方案「${board.title}」`, 2800);
      return true;
    } catch (err) {
      pushToast('error', `新建方案失败：${err.message}`, 4400);
      return false;
    } finally {
      switchingRef.current = false;
    }
  }

  async function duplicateBoard() {
    if (switchingRef.current) return false;
    const srcId = liveRef.current.doc.id;
    if (!srcId) return false;
    switchingRef.current = true;
    try {
      await flushSave();
      const srcTitle = liveRef.current.doc.title || '未命名方案';
      const title = `${srcTitle} 副本`;
      const board = await apiCreateBoard({ copyFrom: srcId, title, clientId: clientIdRef.current });
      await refreshBoards();
      await loadBoard(board.id, { board });
      pushToast('success', `已复制为「${board.title}」`, 2800);
      return true;
    } catch (err) {
      pushToast('error', `复制方案失败：${err.message}`, 4400);
      return false;
    } finally {
      switchingRef.current = false;
    }
  }

  /** 列表为空时新建空白「新方案」并选中：界面删除与外部删除共用，不播种预置示例 */
  async function createBlankBoardWhenEmpty({ success = '', failurePrefix = '新建空白方案失败' } = {}) {
    clearBoardState();
    try {
      const board = await apiCreateBoard({ title: '新方案', clientId: clientIdRef.current });
      const freshList = await refreshBoards();
      if (aliveRef.current && (!freshList || !freshList.some((b) => b.id === board.id))) {
        // 列表刷新失败/滞后时，用 POST 返回的 Board 补齐本地列表，避免空态遮住新方案
        const summary = {
          id: board.id,
          title: board.title || '新方案',
          desc: board.desc || '',
          nodeCount: Array.isArray(board.nodes) ? board.nodes.length : 0,
          edgeCount: Array.isArray(board.edges) ? board.edges.length : 0,
          revision: board.revision || '',
          updatedAt: board.updatedAt || '',
        };
        syncState({ boards: [...(liveRef.current.boards || []).filter((b) => b.id !== board.id), summary] });
      }
      await loadBoard(board.id, { board });
      if (success) pushToast('success', success, 4200);
      return true;
    } catch (err) {
      // 新建失败：保持空态（画布显示“还没有任何方案”），给出中文错误提示
      const msg = err && err.message ? err.message : '未知错误';
      await refreshBoards();
      pushToast('error', `${failurePrefix}：${msg}。可点击「新建方案」手动重试。`, 5600);
      return false;
    }
  }

  async function deleteCurrentBoard() {
    if (switchingRef.current) return false;
    const lr = liveRef.current;
    const id = lr.doc.id;
    if (!id) return false;
    switchingRef.current = true;
    const s = saveRef.current;
    // 暂停待保存队列但不丢弃：先记住尚未落盘的标记，DELETE 成功前不清空；
    // 一旦 DELETE 失败，恢复这些标记并继续保存，绝不静默丢编辑。
    const suspended = { semantic: false, positions: false, viewport: null };
    const suspendPendingSaves = () => {
      clearSaveTimer(s);
      if (s.semantic) suspended.semantic = true;
      if (s.positions) suspended.positions = true;
      if (s.viewport) suspended.viewport = s.viewport;
      resetSavePending(s);
    };
    const restorePendingSaves = () => {
      if (suspended.semantic) s.semantic = true;
      if (suspended.positions) s.positions = true;
      if (suspended.viewport && !s.viewport) s.viewport = suspended.viewport;
      if (s.semantic || s.positions || s.viewport) scheduleSave({ delay: 0 });
    };
    try {
      suspendPendingSaves();
      if (s.running) {
        try {
          await s.running;
        } catch {
          /* 进行中保存的错误已在循环内处理 */
        }
        // 等待期间可能产生或回滚了新的待保存标记，同样冻结并在失败时恢复
        suspendPendingSaves();
      }
      const title = liveRef.current.doc.title || '未命名方案';
      const prevBoards = liveRef.current.boards || [];
      const prevIndex = Math.max(0, prevBoards.findIndex((b) => b.id === id));

      // 1) 只调用一次 DELETE；404 说明已被别处删掉，按“已删除”继续刷新列表
      let alreadyGone = false;
      try {
        await apiDeleteBoard(id, clientIdRef.current);
      } catch (err) {
        if (err && err.status === 404) {
          alreadyGone = true;
        } else {
          restorePendingSaves();
          const msg = err && err.message ? err.message : '未知错误';
          pushToast('error', `删除方案失败：${msg}；未保存的修改已恢复，将继续保存`, 4800);
          return false;
        }
      }

      // DELETE 成功后再丢弃挂起的旧方案保存标记，避免向已删除方案续写
      clearSaveTimer(s);
      resetSavePending(s);

      // 2) DELETE 返回后再刷新列表；绝不与 DELETE 并发，也不在删除前新建
      const list = await refreshBoards();
      let remaining;
      if (list) {
        remaining = list;
      } else {
        // 列表刷新失败时按删除前本地列表推算，至少保证已删除的文档不会继续留在画布上
        remaining = prevBoards.filter((b) => b.id !== id);
        syncState({ boards: remaining });
      }

      if (remaining.length > 0) {
        if (alreadyGone) {
          pushToast('info', `方案「${title}」已被删除，已切换到其他方案`, 3200);
        } else {
          pushToast('success', `已删除「${title}」，已备份到 .backup 目录`, 3600);
        }
        const next = remaining[Math.min(prevIndex, remaining.length - 1)] || remaining[0];
        await loadBoard(next.id);
        return true;
      }

      // 3) 列表为空（含删掉最后一份）：先清空已删除的文档，再严格串行新建空白方案「新方案」并选中
      await createBlankBoardWhenEmpty({
        success: alreadyGone
          ? '原方案已被删除，已新建空白方案「新方案」并选中'
          : `已删除「${title}」（已备份到 .backup 目录），并新建空白方案「新方案」`,
        failurePrefix: '已删除方案，但新建空白方案失败',
      });
      return true;
    } finally {
      switchingRef.current = false;
      setTimeout(() => maybeApplyPendingExternal(), 0);
    }
  }

  // ---------- 选择 / 抽屉 ----------
  function openDrawer(tab = 'inspect') {
    syncState({ drawerOpen: true, drawerTab: tab === 'source' ? 'source' : 'inspect' });
  }

  function closeDrawer() {
    syncState({ drawerOpen: false });
    setTimeout(() => maybeApplyPendingExternal(), 0);
  }

  function changeDrawerTab(tab) {
    syncState({ drawerTab: tab === 'source' ? 'source' : 'inspect' });
  }

  function selectEntity(type, id, opts = {}) {
    const lr = liveRef.current;
    const list = type === 'node' ? lr.doc.nodes : lr.doc.edges;
    if (!id || !list.some((item) => item.id === id)) return;
    const patch = { selection: { type, id }, multiSelection: [] };
    if (type === 'node' && lr.editingEdgeId) patch.editingEdgeId = null;
    if (opts.open) {
      patch.drawerOpen = true;
      patch.drawerTab = 'inspect';
    }
    syncState(patch);
  }

  function selectNode(id, opts = {}) {
    selectEntity('node', id, opts);
  }

  function selectEdge(id, opts = {}) {
    selectEntity('edge', id, opts);
  }

  function clearSelection() {
    syncState({ selection: null, multiSelection: [], editingEdgeId: null });
  }

  function sanitizeNodeIdList(ids) {
    const lr = liveRef.current;
    const existing = new Set(lr.doc.nodes.map((n) => n.id));
    const out = [];
    const seen = new Set();
    for (const raw of Array.isArray(ids) ? ids : []) {
      const id = String(raw ?? '');
      if (!id || seen.has(id) || !existing.has(id)) continue;
      seen.add(id);
      out.push(id);
    }
    return out;
  }

  /** 统一写入多选（≥2 张）或回落单选（1 张）/ 清空（0 张）；多选态自动收起单卡抽屉与悬停菜单 */
  function setMultiSelection(ids, opts = {}) {
    const lr = liveRef.current;
    if (!lr.doc.id) return false;
    const valid = sanitizeNodeIdList(ids);
    if (valid.length >= 2) {
      syncState({
        selection: null,
        multiSelection: valid,
        drawerOpen: false,
        editingEdgeId: null,
      });
      return true;
    }
    if (valid.length === 1) {
      syncState({ selection: { type: 'node', id: valid[0] }, multiSelection: [], editingEdgeId: null });
      return true;
    }
    const patch = { selection: null, multiSelection: [], editingEdgeId: null };
    if (opts.closeDrawer) patch.drawerOpen = false;
    syncState(patch);
    return false;
  }

  /** 框选松手定格：0 清空、1 张单选（不弹抽屉）、≥2 张进入多选态 */
  function completeMarqueeSelection(ids) {
    return setMultiSelection(ids, { closeDrawer: true });
  }

  /** Shift / Cmd(Ctrl) 点选：逐张加选或反选 */
  function toggleNodeSelection(id) {
    const lr = liveRef.current;
    if (!id || !lr.doc.nodes.some((n) => n.id === id)) return false;
    const cur = lr.multiSelection.length >= 2
      ? lr.multiSelection.slice()
      : lr.selection?.type === 'node'
        ? [lr.selection.id]
        : [];
    const next = cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id];
    return setMultiSelection(next);
  }

  /** Cmd/Ctrl+A：选中当前画布全部卡片 */
  function selectAllNodes() {
    const lr = liveRef.current;
    if (!lr.doc.id || !lr.doc.nodes.length) return false;
    if (lr.doc.nodes.length === 1) {
      return setMultiSelection([lr.doc.nodes[0].id]);
    }
    return setMultiSelection(lr.doc.nodes.map((n) => n.id));
  }

  function handlePaneClick() {
    if (inlineEditingRef.current > 0) return;
    syncState({ selection: null, multiSelection: [], drawerOpen: false, editingEdgeId: null });
    setTimeout(() => maybeApplyPendingExternal(), 0);
  }

  /** 打开属性抽屉并请求聚焦对照卡左栏头输入框（由 InspectorDrawer 消费） */
  function openCompareTitleEditor(nodeId) {
    const lr = liveRef.current;
    if (!nodeId || !lr.doc.nodes.some((n) => n.id === nodeId)) return false;
    selectNode(nodeId, { open: true });
    setInspectorFocus({ field: 'compare-left', nodeId, nonce: Date.now() });
    return true;
  }

  function consumeInspectorFocus() {
    setInspectorFocus(null);
  }

  function handleEscape() {
    const lr = liveRef.current;
    if (lr.editingEdgeId) {
      stopEdgeEdit();
      return;
    }
    if (lr.multiSelection.length >= 2) {
      syncState({ multiSelection: [], selection: null });
      return;
    }
    if (lr.drawerOpen) {
      closeDrawer();
      return;
    }
    if (lr.selection) syncState({ selection: null });
  }

  function startInlineEdit() {
    inlineEditingRef.current += 1;
    // 进入卡面原地编辑时收起属性抽屉，避免右侧抽屉或小屏底部面板遮住输入框
    if (liveRef.current.drawerOpen) syncState({ drawerOpen: false });
  }

  function endInlineEdit() {
    inlineEditingRef.current = Math.max(0, inlineEditingRef.current - 1);
    setTimeout(() => maybeApplyPendingExternal(), 0);
  }

  // ---------- 文档编辑操作 ----------
  function mutateDoc(mutator, { coalesceKey = null } = {}) {
    const lr = liveRef.current;
    if (!lr.doc.id) return false;
    const nextDoc = mutator(lr.doc);
    if (!nextDoc || nextDoc === lr.doc) return false;
    pushPast(snapshotNow(), coalesceKey);
    syncState({ doc: nextDoc });
    scheduleSave({ semantic: true });
    return true;
  }

  function updateNodeField(nodeId, field, value, opts = {}) {
    let nextValue = value;
    if (field === 'title') {
      nextValue = String(value ?? '').replace(/[\r\n]+/g, ' ');
    } else if (field === 'detail') {
      nextValue = normalizeDetailText(value);
    } else if (field === 'tags') {
      nextValue = Array.isArray(value) ? value.map((v) => String(v ?? '').replace(/[\r\n]+/g, ' ')) : [];
    } else if (field === 'details') {
      nextValue = Array.isArray(value) ? value.map((v) => normalizeDetailText(v)) : [];
    } else {
      return false;
    }
    const node = liveRef.current.doc.nodes.find((n) => n.id === nodeId);
    if (!node) return false;
    const curValue = node[field];
    if (Array.isArray(nextValue) ? sameValueList(curValue, nextValue) : curValue === nextValue) return false;
    const coalesceKey = opts.coalesce === false ? null : `node:${nodeId}:${field}`;
    return mutateDoc(
      (docCur) => ({
        ...docCur,
        nodes: docCur.nodes.map((n) => {
          if (n.id !== nodeId) return n;
          if (field === 'details' && resolveCard(n).form === 'task') return withTaskDetails(n, nextValue);
          return { ...n, [field]: nextValue };
        }),
      }),
      { coalesceKey },
    );
  }

  function addNodeTag(nodeId, rawTag) {
    const checked = validateTagInput(rawTag);
    if (!checked.ok) {
      pushToast('warning', checked.error, 3000);
      return false;
    }
    const tag = checked.tag;
    if (isFormTag(tag)) {
      pushToast('info', '卡片形态请在右侧「卡片形态」中切换，不要作为标签添加', 2800);
      return false;
    }
    if (isColumnTag(tag)) {
      pushToast('info', '请在卡片「更多 → 细节排版」中选择栏数', 2800);
      return false;
    }
    if (isColorTag(tag)) {
      pushToast('info', '卡片颜色请在右侧「卡片颜色」中切换，不要作为标签添加', 2800);
      return false;
    }
    const node = liveRef.current.doc.nodes.find((n) => n.id === nodeId);
    if (!node) return false;
    if (node.tags.includes(tag)) {
      pushToast('info', `标签「${tag}」已经存在`, 2000);
      return false;
    }
    return mutateDoc((docCur) => ({
      ...docCur,
      nodes: docCur.nodes.map((n) => (n.id === nodeId ? { ...n, tags: [...n.tags, tag] } : n)),
    }));
  }

  function removeNodeTag(nodeId, rawTag) {
    const tag = String(rawTag ?? '').trim();
    const node = liveRef.current.doc.nodes.find((n) => n.id === nodeId);
    if (!node || !Array.isArray(node.tags) || !node.tags.includes(tag)) return false;
    return mutateDoc((docCur) => ({
      ...docCur,
      nodes: docCur.nodes.map((n) => (n.id === nodeId ? { ...n, tags: n.tags.filter((t) => t !== tag) } : n)),
    }));
  }

  /** 按纯函数计算节点新标签，仅在净变化时写入（形态/颜色/完成态共用） */
  function updateNodeTags(nodeId, compute) {
    const lr = liveRef.current;
    const node = lr.doc.nodes.find((n) => n.id === nodeId);
    if (!node) return false;
    const curTags = Array.isArray(node.tags) ? node.tags : [];
    const nextTags = compute(curTags, node);
    if (sameValueList(curTags, nextTags)) return false;
    return updateNodeField(nodeId, 'tags', nextTags, { coalesce: false });
  }

  /**
   * 设置卡片形态标记：'auto' 移除标记；其余 7 个 token
   * （general | task | decision | question | points | horizontal | compare）写回唯一标记。
   * 选要点/列表时若已有横排标记则沿用横排，否则默认纵列。
   */
  const FORM_MARKER_TOKENS = [...CARD_FORMS, 'horizontal'];
  function setNodeForm(nodeId, form) {
    const nextMarker = form === 'auto' || form == null ? null : form;
    if (nextMarker && !FORM_MARKER_TOKENS.includes(nextMarker)) return false;
    return updateNodeTags(nodeId, (tags) => setFormMarker(tags, nextMarker));
  }

  /** 设置卡片颜色：颜色以隐藏标记 #颜色:<色名> 存在 tags 里；null / 'auto' 移除标记 */
  function setNodeColor(nodeId, color) {
    return updateNodeTags(nodeId, (tags) => setCardColor(tags, color));
  }

  /** 批量修改卡片颜色（null / 'default' 移除颜色标记）；单次撤销 */
  function batchSetNodeColor(ids, color) {
    const lr = liveRef.current;
    if (!lr.doc.id) return false;
    const valid = sanitizeNodeIdList(ids);
    if (!valid.length) return false;
    return mutateDoc((docCur) => {
      const plan = planBatchNodeColor(docCur.nodes, valid, color);
      return plan.changed ? { ...docCur, nodes: plan.nodes } : docCur;
    });
  }

  /** 批量修改卡片形态（6 种形态，可传 'auto' 移除形态标记）；单次撤销 */
  function batchSetNodeForm(ids, form) {
    const lr = liveRef.current;
    if (!lr.doc.id) return false;
    const valid = sanitizeNodeIdList(ids);
    if (!valid.length) return false;
    return mutateDoc((docCur) => {
      const plan = planBatchNodeForm(docCur.nodes, valid, form);
      return plan.changed ? { ...docCur, nodes: plan.nodes } : docCur;
    });
  }

  function pulseLayoutSettle() {
    if (layoutSettleTimerRef.current) clearTimeout(layoutSettleTimerRef.current);
    setLayoutSettling(true);
    layoutSettleTimerRef.current = setTimeout(() => {
      layoutSettleTimerRef.current = null;
      if (aliveRef.current) setLayoutSettling(false);
    }, 260);
  }

  /** 批量对齐/均匀整理：left 左对齐 / top 顶对齐 / distribute 沿排版方向均匀分布；单次撤销 */
  function batchAlignNodes(ids, mode) {
    const lr = liveRef.current;
    if (!lr.doc.id) return false;
    const valid = sanitizeNodeIdList(ids);
    if (valid.length < 2) return false;
    const sizes = currentSizesMap(lr.doc.nodes);
    const plan = computeBatchAlignment({
      ids: valid,
      positions: lr.positions,
      sizes,
      mode,
      direction: layoutDirRef.current,
      overlapGap: REPULSION_GAP,
    });
    if (!plan || !plan.changedIds.length) return false;
    const resolved = resolveZeroOverlap(plan.positions, sizes, { gap: REPULSION_GAP });
    const nextPositions = roundPositionMap(resolved.positions, lr.doc.nodes);
    pushPast(snapshotNow());
    syncState({ positions: nextPositions });
    scheduleSave({ positions: true, delay: 80 });
    pulseLayoutSettle();
    setRepulsionFeedback(resolved.movedIds, []);
    return true;
  }

  /** 设置任务完成态：true 写入唯一 `状态:完成` 隐藏标记，false 移除全部状态标记；支持撤销/重做与保存失败回滚 */
  function setNodeTaskDone(nodeId, done) {
    return mutateDoc(doc => ({
      ...doc,
      nodes: doc.nodes.map(node => node.id === nodeId ? checkTask(node, done) : node),
    }));
  }

  /** 乐观切换任务完成态（卡面勾选框 / 抽屉开关共用）；撤销栈与保存回滚沿用统一文档管线 */
  function toggleTaskDone(nodeId) {
    const lr = liveRef.current;
    const node = lr.doc.nodes.find(n => n.id === nodeId);
    return node && setNodeTaskDone(nodeId, !resolveCard(node).taskDone);
  }

  // ---------- 对照卡双栏动作（乐观更新 + 撤销/重做，统一经 mutateDoc 保存与回滚） ----------
  function sanitizeCompareText(v) {
    const raw = String(v ?? '').replace(/\r\n?/g, '\n');
    if (raw.includes('\n')) return normalizeDetailText(raw);
    return raw.trim();
  }

  /** 把对照卡纯函数返回的 { detail, details }（或 columns 结构）写回节点；仅更新变化的字段 */
  function applyComparePatch(nodeId, result) {
    const lr = liveRef.current;
    const node = lr.doc.nodes.find((n) => n.id === nodeId);
    if (!node || !result || typeof result !== 'object') return false;
    let nextDetail = node.detail;
    let nextDetails = Array.isArray(node.details) ? node.details : [];
    let payload = result;
    if (!(Array.isArray(payload.details) || typeof payload.detail === 'string')) {
      if (Array.isArray(payload.left) || Array.isArray(payload.right)) {
        payload = formatCompareDetails(payload);
      } else {
        return false;
      }
    }
    if (Array.isArray(payload.details)) nextDetails = payload.details.map(sanitizeCompareText);
    if ('detail' in payload && payload.detail !== undefined && payload.detail !== null) {
      nextDetail = sanitizeCompareText(payload.detail);
    }
    const sameDetail = node.detail === nextDetail;
    const sameDetails =
      Array.isArray(node.details) &&
      node.details.length === nextDetails.length &&
      node.details.every((v, i) => v === nextDetails[i]);
    if (sameDetail && sameDetails) return false;
    return mutateDoc((docCur) => ({
      ...docCur,
      nodes: docCur.nodes.map((n) => (n.id === nodeId ? { ...n, detail: nextDetail, details: nextDetails } : n)),
    }));
  }

  /**
   * 通用对照卡更新：updater 可传函数 (当前双栏结构, 节点) => { detail, details } / 双栏结构，
   * 也可直接传 { detail, details } 或 { left, right, ... }。
   * 当前双栏结构由 parseCompareColumns(node) 解析，函数内可直接复用 cardTypes 纯函数。
   */
  function updateCompareColumns(nodeId, updater) {
    const lr = liveRef.current;
    const node = lr.doc.nodes.find((n) => n.id === nodeId);
    if (!node) return false;
    const next = typeof updater === 'function' ? updater(parseCompareColumns(node), node) : updater;
    if (next && !Array.isArray(next.details) && typeof next.detail !== 'string' && (Array.isArray(next.left) || Array.isArray(next.right))) {
      return applyComparePatch(nodeId, formatCompareDetails(next));
    }
    return applyComparePatch(nodeId, next);
  }

  /** 一键互换左右栏（含显式栏头与条目） */
  function swapCompareColumns(nodeId) {
    return updateCompareColumns(nodeId, (cols) => swapCompareColumnsPure(cols));
  }

  /** 向指定栏新增条目（side: 'left' | 'right'；index 为空追加到栏尾） */
  function addCompareItem(nodeId, side, text, index = null) {
    return updateCompareColumns(nodeId, (cols) => addCompareItemPure(cols, side, text, index));
  }

  /** 原地修改指定栏第 index 条（空文本等价删除） */
  function updateCompareItem(nodeId, side, index, text) {
    return updateCompareColumns(nodeId, (cols) => updateCompareItemPure(cols, side, index, text));
  }

  /** 删除指定栏第 index 条 */
  function removeCompareItem(nodeId, side, index) {
    return updateCompareColumns(nodeId, (cols) => removeCompareItemPure(cols, side, index));
  }

  /** 设置两栏栏头（各 ≤12 字；设回 左栏/右栏 自动移除显式栏头并回落简介） */
  function setCompareTitles(nodeId, leftTitle, rightTitle) {
    return updateCompareColumns(nodeId, (cols) => setCompareTitlesPure(cols, leftTitle, rightTitle));
  }

  function updateBoardTitle(value, opts = {}) {
    const clean = String(value ?? '').replace(/[\r\n]+/g, ' ');
    const lr = liveRef.current;
    if (!lr.doc.id) return false;
    const ok = mutateDoc(
      (docCur) => (docCur.title === clean ? docCur : { ...docCur, title: clean }),
      { coalesceKey: opts.coalesce === false ? null : 'board:title' },
    );
    if (ok) {
      const nextBoards = patchBoardSummary(liveRef.current.boards, lr.doc.id, { title: clean || '未命名方案' });
      syncState({ boards: nextBoards });
    }
    return ok;
  }

  function updateBoardDesc(value, opts = {}) {
    const clean = String(value ?? '').replace(/[\r\n]+/g, ' ');
    return mutateDoc(
      (docCur) => (docCur.desc === clean ? docCur : { ...docCur, desc: clean }),
      { coalesceKey: opts.coalesce === false ? null : 'board:desc' },
    );
  }

  function renameCurrentBoard(rawTitle) {
    const lr = liveRef.current;
    if (!lr.doc.id) return false;
    const clean = String(rawTitle ?? '').replace(/\s+/g, ' ').trim();
    if (!clean) {
      pushToast('warning', '方案名称不能为空', 2400);
      return false;
    }
    if (clean === lr.doc.title) return true;
    const ok = mutateDoc(
      (docCur) => ({ ...docCur, title: clean }),
      { coalesceKey: null },
    );
    if (ok) {
      syncState({ boards: patchBoardSummary(liveRef.current.boards, lr.doc.id, { title: clean }) });
      pushToast('success', `已重命名为「${clean}」`, 2400);
    }
    return ok;
  }

  function updateEdgeLabel(edgeId, label, opts = {}) {
    let clean = String(label ?? '').replace(/[\r\n]+/g, ' ');
    if (opts.trim !== false) clean = clean.trim();
    const lr = liveRef.current;
    const edge = lr.doc.edges.find((e) => e.id === edgeId);
    if (!edge) return false;
    if (edge.label === clean) return false;
    const coalesceKey = opts.coalesce ? `edge:${edgeId}:label` : null;
    return mutateDoc(
      (docCur) => ({
        ...docCur,
        edges: docCur.edges.map((e) => (e.id === edgeId ? { ...e, label: clean } : e)),
      }),
      { coalesceKey },
    );
  }

  function startEdgeEdit(edgeId) {
    const lr = liveRef.current;
    if (!lr.doc.edges.some((e) => e.id === edgeId)) return;
    syncState({ selection: { type: 'edge', id: edgeId }, multiSelection: [], editingEdgeId: edgeId });
  }

  function stopEdgeEdit() {
    if (liveRef.current.editingEdgeId !== null) syncState({ editingEdgeId: null });
    setTimeout(() => maybeApplyPendingExternal(), 0);
  }

  /** 切换连线方向：forward 单向（默认省略字段） / both 双向 / none 无向；可一步撤销 */
  function updateEdgeDirection(edgeId, direction) {
    const lr = liveRef.current;
    if (!lr.doc.id) return false;
    const edge = lr.doc.edges.find((e) => e.id === edgeId);
    if (!edge) return false;
    const nextDir = normalizeEdgeDirection(direction);
    if (normalizeEdgeDirection(edge.direction) === nextDir) return false;
    return mutateDoc((docCur) => {
      const res = setEdgeDirectionInList(docCur.edges, edgeId, nextDir);
      return res.changed ? { ...docCur, edges: res.edges } : docCur;
    });
  }

  /** 一键反转单向连线：端点对调、id 更新、弯折迁移、反向重复边保护；可一步撤销 */
  function reverseEdge(edgeId) {
    const lr = liveRef.current;
    if (!lr.doc.id) return false;
    const edge = lr.doc.edges.find((e) => e.id === edgeId);
    if (!edge) return false;
    const res = reverseEdgeInList(lr.doc.edges, edgeId);
    if (!res.ok) {
      if (res.reason === 'not-forward') pushToast('info', '双向与无向连线没有方向可反转', 2600);
      else if (res.reason === 'duplicate') {
        pushToast('warning', `已存在反向连线 ${res.source} → ${res.target}，未覆盖`, 3400);
      }
      return false;
    }
    const oldBend = lr.edgeBends ? lr.edgeBends[edgeId] : null;
    pushPast(snapshotNow());
    const nextBends = { ...(lr.edgeBends || {}) };
    if (oldBend) {
      delete nextBends[edgeId];
      nextBends[res.newId] = { ...oldBend };
    }
    const nextSelection =
      lr.selection?.type === 'edge' && lr.selection.id === edgeId ? { type: 'edge', id: res.newId } : lr.selection;
    const nextEditing = lr.editingEdgeId === edgeId ? null : lr.editingEdgeId;
    syncState({
      doc: { ...lr.doc, edges: res.edges },
      edgeBends: nextBends,
      selection: nextSelection,
      editingEdgeId: nextEditing,
    });
    scheduleSave({ semantic: true, delay: 120 });
    pushToast('success', `已反转方向：${res.source} → ${res.target}`, 2200);
    return true;
  }

  function commitEdgeLabel(edgeId, label) {
    const lr = liveRef.current;
    if (lr.doc.edges.some((e) => e.id === edgeId)) {
      updateEdgeLabel(edgeId, label, { trim: true });
    }
    stopEdgeEdit();
  }

  // ---------- 节点创建 / 连线 / 删除 ----------
  function isNarrowWindow() {
    return (
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(max-width: 760px)').matches
    );
  }

  /** 当前节点尺寸表：优先使用 Canvas 实测尺寸，未测到时回退 estimateNodeSize */
  function currentSizesMap(nodes) {
    const measured = canvasApiRef.current?.getMeasuredSizes?.() || {};
    const estimates = nodeSizesMap(nodes);
    const out = {};
    for (const n of nodes || []) {
      const m = measured[n.id];
      if (m && m.width > 0 && m.height > 0) out[n.id] = { width: m.width, height: m.height };
      else out[n.id] = estimates[n.id] || estimateNodeSize(n);
    }
    return out;
  }

  function livePositionsFor(nodes, positions) {
    const out = {};
    for (const n of nodes || []) {
      const p = positions?.[n.id];
      if (isFinitePos(p)) out[n.id] = { x: p.x, y: p.y };
    }
    return out;
  }

  function safeRectForPlacement(drawerWillOpen) {
    const api = canvasApiRef.current;
    if (api?.getSafeRect) {
      try {
        const r = api.getSafeRect({ drawerWillOpen });
        if (r && Number.isFinite(r.left) && Number.isFinite(r.right)) return r;
      } catch {
        /* 回退纯函数安全区 */
      }
    }
    const w = typeof window !== 'undefined' ? window.innerWidth : 1280;
    const h = typeof window !== 'undefined' ? window.innerHeight : 800;
    const raw = computeCanvasSafeRect({ width: w, height: h, drawerOpen: Boolean(drawerWillOpen), narrow: isNarrowWindow() });
    // 与 Canvas measureSafeRect 同坐标系：以画布舞台左上角为原点（扣除顶栏占用的 stage top）
    let stageTop = 0;
    try {
      const parsed = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--canvas-safe-top'));
      if (Number.isFinite(parsed)) stageTop = parsed;
    } catch {
      stageTop = 0;
    }
    const top = Math.max(8, raw.top - stageTop);
    return { ...raw, top, bottom: Math.max(top + 40, raw.bottom - stageTop) };
  }

  /** 新增落地后轻柔跟随：只平移不缩放，安全区自动扣除顶栏/底栏/即将展开的抽屉 */
  function scheduleGentleFollow(newNodeId, sourceId) {
    const seq = ++followSeqRef.current;
    const raf =
      typeof requestAnimationFrame === 'function'
        ? requestAnimationFrame
        : (fn) => setTimeout(fn, 16);
    const run = () => {
      if (seq !== followSeqRef.current || !aliveRef.current) return;
      const cur = liveRef.current;
      if (cur.selection?.type !== 'node' || cur.selection.id !== newNodeId) return;
      if (!cur.doc.nodes.some((n) => n.id === newNodeId)) return;
      if (draggingRef.current || cur.canvasMode === 'pan' || cur.spacePanning) return;
      const api = canvasApiRef.current;
      if (!api?.getViewport || !api?.setViewport) return;
      const sizes = currentSizesMap(cur.doc.nodes);
      const newRect = rectForNode(newNodeId, cur.positions, sizes);
      if (!newRect) return;
      const sourceRect = sourceId ? rectForNode(sourceId, cur.positions, sizes) : null;
      const unionRect = unionRects([newRect, sourceRect]) || newRect;
      const safeRect = safeRectForPlacement(liveRef.current.drawerOpen);
      let vp;
      try {
        vp = api.getViewport();
      } catch {
        return;
      }
      if (!vp || !Number.isFinite(vp.zoom)) return;
      const pan = computeGentlePan({
        unionRect,
        safeRect,
        viewport: vp,
        focusRect: newRect,
        secondaryRect: sourceRect,
        padding: 10,
      });
      if (Math.abs(pan.dx) < 0.05 && Math.abs(pan.dy) < 0.05) return;
      const nextVp = {
        x: Math.round((vp.x + pan.dx) * 100) / 100,
        y: Math.round((vp.y + pan.dy) * 100) / 100,
        zoom: vp.zoom,
      };
      let reduced = false;
      try {
        reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
      } catch {
        reduced = false;
      }
      api.setViewport(nextVp, { duration: reduced ? 0 : 280 });
      recordViewport(nextVp);
    };
    raf(() => raf(() => setTimeout(run, 24)));
  }

  function positionsDiffers(a, b, nodes) {
    for (const n of nodes || []) {
      const pa = a?.[n.id];
      const pb = b?.[n.id];
      if (!pa && !pb) continue;
      if (!pa || !pb) return true;
      if (Math.abs(pa.x - pb.x) > 0.01 || Math.abs(pa.y - pb.y) > 0.01) return true;
    }
    return false;
  }

  /** 首轮 DOM 实测完成后的旧板重叠检查：有真实重叠才弹开、记撤销快照并提示，未重叠卡片保持原位 */
  function finishInitialMeasureCheck(force = false) {
    const rec = initialMeasureRef.current;
    if (!rec || rec.done) return false;
    const lr = liveRef.current;
    if (!lr.doc.id || lr.doc.id !== rec.boardId) {
      if (rec.timer) clearTimeout(rec.timer);
      initialMeasureRef.current = null;
      return false;
    }
    if (!force && rec.received.size < rec.expectedIds.size) return false;
    rec.done = true;
    if (rec.timer) {
      clearTimeout(rec.timer);
      rec.timer = null;
    }
    const sizes = currentSizesMap(lr.doc.nodes);
    for (const [id, dims] of rec.received.entries()) sizes[id] = { width: dims.width, height: dims.height };
    const pos = livePositionsFor(lr.doc.nodes, lr.positions);
    const trueOverlaps = computeRectsOverlap(pos, sizes, 0);
    initialMeasureRef.current = null;
    if (!trueOverlaps.length) return false;
    const baseSnap = snapshotNow();
    const resolved = resolveZeroOverlap(pos, sizes, { gap: REPULSION_GAP });
    const nextPositions = roundPositionMap(resolved.positions, lr.doc.nodes);
    if (!positionsDiffers(lr.positions, nextPositions, lr.doc.nodes)) return false;
    pushPast(baseSnap);
    syncState({ positions: nextPositions });
    scheduleSave({ positions: true, delay: 180 });
    setRepulsionFeedback(resolved.movedIds, []);
    pushToast('info', `检测到 ${trueOverlaps.length} 处卡片重叠，已自动弹开，可按 ⌘Z 还原`, 4600);
    return true;
  }

  /**
   * DOM 实测尺寸回传：
   * - 首轮加载：收集整板实测尺寸后统一做旧板重叠检查；
   * - 新卡落位：按实测尺寸做二段校正（pendingPlacementRef Map，支持连续新增多张、不再过期）；
   * - 内容变高 / 切换形态：以该卡为锚点把邻居推开至零重叠，输入焦点不受影响。
   */
  function notifyNodeMeasured(nodeId, dims) {
    if (!dims || !(dims.width > 0) || !(dims.height > 0)) return false;
    const lr = liveRef.current;
    if (!lr.doc.nodes.some((n) => n.id === nodeId)) {
      pendingPlacementRef.current.delete(nodeId);
      return false;
    }
    const rec = initialMeasureRef.current;
    if (
      rec &&
      !rec.done &&
      rec.boardId === lr.doc.id &&
      rec.expectedIds.has(nodeId) &&
      !pendingPlacementRef.current.has(nodeId)
    ) {
      rec.received.set(nodeId, { width: dims.width, height: dims.height });
      if (rec.received.size >= rec.expectedIds.size) return finishInitialMeasureCheck(true);
      return false;
    }
    if (draggingRef.current) return false;
    const sizes = currentSizesMap(lr.doc.nodes);
    sizes[nodeId] = { width: dims.width, height: dims.height };

    const pending = pendingPlacementRef.current.get(nodeId);
    if (pending) {
      pendingPlacementRef.current.delete(nodeId);
      if (!lr.positions[nodeId]) return false;
      const sourceRect = pending.sourceId ? rectForNode(pending.sourceId, lr.positions, sizes) : null;
      const others = livePositionsFor(lr.doc.nodes, lr.positions);
      delete others[nodeId];
      const placement = settleNewNodePlacement({
        sourceRect,
        newNode: { id: nodeId, width: dims.width, height: dims.height },
        positions: others,
        sizes,
        direction: pending.direction,
        mode: pending.mode,
        preferred: pending.preferred || null,
        sourceId: pending.sourceId,
      });
      let nextPositions = { ...lr.positions, ...placement.displaced, [nodeId]: placement.newPosition };
      const resolved = resolveZeroOverlap(nextPositions, sizes, {
        gap: REPULSION_GAP,
        anchorIds: [nodeId],
      });
      nextPositions = roundPositionMap(resolved.positions, lr.doc.nodes);
      if (!positionsDiffers(lr.positions, nextPositions, lr.doc.nodes)) return false;
      syncState({ positions: nextPositions });
      scheduleSave({ positions: true, delay: 120 });
      scheduleGentleFollow(nodeId, pending.sourceId);
      setRepulsionFeedback([...Object.keys(placement.displaced || {}), ...(resolved.movedIds || [])], []);
      return true;
    }

    const pos = livePositionsFor(lr.doc.nodes, lr.positions);
    const touched = computeRectsOverlap(pos, sizes, 0).filter((o) => o.a === nodeId || o.b === nodeId);
    if (!touched.length) return false;
    const resolved = resolveZeroOverlap(pos, sizes, {
      gap: REPULSION_GAP,
      anchorIds: [nodeId],
    });
    const nextPositions = roundPositionMap(resolved.positions, lr.doc.nodes);
    if (!positionsDiffers(lr.positions, nextPositions, lr.doc.nodes)) return false;
    syncState({ positions: nextPositions });
    scheduleSave({ positions: true, delay: 140 });
    setRepulsionFeedback(resolved.movedIds, []);
    return true;
  }

  /** 为即将新增的卡片计算贴身落位与级联排挤 */
  function placeNewNode(lr, newId, own, { sourceId = null, mode = 'free', preferred = null } = {}) {
    const positionsMap = livePositionsFor(lr.doc.nodes, lr.positions);
    const sizes = currentSizesMap(lr.doc.nodes);
    const sourceRect = sourceId ? rectForNode(sourceId, positionsMap, sizes) : null;
    return settleNewNodePlacement({
      sourceRect,
      newNode: { id: newId, ...own },
      positions: positionsMap,
      sizes,
      direction: layoutDirRef.current,
      mode,
      preferred,
      sourceId,
    });
  }

  /** 新卡落位后的公共提交：入撤销栈、写文档与坐标、记录二段校正并触发轻柔跟随 */
  function commitNewNode({ lr, node, placement, addedEdges = null, sourceId = null, mode, direction, preferred = null }) {
    const id = node.id;
    pushPast(snapshotNow());
    const edges = addedEdges === null ? lr.doc.edges : [...lr.doc.edges, ...addedEdges];
    const nextDoc = { ...lr.doc, nodes: [...lr.doc.nodes, node], edges };
    const own = estimateNodeSize(node);
    const sizes = currentSizesMap(lr.doc.nodes);
    sizes[id] = own;
    let nextPositions = { ...lr.positions, ...placement.displaced, [id]: placement.newPosition };
    const resolved = resolveZeroOverlap(nextPositions, sizes, { gap: REPULSION_GAP, anchorIds: [id] });
    nextPositions = roundPositionMap(resolved.positions, nextDoc.nodes);
    pendingPlacementRef.current.set(id, {
      nodeId: id,
      sourceId,
      mode,
      direction,
      preferred,
      placedPosition: nextPositions[id] || placement.newPosition,
    });
    syncState({
      doc: nextDoc,
      positions: nextPositions,
      selection: { type: 'node', id },
      drawerOpen: !isNarrowWindow(),
      drawerTab: 'inspect',
      editingEdgeId: null,
    });
    scheduleSave({ semantic: true, delay: 120 });
    scheduleGentleFollow(id, sourceId);
    if (resolved.movedIds && resolved.movedIds.length) setRepulsionFeedback(resolved.movedIds, []);
    return id;
  }

  function addBoardNode(position) {
    const lr = liveRef.current;
    if (!lr.doc.id) return null;
    const id = findNextNodeId(lr.doc.nodes);
    const node = createNode(id);
    const own = estimateNodeSize(node);
    const dir = layoutDirRef.current;
    const hasExplicit = isFinitePos(position);
    let sourceId = null;
    let mode = 'free';
    let preferred = null;
    if (hasExplicit) {
      preferred = { x: position.x - own.width / 2, y: position.y - own.height / 2 };
    } else if (lr.selection?.type === 'node' && lr.doc.nodes.some((n) => n.id === lr.selection.id)) {
      sourceId = lr.selection.id;
      mode = 'free';
    } else {
      // 无选中卡片：落在当前视口可见安全区中心（自动扣除顶栏、底栏与即将展开的抽屉）
      const api = canvasApiRef.current;
      let vp = { x: 0, y: 0, zoom: 1 };
      try {
        vp = api?.getViewport?.() || vp;
      } catch {
        /* 使用默认视口 */
      }
      const center = safeRectCenterToFlow({ safeRect: safeRectForPlacement(!isNarrowWindow()), viewport: vp });
      preferred = { x: center.x - own.width / 2, y: center.y - own.height / 2 };
    }
    const placement = placeNewNode(lr, id, own, { sourceId, mode, preferred });
    return commitNewNode({ lr, node, placement, sourceId, mode, direction: dir, preferred });
  }

  function addSerialChild(sourceId, label = '') {
    const lr = liveRef.current;
    if (!lr.doc.id) return null;
    const sid = sourceId || (lr.selection?.type === 'node' ? lr.selection.id : null);
    if (!sid) {
      pushToast('info', '先选中一张卡片，再按 Tab 新增下游卡片', 2600);
      return null;
    }
    const src = lr.doc.nodes.find((n) => n.id === sid);
    if (!src) return null;
    const dir = layoutDirRef.current;
    const newId = findNextNodeId(lr.doc.nodes);
    const node = createNode(newId);
    const own = estimateNodeSize(node);
    const placement = placeNewNode(lr, newId, own, { sourceId: sid, mode: 'child' });
    const edge = { id: `${sid}->${newId}`, source: sid, target: newId, label };
    return commitNewNode({
      lr,
      node,
      placement,
      addedEdges: [edge],
      sourceId: sid,
      mode: 'child',
      direction: dir,
    });
  }

  function addSibling(fromId) {
    const lr = liveRef.current;
    if (!lr.doc.id) return null;
    const sid = fromId || (lr.selection?.type === 'node' ? lr.selection.id : null);
    if (!sid) {
      pushToast('info', '先选中一张卡片，再按 Enter 新增并列卡片', 2600);
      return null;
    }
    const src = lr.doc.nodes.find((n) => n.id === sid);
    if (!src) return null;
    const dir = layoutDirRef.current;
    const newId = findNextNodeId(lr.doc.nodes);
    const node = createNode(newId);
    const own = estimateNodeSize(node);
    const placement = placeNewNode(lr, newId, own, { sourceId: sid, mode: 'sibling' });
    // 并列兄弟节点：共享选中节点的上游连线（复制相同来源、关系标签与方向）
    const addedEdges = [];
    const seenSources = new Set();
    for (const e of lr.doc.edges) {
      if (e.target !== sid) continue;
      if (seenSources.has(e.source) || e.source === newId) continue;
      seenSources.add(e.source);
      const eid = `${e.source}->${newId}`;
      if (lr.doc.edges.some((x) => x.id === eid)) continue;
      const copy = { id: eid, source: e.source, target: newId, label: e.label || '' };
      if (e.direction === 'both' || e.direction === 'none') copy.direction = e.direction;
      addedEdges.push(copy);
    }
    return commitNewNode({
      lr,
      node,
      placement,
      addedEdges,
      sourceId: sid,
      mode: 'sibling',
      direction: dir,
    });
  }

  /** 删除一组节点及其相连连线与坐标/弯折；单卡与批量删除共用同一撤销与保存管线 */
  function removeNodesFromDoc(ids, { closeDrawerWhenNoSelection = false } = {}) {
    const lr = liveRef.current;
    const idSet = new Set(ids);
    pushPast(snapshotNow());
    const nextNodes = lr.doc.nodes.filter((n) => !idSet.has(n.id));
    const nextEdges = lr.doc.edges.filter((e) => !idSet.has(e.source) && !idSet.has(e.target));
    const nextPositions = { ...lr.positions };
    for (const id of ids) delete nextPositions[id];
    const wasSelected = lr.selection?.type === 'node' && idSet.has(lr.selection.id);
    const nextMulti = lr.multiSelection.filter((id) => !idSet.has(id));
    const patch = {
      doc: { ...lr.doc, nodes: nextNodes, edges: nextEdges },
      positions: nextPositions,
      edgeBends: pruneEdgeBends(lr.edgeBends, nextEdges),
      selection: wasSelected ? null : lr.selection,
      multiSelection: nextMulti.length >= 2 ? nextMulti : [],
      editingEdgeId: null,
    };
    if (wasSelected || (closeDrawerWhenNoSelection && !patch.selection)) patch.drawerOpen = false;
    syncState(patch);
    scheduleSave({ semantic: true, delay: 100 });
    return true;
  }

  /** 按节点 id 乐观删除整张卡片及相连连线（可撤销，保存失败沿用统一回滚管线） */
  function deleteNodeById(nodeId) {
    const lr = liveRef.current;
    if (!lr.doc.id || !nodeId) return false;
    const node = lr.doc.nodes.find((n) => n.id === nodeId);
    if (!node) return false;
    return removeNodesFromDoc([nodeId]);
  }

  /** 多选批量删除：安全确认对话框（展示卡片数与被牵连连线数） */
  function openDeleteNodesDialog() {
    const lr = liveRef.current;
    if (!lr.doc.id) return false;
    const ids = sanitizeNodeIdList(lr.multiSelection);
    if (ids.length < 2) return false;
    const idSet = new Set(ids);
    const edgeCount = lr.doc.edges.filter((e) => idSet.has(e.source) || idSet.has(e.target)).length;
    setDialog({ type: 'deleteNodes', ids, count: ids.length, edgeCount });
    return true;
  }

  /** 批量删除整组卡片及相连连线（单次 pushPast，可一步撤销） */
  function deleteNodesByIds(ids) {
    const lr = liveRef.current;
    if (!lr.doc.id) return false;
    const valid = sanitizeNodeIdList(ids);
    if (!valid.length) return false;
    return removeNodesFromDoc(valid, { closeDrawerWhenNoSelection: true });
  }

  /** 打开删除整张卡片的中文确认框（记录标题、节点 id 与相连连线数） */
  function openDeleteNodeDialog(nodeId) {
    const lr = liveRef.current;
    if (!lr.doc.id || !nodeId) return false;
    const node = lr.doc.nodes.find((n) => n.id === nodeId);
    if (!node) return false;
    const edgeCount = lr.doc.edges.filter((e) => e.source === nodeId || e.target === nodeId).length;
    const title = String(node.title ?? '').replace(/\s+/g, ' ').trim() || '未命名节点';
    setDialog({
      type: 'deleteNode',
      nodeId,
      title,
      edgeCount,
      returnFocusNodeId: nodeId,
    });
    return true;
  }

  function deleteSelection() {
    const lr = liveRef.current;
    if (!lr.doc.id) return false;
    if (lr.multiSelection.length >= 2) return openDeleteNodesDialog();
    const sel = lr.selection;
    if (!sel) return false;
    if (sel.type === 'node') {
      return deleteNodeById(sel.id);
    }
    return sel.type === 'edge' && deleteEdgeById(sel.id);
  }

  function deleteEdgeById(edgeId) {
    const lr = liveRef.current;
    if (!lr.doc.id || !lr.doc.edges.some((e) => e.id === edgeId)) return false;
    pushPast(snapshotNow());
    const nextEdges = lr.doc.edges.filter((e) => e.id !== edgeId);
    syncState({
      doc: { ...lr.doc, edges: nextEdges },
      edgeBends: pruneEdgeBends(lr.edgeBends, nextEdges),
      selection: null,
      editingEdgeId: null,
    });
    scheduleSave({ semantic: true, delay: 100 });
    return true;
  }

  function connectNodes(connection, label = '') {
    const lr = liveRef.current;
    if (!lr.doc.id) return false;
    const res = normalizeConnection(connection, lr.doc.edges);
    if (res.error) {
      pushToast('warning', res.error, 2400);
      return false;
    }
    const ids = new Set(lr.doc.nodes.map((n) => n.id));
    if (!ids.has(res.edge.source) || !ids.has(res.edge.target)) return false;
    pushPast(snapshotNow());
    const nextDoc = { ...lr.doc, edges: [...lr.doc.edges, { ...res.edge, label }] };
    syncState({
      doc: nextDoc,
      selection: { type: 'edge', id: res.edge.id },
      editingEdgeId: null,
    });
    scheduleSave({ semantic: true, delay: 120 });
    return true;
  }

  // ---------- 拖拽 / 坐标 / 视口 / 自动排版 ----------
  function applyPositionChanges(changes, opts = {}) {
    const lr = liveRef.current;
    if (!lr.doc.id) return null;
    const valid = [];
    for (const c of changes || []) {
      if (!c || c.type !== 'position' || !c.position || !isFinitePos(c.position)) continue;
      valid.push(c);
    }
    if (!valid.length) return null;
    const dragged = draggingRef.current
      ? dragIdsRef.current.filter((id) => lr.doc.nodes.some((n) => n.id === id))
      : [];
    if (dragged.length) {
      const draggedSet = new Set(dragged);
      const origins = dragged.length === 1 ? dragBaselineRef.current?.positions : null;
      const base = livePositionsFor(lr.doc.nodes, origins || lr.positions);
      const targets = {};
      for (const c of valid) {
        const p = { x: c.position.x, y: c.position.y };
        if (draggedSet.has(c.id)) targets[c.id] = p;
        else base[c.id] = p;
      }
      for (const id of dragged) {
        if (!targets[id] && base[id]) targets[id] = base[id];
      }
      if (targets[dragged[0]]) {
        const sizes = currentSizesMap(lr.doc.nodes);
        const preview = origins && previewCardDrag(base, sizes, dragged[0], targets[dragged[0]], opts.pointer);
        const result = preview || applyDragRepulsion(base, sizes, dragged, targets, {
          gap: REPULSION_GAP,
          range: REPULSION_RANGE,
        });
        const outPositions = result && result.positions ? result.positions : base;
        const outChanges = Object.keys(outPositions).map((id) => ({
          type: 'position',
          id,
          position: outPositions[id],
        }));
        const nextPositions = applyPositionChangesPure(lr.positions, outChanges);
        if (nextPositions) syncState({ positions: nextPositions });
        const pushedIds = Array.isArray(result?.pushedIds)
          ? result.pushedIds.filter((id) => id !== undefined && !draggedSet.has(id))
          : [];
        const resistedIds = Array.isArray(result?.resistedIds)
          ? result.resistedIds.filter((id) => draggedSet.has(id))
          : [];
        if (pushedIds.length || resistedIds.length) {
          setRepulsionFeedback(pushedIds, dragged);
        }
        return {
          positions: nextPositions || lr.positions,
          swapId: result.swapId,
          pushedIds,
          resistedIds,
        };
      }
    }
    const nextPositions = applyPositionChangesPure(lr.positions, valid);
    if (nextPositions) syncState({ positions: nextPositions });
    return nextPositions ? { positions: nextPositions, pushedIds: [], resistedIds: [] } : null;
  }

  function handleNodeDragStart(opts = {}) {
    draggingRef.current = true;
    dragBaselineRef.current = snapshotNow();
    const raw = Array.isArray(opts?.draggedIds)
      ? opts.draggedIds
      : opts?.nodeId
        ? [opts.nodeId]
        : [];
    const seen = new Set();
    dragIdsRef.current = raw.filter((id) => {
      if (!id || seen.has(id)) return false;
      seen.add(id);
      return true;
    });
    pendingPlacementRef.current.clear();
    if (initialMeasureRef.current) {
      if (initialMeasureRef.current.timer) clearTimeout(initialMeasureRef.current.timer);
      initialMeasureRef.current = null;
    }
  }

  function handleNodeDragStop(opts = {}) {
    const lr = liveRef.current;
    const draggedRaw =
      Array.isArray(opts?.draggedIds) && opts.draggedIds.length ? opts.draggedIds : dragIdsRef.current || [];
    const dragged = draggedRaw.filter((id) => lr.doc.nodes.some((n) => n.id === id));
    draggingRef.current = false;
    dragIdsRef.current = [];
    const base = dragBaselineRef.current;
    dragBaselineRef.current = null;
    if (!base) {
      setTimeout(() => maybeApplyPendingExternal(), 0);
      return false;
    }
    if (!lr.doc.id) {
      setTimeout(() => maybeApplyPendingExternal(), 0);
      return false;
    }
    if (dragged.length) {
      const sizes = currentSizesMap(lr.doc.nodes);
      const cur = livePositionsFor(lr.doc.nodes, lr.positions);
      const anchors = opts.swapId ? [...dragged, opts.swapId] : dragged;
      const settled = settleDragRelease(cur, sizes, anchors, { gap: REPULSION_GAP });
      let out = settled && settled.positions ? settled.positions : cur;
      let rounded = roundPositionMap(out, lr.doc.nodes);
      let movedIds = Array.isArray(settled?.movedIds) ? settled.movedIds.slice() : [];
      const remaining = computeRectsOverlap(rounded, sizes, REPULSION_GAP);
      if (remaining.length) {
        const resolved = resolveZeroOverlap(rounded, sizes, { gap: REPULSION_GAP, anchorIds: anchors });
        out = resolved.positions;
        rounded = roundPositionMap(out, lr.doc.nodes);
        for (const id of resolved.movedIds || []) if (!movedIds.includes(id)) movedIds.push(id);
      }
      if (positionsDiffers(lr.positions, rounded, lr.doc.nodes)) {
        syncState({ positions: rounded });
      }
      if (movedIds.length) setRepulsionFeedback(movedIds, []);
    }
    const nowPositions = prunePositions(liveRef.current.positions, lr.doc.nodes);
    if (samePositionMap(base.positions, nowPositions)) {
      setTimeout(() => maybeApplyPendingExternal(), 0);
      return false;
    }
    pushPast(base);
    scheduleSave({ positions: true, delay: 80 });
    // 拖拽期间被推迟的外部更新，到此才允许应用（并会重置撤销栈，避免撤销回退外部内容）
    setTimeout(() => maybeApplyPendingExternal(), 0);
    return true;
  }

  function recordViewport(vp) {
    const lr = liveRef.current;
    if (!lr.doc.id) return;
    if (!vp || !Number.isFinite(vp.x) || !Number.isFinite(vp.y) || !Number.isFinite(vp.zoom)) return;
    const v = {
      x: Math.round(vp.x * 100) / 100,
      y: Math.round(vp.y * 100) / 100,
      zoom: Math.round(vp.zoom * 1000) / 1000,
    };
    const prev = lastSavedViewportRef.current;
    if (prev && Math.abs(prev.x - v.x) < 0.5 && Math.abs(prev.y - v.y) < 0.5 && Math.abs(prev.zoom - v.zoom) < 0.002) {
      return;
    }
    lastSavedViewportRef.current = v;
    scheduleSave({ viewport: v, delay: 700 });
  }

  // ---------- 连线手动弯折（拖线身掰弯）：拖动中只预览，松手才入撤销栈并落盘 ----------
  function beginEdgeBend(edgeId) {
    if (!liveRef.current.doc.edges.some((e) => e.id === edgeId)) return false;
    bendingRef.current = true;
    bendBaselineRef.current = snapshotNow();
    return true;
  }

  function previewEdgeBend(edgeId, bend) {
    const lr = liveRef.current;
    if (!lr.doc.edges.some((e) => e.id === edgeId)) return false;
    const nb = normalizeBend(bend);
    const cur = lr.edgeBends ? lr.edgeBends[edgeId] : null;
    if (!nb && !cur) return false;
    if (nb && cur && Math.abs(cur.dx - nb.dx) < 0.01 && Math.abs(cur.dy - nb.dy) < 0.01) return false;
    const next = { ...lr.edgeBends };
    if (nb) next[edgeId] = nb;
    else delete next[edgeId];
    syncState({ edgeBends: next });
    return true;
  }

  function endEdgeBend() {
    bendingRef.current = false;
    const base = bendBaselineRef.current;
    bendBaselineRef.current = null;
    if (!base) {
      setTimeout(() => maybeApplyPendingExternal(), 0);
      return false;
    }
    const lr = liveRef.current;
    const now = pruneEdgeBends(lr.edgeBends, lr.doc.edges);
    if (sameEdgeBends(base.edgeBends, now)) {
      setTimeout(() => maybeApplyPendingExternal(), 0);
      return false;
    }
    pushPast(base);
    scheduleSave({ positions: true, delay: 80 });
    setTimeout(() => maybeApplyPendingExternal(), 0);
    return true;
  }

  function cancelEdgeBend() {
    bendingRef.current = false;
    const base = bendBaselineRef.current;
    bendBaselineRef.current = null;
    if (!base) return false;
    const lr = liveRef.current;
    const next = pruneEdgeBends(base.edgeBends || {}, lr.doc.edges);
    if (!sameEdgeBends(next, pruneEdgeBends(lr.edgeBends, lr.doc.edges))) {
      syncState({ edgeBends: next });
    }
    setTimeout(() => maybeApplyPendingExternal(), 0);
    return true;
  }

  function resetEdgeBend(edgeId) {
    const lr = liveRef.current;
    if (!lr.doc.id || !lr.edgeBends || !lr.edgeBends[edgeId]) return false;
    pushPast(snapshotNow());
    const next = { ...lr.edgeBends };
    delete next[edgeId];
    syncState({ edgeBends: next });
    scheduleSave({ positions: true, delay: 80 });
    return true;
  }

  function requestFit(options) {
    setFitRequest({ nonce: ++fitSeqRef.current, options: options || null });
  }

  function registerCanvasApi(api) {
    canvasApiRef.current = api;
  }

  /** 导航定位：把节点或连线中点移到画布安全区中心（不遮在顶栏/底栏/抽屉/搜索面板下） */
  function locateOnCanvas(type, id) {
    const api = canvasApiRef.current;
    if (!api || typeof api.locateEntity !== 'function') return false;
    try {
      return Boolean(api.locateEntity(type, id));
    } catch {
      return false;
    }
  }

  function autoLayout(direction) {
    const dir = direction === 'TB' ? 'TB' : 'LR';
    const lr = liveRef.current;
    if (!lr.doc.id) return;
    if (dir !== layoutDirRef.current) changeLayoutDir(dir);
    if (!lr.doc.nodes.length) {
      pushToast('info', '当前没有卡片可以排版', 2200);
      return;
    }
    const sizes = currentSizesMap(lr.doc.nodes);
    const rawPositions = computeDagreLayout(lr.doc.nodes, lr.doc.edges, dir, sizes);
    const resolved = resolveZeroOverlap(rawPositions, sizes, { gap: REPULSION_GAP });
    const nextPositions = roundPositionMap(resolved.positions, lr.doc.nodes);
    pushPast(snapshotNow());
    syncState({ positions: nextPositions });
    scheduleSave({ positions: true, delay: 100 });
    requestFit({ duration: 280 });
    pulseLayoutSettle();
    pushToast('info', dir === 'LR' ? '已按「左 → 右」自动排版' : '已按「上 → 下」自动排版', 2200);
  }

  /** 一键整理：严格沿用当前已选排版方向（左→右 / 上→下），消除重叠后适应画面；可撤销/重做，空画布不报错 */
  function tidyLayout() {
    const lr = liveRef.current;
    if (!lr.doc.id) return false;
    if (!lr.doc.nodes.length) {
      pushToast('info', '当前没有卡片可以整理', 2200);
      return false;
    }
    const direction = layoutDirRef.current === 'TB' ? 'TB' : 'LR';
    const sizes = currentSizesMap(lr.doc.nodes);
    const { positions: rawPositions } = computeTidyLayout(lr.doc.nodes, lr.doc.edges, {
      direction, sizes, edgeBends: lr.edgeBends,
    });
    if (!rawPositions || !Object.keys(rawPositions).length) return false;
    const resolved = resolveZeroOverlap(rawPositions, sizes, { gap: REPULSION_GAP });
    const nextPositions = roundPositionMap(resolved.positions, lr.doc.nodes);
    pushPast(snapshotNow());
    syncState({ positions: nextPositions });
    scheduleSave({ positions: true, delay: 100 });
    requestFit({ duration: 280 });
    pulseLayoutSettle();
    pushToast('info', `已一键整理（${direction === 'LR' ? '左 → 右' : '上 → 下'}）`, 2400);
    return true;
  }

  function zoomIn() {
    canvasApiRef.current?.zoomIn?.({ duration: 180 });
  }

  function zoomOut() {
    canvasApiRef.current?.zoomOut?.({ duration: 180 });
  }

  function fitCanvas(options) {
    if (canvasApiRef.current?.fitView) {
      canvasApiRef.current.fitView({ duration: 240, ...(options || {}), padding: FIT_PADDING });
    } else {
      requestFit(options);
    }
  }

  // ---------- 源码抽屉 / 复制给 AI ----------
  function updateSourceDraft(text) {
    const mdNow = serializeDoc(liveRef.current.doc);
    const next = text === null || text === mdNow ? null : String(text);
    syncState({ sourceDraft: next });
  }

  function resetSourceDraft() {
    syncState({ sourceDraft: null });
    setTimeout(() => maybeApplyPendingExternal(), 0);
  }

  async function saveSourceDraft(text) {
    const lr = liveRef.current;
    const id = lr.doc.id;
    if (!id) return false;
    const raw = String(text ?? '');
    if (!raw.trim()) {
      pushToast('warning', '源码内容不能为空', 2400);
      return false;
    }
    // 先做一次本地解析，挡住明显无法解析的输入（解析器本身很宽容，这里主要防空内容）
    parseArchMd(raw);
    setSourceSaving(true);
    try {
      await flushSave();
      const board = await apiUpdateBoard(id, { archMd: raw, clientId: clientIdRef.current });
      if (!aliveRef.current) return false;
      const prev = liveRef.current;
      if (prev.doc.id !== id) return true;
      const {
        nextDoc,
        nextPositions,
        nextEdgeBends,
        nextSel,
        nextBoards,
        filled,
      } = buildBoardSyncState({
        board,
        prevDoc: prev.doc,
        prevPositions: prev.positions,
        prevSelection: prev.selection,
        prevBoards: prev.boards,
        direction: layoutDirRef.current,
      });
      pushPast(snapshotNow());
      // 保存请求返回时若用户已在源码框继续输入，保留新草稿，绝不覆盖丢失
      const latestDraft = prev.sourceDraft;
      const nextLiveMd = serializeDoc(nextDoc);
      const keepNewDraft = latestDraft !== null && latestDraft !== raw && latestDraft !== nextLiveMd;
      syncState({
        doc: nextDoc,
        positions: nextPositions,
        edgeBends: nextEdgeBends,
        selection: nextSel,
        editingEdgeId: null,
        sourceDraft: keepNewDraft ? latestDraft : null,
        boards: nextBoards,
        saving: 'saved',
      });
      confirmBoardSnapshot(board, nextPositions, nextEdgeBends, id);
      setLastSyncedAt(Date.now());
      if (filled) scheduleSave({ positions: true, delay: 500 });
      if (keepNewDraft) {
        pushToast(
          'success',
          `源码已保存，画布已同步；保存期间继续输入的内容已保留为未保存草稿（${board.nodes.length} 张卡片）`,
          4400,
        );
      } else {
        pushToast('success', `源码已保存，画布已同步（${board.nodes.length} 张卡片）`, 3000);
      }
      return true;
    } catch (err) {
      pushToast('error', `源码保存失败：${err.message}`, 4600);
      return false;
    } finally {
      if (aliveRef.current) setSourceSaving(false);
    }
  }

  async function copyArchMd() {
    const md = serializeDoc(liveRef.current.doc);
    const ok = await copyText(md);
    const tk = estimateTokens(md);
    if (ok) pushToast('success', `已复制精简 .arch.md（约 ${tk} 词元），可直接粘贴给 AI`, 3000);
    else pushToast('error', '复制失败，请打开「AI 源码」手动复制', 3600);
    return ok;
  }

  // ---------- 对话框 ----------
  function openDialog(dialogData) {
    setDialog(dialogData || null);
  }

  function closeDialog() {
    setDialog(null);
  }

  // ---------- 初始化与清理 ----------
  useEffect(() => {
    aliveRef.current = true;
    void refreshHealth();
    (async () => {
      try {
        const [listResult, uiResult] = await Promise.allSettled([listBoards(), getUiState()]);
        if (!aliveRef.current) return;
        if (listResult.status === 'rejected') throw listResult.reason;
        const list = listResult.value;
        const serverState = uiResult.status === 'fulfilled' ? applyUiStateSnapshot(uiResult.value) : null;
        syncState({ boards: list });
        setListLoaded(true);
        listLoadedRef.current = true;
        if (!list.length) {
          setLoadingBoard(false);
          // 列表为空时清理残留的死 ID（localStorage 与服务端都回到空状态）
          persistLastBoard(null);
          return;
        }
        const pick = pickInitialBoard(list, serverState);
        if (pick.id) await loadBoard(pick.id);
        else setLoadingBoard(false);
      } catch (err) {
        if (!aliveRef.current) return;
        setListLoaded(true);
        listLoadedRef.current = true;
        setLoadingBoard(false);
        pushToast('error', `无法载入方案列表：${err.message}`, 4600);
      }
    })();
    return () => {
      aliveRef.current = false;
      saveRef.current.disposed = true;
      if (saveRef.current.timer) clearTimeout(saveRef.current.timer);
      if (boardsRefreshTimerRef.current) clearTimeout(boardsRefreshTimerRef.current);
      if (highlightTimerRef.current) clearTimeout(highlightTimerRef.current);
      if (shutdownTimerRef.current) clearTimeout(shutdownTimerRef.current);
      if (repulsionFeedbackTimerRef.current) clearTimeout(repulsionFeedbackTimerRef.current);
      if (initialMeasureRef.current?.timer) clearTimeout(initialMeasureRef.current.timer);
      for (const timer of toastTimersRef.current.values()) clearTimeout(timer);
      toastTimersRef.current.clear();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const { connected, reconnect: reconnectSse, halt: haltSse } = useSse(handleSseEvent);

  function reconnectNow() {
    reconnectSse();
    void refreshHealth();
    void reloadBoards();
  }

  return {
    // 列表与文档
    boards,
    recentBoardIds,
    listLoaded,
    currentId,
    doc,
    positions,
    edgeBends,
    loadingBoard,
    loadError,
    shutdownState,
    confirmShutdown,
    retryLoad,
    dismissLoadError,
    selectedNode,
    selectedEdge,
    selection,
    multiSelection,
    layoutSettling,
    repellingIds,
    resistingIds,
    // 协作与同步状态
    connected,
    boardsDir,
    saveLocation,
    copySavePath,
    reconnectNow,
    saving,
    externalPending,
    lastSyncedAt,
    liveArchMd,
    tokenEstimate,
    highlightIds,
    sourceDraft,
    sourceDirty,
    sourceSaving,
    // 界面状态
    drawerOpen,
    drawerTab,
    dialog,
    toasts,
    theme,
    layoutDir,
    canvasMode,
    spacePanning,
    effectiveMode,
    isPanMode,
    editingEdgeId,
    viewportTarget,
    fitRequest,
    // 历史
    canUndo,
    canRedo,
    // 界面操作
    setTheme,
    setCanvasMode,
    setSpacePanning,
    pushToast,
    dismissToast,
    openDialog,
    closeDialog,
    openDrawer,
    closeDrawer,
    setDrawerTab: changeDrawerTab,
    selectNode,
    selectEdge,
    clearSelection,
    setMultiSelection,
    completeMarqueeSelection,
    toggleNodeSelection,
    selectAllNodes,
    handlePaneClick,
    handleEscape,
    startInlineEdit,
    endInlineEdit,
    // 方案操作
    switchBoard,
    createBoard,
    duplicateBoard,
    deleteCurrentBoard,
    reloadBoards,
    suggestBoardTitle,
    // 文档操作
    updateNodeField,
    setNodeForm,
    setNodeColumns: (id, count) => updateNodeTags(id, (tags) => setDetailColumns(tags, count)),
    setNodeColor,
    openCompareTitleEditor,
    openDeleteNodeDialog,
    deleteNodeById,
    inspectorFocus,
    consumeInspectorFocus,
    setNodeTaskDone,
    toggleTaskDone,
    batchSetNodeColor,
    batchSetNodeForm,
    batchAlignNodes,
    openDeleteNodesDialog,
    deleteNodesByIds,
    updateCompareColumns,
    swapCompareColumns,
    addCompareItem,
    updateCompareItem,
    removeCompareItem,
    setCompareTitles,
    addNodeTag,
    removeNodeTag,
    updateBoardTitle,
    updateBoardDesc,
    renameCurrentBoard,
    updateEdgeLabel,
    updateEdgeDirection,
    reverseEdge,
    startEdgeEdit,
    stopEdgeEdit,
    commitEdgeLabel,
    beginEdgeBend,
    previewEdgeBend,
    endEdgeBend,
    cancelEdgeBend,
    resetEdgeBend,
    mutateDoc,
    // 图操作
    addBoardNode,
    addSerialChild,
    addSibling,
    deleteSelection,
    deleteEdgeById,
    connectNodes,
    undo,
    redo,
    autoLayout,
    tidyLayout,
    // 画布事件
    applyPositionChanges,
    handleNodeDragStart,
    handleNodeDragStop,
    recordViewport,
    requestFit,
    registerCanvasApi,
    locateOnCanvas,
    notifyNodeMeasured,
    zoomIn,
    zoomOut,
    fitCanvas,
    // 源码与 AI 协作
    updateSourceDraft,
    resetSourceDraft,
    saveSourceDraft,
    copyArchMd,
    // 外部同步
    maybeApplyPendingExternal,
    handleSseEvent,
    saveNow: flushSave,
    retrySave: () => scheduleSave({ semantic: true, delay: 0 }),
  };
}
