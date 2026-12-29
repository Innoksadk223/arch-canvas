import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { searchBoard } from '../utils/boardNavigation.js';
import { CloseIcon, SearchIcon } from './Icons.jsx';
import { isEditableTarget, isImeComposing } from '../utils/dom.js';
import {
  clearLocalFocus,
  clearSearchHighlight,
  computeFocusScope,
  getLocalFocus,
  setSearchHighlight,
  setSearchOpen,
} from '../utils/navView.js';
import { trapTabKey } from '../hooks/useDialogFocus.js';

/** 搜索结果归一化：兼容 Foxtrot 的 searchBoard 返回数组或 { results }，字段名做别名容错 */
export function normalizeSearchResults(raw, doc) {
  const list = Array.isArray(raw) ? raw : raw && Array.isArray(raw.results) ? raw.results : [];
  const nodes = Array.isArray(doc?.nodes) ? doc.nodes : [];
  const edges = Array.isArray(doc?.edges) ? doc.edges : [];
  const nodesById = new Map(nodes.map((n) => [String(n.id), n]));
  const edgesById = new Map(edges.map((e) => [String(e.id), e]));
  const out = [];
  const seen = new Set();
  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const rawKind = item.type ?? item.kind ?? item.entityType ?? item.targetType;
    let kind = '';
    if (rawKind === 'edge' || rawKind === 'edges') kind = 'edge';
    else if (rawKind === 'node' || rawKind === 'nodes') kind = 'node';
    let id = item.edgeId ?? item.nodeId ?? item.entityId ?? item.id ?? item.targetId;
    if (id == null || id === '') continue;
    id = String(id);
    if (!kind) {
      if (item.edgeId || (edgesById.has(id) && !nodesById.has(id))) kind = 'edge';
      else kind = 'node';
    }
    if (kind === 'node' && !nodesById.has(id)) {
      if (edgesById.has(id)) kind = 'edge';
      else continue;
    }
    if (kind === 'edge' && !edgesById.has(id)) {
      if (nodesById.has(id)) kind = 'node';
      else continue;
    }
    const dedupeKey = `${kind}:${id}`;
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);
    const node = kind === 'node' ? nodesById.get(id) : null;
    const edge = kind === 'edge' ? edgesById.get(id) : null;
    let title = item.title ?? item.label ?? item.name ?? '';
    if (kind === 'edge' && (!title || typeof title !== 'string' || item.type !== 'edge' && rawKind !== 'edge' && title === id)) {
      title = edge?.label || `${nodesById.get(String(edge?.source || ''))?.title || edge?.source || ''} → ${nodesById.get(String(edge?.target || ''))?.title || edge?.target || ''}`;
    }
    if (!title) title = kind === 'node' ? node?.title || id : edge?.label || id;
    let summary = item.summary ?? item.snippet ?? item.excerpt ?? item.match ?? item.preview ?? item.text ?? '';
    if (!summary && kind === 'node' && node) {
      summary = [node.detail, ...(Array.isArray(node.details) ? node.details : [])].filter(Boolean).join(' · ');
    }
    if (!summary && kind === 'edge' && edge) {
      summary = `${edge.source} → ${edge.target}${edge.label ? ` · ${edge.label}` : ''}`;
    }
    const field = item.field ?? item.matchField ?? item.fieldLabel ?? item.matchedField ?? '';
    out.push({
      kind,
      type: kind,
      id,
      title: String(title || '').trim() || id,
      summary: String(summary || '').replace(/\s+/g, ' ').trim(),
      field: String(field || '').trim(),
    });
  }
  return out;
}

/**
 * 全画板搜索入口与浮层面板：
 * - 顶栏「搜索」按钮 + ⌘F / Ctrl+F（不抢输入框/源码/卡片编辑态的原生查找，不干扰 ⌘K）；
 * - 调用 searchBoard(doc, query) 匹配标题、可见正文、标签与连线关系；
 * - Enter 下一条 / Shift+Enter 上一条 / ↑↓ 移动高亮 / Esc 关闭并归还焦点；
 * - 中文输入法组合态（isComposing / keyCode 229 / compositionend 60ms 窗口）不误跳转；
 * - 结果定位由 Canvas 注册的 locateOnCanvas 完成（避让顶栏/底栏/抽屉/面板，聚焦外自动退出聚焦）。
 */
export default function BoardSearch({ store }) {
  const storeRef = useRef(store);
  storeRef.current = store;
  const doc = store.doc;

  const [open, setOpen] = useState(false);
  const openRef = useRef(false);
  openRef.current = open;
  const [query, setQuery] = useState('');
  const queryRef = useRef(query);
  queryRef.current = query;
  const [activeIndex, setActiveIndex] = useState(0);
  const activeIndexRef = useRef(activeIndex);
  activeIndexRef.current = activeIndex;

  const triggerRef = useRef(null);
  const panelRef = useRef(null);
  const inputRef = useRef(null);
  const prevFocusRef = useRef(null);
  const composingRef = useRef(false);
  const compositionEndAtRef = useRef(0);
  const locatedKeyRef = useRef('');
  const resultsRef = useRef([]);
  const docRef = useRef(doc);
  docRef.current = doc;

  const results = useMemo(() => {
    const q = query.trim();
    if (!q || !doc?.id) return [];
    try {
      return normalizeSearchResults(searchBoard(doc, q), doc);
    } catch {
      return [];
    }
  }, [doc, query]);
  resultsRef.current = results;
  const safeIndex = results.length ? Math.max(0, Math.min(activeIndex, results.length - 1)) : -1;
  const activeItem = safeIndex >= 0 ? results[safeIndex] : null;
  const trimmedQuery = query.trim();
  const resultKey = `${doc.id}|${trimmedQuery}|${results.map((r) => `${r.kind}:${r.id}`).join(',')}`;
  const resultKeyRef = useRef(resultKey);
  resultKeyRef.current = resultKey;

  const closePanel = useCallback((restoreFocus = true) => {
    setOpen(false);
    setQuery('');
    setActiveIndex(0);
    locatedKeyRef.current = '';
    setSearchOpen(false);
    clearSearchHighlight();
    if (!restoreFocus) return;
    requestAnimationFrame(() => {
      const prev = prevFocusRef.current;
      const target =
        prev && prev.isConnected && prev !== document.body && !panelRef.current?.contains(prev)
          ? prev
          : triggerRef.current;
      if (!target) return;
      try {
        target.focus({ preventScroll: true });
      } catch {
        try {
          target.focus();
        } catch {
          /* 忽略焦点归还失败 */
        }
      }
    });
  }, []);

  const openPanel = useCallback(() => {
    const cur = storeRef.current;
    if (!cur?.doc?.id) return;
    if (openRef.current) {
      const input = inputRef.current;
      if (input) {
        input.focus({ preventScroll: true });
        input.select?.();
      }
      return;
    }
    prevFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setQuery('');
    setActiveIndex(0);
    locatedKeyRef.current = '';
    setOpen(true);
    setSearchOpen(true);
  }, []);

  // 打开时聚焦搜索框并同步 navView.searchOpen；卸载时收尾
  useEffect(() => {
    if (!open) {
      setSearchOpen(false);
      return undefined;
    }
    setSearchOpen(true);
    const raf = requestAnimationFrame(() => {
      const input = inputRef.current;
      if (!input) return;
      try {
        input.focus({ preventScroll: true });
      } catch {
        input.focus();
      }
    });
    return () => cancelAnimationFrame(raf);
  }, [open]);

  useEffect(
    () => () => {
      setSearchOpen(false);
    },
    [],
  );

  // 切换画板：清空查询、结果、关闭面板并清理高亮
  useEffect(() => {
    clearSearchHighlight();
    locatedKeyRef.current = '';
    if (openRef.current) closePanel(false);
    setQuery('');
    setActiveIndex(0);
  }, [doc?.id, closePanel]);

  // 输入变化后重置高亮项
  useEffect(() => {
    setActiveIndex(0);
    locatedKeyRef.current = '';
  }, [query]);

  // ⌘F / Ctrl+F：非编辑态、无弹窗时打开并聚焦；编辑态保留原生查找；不触碰 ⌘K
  useEffect(() => {
    const onKeyDown = (event) => {
      if (!(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey) return;
      if (String(event.key || '').toLowerCase() !== 'f') return;
      if (isImeComposing(event)) return;
      const cur = storeRef.current;
      if (!cur || !cur.doc?.id || cur.dialog) return;
      const active = document.activeElement;
      // 面板已打开且焦点在面板内：选中当前查询词，不触发浏览器查找
      if (openRef.current && active instanceof Node && panelRef.current?.contains(active)) {
        event.preventDefault();
        event.stopPropagation();
        inputRef.current?.focus({ preventScroll: true });
        inputRef.current?.select?.();
        return;
      }
      if (isEditableTarget(event.target) || isEditableTarget(active)) return;
      if (typeof document !== 'undefined' && document.querySelector('.dialog-backdrop, .export-dialog, .ai-help-dialog')) return;
      event.preventDefault();
      event.stopPropagation();
      openPanel();
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [openPanel]);

  // 面板打开期间：捕获阶段处理 Esc / Tab 圈闭 / 点击外部关闭
  useEffect(() => {
    if (!open) return undefined;
    const onKeyDown = (event) => {
      if (event.key === 'Escape') {
        if (isImeComposing(event) || composingRef.current) return;
        event.preventDefault();
        event.stopPropagation();
        closePanel(true);
        return;
      }
      if (event.key === 'Tab') {
        if (trapTabKey(event, panelRef.current)) event.stopPropagation();
      }
    };
    const onPointerDown = (event) => {
      const panel = panelRef.current;
      const trigger = triggerRef.current;
      const target = event.target;
      if (panel && target instanceof Node && panel.contains(target)) return;
      if (trigger && target instanceof Node && trigger.contains(target)) return;
      closePanel(false);
    };
    window.addEventListener('keydown', onKeyDown, true);
    document.addEventListener('pointerdown', onPointerDown, true);
    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
      document.removeEventListener('pointerdown', onPointerDown, true);
    };
  }, [open, closePanel]);

  // 高亮项滚动到可视区域
  useEffect(() => {
    if (!open || safeIndex < 0) return;
    const el = document.getElementById(`board-search-option-${safeIndex}`);
    if (el && typeof el.scrollIntoView === 'function') el.scrollIntoView({ block: 'nearest' });
  }, [open, safeIndex, results]);

  function imeBlocked(event) {
    if (isImeComposing(event) || composingRef.current) return true;
    if (Date.now() - compositionEndAtRef.current < 60) return true;
    return false;
  }

  function locateResult(item) {
    if (!item) return;
    const cur = storeRef.current;
    const currentDoc = docRef.current;
    // 局部聚焦时：目标在范围外自动退出聚焦，保证定位可见
    const focus = getLocalFocus();
    if (focus) {
      const scope = computeFocusScope(currentDoc, focus.centerId);
      const inside = Boolean(
        scope && (item.kind === 'node' ? scope.nodeIds.has(item.id) : scope.edgeIds.has(item.id)),
      );
      if (!inside) clearLocalFocus();
    }
    if (item.kind === 'node') cur.selectNode?.(item.id);
    else cur.selectEdge?.(item.id);
    setSearchHighlight(item.kind, item.id, 1500);
    cur.locateOnCanvas?.(item.kind, item.id);
  }

  function goToIndex(index, options = {}) {
    const list = resultsRef.current;
    if (!list.length) return;
    const n = list.length;
    const next = ((index % n) + n) % n;
    const key = resultKeyRef.current;
    setActiveIndex(next);
    activeIndexRef.current = next;
    locatedKeyRef.current = `${key}|${next}`;
    const item = list[next];
    locateResult(item);
    if (!options.keepFocus) {
      const input = inputRef.current;
      if (input && document.activeElement !== input) input.focus({ preventScroll: true });
    }
  }

  // 输入停留约 260ms 后预览定位第一条结果（不打断继续输入）
  useEffect(() => {
    if (!open) return undefined;
    const q = trimmedQuery;
    if (!q || !results.length) return undefined;
    const timer = setTimeout(() => {
      if (!openRef.current) return;
      if (queryRef.current.trim() !== q) return;
      if (resultsRef.current.length !== results.length) return;
      if (locatedKeyRef.current) return;
      goToIndex(0, { keepFocus: true });
    }, 260);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, trimmedQuery, results.length, doc?.id]);

  function handleInputKeyDown(event) {
    if (imeBlocked(event)) return;
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      if (results.length) goToIndex(safeIndex < 0 ? 0 : safeIndex + 1);
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      if (results.length) goToIndex(safeIndex < 0 ? results.length - 1 : safeIndex - 1);
    } else if (event.key === 'Enter') {
      event.preventDefault();
      if (!results.length) return;
      const delta = event.shiftKey ? -1 : 1;
      const key = resultKeyRef.current;
      const locatedThis = locatedKeyRef.current;
      if (!locatedThis || !locatedThis.startsWith(`${key}|`)) {
        goToIndex(delta > 0 ? 0 : results.length - 1);
      } else {
        goToIndex(safeIndex + delta);
      }
    }
  }

  const isMac =
    typeof navigator !== 'undefined' &&
    /Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent || '');
  const shortcutLabel = isMac ? '⌘F' : 'Ctrl F';
  const openShortcut = isMac ? '⌘F' : 'Ctrl+F';

  return (
    <>
      <div className="search-entry">
        <button
          ref={triggerRef}
          type="button"
          className={`search-entry-btn ${open ? 'is-open' : ''}`.trim()}
          aria-label={`搜索当前画板（${openShortcut}）`}
          aria-haspopup="dialog"
          aria-expanded={open}
          aria-controls="board-search-panel"
          title={`搜索当前画板：卡片标题、正文、标签与连线关系（${openShortcut}）`}
          disabled={!doc?.id}
          onClick={() => (open ? closePanel(true) : openPanel())}
        >
          <SearchIcon size={14} className="search-entry-icon" />
          <span className="search-entry-label">搜索</span>
          <kbd className="search-entry-kbd" aria-hidden="true">
            {shortcutLabel}
          </kbd>
        </button>
      </div>
      {open &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            id="board-search-panel"
            ref={panelRef}
            className="board-search-panel"
            role="dialog"
            aria-label="搜索当前画板"
          >
            <div className="board-search-bar">
              <SearchIcon size={15} className="board-search-bar-icon" />
              <input
                ref={inputRef}
                type="search"
                className="board-search-input"
                role="combobox"
                aria-expanded="true"
                aria-autocomplete="list"
                aria-label="搜索当前画板"
                aria-controls="board-search-results"
                aria-activedescendant={activeItem ? `board-search-option-${safeIndex}` : undefined}
                placeholder="搜索卡片标题、正文、标签或连线关系…"
                autoComplete="off"
                spellCheck={false}
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                onKeyDown={handleInputKeyDown}
                onCompositionStart={() => {
                  composingRef.current = true;
                }}
                onCompositionEnd={() => {
                  composingRef.current = false;
                  compositionEndAtRef.current = Date.now();
                }}
              />
              <span className="board-search-count" aria-live="polite">
                {trimmedQuery ? (results.length ? `${safeIndex + 1} / ${results.length}` : '0 项') : ''}
              </span>
              <button
                type="button"
                className="board-search-close"
                aria-label="关闭搜索"
                title="关闭搜索（Esc）"
                onClick={() => closePanel(true)}
              >
                <CloseIcon size={13} />
              </button>
            </div>

            <div className="board-search-body">
              {!trimmedQuery ? (
                <div className="board-search-hint">
                  <p className="board-search-hint-title">搜索当前画板</p>
                  <p className="board-search-hint-desc">
                    输入关键词，匹配卡片标题、可见正文、标签与连线关系。
                  </p>
                  <p className="board-search-hint-meta">
                    当前共 {Array.isArray(doc?.nodes) ? doc.nodes.length : 0} 张卡片 ·{' '}
                    {Array.isArray(doc?.edges) ? doc.edges.length : 0} 条连线
                  </p>
                </div>
              ) : results.length === 0 ? (
                <div className="board-search-empty" role="status">
                  <p className="board-search-empty-title">没有找到匹配「{trimmedQuery}」的内容</p>
                  <p className="board-search-empty-desc">换个关键词试试：标题、正文、标签或连线关系。</p>
                </div>
              ) : (
                <div
                  id="board-search-results"
                  className="board-search-results"
                  role="listbox"
                  aria-label="搜索结果"
                >
                  {results.map((item, index) => {
                    const active = index === safeIndex;
                    return (
                      <button
                        key={`${item.kind}:${item.id}`}
                        id={`board-search-option-${index}`}
                        type="button"
                        role="option"
                        aria-selected={active}
                        tabIndex={-1}
                        className={`board-search-item ${active ? 'is-active' : ''}`.trim()}
                        data-kind={item.kind}
                        data-result-id={item.id}
                        data-active={active ? 'true' : undefined}
                        title={`${item.kind === 'node' ? '节点' : '连线'} ${item.id}：${item.title}`}
                        onMouseDown={(event) => event.preventDefault()}
                        onClick={() => goToIndex(index)}
                      >
                        <span className={`board-search-type type-${item.kind}`}>
                          {item.kind === 'node' ? '节点' : '连线'}
                        </span>
                        <span className="board-search-item-main">
                          <span className="board-search-item-title">{item.title}</span>
                          {item.summary && item.summary !== item.title && (
                            <span className="board-search-item-summary">{item.summary}</span>
                          )}
                        </span>
                        {item.field && <span className="board-search-item-field">{item.field}</span>}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>

            <div className="board-search-foot" aria-label="键盘操作提示">
              <span className="board-search-hint-item">
                <kbd>↑</kbd>
                <kbd>↓</kbd>移动
              </span>
              <span className="board-search-hint-item">
                <kbd>↵</kbd>下一条
              </span>
              <span className="board-search-hint-item">
                <kbd>⇧↵</kbd>上一条
              </span>
              <span className="board-search-hint-item">
                <kbd>Esc</kbd>关闭
              </span>
            </div>
          </div>,
          document.body,
        )}
    </>
  );
}
