import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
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
} from './Icons.jsx';
import ExportDialog from './ExportDialog.jsx';
import AiHelpDialog from './AiHelpDialog.jsx';
import { formatUpdatedAt } from '../utils/dom.js';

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

  const tabsRef = useRef(null);
  const activeTabRef = useRef(null);
  const themeRef = useRef(null);
  const pathTriggerRef = useRef(null);
  const pathPanelRef = useRef(null);
  const [exportOpen, setExportOpen] = useState(false);
  const [aiHelpOpen, setAiHelpOpen] = useState(false);
  const [pathOpen, setPathOpen] = useState(false);
  const [pathCopied, setPathCopied] = useState(false);
  const copyTimerRef = useRef(null);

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

  const boardsSig = boards.map((b) => `${b.id}:${b.title}:${b.nodeCount ?? 0}`).join('|');
  const tabPill = useSlidingPill(tabsRef, doc.id, boardsSig);
  const themePill = useSlidingPill(themeRef, theme, theme);

  // 切换方案时把当前标签滚进可视区域
  useEffect(() => {
    const el = activeTabRef.current;
    if (el && typeof el.scrollIntoView === 'function') {
      el.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'smooth' });
    }
  }, [doc.id, boards.length]);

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

        <div className="tabs-wrap" role="tablist" aria-label="方案标签页" ref={tabsRef}>
          {tabPill.ready && (
            <span
              className="sliding-pill tab-sliding-pill"
              aria-hidden="true"
              style={{
                width: `${tabPill.width}px`,
                transform: `translate3d(${tabPill.left}px, 0, 0)`,
              }}
            />
          )}
          {boards.map((b) => {
            const active = b.id === doc.id;
            return (
              <button
                key={b.id}
                ref={active ? activeTabRef : null}
                type="button"
                role="tab"
                aria-selected={active}
                data-pill-active={active ? 'true' : undefined}
                className={`tab-btn ${active ? 'is-active' : ''}`.trim()}
                title={`${b.title || '未命名方案'} · ${b.nodeCount ?? 0} 张卡片${active ? '（双击重命名）' : ''}`}
                onClick={() => switchBoard(b.id)}
                onDoubleClick={() => {
                  if (active) openDialog({ type: 'rename', defaultValue: doc.title });
                }}
              >
                <span className="tab-title">{b.title || '未命名方案'}</span>
                {active && <span className="tab-count">{b.nodeCount ?? doc.nodes.length}</span>}
              </button>
            );
          })}
          {boards.length === 0 && <span className="tab-empty">暂无方案</span>}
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
          className="ai-btn"
          disabled={!canExport}
          aria-haspopup="dialog"
          aria-expanded={exportOpen}
          onClick={() => setExportOpen(true)}
          title={exportTitle}
        >
          <DownloadIcon size={14} />
          <span>导出</span>
        </button>

        <button
          type="button"
          className={`ai-btn ${sourceActive ? 'is-active' : ''}`.trim()}
          aria-pressed={sourceActive}
          disabled={!doc.id}
          onClick={() => (sourceActive ? closeDrawer() : openDrawer('source'))}
          title="查看或直接编辑 boards/xxx.arch.md 源码"
        >
          <CodeIcon size={15} />
          <span>AI 源码</span>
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
