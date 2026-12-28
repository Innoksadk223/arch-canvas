import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  LogoIcon,
  PlusIcon,
  CopyIcon,
  EditIcon,
  TrashIcon,
  CodeIcon,
  DownloadIcon,
  InfoIcon,
  FolderIcon,
  PowerIcon,
  ChevronDownIcon,
  SearchIcon,
  CheckIcon,
  CloseIcon,
} from './Icons.jsx';
import ExportDialog from './ExportDialog.jsx';
import AiHelpDialog from './AiHelpDialog.jsx';
import { formatUpdatedAt, isImeComposing } from '../utils/dom.js';
import { filterBoardsForSwitcher, sortBoardsForSwitcher } from '../utils/boardPrefs.js';

const SWITCHER_EXIT_MS = 130;

const THEME_OPTIONS = [
  { key: 'atelier', label: '宣纸', hint: '制图室宣纸：暖手工纸质感与黛青点缀', swatch: '#F3EFE6' },
  { key: 'aluminum', label: '雾铝', hint: '雾铝工作台：阳极氧化银灰与冷静钴蓝', swatch: '#EDF0F4' },
  { key: 'nocturne', label: '夜灯', hint: '暗岩夜灯：深色石板桌面与暖黄铜', swatch: '#16181C' },
];

/** 测量激活项相对容器的几何位置，驱动滑动药丸指示器（纯 CSS transform + 弹簧缓动） */
function useSlidingPill(containerRef, activeKey, depsKey) {
  const [pill, setPill] = useState({ left: 0, width: 0, ready: false });

  const measure = useCallback(() => {
    const container = containerRef.current;
    if (!container) return;
    const activeEl = container.querySelector('[data-pill-active="true"]');
    if (!activeEl) {
      setPill((prev) => (prev.ready ? { ...prev, ready: false } : prev));
      return;
    }
    const left = activeEl.offsetLeft;
    const width = activeEl.offsetWidth;
    setPill((prev) =>
      prev.ready && prev.left === left && prev.width === width ? prev : { left, width, ready: width > 0 },
    );
  }, [containerRef]);

  useLayoutEffect(() => {
    measure();
  }, [measure, activeKey, depsKey]);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return undefined;
    const onResize = () => measure();
    window.addEventListener('resize', onResize);
    let ro;
    if (typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(() => measure());
      ro.observe(container);
    }
    return () => {
      window.removeEventListener('resize', onResize);
      if (ro) ro.disconnect();
    };
  }, [containerRef, measure]);

  return pill;
}

/** 顶部非对称漂浮栏：左侧方案标签页与方案操作，右侧材质主题切换、同步状态与 AI 协作按钮 */
export default function TopBar({ store }) {
  const {
    boards,
    recentBoardIds,
    doc,
    connected,
    saveLocation,
    copySavePath,
    saving,
    externalPending,
    lastSyncedAt,
    tokenEstimate,
    theme,
    setTheme,
    drawerOpen,
    drawerTab,
    openDialog,
    suggestBoardTitle,
    switchBoard,
    duplicateBoard,
    openDrawer,
    closeDrawer,
    copyArchMd,
    loadingBoard,
    loadError,
    shutdownState,
  } = store;

  const switcherTriggerRef = useRef(null);
  const switcherPanelRef = useRef(null);
  const switcherSearchRef = useRef(null);
  const switcherListRef = useRef(null);
  const themeRef = useRef(null);
  const pathTriggerRef = useRef(null);
  const pathPanelRef = useRef(null);
  const [exportOpen, setExportOpen] = useState(false);
  const [aiHelpOpen, setAiHelpOpen] = useState(false);
  const [pathOpen, setPathOpen] = useState(false);
  const [pathCopied, setPathCopied] = useState(false);
  const [switcherPhase, setSwitcherPhase] = useState('closed'); // closed | open | closing
  const [boardQuery, setBoardQuery] = useState('');
  const [boardActiveIndex, setBoardActiveIndex] = useState(0);
  const [switcherRoving, setSwitcherRoving] = useState({ top: 0, height: 0, ready: false });
  const [optimisticBoard, setOptimisticBoard] = useState(null);
  const optimisticSeqRef = useRef(0);
  const switcherCloseTimerRef = useRef(null);
  const switcherPhaseRef = useRef('closed');
  switcherPhaseRef.current = switcherPhase;
  const boardSwitcherOpen = switcherPhase === 'open';
  const boardSwitcherMounted = switcherPhase !== 'closed';
  const copyTimerRef = useRef(null);

  const isMac =
    typeof navigator !== 'undefined' &&
    /Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent || '');
  const currentTitle = doc.title || (doc.id ? '未命名方案' : '暂无方案');
  const currentCount = doc.id ? doc.nodes.length : 0;
  // Optimistic UI：只影响顶栏显示，不写入已确认的 doc，也不触发任何保存
  const optimisticActive = optimisticBoard && optimisticBoard.id !== doc.id ? optimisticBoard : null;
  const displayTitle = optimisticActive ? optimisticActive.title : currentTitle;
  const displayCount = optimisticActive ? optimisticActive.nodeCount : currentCount;
  const isSwitchingBoard = Boolean(optimisticActive);
  const sortedBoards = useMemo(
    () => sortBoardsForSwitcher(boards, { currentId: doc.id, recentBoardIds }),
    [boards, doc.id, recentBoardIds],
  );
  const filteredBoards = useMemo(() => filterBoardsForSwitcher(sortedBoards, boardQuery), [sortedBoards, boardQuery]);
  const hasQuery = boardQuery.trim().length > 0;
  const safeActiveIndex = filteredBoards.length
    ? Math.max(0, Math.min(boardActiveIndex, filteredBoards.length - 1))
    : -1;
  const indexById = useMemo(() => new Map(filteredBoards.map((b, i) => [b.id, i])), [filteredBoards]);
  const sections = useMemo(() => {
    if (hasQuery) {
      return [{ key: 'results', label: `匹配结果 · ${filteredBoards.length}`, items: filteredBoards }];
    }
    if (filteredBoards.length === 0) return [];
    if (filteredBoards.length < 2) return [{ key: 'single', label: null, items: filteredBoards }];
    const currentBoard = filteredBoards.find((b) => b.id === doc.id);
    const others = filteredBoards.filter((b) => b.id !== doc.id);
    const out = [];
    if (currentBoard) out.push({ key: 'current', label: '当前查看', items: [currentBoard] });
    if (others.length) out.push({ key: 'others', label: currentBoard ? '其他方案' : '最近打开', items: others });
    return out;
  }, [filteredBoards, hasQuery, doc.id]);
  const activeItemBoard = safeActiveIndex >= 0 ? filteredBoards[safeActiveIndex] : null;
  const rovingIsCurrent = Boolean(activeItemBoard && activeItemBoard.id === doc.id);

  // 原生 Popover API（Baseline 2025-01）：支持时用 top layer + 原生 light dismiss，否则走下方受控降级
  const nativePopover =
    typeof HTMLElement !== 'undefined' && Object.hasOwn(HTMLElement.prototype, 'popover');

  useEffect(
    () => () => {
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    },
    [],
  );

  /** 以触发按钮为锚点定位 popover：下方展开、右边缘对齐按钮，水平夹在视口内，空间不足时翻到上方 */
  function positionPathPopover() {
    const panel = pathPanelRef.current;
    const trigger = pathTriggerRef.current;
    if (!panel || !trigger) return;
    const vw = window.innerWidth || document.documentElement.clientWidth || 0;
    const vh = window.innerHeight || document.documentElement.clientHeight || 0;
    if (!vw || !vh) return;
    const rect = trigger.getBoundingClientRect();
    const panelWidth = Math.min(460, vw - 20);
    let left = rect.right - panelWidth;
    left = Math.max(10, Math.min(left, vw - panelWidth - 10));
    let top = rect.bottom + 8;
    panel.style.left = `${Math.round(left)}px`;
    panel.style.top = `${Math.round(top)}px`;
    const box = panel.getBoundingClientRect();
    if (box.height > 0 && top + box.height > vh - 10) {
      const above = rect.top - box.height - 8;
      top = above >= 10 ? above : Math.max(10, vh - box.height - 10);
      panel.style.top = `${Math.round(top)}px`;
    }
  }

  /** 关闭后把焦点还给「保存位置」按钮（Esc / 点击外部都会回到这里） */
  function restorePathFocus() {
    const trigger = pathTriggerRef.current;
    if (!trigger || document.activeElement === trigger) return;
    try {
      trigger.focus({ preventScroll: true });
    } catch {
      trigger.focus();
    }
  }

  function togglePathPopover() {
    // 原生 Popover API 由按钮上的 popovertarget 负责开合，避免「点外部先关、点击又重开」
    if (nativePopover) return;
    setPathOpen((open) => {
      const next = !open;
      if (next) requestAnimationFrame(() => positionPathPopover());
      return next;
    });
  }

  // 原生 popover：beforetoggle 同步展开态并先定位；toggle 在 light dismiss / Esc 关闭后归还焦点
  useEffect(() => {
    if (!nativePopover) return undefined;
    const panel = pathPanelRef.current;
    if (!panel) return undefined;
    const onBeforeToggle = (event) => {
      const open = event.newState === 'open';
      setPathOpen(open);
      if (open) positionPathPopover();
    };
    const onToggle = (event) => {
      const open = event.newState === 'open';
      setPathOpen(open);
      if (open) positionPathPopover();
      else restorePathFocus();
    };
    // 点击外部（light dismiss）时等本次点击的默认聚焦结束，再把焦点还给按钮
    const onOutsidePointerDown = (event) => {
      if (!panel.matches(':popover-open')) return;
      const trigger = pathTriggerRef.current;
      const target = event.target;
      if (target instanceof Node && (panel.contains(target) || (trigger && trigger.contains(target)))) return;
      setTimeout(() => restorePathFocus(), 0);
    };
    panel.addEventListener('beforetoggle', onBeforeToggle);
    panel.addEventListener('toggle', onToggle);
    document.addEventListener('pointerdown', onOutsidePointerDown, true);
    const onViewportChange = () => {
      if (panel.matches(':popover-open')) positionPathPopover();
    };
    window.addEventListener('resize', onViewportChange);
    window.addEventListener('scroll', onViewportChange, true);
    return () => {
      panel.removeEventListener('beforetoggle', onBeforeToggle);
      panel.removeEventListener('toggle', onToggle);
      document.removeEventListener('pointerdown', onOutsidePointerDown, true);
      window.removeEventListener('resize', onViewportChange);
      window.removeEventListener('scroll', onViewportChange, true);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [nativePopover]);

  // 不支持原生 Popover 时的降级：点击外部 / Esc 关闭并归还焦点
  useEffect(() => {
    if (!pathOpen || nativePopover) return undefined;
    const onPointerDown = (event) => {
      const panel = pathPanelRef.current;
      const trigger = pathTriggerRef.current;
      const target = event.target;
      if (panel && target instanceof Node && panel.contains(target)) return;
      if (trigger && target instanceof Node && trigger.contains(target)) return;
      setPathOpen(false);
      setTimeout(() => restorePathFocus(), 0);
    };
    const onKeyDown = (event) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      setPathOpen(false);
      restorePathFocus();
    };
    document.addEventListener('pointerdown', onPointerDown, true);
    document.addEventListener('keydown', onKeyDown, true);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true);
      document.removeEventListener('keydown', onKeyDown, true);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pathOpen, nativePopover]);

  // 展开期间路径异步就绪或切换方案时，重新对齐位置
  useEffect(() => {
    if (!pathOpen) return;
    positionPathPopover();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pathOpen, saveLocation]);

  // ---------- 方案切换器浮层：定位、焦点、搜索、滑动高亮与键盘导航 ----------
  function positionSwitcherPopover() {
    const panel = switcherPanelRef.current;
    const trigger = switcherTriggerRef.current;
    if (!panel || !trigger) return;
    const vw = window.innerWidth || document.documentElement.clientWidth || 0;
    const vh = window.innerHeight || document.documentElement.clientHeight || 0;
    if (!vw || !vh) return;
    const rect = trigger.getBoundingClientRect();
    const width = Math.min(400, vw - 20);
    let left = rect.left;
    left = Math.max(10, Math.min(left, vw - width - 10));
    let top = rect.bottom + 8;
    panel.style.width = `${Math.round(width)}px`;
    panel.style.left = `${Math.round(left)}px`;
    panel.style.top = `${Math.round(top)}px`;
    const panelHeight = panel.offsetHeight;
    let placement = 'below';
    if (panelHeight > 0 && top + panelHeight > vh - 10) {
      const above = rect.top - panelHeight - 8;
      if (above >= 10) {
        top = above;
      } else {
        top = Math.max(10, vh - Math.min(panelHeight, vh - 20) - 10);
      }
      placement = 'above';
    }
    panel.style.top = `${Math.round(top)}px`;
    if (panel.dataset.placement !== placement) panel.dataset.placement = placement;
  }

  /** 关闭后归还焦点到触发按钮；若用户已点到其他可交互控件则不抢焦点 */
  function restoreSwitcherFocus() {
    requestAnimationFrame(() => {
      const trigger = switcherTriggerRef.current;
      if (!trigger) return;
      const active = document.activeElement;
      if (
        active &&
        active !== document.body &&
        active !== trigger &&
        !(switcherPanelRef.current && switcherPanelRef.current.contains(active))
      ) {
        return;
      }
      try {
        trigger.focus({ preventScroll: true });
      } catch {
        trigger.focus();
      }
    });
  }

  /** Esc / 选中项目 / 点击触发器关闭时立即归还焦点（不等待退场动画结束，避免焦点悬空） */
  function focusSwitcherTriggerNow() {
    const trigger = switcherTriggerRef.current;
    if (!trigger) return;
    const active = document.activeElement;
    if (
      active &&
      active !== document.body &&
      active !== trigger &&
      !(switcherPanelRef.current && switcherPanelRef.current.contains(active))
    ) {
      return;
    }
    try {
      trigger.focus({ preventScroll: true });
    } catch {
      trigger.focus();
    }
  }

  function clearSwitcherCloseTimer() {
    if (switcherCloseTimerRef.current) {
      clearTimeout(switcherCloseTimerRef.current);
      switcherCloseTimerRef.current = null;
    }
  }

  function closeBoardSwitcher(restoreFocus = true, options = {}) {
    const { immediate = false } = options;
    clearSwitcherCloseTimer();
    const phaseNow = switcherPhaseRef.current;
    if (phaseNow === 'closed') return;
    if (immediate) {
      setSwitcherPhase('closed');
      setBoardQuery('');
      if (restoreFocus) focusSwitcherTriggerNow();
      return;
    }
    setSwitcherPhase('closing');
    if (restoreFocus) focusSwitcherTriggerNow();
    switcherCloseTimerRef.current = setTimeout(() => {
      switcherCloseTimerRef.current = null;
      setSwitcherPhase((prev) => (prev === 'closing' ? 'closed' : prev));
      setBoardQuery('');
    }, SWITCHER_EXIT_MS);
  }

  function openBoardSwitcher() {
    if (exportOpen || aiHelpOpen) return;
    clearSwitcherCloseTimer();
    setBoardQuery('');
    setBoardActiveIndex(0);
    setSwitcherPhase('open');
  }

  function toggleBoardSwitcher() {
    if (boardSwitcherOpen) closeBoardSwitcher(true);
    else openBoardSwitcher();
  }

  function handleTriggerDoubleClick(event) {
    event.preventDefault();
    if (!doc.id) return;
    closeBoardSwitcher(false, { immediate: true });
    openDialog({ type: 'rename', defaultValue: doc.title });
  }

  function chooseBoard(id) {
    const target = String(id || '');
    const meta = boards.find((b) => b.id === target);
    closeBoardSwitcher(true);
    if (!target || target === doc.id) return;
    const seq = ++optimisticSeqRef.current;
    setOptimisticBoard({
      id: target,
      title: meta?.title || '未命名方案',
      nodeCount: typeof meta?.nodeCount === 'number' ? meta.nodeCount : 0,
    });
    void switchBoard(target)
      .then((ok) => {
        if (optimisticSeqRef.current !== seq) return;
        if (!ok) setOptimisticBoard(null);
      })
      .catch(() => {
        if (optimisticSeqRef.current === seq) setOptimisticBoard(null);
      });
  }

  function openNewBoardFromSwitcher() {
    const raw = boardQuery.trim();
    const defaultValue = raw || suggestBoardTitle();
    closeBoardSwitcher(false);
    openDialog({ type: 'new', defaultValue });
  }

  function handleSwitcherKeyDown(event) {
    if (isImeComposing(event)) return;
    const count = filteredBoards.length;
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      if (count > 0) setBoardActiveIndex((safeActiveIndex + 1) % count);
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      if (count > 0) setBoardActiveIndex((safeActiveIndex - 1 + count) % count);
    } else if (event.key === 'Enter') {
      event.preventDefault();
      const item = safeActiveIndex >= 0 ? filteredBoards[safeActiveIndex] : null;
      if (item) chooseBoard(item.id);
    }
  }

  /** 测量高亮项在列表内容坐标系中的位置（offsetTop/offsetHeight），驱动滑动高亮背板 */
  const measureSwitcherRoving = useCallback(() => {
    const list = switcherListRef.current;
    if (!list) return;
    const el = list.querySelector('.board-switcher-item[data-active="true"]');
    if (!el) {
      setSwitcherRoving((prev) => (prev.ready ? { ...prev, ready: false } : prev));
      return;
    }
    const top = el.offsetTop;
    const height = el.offsetHeight;
    setSwitcherRoving((prev) =>
      prev.ready && prev.top === top && prev.height === height ? prev : { top, height, ready: height > 0 },
    );
  }, []);

  useLayoutEffect(() => {
    if (!boardSwitcherMounted) return;
    positionSwitcherPopover();
    measureSwitcherRoving();
  });

  // 浮层展开/退场期间尺寸随内容变化、窗口缩放时保持锚定与高亮背板对齐
  useEffect(() => {
    if (!boardSwitcherMounted) return undefined;
    const onResize = () => {
      positionSwitcherPopover();
      measureSwitcherRoving();
    };
    window.addEventListener('resize', onResize);
    let ro;
    const list = switcherListRef.current;
    if (typeof ResizeObserver !== 'undefined' && list) {
      ro = new ResizeObserver(() => measureSwitcherRoving());
      ro.observe(list);
    }
    return () => {
      window.removeEventListener('resize', onResize);
      if (ro) ro.disconnect();
    };
  }, [boardSwitcherMounted, measureSwitcherRoving]);

  // 打开时自动聚焦搜索框
  useEffect(() => {
    if (!boardSwitcherOpen) return undefined;
    setBoardActiveIndex(0);
    const raf = requestAnimationFrame(() => {
      const input = switcherSearchRef.current;
      if (!input) return;
      try {
        input.focus({ preventScroll: true });
      } catch {
        input.focus();
      }
    });
    return () => cancelAnimationFrame(raf);
  }, [boardSwitcherOpen]);

  // 键盘高亮项始终滚动到可视区域内
  useEffect(() => {
    if (!boardSwitcherOpen) return;
    const list = switcherListRef.current;
    if (!list) return;
    const el = list.querySelector('.board-switcher-item[data-active="true"]');
    if (el && typeof el.scrollIntoView === 'function') el.scrollIntoView({ block: 'nearest' });
  }, [boardSwitcherOpen, boardQuery, safeActiveIndex]);

  // 点击外部 / Esc 关闭；视口变化时重新锚定
  useEffect(() => {
    if (!boardSwitcherOpen) return undefined;
    const onPointerDown = (event) => {
      const panel = switcherPanelRef.current;
      const trigger = switcherTriggerRef.current;
      const target = event.target;
      if (panel && target instanceof Node && panel.contains(target)) return;
      if (trigger && target instanceof Node && trigger.contains(target)) return;
      closeBoardSwitcher(false);
      restoreSwitcherFocus();
    };
    const onKeyDown = (event) => {
      if (event.key !== 'Escape' || isImeComposing(event)) return;
      event.preventDefault();
      event.stopPropagation();
      closeBoardSwitcher(true);
    };
    const onViewportChange = (event) => {
      // 浮层内部列表滚动不需要重新锚定
      if (event && event.target instanceof Node && switcherPanelRef.current?.contains(event.target)) return;
      positionSwitcherPopover();
    };
    document.addEventListener('pointerdown', onPointerDown, true);
    document.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('resize', onViewportChange);
    window.addEventListener('scroll', onViewportChange, true);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true);
      document.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('resize', onViewportChange);
      window.removeEventListener('scroll', onViewportChange, true);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [boardSwitcherOpen]);

  // Cmd/Ctrl + K 展开并聚焦方案切换器
  useEffect(() => {
    const onKeyDown = (event) => {
      if (!(event.metaKey || event.ctrlKey) || event.altKey) return;
      if (String(event.key).toLowerCase() !== 'k') return;
      if (isImeComposing(event)) return;
      if (store.dialog || exportOpen || aiHelpOpen) return;
      event.preventDefault();
      event.stopPropagation();
      if (boardSwitcherOpen) {
        const input = switcherSearchRef.current;
        if (input) {
          input.focus({ preventScroll: true });
          input.select?.();
        }
      } else {
        openBoardSwitcher();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [boardSwitcherOpen, exportOpen, aiHelpOpen, store.dialog]);

  // 方案被切换（含外部同步）或打开其他对话框时收起浮层
  useEffect(() => {
    if (!boardSwitcherOpen) return;
    closeBoardSwitcher(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [doc.id]);

  useEffect(() => {
    if (!boardSwitcherOpen) return;
    if (exportOpen || aiHelpOpen) closeBoardSwitcher(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [exportOpen, aiHelpOpen]);

  // 乐观切换成功、真实 doc.id 到位后清掉临时显示态
  useEffect(() => {
    if (optimisticBoard && doc.id === optimisticBoard.id) setOptimisticBoard(null);
  }, [doc.id, optimisticBoard]);

  useEffect(
    () => () => {
      clearSwitcherCloseTimer();
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );

  const deleteDisabled = !doc.id;
  const deleteTitle = !doc.id
    ? '尚未载入方案，无法删除'
    : '删除当前方案（会先备份到 .backup 目录）';
  const pathText = saveLocation || '正在读取保存位置…';

  async function handleCopyPath() {
    const ok = await copySavePath();
    if (!ok) return;
    setPathCopied(true);
    if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    copyTimerRef.current = setTimeout(() => {
      copyTimerRef.current = null;
      setPathCopied(false);
    }, 1600);
  }

  const canExport = Boolean(doc.id) && doc.nodes.length > 0;
  const exportTitle = !doc.id
    ? '尚未载入方案，暂时无法导出'
    : doc.nodes.length === 0
      ? '当前方案还没有卡片，添加卡片后再导出'
      : '将当前画布导出为 PNG 高清图或 SVG 矢量图';

  // 方案被删除/切走或画布变空时，自动收起导出面板
  useEffect(() => {
    if (exportOpen && !canExport) setExportOpen(false);
  }, [exportOpen, canExport]);

  const themePill = useSlidingPill(themeRef, theme, theme);

  let syncLabel = '已与文件同步';
  let syncMod = '';
  const shutdownEnding =
    shutdownState === 'stopping' || shutdownState === 'closing' || shutdownState === 'closed';
  if (shutdownEnding) {
    syncLabel = shutdownState === 'stopping' ? '正在关闭服务…' : '服务已关闭';
    syncMod = 'is-closed';
  } else if (!doc.id) {
    if (loadingBoard) {
      syncLabel = '正在载入…';
    } else if (loadError) {
      syncLabel = '载入失败';
      syncMod = 'is-error';
    } else {
      syncLabel = '未载入方案';
    }
  } else if (!connected) {
    syncLabel = '连接中断，重连中…';
    syncMod = 'is-offline';
  } else if (saving === 'saving') {
    syncLabel = '正在同步…';
    syncMod = 'is-saving';
  } else if (saving === 'error') {
    syncLabel = '同步失败，点击查看';
    syncMod = 'is-error';
  } else if (externalPending) {
    syncLabel = '有外部更新待同步';
    syncMod = 'is-pending';
  } else if (saving === 'saved') {
    syncMod = 'is-saved';
  }

  const lastText = lastSyncedAt ? formatUpdatedAt(lastSyncedAt) : '';
  const sourceActive = drawerOpen && drawerTab === 'source';

  return (
    <>
    <header className="top-chrome">
      <div className="brand-tabs">
        <div className="brand-mark" title="架构协同画板：人和 AI 共用一份 .arch.md 架构图">
          <LogoIcon size={19} />
          <span className="brand-name">架构画板</span>
        </div>

        <div className="board-switcher">
          <button
            ref={switcherTriggerRef}
            type="button"
            className={`board-switcher-trigger ${boardSwitcherOpen ? 'is-open' : ''} ${isSwitchingBoard ? 'is-switching' : ''}`.trim()}
            aria-haspopup="dialog"
            aria-expanded={boardSwitcherOpen}
            aria-controls="board-switcher-popover"
            aria-label={`当前方案：${displayTitle}，${displayCount} 张卡片，共 ${boards.length} 份方案，点击或按 ${isMac ? '⌘K' : 'Ctrl+K'} 切换方案`}
            onClick={(event) => {
              if (event.detail > 1) return;
              toggleBoardSwitcher();
            }}
            onDoubleClick={handleTriggerDoubleClick}
            title={`当前方案：${displayTitle}（点击或按 ${isMac ? '⌘K' : 'Ctrl+K'} 切换方案，双击重命名）`}
          >
            <span className="board-switcher-title">{displayTitle}</span>
            <span className="board-switcher-count" title="当前方案卡片数">
              <span className="board-switcher-count-num">{displayCount}</span>
              <span className="board-switcher-count-unit">卡</span>
            </span>
            <span
              className={`board-switcher-caret-wrap ${boards.length > 1 ? 'has-multi' : ''} ${boardSwitcherOpen ? 'is-open' : ''}`.trim()}
              aria-hidden="true"
            >
              <ChevronDownIcon
                size={14}
                className={`board-switcher-caret ${boardSwitcherOpen ? 'is-open' : ''}`.trim()}
              />
            </span>
          </button>

          {boardSwitcherMounted &&
            typeof document !== 'undefined' &&
            createPortal(
            <div
              id="board-switcher-popover"
              ref={switcherPanelRef}
              className={`board-switcher-popover${switcherPhase === 'closing' ? ' is-closing' : ''}`}
              role="dialog"
              aria-label="切换方案"
              aria-hidden={switcherPhase === 'closing' ? 'true' : undefined}
              data-placement="below"
            >
              <div className="board-switcher-search">
                <SearchIcon size={14} className="board-switcher-search-icon" />
                <input
                  ref={switcherSearchRef}
                  type="search"
                  className="board-switcher-input"
                  placeholder="搜索方案标题、ID 或描述…"
                  aria-label="搜索方案"
                  aria-controls="board-switcher-listbox"
                  aria-activedescendant={
                    safeActiveIndex >= 0 && filteredBoards[safeActiveIndex]
                      ? `board-switcher-option-${safeActiveIndex}`
                      : undefined
                  }
                  autoComplete="off"
                  spellCheck={false}
                  value={boardQuery}
                  onChange={(event) => {
                    setBoardQuery(event.target.value);
                    setBoardActiveIndex(0);
                  }}
                  onKeyDown={handleSwitcherKeyDown}
                />
                <div className="board-switcher-search-tail">
                  {hasQuery ? (
                    <>
                      <span className="board-switcher-match">
                        匹配 {filteredBoards.length} / {boards.length}
                      </span>
                      <button
                        type="button"
                        className="board-switcher-clear"
                        aria-label="清空搜索"
                        title="清空搜索"
                        onClick={() => {
                          setBoardQuery('');
                          setBoardActiveIndex(0);
                          switcherSearchRef.current?.focus();
                        }}
                      >
                        <CloseIcon size={11} />
                      </button>
                    </>
                  ) : (
                    <>
                      <span className="board-switcher-total-inline">共 {boards.length} 份</span>
                      <kbd className="board-switcher-keycap">{isMac ? '⌘K' : 'Ctrl K'}</kbd>
                    </>
                  )}
                </div>
              </div>

              <div
                id="board-switcher-listbox"
                ref={switcherListRef}
                className="board-switcher-list"
                role="listbox"
                aria-label="方案列表"
              >
                <span
                  className={`board-switcher-roving ${rovingIsCurrent ? 'is-current' : ''} ${switcherRoving.ready ? 'is-ready' : ''}`.trim()}
                  aria-hidden="true"
                  style={{
                    transform: `translate3d(0, ${switcherRoving.top}px, 0)`,
                    height: `${switcherRoving.height}px`,
                  }}
                />

                {sections.map((section) => (
                  <React.Fragment key={section.key}>
                    {section.label && (
                      <div className="board-switcher-group-label" role="presentation">
                        {section.label}
                      </div>
                    )}
                    {section.items.map((b) => {
                      const index = indexById.get(b.id) ?? 0;
                      const active = b.id === doc.id;
                      const highlighted = index === safeActiveIndex;
                      const count = active ? doc.nodes.length : b.nodeCount ?? 0;
                      const updated = formatUpdatedAt(b.updatedAt);
                      return (
                        <button
                          key={b.id}
                          id={`board-switcher-option-${index}`}
                          type="button"
                          role="option"
                          aria-selected={active}
                          tabIndex={-1}
                          data-active={highlighted ? 'true' : undefined}
                          data-board-id={b.id}
                          className={`board-switcher-item ${active ? 'is-current' : ''} ${highlighted ? 'is-highlighted' : ''} ${index < 8 ? 'is-stagger' : ''}`.trim()}
                          style={index < 8 ? { animationDelay: `${index * 16}ms` } : undefined}
                          title={`${b.title || '未命名方案'} · ${b.id}`}
                          onPointerMove={() => {
                            if (boardActiveIndex !== index) setBoardActiveIndex(index);
                          }}
                          onClick={() => chooseBoard(b.id)}
                        >
                          {active && <span className="board-switcher-current-bar" aria-hidden="true" />}
                          <span className="board-switcher-item-main">
                            <span className="board-switcher-item-title">{b.title || '未命名方案'}</span>
                            {b.desc && <span className="board-switcher-item-desc">{b.desc}</span>}
                          </span>
                          <span className="board-switcher-item-right">
                            <span className="board-switcher-item-side">
                              <span className="board-switcher-item-count">{count} 卡</span>
                              {updated && <span className="board-switcher-item-time">{updated}</span>}
                            </span>
                            <span className="board-switcher-item-status" aria-hidden="true">
                              {active ? (
                                <CheckIcon size={12} className="board-switcher-item-check" />
                              ) : (
                                <span className={`board-switcher-item-enter${highlighted ? ' is-visible' : ''}`.trim()}>
                                  ↵
                                </span>
                              )}
                            </span>
                          </span>
                        </button>
                      );
                    })}
                  </React.Fragment>
                ))}

                {filteredBoards.length === 0 && (
                  <div className="board-switcher-empty" role="status">
                    <p>
                      {boards.length === 0
                        ? '还没有任何方案'
                        : `没有匹配「${boardQuery.trim()}」的方案`}
                    </p>
                    <button type="button" className="btn btn-primary btn-small" onClick={openNewBoardFromSwitcher}>
                      <PlusIcon size={14} />
                      <span>
                        {boards.length === 0
                          ? '新建方案'
                          : `新建「${(boardQuery.trim() || '新方案').slice(0, 24)}」`}
                      </span>
                    </button>
                  </div>
                )}
              </div>

              <div className="board-switcher-foot">
                <button type="button" className="board-switcher-new" onClick={openNewBoardFromSwitcher}>
                  <PlusIcon size={15} className="board-switcher-new-icon" />
                  <span>新建方案</span>
                </button>
                <span className="board-switcher-hints" aria-label="键盘快捷键">
                  <span className="board-switcher-hint"><kbd>↑↓</kbd>选择</span>
                  <span className="board-switcher-hint"><kbd>↵</kbd>打开</span>
                  <span className="board-switcher-hint"><kbd>Esc</kbd>关闭</span>
                </span>
              </div>
            </div>,
            document.body,
          )}
        </div>

        <div className="tab-actions" role="group" aria-label="方案操作">
          <button
            type="button"
            className="icon-btn"
            title="新建方案"
            aria-label="新建方案"
            onClick={() => openDialog({ type: 'new', defaultValue: suggestBoardTitle() })}
          >
            <PlusIcon size={16} />
          </button>
          <button
            type="button"
            className="icon-btn"
            title="复制当前方案（连同布局另存一份，方便方案对比）"
            aria-label="复制当前方案"
            disabled={!doc.id}
            onClick={() => duplicateBoard()}
          >
            <CopyIcon size={15} />
          </button>
          <button
            type="button"
            className="icon-btn"
            title="重命名当前方案"
            aria-label="重命名当前方案"
            disabled={!doc.id}
            onClick={() => openDialog({ type: 'rename', defaultValue: doc.title })}
          >
            <EditIcon size={15} />
          </button>
          <button
            type="button"
            className="icon-btn icon-btn-danger"
            title={deleteTitle}
            aria-label="删除当前方案"
            disabled={deleteDisabled}
            onClick={() =>
              openDialog({
                type: 'delete',
                title: doc.title || '未命名方案',
                onlyBoard: Boolean(doc.id) && boards.length <= 1,
              })
            }
          >
            <TrashIcon size={15} />
          </button>
        </div>
      </div>

      <div className="right-cluster">
        <div className="theme-switcher" role="group" aria-label="界面风格" ref={themeRef}>
          {themePill.ready && (
            <span
              className="sliding-pill theme-sliding-pill"
              aria-hidden="true"
              style={{
                width: `${themePill.width}px`,
                transform: `translate3d(${themePill.left}px, 0, 0)`,
              }}
            />
          )}
          {THEME_OPTIONS.map((t) => {
            const active = theme === t.key;
            return (
              <button
                key={t.key}
                type="button"
                data-pill-active={active ? 'true' : undefined}
                className={`theme-btn ${active ? 'is-active' : ''}`.trim()}
                aria-pressed={active}
                aria-label={`切换到${t.label}风格`}
                title={t.hint}
                onClick={() => setTheme(t.key)}
              >
                <span className="swatch" style={{ background: t.swatch }} aria-hidden="true" />
                <span>{t.label}</span>
              </button>
            );
          })}
        </div>

        <button
          type="button"
          className={`sync-pill ${syncMod}`.trim()}
          aria-live="polite"
          aria-label={`同步状态：${syncLabel}${doc.id ? `，约 ${tokenEstimate} 词元` : ''}；点击打开 AI 源码与同步面板`}
          onClick={() => (sourceActive ? closeDrawer() : openDrawer('source'))}
          title={`${doc.id ? `同步文件：boards/${doc.id}.arch.md` : loadError ? `方案载入失败：${loadError.message}，请在画布上点击重试` : '尚未选择方案'}${lastText ? `；上次同步：${lastText}` : ''}；点击打开 AI 源码与同步面板`}
        >
          <span className="sync-dot" aria-hidden="true" />
          <span className="sync-text">{syncLabel}</span>
          {doc.id && (
            <span className="token-badge" title="按中文字符与英文长度粗略估算的大模型词元数">
              约 {tokenEstimate} 词元
            </span>
          )}
        </button>

        <button
          ref={pathTriggerRef}
          type="button"
          className="ai-btn save-location-btn"
          aria-expanded={pathOpen}
          aria-controls="save-location-popover"
          aria-label="保存位置"
          {...(nativePopover ? { popovertarget: 'save-location-popover' } : {})}
          onClick={togglePathPopover}
          title="查看当前方案的保存位置"
        >
          <FolderIcon size={15} />
        </button>
        <div
          id="save-location-popover"
          ref={pathPanelRef}
          className={`save-location-popover${pathOpen ? ' is-open' : ''}`.trim()}
          popover="auto"
          role="region"
          aria-label="当前方案保存位置"
        >
          <div className="save-pop-head">
            <FolderIcon size={14} />
            <span className="save-pop-title">当前方案保存位置</span>
          </div>
          <p className="save-pop-path" title={pathText}>
            {pathText}
          </p>
          <div className="save-pop-actions">
            <button
              type="button"
              className={`save-pop-copy ${pathCopied ? 'is-copied' : ''}`.trim()}
              onClick={handleCopyPath}
              disabled={!saveLocation}
              title={saveLocation ? `复制保存路径：${saveLocation}` : '保存位置尚未获取'}
              aria-label="复制路径"
            >
              <CopyIcon size={13} />
              <span>{pathCopied ? '已复制' : '复制路径'}</span>
            </button>
            <span className="save-pop-note">
              {doc.id ? '外部 AI 读写这个文件后，画布会自动同步。' : '尚未打开方案，这里显示的是方案目录。'}
            </span>
          </div>
        </div>

        <button
          type="button"
          className="ai-btn accent-btn ai-icon-btn"
          aria-label="复制给 AI"
          disabled={!doc.id}
          onClick={() => copyArchMd()}
          title="复制给 AI"
        >
          <CopyIcon size={14} />
        </button>

        <button
          type="button"
          className="ai-btn ai-icon-btn"
          aria-label="AI 用法"
          aria-haspopup="dialog"
          aria-expanded={aiHelpOpen}
          onClick={() => setAiHelpOpen(true)}
          title="AI 用法"
        >
          <InfoIcon size={14} />
        </button>

        <button
          type="button"
          className="ai-btn ai-btn-collapse-narrow"
          disabled={!canExport}
          aria-label="导出"
          aria-haspopup="dialog"
          aria-expanded={exportOpen}
          onClick={() => setExportOpen(true)}
          title={exportTitle}
        >
          <DownloadIcon size={14} />
          <span className="ai-btn-label">导出</span>
        </button>

        <button
          type="button"
          className={`ai-btn ai-btn-collapse-narrow ${sourceActive ? 'is-active' : ''}`.trim()}
          aria-label="AI 源码"
          aria-pressed={sourceActive}
          disabled={!doc.id}
          onClick={() => (sourceActive ? closeDrawer() : openDrawer('source'))}
          title="查看或直接编辑 boards/xxx.arch.md 源码"
        >
          <CodeIcon size={15} />
          <span className="ai-btn-label">AI 源码</span>
        </button>

        <button
          type="button"
          className="ai-btn ai-icon-btn shutdown-btn"
          aria-label="关闭服务"
          aria-haspopup="dialog"
          title="关闭服务"
          onClick={() => openDialog({ type: 'shutdown' })}
        >
          <PowerIcon size={15} />
        </button>
      </div>
    </header>
    <ExportDialog open={exportOpen} store={store} onClose={() => setExportOpen(false)} />
    <AiHelpDialog open={aiHelpOpen} title={doc.title} onClose={() => setAiHelpOpen(false)} />
    </>
  );
}
