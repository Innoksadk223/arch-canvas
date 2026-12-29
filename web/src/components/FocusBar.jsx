import React, { useMemo } from 'react';
import { FocusIcon, CloseIcon } from './Icons.jsx';
import { clearLocalFocus, computeFocusScope, useLocalFocus, useSearchOpen } from '../utils/navView.js';

/**
 * 局部聚焦状态条：仅在局部聚焦激活时浮出（非常驻大栏）。
 * 显示中心标题、上游/下游/无向关联统计与退出按钮；点击其他卡片可切换中心（由 Canvas 接管）。
 * 搜索面板展开期间自动避让隐藏，关闭搜索后恢复。
 */
export default function FocusBar({ store }) {
  const focus = useLocalFocus();
  const searchOpen = useSearchOpen();
  const doc = store.doc;

  const scope = useMemo(
    () => (focus?.centerId ? computeFocusScope(doc, focus.centerId) : null),
    [doc, focus?.centerId],
  );

  if (!focus?.centerId || !scope) return null;
  const centerNode = (doc.nodes || []).find((n) => n.id === focus.centerId);
  const title = String(centerNode?.title || focus.centerId).replace(/\s+/g, ' ').trim() || focus.centerId;
  const { upstream, downstream, undirected } = scope.stats;
  const total = upstream + downstream + undirected;

  return (
    <div
      className={`focus-bar${searchOpen ? ' is-hidden-by-search' : ''}`.trim()}
      role="status"
      aria-live="polite"
      aria-label={`局部聚焦：${title}，上游 ${upstream} 条，下游 ${downstream} 条，无向 ${undirected} 条`}
    >
      <span className="focus-bar-mark" aria-hidden="true">
        <FocusIcon size={14} />
      </span>
      <span className="focus-bar-label">聚焦</span>
      <span className="focus-bar-title" title={title}>
        {title}
      </span>
      <span className="focus-bar-sep" aria-hidden="true" />
      <span className="focus-bar-stats">
        <span className="focus-stat" data-role="upstream">
          上游 <b>{upstream}</b>
        </span>
        <span className="focus-stat" data-role="downstream">
          下游 <b>{downstream}</b>
        </span>
        <span className="focus-stat" data-role="undirected">
          无向 <b>{undirected}</b>
        </span>
      </span>
      {total > 0 && (
        <span className="focus-bar-hint">
          <span className="focus-bar-hint-wide">点击其他卡片切换中心</span>
          <span className="focus-bar-hint-narrow">点卡片切换</span>
        </span>
      )}
      <button
        type="button"
        className="focus-bar-exit"
        title="退出局部聚焦，恢复全图（Esc）"
        aria-label="退出局部聚焦（Esc）"
        onClick={() => clearLocalFocus()}
      >
        <CloseIcon size={12} />
        <span>退出</span>
        <kbd className="focus-bar-exit-kbd" aria-hidden="true">
          Esc
        </kbd>
      </button>
    </div>
  );
}
