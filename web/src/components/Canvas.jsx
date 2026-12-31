import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ReactFlow,
  Background,
  BackgroundVariant,
  ConnectionMode,
  ConnectionLineType,
  MiniMap,
  useReactFlow,
  useUpdateNodeInternals,
} from '@xyflow/react';
import ArchNode from './ArchNode.jsx';
import ArchEdge from './ArchEdge.jsx';
import { PlusIcon, CodeIcon, LogoIcon, HandIcon, MarqueeIcon } from './Icons.jsx';
import { isEditableTarget } from '../utils/dom.js';
import { FIT_PADDING } from '../utils/viewport.js';
import { setHoveredEdgeId, clearHoveredEdgeId } from '../utils/edgeHover.js';
import { computeBoardLabelLayout } from '../utils/labelLayout.js';
import { computePortFanout } from '../utils/portFanout.js';
import { estimateNodeSize } from '../utils/cardTypes.js';
import { getCanvasBgConfig, useCanvasBg } from '../utils/canvasBackground.js';
import {
  clearSearchHighlight,
  computeFocusScope,
  getHoveredNodeId,
  getLocalFocus,
  requestLocalFocus,
  setHoveredNodeId,
  useLocalFocus,
  useMinimapOpen,
  useSearchHit,
} from '../utils/navView.js';
import {
  clearFocusPulses,
  setInkPulseDragging,
  triggerDragPulse,
  triggerEdgePulse,
  triggerFocusWave,
  triggerNodeHoverPulse,
} from '../utils/inkPulse.js';

function cssEscape(value) {
  if (typeof CSS !== 'undefined' && typeof CSS.escape === 'function') return CSS.escape(String(value));
  return String(value).replace(/["\\]/g, '\\$&');
}

const NODE_TYPES = { arch: ArchNode };
const EDGE_TYPES = { arch: ArchEdge };

const DIRECTION_ZH = { left: '左', right: '右', up: '上', down: '下' };

// 移动模式（抓手）：只有画布外的浮层（空态/错误条/加载）与 React Flow 自带的控制面板保持可点；
// 卡片、连线、连线标签、卡片内按钮等一律不拦截，保证「压在卡片/连线任意位置拖拽都只平移画布」。
const PAN_BLOCK_SELECTOR =
  '.canvas-empty, .canvas-error-banner, .canvas-loading, .react-flow__controls, .react-flow__minimap, .react-flow__panel';

function shouldIgnorePanEvent(target) {
  return Boolean(target instanceof Element && target.closest(PAN_BLOCK_SELECTOR));
}

// 窄屏断点与样式表的 max-width: 760px 保持一致：点选卡片只选中、不自动弹底部抽屉
const NARROW_VIEWPORT_QUERY = '(max-width: 760px)';
function isNarrowViewport() {
  return (
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia(NARROW_VIEWPORT_QUERY).matches
  );
}

// React Flow 的读屏文案全部中文化，避免出现英文
const ARIA_LABEL_CONFIG = {
  'node.a11yDescription.default': '卡片。按回车或空格选中并打开属性，按 Delete 删除；按 Tab 在卡片与连线间切换焦点。',
  'node.a11yDescription.keyboardDisabled': '当前已关闭卡片的键盘移动',
  'node.a11yDescription.ariaLiveMessage': ({ direction, x, y }) =>
    `已向${DIRECTION_ZH[direction] || direction}移动到横坐标 ${x}，纵坐标 ${y}`,
  'edge.a11yDescription.default': '连线。按回车或空格选中并打开属性，按 Delete 删除；按 Tab 在卡片与连线间切换焦点。',
  'controls.ariaLabel': '画布控制',
  'controls.zoomIn.ariaLabel': '放大画布',
  'controls.zoomOut.ariaLabel': '缩小画布',
  'controls.fitView.ariaLabel': '适应画面',
  'controls.interactive.ariaLabel': '切换交互',
  'minimap.ariaLabel': '画布缩略图',
  'handle.ariaLabel': '连接点',
};

const RF_PROPS = {
  proOptions: { hideAttribution: true },
  deleteKeyCode: null,
  selectionKeyCode: null,
  multiSelectionKeyCode: null,
  panActivationKeyCode: null,
  connectionMode: ConnectionMode.Strict,
  connectionRadius: 30,
  connectionLineType: ConnectionLineType.Bezier,
  defaultViewport: { x: 0, y: 0, zoom: 1 },
  minZoom: 0.25,
  maxZoom: 2,
  panOnScroll: false,
  zoomOnDoubleClick: false,
  zoomOnScroll: true,
  zoomOnPinch: true,
  panOnDrag: true,
  nodesDraggable: true,
  nodesConnectable: true,
  nodesFocusable: true,
  edgesFocusable: true,
  elementsSelectable: false,
  selectNodesOnDrag: false,
  elevateNodesOnSelect: false,
  elevateEdgesOnSelect: false,
};

function nodeAriaLabel(n) {
  const title = String(n?.title || '').trim() || '未命名节点';
  const detail = String(n?.detail || '').trim();
  return `卡片 ${n?.id || ''}：${title}${detail ? `，简介：${detail}` : ''}`;
}

function edgeAriaLabel(e) {
  const label = String(e?.label || '').trim();
  const dir = e?.direction === 'both' ? '双向' : e?.direction === 'none' ? '无向' : '单向';
  return `连线 ${e?.source || ''} 到 ${e?.target || ''}（${dir}）${label ? `，关系：${label}` : ''}`;
}

const CONNECTION_LINE_STYLE = { stroke: 'var(--edge-active)', strokeWidth: 2 };

function samePillMeta(a, b) {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    a.cleanLabel === b.cleanLabel &&
    a.selected === b.selected &&
    a.editing === b.editing &&
    a.groupCount === b.groupCount &&
    a.suppress === b.suppress &&
    a.showPill === b.showPill &&
    a.pillKey === b.pillKey &&
    a.editKey === b.editKey
  );
}

function samePlacement(a, b) {
  if (a === b) return true;
  if (!a || !b) return false;
  return a.x === b.x && a.y === b.y && a.shifted === b.shifted && a.leaderDist === b.leaderDist;
}

function sameBend(a, b) {
  if (a === b) return true;
  if (!a || !b) return false;
  return a.dx === b.dx && a.dy === b.dy;
}

function samePortOffsets(a, b) {
  if (a === b) return true;
  if (!a || !b) return false;
  return a.sourceOffset === b.sourceOffset && a.targetOffset === b.targetOffset;
}

/**
 * 无限画布容器：React Flow 承载自定义卡片与连线，并处理视图定位、留白与空态覆盖层。
 * 所有业务状态都从 store（useBoardStore）传入，避免画布与状态层耦合。
 */
export default function Canvas({ store }) {
  const rf = useReactFlow();
  const updateNodeInternals = useUpdateNodeInternals();
  const storeRef = useRef(store);
  storeRef.current = store;
  const canvasBg = useCanvasBg();
  const canvasBgConfig = getCanvasBgConfig(canvasBg);

  const {
    doc,
    positions,
    edgeBends,
    layoutDir,
    selection,
    multiSelection,
    layoutSettling,
    repellingIds,
    resistingIds,
    highlightIds,
    editingEdgeId,
    viewportTarget,
    fitRequest,
    loadingBoard,
    loadError,
    listLoaded,
    boards,
    canvasMode,
    spacePanning,
    effectiveMode,
  } = store;

  // 画布交互模式：空格按住期间 effectiveMode 也切换为 pan，使卡片/连线立即锁定、底部药丸实时高亮
  const resolvedMode =
    effectiveMode === 'pan' || effectiveMode === 'marquee' || effectiveMode === 'select'
      ? effectiveMode
      : spacePanning
        ? 'pan'
        : canvasMode === 'pan'
          ? 'pan'
          : canvasMode === 'marquee'
            ? 'marquee'
            : 'select';
  const isPanMode = resolvedMode === 'pan';
  const isMarqueeMode = resolvedMode === 'marquee';
  const isPanModeRef = useRef(isPanMode);
  isPanModeRef.current = isPanMode;
  const resolvedModeRef = useRef(resolvedMode);
  resolvedModeRef.current = resolvedMode;
  const [isPanning, setIsPanning] = useState(false);
  const isPanningRef = useRef(false);
  const [isNodeDragging, setIsNodeDragging] = useState(false);
  const [isNarrowViewportState, setIsNarrowViewportState] = useState(() => isNarrowViewport());
  const localFocus = useLocalFocus();
  const searchHit = useSearchHit();
  const minimapOpen = useMinimapOpen();
  const focusScope = useMemo(
    () => (localFocus?.centerId ? computeFocusScope(doc, localFocus.centerId) : null),
    [doc, localFocus?.centerId],
  );
  const focusCenterId = focusScope?.centerId || null;
  const searchHitNodeId = searchHit?.type === 'node' ? searchHit.id : null;
  const searchHitEdgeId = searchHit?.type === 'edge' ? searchHit.id : null;
  const minimapGestureRef = useRef({ active: false, suppressClick: false });
  const [marqueeRect, setMarqueeRect] = useState(null);
  const [marqueePreviewIds, setMarqueePreviewIds] = useState([]);
  const marqueeRef = useRef(null);
  const suppressClickRef = useRef(false);
  const multiDragRef = useRef(null);
  const multiSelectionRef = useRef([]);
  const liveMulti = Array.isArray(multiSelection) ? multiSelection : [];
  multiSelectionRef.current = liveMulti;
  const selectedNodeId = selection?.type === 'node' ? selection.id : null;
  const selectedEdgeId = selection?.type === 'edge' ? selection.id : null;
  const multiSet = useMemo(() => new Set(liveMulti), [liveMulti]);
  const previewSet = useMemo(() => new Set(marqueePreviewIds), [marqueePreviewIds]);
  const [openMenuNodeId, setOpenMenuNodeId] = useState(null);
  // 关系标签实测尺寸（胶囊 key → {w,h}）与节点尺寸版本号：变化时触发全局标签重排
  const [pillSizes, setPillSizes] = useState({});
  const pillSizesRef = useRef({});
  const [dimsVersion, setDimsVersion] = useState(0);
  const measuredRef = useRef(new Map());
  const dimsNotifyTimersRef = useRef(new Map());
  const pendingDragChangesRef = useRef(new Map());
  const dragRafRef = useRef(0);
  const dragIdsRef = useRef([]);
  const dragPointerRef = useRef(null);
  const swapIdRef = useRef(null);
  const [isSwapping, setIsSwapping] = useState(false);

  // 窄屏断点订阅：缩略导航据此选择紧凑尺寸
  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return undefined;
    const mq = window.matchMedia(NARROW_VIEWPORT_QUERY);
    const onChange = () => setIsNarrowViewportState(mq.matches);
    onChange();
    if (mq.addEventListener) mq.addEventListener('change', onChange);
    else if (mq.addListener) mq.addListener(onChange);
    return () => {
      if (mq.removeEventListener) mq.removeEventListener('change', onChange);
      else if (mq.removeListener) mq.removeListener(onChange);
    };
  }, []);

  // 局部聚焦：进入/切换中心时触发一次分批流墨波；退出时清理聚焦队列与脉冲
  useEffect(() => {
    if (!focusCenterId) {
      clearFocusPulses();
      return;
    }
    const currentDoc = storeRef.current.doc;
    const scope = computeFocusScope(currentDoc, focusCenterId);
    if (scope) triggerFocusWave(focusCenterId, currentDoc.edges || [], scope.edgeIds);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusCenterId, doc.id]);

  useEffect(() => () => setInkPulseDragging(false), []);

  // 卡片快捷菜单同一时间只开一个；切方案、移动模式、多选态、节点移除时立即收起
  useEffect(() => {
    if (isPanMode) setOpenMenuNodeId(null);
  }, [isPanMode]);

  useEffect(() => {
    if (liveMulti.length >= 2) setOpenMenuNodeId(null);
  }, [liveMulti.length]);

  useEffect(() => {
    setOpenMenuNodeId(null);
    clearHoveredEdgeId();
    marqueeRef.current = null;
    setMarqueeRect(null);
    setMarqueePreviewIds([]);
    multiDragRef.current = null;
    dragIdsRef.current = [];
    dragPointerRef.current = swapIdRef.current = null;
    setIsSwapping(false);
    setIsNodeDragging(false);
    pendingDragChangesRef.current.clear();
    if (dragRafRef.current) {
      if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame(dragRafRef.current);
      dragRafRef.current = 0;
    }
    for (const timer of dimsNotifyTimersRef.current.values()) clearTimeout(timer);
    dimsNotifyTimersRef.current.clear();
    // 切换方案时清空上一张板的 DOM 实测缓存，同 id 卡片也重新测量并参与首轮旧板重叠检查
    measuredRef.current.clear();
    rfNodeCacheRef.current.clear();
    setDimsVersion((v) => v + 1);
  }, [doc.id]);

  // 真正开始拖拽平移（isPanning）时清掉悬停高亮，避免拖拽中连线/标签闪烁；
  // 仅切到移动模式不再清空，保证移动模式下悬停看图联动照常生效。
  useEffect(() => {
    if (isPanning) clearHoveredEdgeId();
  }, [isPanning]);

  useEffect(() => () => clearHoveredEdgeId(), []);

  useEffect(
    () => () => {
      if (dragRafRef.current) {
        if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame(dragRafRef.current);
        dragRafRef.current = 0;
      }
      for (const timer of dimsNotifyTimersRef.current.values()) clearTimeout(timer);
      dimsNotifyTimersRef.current.clear();
    },
    [],
  );

  useEffect(() => {
    if (!openMenuNodeId) return;
    if (!doc.nodes.some((n) => n.id === openMenuNodeId)) setOpenMenuNodeId(null);
  }, [doc.nodes, openMenuNodeId]);
  const stageRef = useRef(null);
  const panRef = useRef(null);

  // 关系标签胶囊 DOM 实测尺寸回传（按胶囊 key 缓存，变化超过 0.5px 才触发重排）
  function reportPillSize(key, w, h) {
    if (!key || !Number.isFinite(w) || !Number.isFinite(h) || w <= 0 || h <= 0) return;
    const prev = pillSizesRef.current[key];
    if (prev && Math.abs(prev.w - w) < 0.5 && Math.abs(prev.h - h) < 0.5) return;
    const next = { ...pillSizesRef.current, [key]: { w, h } };
    pillSizesRef.current = next;
    setPillSizes(next);
  }

  function measureSafeRect(drawerWillOpen) {
    if (typeof window === 'undefined' || typeof document === 'undefined') {
      return { left: 18, top: 74, right: 1280, bottom: 720 };
    }
    const w = window.innerWidth;
    const h = window.innerHeight;
    const narrow = isNarrowViewport();
    const rootStyle = getComputedStyle(document.documentElement);
    const cssNum = (name, fallback) => {
      const raw = parseFloat(rootStyle.getPropertyValue(name));
      return Number.isFinite(raw) ? raw : fallback;
    };
    const side = narrow ? 10 : 18;
    const topEl = document.querySelector('.top-chrome');
    const dockEl = document.querySelector('.bottom-dock');
    const inspEl = document.querySelector('.inspector');
    const topRect = topEl ? topEl.getBoundingClientRect() : null;
    const dockRect = dockEl ? dockEl.getBoundingClientRect() : null;
    let top = topRect && topRect.height > 0 ? Math.min(h - 120, topRect.bottom + 10) : cssNum('--canvas-safe-top', narrow ? 100 : 74);
    let bottom =
      dockRect && dockRect.height > 0 && dockRect.top > top + 40
        ? dockRect.top - 10
        : h - cssNum('--canvas-safe-bottom', narrow ? 68 : 78);
    let left = side;
    let right = w - side;
    const drawerWidth = cssNum('--drawer-width', 344);
    if (inspEl && inspEl.getBoundingClientRect().width > 0) {
      const ir = inspEl.getBoundingClientRect();
      if (narrow) bottom = Math.min(bottom, ir.top - 10);
      else right = Math.min(right, ir.left - 12);
    } else if (drawerWillOpen) {
      if (narrow) bottom = Math.min(bottom, h - 66 - h * 0.62 - 10);
      else right = Math.min(right, w - side - drawerWidth - 12);
    }
    // 搜索面板已展开时：拿游标/结果定位自动避开面板，不让搜索结果藏在浮层下面
    const searchEl = typeof document !== 'undefined' ? document.querySelector('.board-search-panel') : null;
    if (searchEl) {
      const sr = searchEl.getBoundingClientRect();
      if (sr.width > 0 && sr.height > 0) {
        const midX = (left + right) / 2;
        const candidateTop = sr.bottom + 12;
        if (sr.left - 24 <= midX && sr.right + 24 >= midX && bottom - candidateTop >= 150) {
          top = Math.max(top, candidateTop);
        }
      }
    }
    // React Flow 的 getViewport()/setViewport() 坐标系以画布舞台（.canvas-stage）左上角为原点；
    // 这里把测量到的视口坐标换算成舞台局部坐标，避免顶栏高度让平移目标整体下偏。
    const stageRect = stageRef.current?.getBoundingClientRect?.();
    const offsetX = stageRect?.left || 0;
    const offsetY = stageRect?.top || 0;
    const localLeft = Math.max(8, left - offsetX);
    const localTop = Math.max(8, top - offsetY);
    const localRight = Math.max(localLeft + 40, right - offsetX);
    const localBottom = Math.max(localTop + 40, bottom - offsetY);
    return {
      left: localLeft,
      top: localTop,
      right: localRight,
      bottom: localBottom,
    };
  }

  // 把 React Flow 的实例方法交给 store（新增卡片定位、缩放按钮、排版后适应画面）
  useEffect(() => {
    storeRef.current.registerCanvasApi({
      screenToFlowPosition: (pos) => rf.screenToFlowPosition(pos),
      fitView: (opts) => rf.fitView(opts),
      setViewport: (vp, opts) => rf.setViewport(vp, opts),
      zoomIn: (opts) => rf.zoomIn(opts),
      zoomOut: (opts) => rf.zoomOut(opts),
      getViewport: () => rf.getViewport(),
      getMeasuredSizes: () => {
        const out = {};
        for (const [id, dims] of measuredRef.current.entries()) {
          if (dims && dims.width > 0 && dims.height > 0) out[id] = { width: dims.width, height: dims.height };
        }
        return out;
      },
      getSafeRect: (opts = {}) => measureSafeRect(Boolean(opts?.drawerWillOpen)),
      // 搜索定位：把节点或连线中点移到安全区中心，不遮在顶栏/底栏/抽屉/搜索面板下
      locateEntity: (type, entityId) => {
        const current = storeRef.current;
        const id = String(entityId ?? '');
        if (!id) return false;
        let center = null;
        if (type === 'edge') {
          const edgeEl =
            stageRef.current && typeof stageRef.current.querySelector === 'function'
              ? stageRef.current.querySelector(
                  `.react-flow__edge[data-id="${cssEscape(id)}"] .react-flow__edge-path, .react-flow__edge[data-id="${cssEscape(id)}"] .react-flow__edge-interaction`,
                )
              : null;
          if (edgeEl) {
            const r = edgeEl.getBoundingClientRect();
            if (r.width > 0 || r.height > 0) {
              try {
                const p = rf.screenToFlowPosition({ x: r.left + r.width / 2, y: r.top + r.height / 2 });
                if (p && Number.isFinite(p.x) && Number.isFinite(p.y)) center = { x: p.x, y: p.y };
              } catch {
                center = null;
              }
            }
          }
          if (!center) {
            const edge = (current.doc?.edges || []).find((e) => e.id === id);
            if (!edge) return false;
            const pointFor = (nid) => {
              const pos = current.positions?.[nid];
              if (!pos) return null;
              const node = (current.doc?.nodes || []).find((n) => n.id === nid);
              const m = measuredRef.current.get(nid) || (node ? estimateNodeSize(node) : { width: 232, height: 148 });
              return { cx: pos.x + m.width / 2, cy: pos.y + m.height / 2 };
            };
            const a = pointFor(edge.source);
            const b = pointFor(edge.target);
            if (!a || !b) return false;
            const bend = current.edgeBends?.[id];
            center = {
              x: (a.cx + b.cx) / 2 + (Number.isFinite(bend?.dx) ? bend.dx : 0),
              y: (a.cy + b.cy) / 2 + (Number.isFinite(bend?.dy) ? bend.dy : 0),
            };
          }
        } else {
          const node = (current.doc?.nodes || []).find((n) => n.id === id);
          const pos = current.positions?.[id];
          if (!node || !pos) return false;
          const m = measuredRef.current.get(id) || estimateNodeSize(node);
          center = { x: pos.x + m.width / 2, y: pos.y + m.height / 2 };
        }
        if (!center) return false;
        const safe = measureSafeRect(false);
        const vp = rf.getViewport();
        const zoom = Number.isFinite(vp?.zoom) && vp.zoom > 0 ? vp.zoom : 1;
        const cx = (safe.left + safe.right) / 2;
        const cy = (safe.top + safe.bottom) / 2;
        const next = {
          x: Math.round((cx - center.x * zoom) * 100) / 100,
          y: Math.round((cy - center.y * zoom) * 100) / 100,
          zoom,
        };
        let reducedMotion = false;
        try {
          reducedMotion = Boolean(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
        } catch {
          reducedMotion = false;
        }
        rf.setViewport(next, { duration: reducedMotion ? 0 : 280 });
        return true;
      },
    });
  }, [rf]);

  // 稳定回调：节点/连线 data 里的回调永远引用这个对象，避免每次渲染重建卡片数据
  const handlersRef = useRef(null);
  if (!handlersRef.current) {
    handlersRef.current = {
      onCommitField: (...args) => storeRef.current.updateNodeField(...args),
      onStartEdit: () => {
        setOpenMenuNodeId(null);
        storeRef.current.startInlineEdit();
      },
      onEndEdit: () => storeRef.current.endInlineEdit(),
      // 卡片悬停菜单（形态 / 颜色 / 对照卡 / 删除）
      onMenuOpenChange: (nodeId, open) => {
        if (open && multiSelectionRef.current.length >= 2) return;
        setOpenMenuNodeId((prev) => (open ? nodeId : prev === nodeId ? null : prev));
      },
      onSetNodeForm: (nodeId, form) => storeRef.current.setNodeForm(nodeId, form),
      onSetNodeColumns: (id, count) => storeRef.current.setNodeColumns(id, count),
      onSetNodeColor: (nodeId, color) => storeRef.current.setNodeColor(nodeId, color),
      // 窄屏「更多」菜单顶部「打开属性面板…」：关闭菜单并打开所选卡片的属性抽屉（inspect 页）
      onOpenInspector: (id) => {
        setOpenMenuNodeId(null);
        storeRef.current.selectNode(id, { open: true });
      },
      // 悬停卡片：记录悬停节点并触发相连边的单次轻扫/静态强调（触摸不触发）
      onNodeHoverChange: (nodeId, hovered) => {
        if (hovered) {
          if (isPanningRef.current) return;
          setHoveredNodeId(nodeId);
          triggerNodeHoverPulse(nodeId, storeRef.current.doc?.edges || []);
        } else if (getHoveredNodeId() === nodeId) {
          setHoveredNodeId(null);
        }
      },
      onEditCompareHeaders: (nodeId) => {
        setOpenMenuNodeId(null);
        storeRef.current.openCompareTitleEditor(nodeId);
      },
      onRequestDeleteNode: (nodeId) => {
        setOpenMenuNodeId(null);
        storeRef.current.openDeleteNodeDialog(nodeId);
      },
      onQuickSerial: (id, label) => storeRef.current.addSerialChild(id, label),
      onConnectBranch: (source, target, label) => storeRef.current.connectNodes({ source, target }, label),
      onRenameBranch: (id, label) => storeRef.current.updateEdgeLabel(id, label),
      onQuickSibling: (id) => storeRef.current.addSibling(id),
      onStartEditEdge: (id) => storeRef.current.startEdgeEdit(id),
      onCommitLabel: (id, label) => storeRef.current.commitEdgeLabel(id, label),
      onCancelEditEdge: () => storeRef.current.stopEdgeEdit(),
      onDeleteEdge: (id) => {
        const current = storeRef.current;
        if (current.editingEdgeId === id) current.deleteEdgeById(id);
      },
      // 连线手动弯折（拖线身掰弯走线）与复位
      onBendStart: (id) => storeRef.current.beginEdgeBend(id),
      onBendPreview: (id, bend) => storeRef.current.previewEdgeBend(id, bend),
      onBendEnd: () => storeRef.current.endEdgeBend(),
      onBendCancel: () => storeRef.current.cancelEdgeBend(),
      onResetBend: (id) => storeRef.current.resetEdgeBend(id),
      onPillSize: (key, w, h) => reportPillSize(key, w, h),
      // 任务卡完成态（乐观更新，支持撤销与保存失败回滚）
      onToggleTaskDone: (id) => storeRef.current.toggleTaskDone(id),
      onSetNodeTaskDone: (id, done) => storeRef.current.setNodeTaskDone(id, done),
      // 对照卡双栏编辑（乐观更新，支持撤销与保存失败回滚）
      onUpdateCompareColumns: (id, updater) => storeRef.current.updateCompareColumns(id, updater),
      onSwapCompareColumns: (id) => storeRef.current.swapCompareColumns(id),
      onAddCompareItem: (id, side, text, index) => storeRef.current.addCompareItem(id, side, text, index),
      onUpdateCompareItem: (id, side, index, text) => storeRef.current.updateCompareItem(id, side, index, text),
      onRemoveCompareItem: (id, side, index) => storeRef.current.removeCompareItem(id, side, index),
      onSetCompareTitles: (id, leftTitle, rightTitle) => storeRef.current.setCompareTitles(id, leftTitle, rightTitle),
    };
  }
  const handlers = handlersRef.current;

  // React Flow 13 会把节点尺寸（measured）缓存在传入的节点对象上；
  // 若每次渲染都重建节点对象且丢失 measured，节点会短暂甚至持续被隐藏。
  // 这里做两件事：1) 缓存实测尺寸，新建节点对象时带上；2) 内容/位置未变的节点复用同一个对象。
  const rfNodeCacheRef = useRef(new Map());

  // 局部聚焦角色：中心 / 上游 / 下游 / 无向 / 关联 / 退后（dim）
  const focusRoleForNode = (nodeId) => {
    if (!focusScope) return null;
    if (nodeId === focusScope.centerId) return 'center';
    if (focusScope.nodeIds && focusScope.nodeIds.has(nodeId)) {
      const role = focusScope.nodeRoles ? focusScope.nodeRoles[nodeId] : null;
      if (role === 'upstream' || role === 'downstream' || role === 'undirected') return role;
      return 'related';
    }
    return 'dim';
  };
  const focusRoleForEdge = (edgeId) => {
    if (!focusScope) return null;
    if (focusScope.edgeIds && focusScope.edgeIds.has(edgeId)) {
      const role = focusScope.edgeRoles ? focusScope.edgeRoles[edgeId] : null;
      if (role === 'upstream' || role === 'downstream' || role === 'undirected') return role;
      return 'related';
    }
    return 'dim';
  };

  const rfNodes = useMemo(() => {
    const cache = rfNodeCacheRef.current;
    const nextIds = new Set(doc.nodes.map((n) => n.id));
    for (const id of [...cache.keys()]) {
      if (!nextIds.has(id)) {
        cache.delete(id);
        measuredRef.current.delete(id);
      }
    }
    return doc.nodes.map((n) => {
      const rawPos = positions[n.id] || { x: 0, y: 0 };
      const posX = Math.round(rawPos.x * 100) / 100;
      const posY = Math.round(rawPos.y * 100) / 100;
      const isSelected = selectedNodeId === n.id;
      const isMultiSelected = multiSet.has(n.id) || previewSet.has(n.id);
      const isSynced = highlightIds.has(n.id);
      const isMenuOpen = openMenuNodeId === n.id && !isMultiSelected;
      const focusRole = focusRoleForNode(n.id);
      const isSearchHit = searchHitNodeId === n.id;
      const nodeClassName =
        [
          isPanMode ? 'is-node-pan-locked' : '',
          focusRole === 'center' ? 'is-focus-center' : '',
          focusRole === 'dim' ? 'is-focus-dim' : '',
          focusRole && focusRole !== 'center' && focusRole !== 'dim'
            ? `is-focus-related is-focus-${focusRole}`
            : '',
          isSearchHit ? 'is-search-hit' : '',
          repellingIds?.has?.(n.id) ? 'is-repelling' : '',
          resistingIds?.has?.(n.id) ? 'is-resisting' : '',
        ]
          .filter(Boolean)
          .join(' ') || undefined;
      const cached = cache.get(n.id);
      if (
        cached &&
        cached.data.title === n.title &&
        cached.data.detail === n.detail &&
        cached.data.details === n.details &&
        cached.data.tags === n.tags &&
        cached.data.layoutDir === layoutDir &&
        cached.data.isSelected === isSelected &&
        cached.data.isMultiSelected === isMultiSelected &&
        cached.data.isSynced === isSynced &&
        cached.data.isMenuOpen === isMenuOpen &&
        cached.data.canvasMode === resolvedMode &&
        cached.data.isPanMode === isPanMode &&
        cached.data.focusRole === focusRole &&
        cached.data.isSearchHit === isSearchHit &&
        cached.className === nodeClassName &&
        cached.draggable === !isPanMode &&
        cached.connectable === !isPanMode &&
        cached.position.x === posX &&
        cached.position.y === posY
      ) {
        return cached;
      }
      const measured = measuredRef.current.get(n.id);
      const nextNode = {
        id: n.id,
        type: 'arch',
        position: { x: posX, y: posY },
        data: {
          title: n.title,
          detail: n.detail,
          details: n.details,
          tags: n.tags,
          layoutDir,
          isSelected,
          isMultiSelected,
          isSynced,
          isMenuOpen,
          canvasMode: resolvedMode,
          isPanMode,
          focusRole,
          isSearchHit,
          onMenuOpenChange: handlers.onMenuOpenChange,
          onNodeHoverChange: handlers.onNodeHoverChange,
          onCommitField: handlers.onCommitField,
          onStartEdit: handlers.onStartEdit,
          onEndEdit: handlers.onEndEdit,
          onSetNodeForm: handlers.onSetNodeForm,
          onSetNodeColor: handlers.onSetNodeColor,
          onSetNodeColumns: handlers.onSetNodeColumns,
          onEditCompareHeaders: handlers.onEditCompareHeaders,
          onRequestDeleteNode: handlers.onRequestDeleteNode,
          onQuickSerial: handlers.onQuickSerial,
          onConnectBranch: handlers.onConnectBranch,
          onRenameBranch: handlers.onRenameBranch,
          onQuickSibling: handlers.onQuickSibling,
          onOpenInspector: handlers.onOpenInspector,
          onToggleTaskDone: handlers.onToggleTaskDone,
          onSetNodeTaskDone: handlers.onSetNodeTaskDone,
          onUpdateCompareColumns: handlers.onUpdateCompareColumns,
          onSwapCompareColumns: handlers.onSwapCompareColumns,
          onAddCompareItem: handlers.onAddCompareItem,
          onUpdateCompareItem: handlers.onUpdateCompareItem,
          onRemoveCompareItem: handlers.onRemoveCompareItem,
          onSetCompareTitles: handlers.onSetCompareTitles,
        },
        measured: measured ? { width: measured.width, height: measured.height } : undefined,
        className: nodeClassName,
        draggable: !isPanMode,
        selectable: false,
        connectable: !isPanMode,
        focusable: true,
        ariaLabel: nodeAriaLabel(n),
        ariaRole: 'group',
        domAttributes: {
          'aria-roledescription': '卡片',
          'aria-keyshortcuts': 'Enter Space Delete',
          'data-focus-role': focusRole || undefined,
        },
      };
      cache.set(n.id, nextNode);
      return nextNode;
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [doc.nodes, positions, layoutDir, selectedNodeId, multiSelection, marqueePreviewIds, highlightIds, resolvedMode, openMenuNodeId, focusScope, searchHitNodeId, repellingIds, resistingIds, dimsVersion]);

  // 实测/估算卡片尺寸：标签避让与端口扇出共用同一份
  const nodeSizes = useMemo(() => {
    const sizes = {};
    for (const n of doc.nodes) {
      const m = measuredRef.current.get(n.id);
      if (m && m.width > 0 && m.height > 0) sizes[n.id] = { width: m.width, height: m.height };
      else sizes[n.id] = estimateNodeSize(n);
    }
    return sizes;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [doc.nodes, dimsVersion]);

  // 多边汇聚到同一卡片时沿卡片边轴错开端口锚点；孤立端点/单条连线偏移严格为 0
  const portOffsets = useMemo(
    () => computePortFanout(doc.nodes, doc.edges, { layoutDir, positions, nodeSizes }),
    [doc.nodes, doc.edges, layoutDir, positions, nodeSizes],
  );

  // 关系标签全局自动避让：所有可见胶囊（含汇合组共用胶囊 / 编辑态输入框）在同一轮确定性求解中落位，
  // 两两不重叠；节点拖动、连线弯折、增删边、改标签、实测尺寸变化都会触发重排。
  const labelLayout = useMemo(() => {
    return computeBoardLabelLayout({
      edges: doc.edges,
      nodes: doc.nodes,
      positions,
      nodeSizes,
      layoutDir,
      edgeBends,
      selection: selectedEdgeId ? { type: 'edge', id: selectedEdgeId } : null,
      editingEdgeId,
      pillSizes,
      portFanout: portOffsets,
      protectCards: doc.nodes.some((node) => node.details?.length >= 2),
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [doc.nodes, doc.edges, positions, layoutDir, edgeBends, selectedEdgeId, editingEdgeId, pillSizes, dimsVersion, portOffsets]);

  const rfEdgeCacheRef = useRef(new Map());
  const rfEdgesPrevRef = useRef(null);

  const rfEdges = useMemo(() => {
    const cache = rfEdgeCacheRef.current;
    const nextIds = new Set();
    for (const e of doc.edges) nextIds.add(e.id);
    for (const id of [...cache.keys()]) {
      if (!nextIds.has(id)) cache.delete(id);
    }
    const nextEdges = doc.edges.map((e) => {
      const meta = labelLayout.meta.get(e.id) || null;
      const placement = meta
        ? labelLayout.placements.get(meta.editing ? meta.editKey : meta.pillKey) || null
        : null;
      const label = e.label || '';
      const direction = e.direction === 'both' || e.direction === 'none' ? e.direction : 'forward';
      const isSelected = selectedEdgeId === e.id;
      const isEditing = editingEdgeId === e.id;
      const bend = (edgeBends && edgeBends[e.id]) || null;
      const offsets = Object.prototype.hasOwnProperty.call(portOffsets, e.id) ? portOffsets[e.id] : null;
      const focusRole = focusRoleForEdge(e.id);
      const isSearchHit = searchHitEdgeId === e.id;
      const edgeClassName =
        focusRole === 'dim'
          ? 'is-focus-dim'
          : focusRole
            ? `is-focus-related is-focus-${focusRole}`
            : undefined;
      const cached = cache.get(e.id);
      if (
        cached &&
        cached.source === e.source &&
        cached.target === e.target &&
        cached.data.label === label &&
        cached.data.direction === direction &&
        cached.data.isSelected === isSelected &&
        cached.data.isEditing === isEditing &&
        cached.data.focusRole === focusRole &&
        cached.data.isSearchHit === isSearchHit &&
        cached.className === edgeClassName &&
        sameBend(cached.data.bend, bend) &&
        samePortOffsets(cached.data.portOffsets, offsets) &&
        samePillMeta(cached.data.pillMeta, meta) &&
        samePlacement(cached.data.placement, placement) &&
        cached.data.isPanMode === isPanMode
      ) {
        return cached;
      }
      const nextEdge = {
        id: e.id,
        type: 'arch',
        source: e.source,
        target: e.target,
        sourceHandle: 'out',
        targetHandle: 'in',
        data: {
          label,
          direction,
          isSelected,
          isEditing,
          onStartEdit: handlers.onStartEditEdge,
          onCommitLabel: handlers.onCommitLabel,
          onCancelEdit: handlers.onCancelEditEdge,
          onDeleteEdge: handlers.onDeleteEdge,
          bend,
          portOffsets: offsets,
          pillMeta: meta,
          placement,
          isPanMode,
          focusRole,
          isSearchHit,
          onBendStart: handlers.onBendStart,
          onBendPreview: handlers.onBendPreview,
          onBendEnd: handlers.onBendEnd,
          onBendCancel: handlers.onBendCancel,
          onResetBend: handlers.onResetBend,
          onPillSize: handlers.onPillSize,
        },
        className: edgeClassName,
        selectable: false,
        focusable: true,
        ariaLabel: edgeAriaLabel(e),
        ariaRole: 'button',
        domAttributes: {
          'aria-roledescription': '连线',
          'aria-keyshortcuts': 'Enter Space Delete',
        },
      };
      cache.set(e.id, nextEdge);
      return nextEdge;
    });
    const prev = rfEdgesPrevRef.current;
    let changed = !prev || prev.length !== nextEdges.length;
    if (!changed) {
      for (let i = 0; i < nextEdges.length; i += 1) {
        if (prev[i] !== nextEdges[i]) {
          changed = true;
          break;
        }
      }
    }
    const out = changed ? nextEdges : prev;
    rfEdgesPrevRef.current = out;
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [doc.edges, selectedEdgeId, editingEdgeId, labelLayout, edgeBends, portOffsets, isPanMode, focusScope, searchHitEdgeId]);

  // 切方案/载入时应用视图：优先恢复保存的视口；没有视口时自动适应画面
  useEffect(() => {
    if (!viewportTarget) return undefined;
    let cancelled = false;
    const run = async () => {
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      if (cancelled) return;
      let vp = viewportTarget.viewport;
      const cur = storeRef.current;
      if (vp && Number.isFinite(vp.x) && Number.isFinite(vp.y) && Number.isFinite(vp.zoom)) {
        // 四边安全区：恢复保存的旧视口时，按每张卡片的完整外框（含宽高）检查是否越界，
        // 避免只校验左上角而让最右/最下的卡片及端口被窗口边缘裁切。
        let offscreen = false;
        if (cur.doc.nodes.length) {
          let minX = Infinity;
          let minY = Infinity;
          let maxX = -Infinity;
          let maxY = -Infinity;
          for (const n of cur.doc.nodes) {
            const p = cur.positions[n.id];
            if (!p) continue;
            const el = document.querySelector(`.react-flow__node[data-id="${CSS.escape(n.id)}"]`);
            const measured = measuredRef.current.get(n.id);
            const width = measured?.width || el?.offsetWidth || 232;
            const height = measured?.height || el?.offsetHeight || 150;
            const sx = p.x * vp.zoom + vp.x;
            const sy = p.y * vp.zoom + vp.y;
            const ex = sx + width * vp.zoom;
            const ey = sy + height * vp.zoom;
            if (sx < minX) minX = sx;
            if (sy < minY) minY = sy;
            if (ex > maxX) maxX = ex;
            if (ey > maxY) maxY = ey;
          }
          if (Number.isFinite(minX) && Number.isFinite(minY)) {
            if (minX > window.innerWidth - 140 || minY > window.innerHeight - 160) offscreen = true;
            let adjX = vp.x;
            let adjY = vp.y;
            if (minY < 78) adjY += 78 - minY;
            if (minX < 18) adjX += 18 - minX;
            const shiftX = adjX - vp.x;
            const shiftY = adjY - vp.y;
            // 平移后若仍有卡片贴边/越界，交由 fitView 统一留白适应
            if (
              minX + shiftX < 18 ||
              minY + shiftY < 78 ||
              maxX + shiftX > window.innerWidth - 18 ||
              maxY + shiftY > window.innerHeight - 78
            ) {
              offscreen = true;
            }
            vp = { ...vp, x: adjX, y: adjY };
          }
        }
        if (!offscreen) {
          await rf.setViewport({ x: vp.x, y: vp.y, zoom: vp.zoom }, { duration: 0 });
          return;
        }
      }
      if (!storeRef.current.doc.nodes.length) {
        await rf.setViewport({ x: 0, y: 0, zoom: 1 }, { duration: 0 });
        return;
      }
      for (let i = 0; i < 12; i += 1) {
        if (cancelled) return;
        const ok = await rf.fitView({ padding: FIT_PADDING, duration: 0 });
        if (ok) return;
        await new Promise((resolve) => requestAnimationFrame(resolve));
      }
    };
    void run();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [viewportTarget]);

  // 一键排版 / 外部新增卡片后，平滑适应画面
  useEffect(() => {
    if (!fitRequest || !fitRequest.nonce) return undefined;
    let cancelled = false;
    const run = async () => {
      await new Promise((resolve) => requestAnimationFrame(resolve));
      for (let i = 0; i < 8; i += 1) {
        if (cancelled) return;
        const ok = await rf.fitView({ duration: 240, ...(fitRequest.options || {}), padding: FIT_PADDING });
        if (ok) return;
        await new Promise((resolve) => requestAnimationFrame(resolve));
      }
    };
    void run();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fitRequest]);

  // 排版方向变化后，卡片手柄位置改变，通知 React Flow 重新测量连接点
  useEffect(() => {
    if (!doc.nodes.length) return undefined;
    const timer = setTimeout(() => {
      doc.nodes.forEach((n) => updateNodeInternals(n.id));
    }, 40);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [layoutDir]);

  const flushPendingDragChanges = useCallback(() => {
    dragRafRef.current = 0;
    const map = pendingDragChangesRef.current;
    if (!map.size) return;
    pendingDragChangesRef.current = new Map();
    const result = storeRef.current.applyPositionChanges(Array.from(map.values()), { pointer: dragPointerRef.current });
    if (swapIdRef.current !== result?.swapId) {
      swapIdRef.current = result?.swapId;
      setIsSwapping(Boolean(result?.swapId));
    }
  }, []);

  const queueDragPosition = useCallback(
    (id, position) => {
      if (!id || !position || !Number.isFinite(position.x) || !Number.isFinite(position.y)) return;
      pendingDragChangesRef.current.set(id, {
        type: 'position',
        id,
        position: { x: position.x, y: position.y },
      });
      if (dragRafRef.current) return;
      if (typeof requestAnimationFrame === 'function') {
        dragRafRef.current = requestAnimationFrame(flushPendingDragChanges);
      } else {
        dragRafRef.current = setTimeout(flushPendingDragChanges, 16);
      }
    },
    [flushPendingDragChanges],
  );

  const handleNodesChange = useCallback((changes) => {
    for (const c of changes || []) {
      if (!c) continue;
      if (c.type === 'position' && c.position) {
        // 移动模式下卡片世界坐标绝不变动（任何意外的位置变更都不落地）
        if (isPanModeRef.current) continue;
        const md = multiDragRef.current;
        if (md) {
          // 多选拖拽：以被拖卡片的位移差同时平移整组，其他选中卡片自己上报的位置变更忽略
          if (c.id !== md.primaryId) continue;
          const origin = md.origins[md.primaryId];
          if (!origin) continue;
          const dx = c.position.x - origin.x;
          const dy = c.position.y - origin.y;
          for (const [id, o] of Object.entries(md.origins)) {
            queueDragPosition(id, { x: o.x + dx, y: o.y + dy });
          }
          continue;
        }
        queueDragPosition(c.id, c.position);
      } else if (c.type === 'dimensions' && c.dimensions) {
        // 记录实测尺寸并写回缓存节点对象，下一次重建节点时不会丢失 measured
        const dims = { width: c.dimensions.width, height: c.dimensions.height };
        const prev = measuredRef.current.get(c.id);
        measuredRef.current.set(c.id, dims);
        const cached = rfNodeCacheRef.current.get(c.id);
        if (cached) cached.measured = { width: dims.width, height: dims.height };
        const changed =
          !prev || Math.abs(prev.width - dims.width) > 0.5 || Math.abs(prev.height - dims.height) > 0.5;
        if (changed) {
          setDimsVersion((v) => v + 1);
          // 140ms 防抖：输入中连续变高只触发一次锚点消重叠，不打断输入焦点
          const timers = dimsNotifyTimersRef.current;
          const oldTimer = timers.get(c.id);
          if (oldTimer) clearTimeout(oldTimer);
          const timer = setTimeout(() => {
            timers.delete(c.id);
            const latest = measuredRef.current.get(c.id);
            if (latest) storeRef.current.notifyNodeMeasured?.(c.id, latest);
          }, 140);
          timers.set(c.id, timer);
        }
      }
    }
  }, [queueDragPosition]);

  const handleConnect = useCallback((connection) => {
    storeRef.current.connectNodes(connection);
  }, []);

  const isValidConnection = useCallback((connection) => {
    if (!connection || !connection.source || !connection.target) return false;
    if (connection.source === connection.target) return false;
    const edges = storeRef.current.doc?.edges || [];
    return !edges.some((e) => e.source === connection.source && e.target === connection.target);
  }, []);

  // 鼠标/触控点击画布对象后主动移出节点/连线容器的焦点，保留「选中后按 Tab 新增下游」的既有操作；
  // 键盘 Tab 聚焦不会触发 click（detail === 0），焦点留在卡片或连线上用于键盘导航与 Enter/空格选中。
  function blurCanvasPointerFocus(event) {
    if (!event || event.detail <= 0 || typeof document === 'undefined') return;
    const active = document.activeElement;
    if (active && active !== document.body && typeof active.blur === 'function' && active.matches?.('.react-flow__node, .react-flow__edge')) {
      active.blur();
    }
  }

  // ---------- 框选（marquee）：仅在空白画布起手，不吞卡片/连线/按钮交互 ----------
  function isBlankCanvasTarget(target) {
    const stage = stageRef.current;
    const el = target instanceof Element ? target : null;
    if (!stage || !el) return false;
    const blocked = el.closest(
      '.react-flow__node, .react-flow__edge, .react-flow__controls, .react-flow__panel, .react-flow__minimap, .react-flow__attribution, .inspector, .bottom-dock, .multi-bar, .canvas-mode-hint, .canvas-empty, .canvas-loading, .canvas-error-banner, button, a, input, textarea, select, [role="dialog"]',
    );
    if (blocked) return false;
    const flow = el.closest('.react-flow');
    if (!flow) return false;
    return flow.closest('.canvas-stage') === stage || el === stage;
  }

  function computeMarqueeHits(rect) {
    const stage = stageRef.current;
    if (!stage) return [];
    const ids = [];
    const nodes = stage.querySelectorAll('.react-flow__node[data-id]');
    for (const el of nodes) {
      const id = el.getAttribute('data-id');
      if (!id) continue;
      const r = el.getBoundingClientRect();
      const overlapX = Math.min(r.right, rect.right) - Math.max(r.left, rect.left);
      const overlapY = Math.min(r.bottom, rect.bottom) - Math.max(r.top, rect.top);
      if (overlapX > 1 && overlapY > 1) ids.push(id);
    }
    return ids;
  }

  function startMarquee(event) {
    if (event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    const stage = stageRef.current;
    marqueeRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      moved: false,
      previewIds: [],
    };
    try {
      stage?.setPointerCapture?.(event.pointerId);
    } catch {
      /* 指针捕获不可用时仍可通过舞台事件继续框选 */
    }
    clearHoveredEdgeId();
    setMarqueeRect({ x1: event.clientX, y1: event.clientY, x2: event.clientX, y2: event.clientY });
    setMarqueePreviewIds([]);
  }

  function finishMarquee(event, cancelled = false) {
    const mq = marqueeRef.current;
    if (!mq) return;
    if (event && mq.pointerId != null && event.pointerId != null && mq.pointerId !== event.pointerId) return;
    marqueeRef.current = null;
    const stage = stageRef.current;
    if (stage && mq.pointerId != null) {
      try {
        if (stage.hasPointerCapture?.(mq.pointerId)) stage.releasePointerCapture(mq.pointerId);
      } catch {
        /* 忽略释放异常 */
      }
    }
    setMarqueeRect(null);
    setMarqueePreviewIds([]);
    if (cancelled) return;
    if (event) {
      event.preventDefault?.();
      event.stopPropagation?.();
    }
    suppressClickRef.current = true;
    setTimeout(() => {
      suppressClickRef.current = false;
    }, 0);
    if (mq.moved) {
      storeRef.current.completeMarqueeSelection?.(mq.previewIds || []);
    } else {
      // 框选模式下单纯点空白：取消当前选择（等同选取模式点空白）
      storeRef.current.handlePaneClick();
    }
  }

  // ---------- 移动模式（pan）：在任何位置按下拖拽都只平移画布 ----------
  function handleStagePointerDownCapture(event) {
    const mode = resolvedModeRef.current;
    if (mode === 'pan') {
      if (event.button !== 0 && event.button !== 1) return;
      if (shouldIgnorePanEvent(event.target)) return;
      const stage = event.currentTarget;
      event.preventDefault();
      event.stopPropagation();
      try {
        stage.setPointerCapture?.(event.pointerId);
      } catch {
        /* 指针捕获不可用时仍可通过移动事件平移 */
      }
      const vp = rf.getViewport();
      panRef.current = {
        pointerId: event.pointerId,
        startX: event.clientX,
        startY: event.clientY,
        vp: {
          x: Number.isFinite(vp?.x) ? vp.x : 0,
          y: Number.isFinite(vp?.y) ? vp.y : 0,
          zoom: Number.isFinite(vp?.zoom) ? vp.zoom : 1,
        },
        moved: false,
        last: null,
      };
      return;
    }
    // 框选模式空白处直接拖拽；选取模式 Shift+空白拖拽临时框选
    const wantsMarquee = mode === 'marquee' || (mode === 'select' && event.shiftKey);
    if (wantsMarquee && event.button === 0 && isBlankCanvasTarget(event.target)) {
      startMarquee(event);
    }
  }

  function handleStagePointerMove(event) {
    const mq = marqueeRef.current;
    if (mq) {
      if (mq.pointerId !== event.pointerId) return;
      const dx = event.clientX - mq.startX;
      const dy = event.clientY - mq.startY;
      if (!mq.moved && Math.hypot(dx, dy) < 3) return;
      mq.moved = true;
      const x1 = Math.min(mq.startX, event.clientX);
      const x2 = Math.max(mq.startX, event.clientX);
      const y1 = Math.min(mq.startY, event.clientY);
      const y2 = Math.max(mq.startY, event.clientY);
      setMarqueeRect({ x1, y1, x2, y2 });
      const ids = computeMarqueeHits({ left: x1, top: y1, right: x2, bottom: y2 });
      mq.previewIds = ids;
      setMarqueePreviewIds(ids);
      return;
    }
    const pan = panRef.current;
    if (!pan || pan.pointerId !== event.pointerId) return;
    const dx = event.clientX - pan.startX;
    const dy = event.clientY - pan.startY;
    if (!pan.moved && Math.abs(dx) < 2 && Math.abs(dy) < 2) return;
    if (!pan.moved) {
      pan.moved = true;
      isPanningRef.current = true;
      setIsPanning(true);
      clearHoveredEdgeId();
    }
    const next = {
      x: Math.round((pan.vp.x + dx) * 100) / 100,
      y: Math.round((pan.vp.y + dy) * 100) / 100,
      zoom: pan.vp.zoom,
    };
    pan.last = next;
    void rf.setViewport(next, { duration: 0 });
  }

  function finishStagePan(event) {
    const pan = panRef.current;
    if (!pan) return;
    if (event && pan.pointerId != null && pan.pointerId !== event.pointerId) return;
    panRef.current = null;
    isPanningRef.current = false;
    setIsPanning(false);
    const stage = stageRef.current;
    if (stage && pan.pointerId != null) {
      try {
        if (stage.hasPointerCapture?.(pan.pointerId)) stage.releasePointerCapture(pan.pointerId);
      } catch {
        /* 忽略释放异常 */
      }
    }
    if (pan.last) storeRef.current.recordViewport(pan.last);
  }

  function handleStagePointerUp(event) {
    if (marqueeRef.current) {
      finishMarquee(event, false);
      return;
    }
    finishStagePan(event);
  }

  function handleStagePointerCancel(event) {
    if (marqueeRef.current) {
      finishMarquee(event, true);
      return;
    }
    finishStagePan(event);
  }

  function handleStageLostPointerCapture(event) {
    if (marqueeRef.current && marqueeRef.current.pointerId === event.pointerId) {
      finishMarquee(null, false);
      return;
    }
    const pan = panRef.current;
    if (pan && pan.pointerId === event.pointerId) finishStagePan(null);
  }

  // 移动模式下吞掉卡片/连线/画布上的点击与双击；框选松手/点空白的合成 click 也一并吞掉
  function handleStageClickCapture(event) {
    if (suppressClickRef.current) {
      suppressClickRef.current = false;
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    if (!isPanMode) return;
    if (shouldIgnorePanEvent(event.target)) return;
    event.preventDefault();
    event.stopPropagation();
  }

  // 按住空格期间松开时（或切回选取模式时）立即结束未完成的平移并落盘视口
  useEffect(() => {
    if (isPanMode) return;
    const pan = panRef.current;
    if (!pan) return;
    panRef.current = null;
    isPanningRef.current = false;
    setIsPanning(false);
    const stage = stageRef.current;
    if (stage && pan.pointerId != null) {
      try {
        if (stage.hasPointerCapture?.(pan.pointerId)) stage.releasePointerCapture(pan.pointerId);
      } catch {
        /* 忽略释放异常 */
      }
    }
    if (pan.last) storeRef.current.recordViewport(pan.last);
  }, [isPanMode]);

  const handleNodeClick = useCallback((event, node) => {
    if (isPanModeRef.current) return;
    setOpenMenuNodeId(null);
    if (isEditableTarget(event.target)) return;
    blurCanvasPointerFocus(event);
    const current = storeRef.current;
    // Shift / Cmd(Ctrl) 点选：逐张加选或反选，进入/维持多选态
    if (event.shiftKey || event.metaKey || event.ctrlKey) {
      event.stopPropagation?.();
      current.toggleNodeSelection?.(node.id);
      return;
    }
    // 局部聚焦时：点其他卡片把聚焦中心切过去（范围外自动变为聚焦新卡片）
    const focus = getLocalFocus();
    if (focus && focus.centerId !== node.id) requestLocalFocus(current.doc, node.id);
    if (isNarrowViewport()) {
      // 窄屏：只选中卡片，不自动弹底部抽屉；若抽屉正开着则收起，让快捷条立即可见
      current.selectNode(node.id);
      if (current.drawerOpen) current.closeDrawer();
      return;
    }
    current.selectNode(node.id, { open: true });
  }, []);

  const handleNodeDragStart = useCallback((_event, node) => {
    setOpenMenuNodeId(null);
    if (isPanModeRef.current) return;
    setHoveredNodeId(null);
    setInkPulseDragging(true);
    setIsNodeDragging(true);
    const current = storeRef.current;
    const multi = Array.isArray(current.multiSelection) ? current.multiSelection : [];
    const nodeId = node?.id;
    let draggedIds = nodeId ? [nodeId] : [];
    if (multi.length >= 2 && nodeId && multi.includes(nodeId)) {
      const origins = {};
      for (const id of multi) {
        const p = current.positions?.[id];
        if (p) origins[id] = { x: p.x, y: p.y };
      }
      multiDragRef.current = { primaryId: nodeId, origins };
      draggedIds = [nodeId, ...multi.filter((id) => id !== nodeId && origins[id])];
    } else {
      multiDragRef.current = null;
      if (multi.length >= 2 && nodeId && !multi.includes(nodeId)) {
        // 拖拽未选中的卡片时收起多选，按现有单选拖拽语义处理
        current.setMultiSelection?.([]);
      }
    }
    dragIdsRef.current = draggedIds;
    pendingDragChangesRef.current.clear();
    current.handleNodeDragStart({ draggedIds });
    triggerDragPulse(node?.id, current.doc?.edges || []);
  }, []);

  const trackDragPointer = useCallback((event) => {
    if (dragIdsRef.current.length !== 1) return;
    const point = event.touches?.[0] || event.changedTouches?.[0] || event;
    dragPointerRef.current = rf.screenToFlowPosition({ x: point.clientX, y: point.clientY });
  }, [rf]);

  const handleNodeDragStop = useCallback((event, node) => {
    trackDragPointer(event);
    flushPendingDragChanges();
    const md = multiDragRef.current;
    const stored = dragIdsRef.current;
    const draggedIds =
      stored && stored.length
        ? stored
        : md
          ? [md.primaryId, ...Object.keys(md.origins).filter((id) => id !== md.primaryId)]
          : node?.id
            ? [node.id]
            : [];
    multiDragRef.current = null;
    dragIdsRef.current = [];
    setInkPulseDragging(false);
    setIsNodeDragging(false);
    storeRef.current.handleNodeDragStop({ draggedIds, swapId: swapIdRef.current });
    dragPointerRef.current = swapIdRef.current = null;
    setIsSwapping(false);
  }, [flushPendingDragChanges, trackDragPointer]);

  const handleEdgeClick = useCallback((event, edge) => {
    event.stopPropagation?.();
    if (isPanModeRef.current) return;
    clearHoveredEdgeId();
    setOpenMenuNodeId(null);
    blurCanvasPointerFocus(event);
    storeRef.current.startEdgeEdit(edge.id);
  }, []);

  // 双击连线：仅当该连线有手动弯折时复位走线，并收起双击前两次单击顺带打开的编辑浮层；
  // 未弯折的连线双击不做特殊处理（沿用既有点击编辑行为）。
  const handleEdgeDoubleClick = useCallback((event, edge) => {
    if (isPanModeRef.current) return;
    const id = edge?.id;
    if (!id) return;
    const bends = storeRef.current.edgeBends;
    if (!bends || !bends[id]) return;
    event?.stopPropagation?.();
    storeRef.current.stopEdgeEdit();
    storeRef.current.resetEdgeBend(id);
  }, []);

  // 连线 ↔ 关系标签双向悬停联动：连线这一侧交给 React Flow 的边悬停回调，
  // 写进共享 store；标签那一侧由 ArchEdge 自己写同一个 store（见 utils/edgeHover.js）。
  const handleEdgeMouseEnter = useCallback((_event, edge) => {
    if (isPanningRef.current) return;
    setHoveredEdgeId(edge?.id ?? null);
  }, []);

  const handleEdgeMouseLeave = useCallback((_event, edge) => {
    clearHoveredEdgeId(edge?.id);
  }, []);

  const handlePaneClick = useCallback(() => {
    if (isPanModeRef.current) return;
    setOpenMenuNodeId(null);
    const current = storeRef.current;
    // 窄屏：抽屉开着时点空白只收起抽屉，保留选中态与快捷条；抽屉已收起时沿用取消选中
    if (isNarrowViewport() && current.drawerOpen) {
      current.closeDrawer();
      return;
    }
    current.handlePaneClick();
  }, []);

  const handleMove = useCallback(() => {
    setOpenMenuNodeId((prev) => (prev ? null : prev));
  }, []);

  const handleMoveEnd = useCallback((_event, viewport) => {
    storeRef.current.recordViewport(viewport);
  }, []);

  // 缩略导航：拖拽超过 4px 视为平移手势，抑制随后的 onClick 定位，避免拖完又弹回点击处
  useEffect(() => {
    if (!minimapOpen) return undefined;
    const onDown = (event) => {
      const target = event.target instanceof Element ? event.target.closest('.canvas-minimap') : null;
      if (!target) {
        minimapGestureRef.current = { active: false, suppressClick: false };
        return;
      }
      minimapGestureRef.current = { active: true, moved: false, suppressClick: false, x: event.clientX, y: event.clientY };
    };
    const onMove = (event) => {
      const g = minimapGestureRef.current;
      if (!g.active) return;
      if (!g.moved && Math.hypot(event.clientX - g.x, event.clientY - g.y) > 4) g.moved = true;
    };
    const onUp = () => {
      const g = minimapGestureRef.current;
      if (!g.active) return;
      g.active = false;
      if (g.moved) {
        g.suppressClick = true;
        setTimeout(() => {
          g.suppressClick = false;
        }, 140);
      }
    };
    window.addEventListener('pointerdown', onDown, true);
    window.addEventListener('pointermove', onMove, true);
    window.addEventListener('pointerup', onUp, true);
    window.addEventListener('pointercancel', onUp, true);
    return () => {
      window.removeEventListener('pointerdown', onDown, true);
      window.removeEventListener('pointermove', onMove, true);
      window.removeEventListener('pointerup', onUp, true);
      window.removeEventListener('pointercancel', onUp, true);
    };
  }, [minimapOpen]);

  useEffect(() => {
    if (!minimapOpen) return undefined;
    const el = stageRef.current?.querySelector?.('.react-flow__minimap');
    if (el) el.setAttribute('id', 'canvas-minimap');
    return undefined;
  }, [minimapOpen, doc.id]);

  // 点击/轻点缩略图：把该点移到安全视口中心（避开顶栏/底栏/抽屉/搜索面板）
  const handleMinimapClick = useCallback(
    (_event, position) => {
      if (minimapGestureRef.current.suppressClick) return;
      if (!position || !Number.isFinite(position.x) || !Number.isFinite(position.y)) return;
      const vp = rf.getViewport();
      const zoom = Number.isFinite(vp?.zoom) && vp.zoom > 0 ? vp.zoom : 1;
      const safe = measureSafeRect(false);
      const cx = (safe.left + safe.right) / 2;
      const cy = (safe.top + safe.bottom) / 2;
      const next = {
        x: Math.round((cx - position.x * zoom) * 100) / 100,
        y: Math.round((cy - position.y * zoom) * 100) / 100,
        zoom,
      };
      let reducedMotion = false;
      try {
        reducedMotion = Boolean(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
      } catch {
        reducedMotion = false;
      }
      rf.setViewport(next, { duration: reducedMotion ? 0 : 220 });
    },
    [rf],
  );

  // 键盘 Tab 聚焦连线：焦点落在连线元素上且为可见焦点时，触发一次流墨脉冲
  const handleStageFocusCapture = useCallback((event) => {
    const target = event.target instanceof Element ? event.target : null;
    if (!target) return;
    const edgeEl = target.closest('.react-flow__edge');
    if (!edgeEl || target !== edgeEl) return;
    let focusVisible = false;
    try {
      focusVisible = edgeEl.matches(':focus-visible');
    } catch {
      focusVisible = false;
    }
    if (!focusVisible) return;
    const edgeId = edgeEl.getAttribute('data-id');
    if (!edgeId) return;
    const edge = (storeRef.current.doc?.edges || []).find((e) => e.id === edgeId);
    triggerEdgePulse(edgeId, edge?.direction || 'forward');
  }, []);

  const showLoadError = listLoaded && Boolean(loadError) && !loadingBoard;
  const showErrorCard = showLoadError && !doc.id;
  const showErrorBanner = showLoadError && Boolean(doc.id);
  const showNoBoards = listLoaded && boards.length === 0 && !loadingBoard && !showLoadError;
  const showEmptyBoard = listLoaded && boards.length > 0 && doc.id && doc.nodes.length === 0 && !loadingBoard;
  const showLoading = loadingBoard || (listLoaded && boards.length > 0 && !doc.id && !loadError);

  return (
    <div
      ref={stageRef}
      className={`canvas-stage${isPanMode ? ' is-pan-mode' : ''}${isMarqueeMode ? ' is-marquee-mode' : ''}${isPanning ? ' is-panning' : ''}${isNodeDragging ? ' is-node-dragging' : ''}${layoutSettling ? ' is-layout-settling' : ''}`.trim()}
      data-canvas-mode={resolvedMode}
      data-swapping={isSwapping || undefined}
      data-node-dragging={isNodeDragging ? 'true' : undefined}
      style={{
        cursor: isPanMode ? (isPanning ? 'grabbing' : 'grab') : undefined,
        '--swap-scale': isSwapping ? Math.max(1, 1 / rf.getZoom()) : undefined,
      }}
      onPointerDownCapture={handleStagePointerDownCapture}
      onPointerMove={handleStagePointerMove}
      onPointerUp={handleStagePointerUp}
      onPointerCancel={handleStagePointerCancel}
      onLostPointerCapture={handleStageLostPointerCapture}
      onFocusCapture={handleStageFocusCapture}
      onClickCapture={handleStageClickCapture}
      onDoubleClickCapture={handleStageClickCapture}
    >
      <ReactFlow
        {...RF_PROPS}
        nodes={rfNodes}
        edges={rfEdges}
        nodeTypes={NODE_TYPES}
        edgeTypes={EDGE_TYPES}
        onNodesChange={handleNodesChange}
        onConnect={handleConnect}
        isValidConnection={isValidConnection}
        onNodeClick={handleNodeClick}
        onEdgeClick={handleEdgeClick}
        onEdgeDoubleClick={handleEdgeDoubleClick}
        onEdgeMouseEnter={handleEdgeMouseEnter}
        onEdgeMouseLeave={handleEdgeMouseLeave}
        onPaneClick={handlePaneClick}
        onMove={handleMove}
        onNodeDragStart={handleNodeDragStart}
        onNodeDrag={trackDragPointer}
        onNodeDragStop={handleNodeDragStop}
        onMoveEnd={handleMoveEnd}
        nodesDraggable={!isPanMode}
        nodesConnectable={!isPanMode}
        panOnDrag={resolvedMode === 'select'}
        panActivationKeyCode={null}
        connectionLineStyle={CONNECTION_LINE_STYLE}
        ariaLabelConfig={ARIA_LABEL_CONFIG}
        className={`arch-flow${isPanMode ? ' is-pan-mode' : ''}${isPanning ? ' is-panning' : ''}`.trim()}
      >
        {canvasBgConfig.variant !== 'solid' && (
          <Background
            key={canvasBgConfig.key}
            variant={
              canvasBgConfig.variant === 'lines'
                ? BackgroundVariant.Lines
                : canvasBgConfig.variant === 'cross'
                  ? BackgroundVariant.Cross
                  : BackgroundVariant.Dots
            }
            gap={canvasBgConfig.gap}
            size={canvasBgConfig.size}
            lineWidth={canvasBgConfig.lineWidth || undefined}
            color={`var(${canvasBgConfig.colorVar})`}
            bgColor="transparent"
          />
        )}
        {minimapOpen && (
          <MiniMap
            className="canvas-minimap"
            position="bottom-left"
            pannable
            zoomable={false}
            ariaLabel="画布缩略图：点击或拖拽可快速定位视野"
            width={isNarrowViewportState ? 124 : 176}
            height={isNarrowViewportState ? 84 : 112}
            nodeBorderRadius={3}
            nodeStrokeWidth={1.5}
            nodeColor={(node) => {
              const cls = typeof node?.className === 'string' ? node.className : '';
              if (cls.includes('is-focus-center') || node?.data?.isSelected) return 'var(--minimap-node-active)';
              if (cls.includes('is-focus-dim')) return 'var(--minimap-node-dim)';
              return 'var(--minimap-node)';
            }}
            nodeStrokeColor="var(--minimap-node-stroke)"
            bgColor="var(--minimap-bg)"
            maskColor="var(--minimap-mask)"
            maskStrokeColor="var(--minimap-mask-stroke)"
            maskStrokeWidth={1.2}
            onClick={handleMinimapClick}
          />
        )}
      </ReactFlow>

      {isPanMode && (
        <div className="canvas-mode-hint" role="status" aria-live="polite">
          <HandIcon size={13} />
          <span>
            {spacePanning && canvasMode !== 'pan'
              ? '临时抓手：松开空格回到选取模式'
              : '移动模式：拖拽任意位置平移画布'}
          </span>
        </div>
      )}

      {isMarqueeMode && (
        <div className="canvas-mode-hint" role="status" aria-live="polite">
          <MarqueeIcon size={13} />
          <span>框选模式：空白处拖拽拉出选框，松手选中整批卡片</span>
        </div>
      )}

      {marqueeRect && (marqueeRect.x2 - marqueeRect.x1 > 1 || marqueeRect.y2 - marqueeRect.y1 > 1) && (
        <div
          className="marquee-box"
          aria-hidden="true"
          style={{
            left: marqueeRect.x1,
            top: marqueeRect.y1,
            width: marqueeRect.x2 - marqueeRect.x1,
            height: marqueeRect.y2 - marqueeRect.y1,
          }}
        />
      )}

      {showLoading && (
        <div className="canvas-loading" role="status">
          正在载入方案…
        </div>
      )}

      {showErrorCard && (
        <div className="canvas-empty" role="alert">
          <div className="empty-card">
            <div className="empty-mark" aria-hidden="true">
              <LogoIcon size={26} />
            </div>
            <h2 className="empty-title">方案载入失败</h2>
            <p className="empty-desc">{loadError.message || '读取方案失败，请稍后重试。'}</p>
            <div className="empty-actions">
              <button type="button" className="btn btn-primary" onClick={() => store.retryLoad()}>
                重试
              </button>
              <button type="button" className="btn btn-ghost" onClick={() => store.reloadBoards()}>
                刷新方案列表
              </button>
            </div>
            <p className="empty-kbd">方案文件仍保存在本地 boards 目录，可稍后重试读取。</p>
          </div>
        </div>
      )}

      {showErrorBanner && (
        <div className="canvas-error-banner" role="alert">
          <span className="canvas-error-text">{loadError.message || '读取方案失败'}</span>
          <button type="button" className="btn btn-ghost btn-small" onClick={() => store.retryLoad()}>
            重试
          </button>
          <button
            type="button"
            className="btn btn-ghost btn-small"
            aria-label="关闭载入失败提示"
            onClick={() => store.dismissLoadError()}
          >
            关闭
          </button>
        </div>
      )}

      {showNoBoards && (
        <div className="canvas-empty">
          <div className="empty-card">
            <div className="empty-mark">
              <LogoIcon size={26} />
            </div>
            <h2 className="empty-title">还没有任何方案</h2>
            <p className="empty-desc">
              {store.connected
                ? '新建一份空白方案，把想法拆成卡片，再用连线串起上下游与并行分支。'
                : '暂时连不上本地服务，请确认后端已启动（默认端口 4173），然后重新连接。'}
            </p>
            <div className="empty-actions">
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => store.openDialog({ type: 'new', defaultValue: store.suggestBoardTitle() })}
              >
                <PlusIcon size={15} />
                <span>新建方案</span>
              </button>
              <button type="button" className="btn btn-ghost" onClick={() => store.reconnectNow()}>
                重新连接
              </button>
            </div>
          </div>
        </div>
      )}

      {showEmptyBoard && (
        <div className="canvas-empty">
          <div className="empty-card">
            <h2 className="empty-title">这张画布还是空的</h2>
            <p className="empty-desc">新增第一张卡片，或者打开「AI 源码」粘贴一份现成的 .arch.md 生成架构图。</p>
            <div className="empty-actions">
              <button type="button" className="btn btn-primary" onClick={() => store.addBoardNode()}>
                <PlusIcon size={15} />
                <span>新增第一张卡片</span>
              </button>
              <button type="button" className="btn btn-ghost" onClick={() => store.openDrawer('source')}>
                <CodeIcon size={15} />
                <span>打开 AI 源码</span>
              </button>
            </div>
            <p className="empty-kbd">
              选中卡片后按 Tab 新增下游、按 Enter 新增并列兄弟；按 Esc 取消选中后可用 Tab 聚焦卡片或连线，按 Enter/空格打开属性、Delete 删除。
            </p>
          </div>
        </div>
      )}
    </div>
  );
}
