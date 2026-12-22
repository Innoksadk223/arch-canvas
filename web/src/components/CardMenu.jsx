import React, { useEffect, useLayoutEffect, useMemo, useRef } from 'react';
import { createPortal } from 'react-dom';
import { isImeComposing } from '../utils/dom.js';
import {
  CARD_COLOR_OPTIONS,
  HORIZONTAL_MAX_CHARS,
  HORIZONTAL_MAX_POINTS,
  HORIZONTAL_MIN_POINTS,
  resolveCard,
} from '../utils/cardTypes.js';
import {
  AutoFormIcon,
  CheckIcon,
  CompareCardIcon,
  EditIcon,
  GeneralCardIcon,
  IdeaCardIcon,
  InspectorIcon,
  ListCardIcon,
  QuestionCardIcon,
  SwapIcon,
  TaskCardIcon,
  TrashIcon,
} from './Icons.jsx';

const FOCUSABLE_SELECTOR =
  'button:not(:disabled), a[href], input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])';

const FORM_OPTIONS = [
  { value: 'auto', label: '自动', icon: AutoFormIcon, title: '按内容自动判定形态（不写形态标记）' },
  { value: 'general', label: '通用', icon: GeneralCardIcon, title: '固定为通用卡' },
  { value: 'task', label: '任务', icon: TaskCardIcon, title: '固定为任务卡：带可点击勾选框' },
  { value: 'idea', label: '想法', icon: IdeaCardIcon, title: '固定为想法卡：放大的一句宣言' },
  { value: 'question', label: '问题', icon: QuestionCardIcon, title: '固定为问题卡：聚焦待解疑问' },
  { value: 'points', label: '列表', icon: ListCardIcon, title: '固定为列表卡：纵列或横排清单' },
  { value: 'compare', label: '对照', icon: CompareCardIcon, title: '固定为对照卡：左右双栏对比' },
];

/** 横排标记回退纵列时，按实际内容列出具体原因（与属性面板同一套规则与文案） */
function describeHorizontalFallback(resolved) {
  if (!resolved?.horizontalFallback) return '';
  const points = Array.isArray(resolved.points) ? resolved.points : [];
  const reasons = [];
  if (points.length < HORIZONTAL_MIN_POINTS) {
    reasons.push(`横排至少需要 ${HORIZONTAL_MIN_POINTS} 条要点`);
  }
  if (points.length > HORIZONTAL_MAX_POINTS) {
    reasons.push(`共 ${points.length} 条要点，超过横排上限 ${HORIZONTAL_MAX_POINTS} 条`);
  }
  const longIndexes = [];
  points.forEach((point, index) => {
    if (Array.from(String(point ?? '')).length > HORIZONTAL_MAX_CHARS) longIndexes.push(index + 1);
  });
  if (longIndexes.length > 0) {
    reasons.push(`第 ${longIndexes.join('、')} 条超过 ${HORIZONTAL_MAX_CHARS} 字`);
  }
  return reasons.length > 0 ? `当前按纵列显示：${reasons.join('；')}` : '';
}

/**
 * 卡片第二层快捷菜单：通过 Portal 挂到 document.body，按「更多」按钮屏幕坐标定位，
 * 固定定位不随画布缩放；靠边自动翻转/夹紧，Tab 循环，Esc 关闭并把焦点还给「更多」。
 * 形态/颜色点击即时写回并留在面板内；仅对照卡展示专属操作；删除独立放底部危险区。
 */
export default function CardMenu({
  open = false,
  nodeId,
  title = '',
  detail = '',
  details = [],
  tags = [],
  anchorRef,
  onClose,
  onSetForm,
  onSetColor,
  onSwapCompare,
  onEditCompareHeaders,
  onOpenInspector,
  onRequestDelete,
}) {
  const panelRef = useRef(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  const info = useMemo(
    () => resolveCard({ title, detail, details, tags }),
    [title, detail, details, tags],
  );
  const fallbackNotice = describeHorizontalFallback(info);
  const arrangement = info.marker === 'horizontal' ? 'horizontal' : 'vertical';
  const currentColor = info.color || null;

  // ---------- 定位：打开与内容高度变化时按锚点屏幕坐标重新计算 ----------
  useLayoutEffect(() => {
    if (!open) return undefined;
    const panel = panelRef.current;
    if (!panel) return undefined;

    const place = () => {
      const anchor = anchorRef?.current;
      const vw = document.documentElement.clientWidth || window.innerWidth || 0;
      const vh = window.innerHeight || document.documentElement.clientHeight || 0;
      if (!vw || !vh) return;
      const margin = 10;
      const pw = panel.offsetWidth || 288;
      const ph = panel.offsetHeight || 320;
      const rect = anchor && anchor.isConnected ? anchor.getBoundingClientRect() : null;

      let left = rect ? rect.right - pw : vw - pw - 16;
      const maxLeft = Math.max(margin, vw - margin - pw);
      if (left > maxLeft) left = maxLeft;
      if (left < margin) left = margin;

      let top = rect ? rect.bottom + 8 : margin;
      let placement = 'below';
      if (rect) {
        const belowFits = rect.bottom + 8 + ph <= vh - margin;
        const aboveTop = rect.top - 8 - ph;
        const aboveFits = aboveTop >= margin;
        if (!belowFits && aboveFits) {
          top = aboveTop;
          placement = 'above';
        } else {
          const maxTop = Math.max(margin, vh - margin - ph);
          if (top > maxTop) top = maxTop;
        }
      }
      const maxTop = Math.max(margin, vh - margin - ph);
      if (top < margin) top = margin;
      if (top > maxTop) top = maxTop;

      panel.style.left = `${Math.round(left)}px`;
      panel.style.top = `${Math.round(top)}px`;
      panel.dataset.placement = placement;
    };

    place();
    let ro = null;
    if (typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(() => place());
      ro.observe(panel);
    }
    window.addEventListener('resize', place);
    window.addEventListener('scroll', place, true);
    return () => {
      if (ro) ro.disconnect();
      window.removeEventListener('resize', place);
      window.removeEventListener('scroll', place, true);
    };
  }, [
    open,
    anchorRef,
    info.form,
    info.layout,
    info.formChoice,
    info.horizontalFallback,
    info.color,
    info.hasColorMarker,
    info.compare?.leftTitle,
    info.compare?.rightTitle,
  ]);

  // ---------- 打开时把焦点移入面板第一个可用选项 ----------
  useLayoutEffect(() => {
    if (!open) return;
    const panel = panelRef.current;
    if (!panel) return;
    const target =
      panel.querySelector('.card-menu-form-btn.is-active') || panel.querySelector(FOCUSABLE_SELECTOR);
    if (target) {
      try {
        target.focus({ preventScroll: true });
      } catch {
        target.focus();
      }
    }
  }, [open, nodeId]);

  // ---------- 键盘（Esc / Tab 循环）与点击外部关闭 ----------
  useEffect(() => {
    if (!open) return undefined;
    const panel = panelRef.current;
    if (!panel) return undefined;

    const requestClose = (returnFocus) => {
      onCloseRef.current?.();
      if (returnFocus) {
        const anchor = anchorRef?.current;
        if (anchor && anchor.isConnected) {
          try {
            anchor.focus({ preventScroll: true });
          } catch {
            /* 忽略焦点恢复失败 */
          }
        }
      }
    };

    const onKeyDown = (event) => {
      if (isImeComposing(event)) return;
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        requestClose(true);
        return;
      }
      if (event.key !== 'Tab') return;
      const focusables = Array.from(panel.querySelectorAll(FOCUSABLE_SELECTOR)).filter(
        (el) => el.getClientRects().length > 0,
      );
      if (!focusables.length) {
        event.preventDefault();
        panel.focus?.();
        return;
      }
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      const active = document.activeElement;
      if (!panel.contains(active) || !focusables.includes(active)) {
        event.preventDefault();
        (event.shiftKey ? last : first).focus();
      } else if (event.shiftKey && active === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && active === last) {
        event.preventDefault();
        first.focus();
      }
    };

    const onPointerDown = (event) => {
      const target = event.target;
      if (target instanceof Node && panel.contains(target)) return;
      const anchor = anchorRef?.current;
      if (target instanceof Node && anchor && anchor.contains(target)) return;
      requestClose(false);
    };

    document.addEventListener('keydown', onKeyDown, true);
    document.addEventListener('pointerdown', onPointerDown, true);
    return () => {
      document.removeEventListener('keydown', onKeyDown, true);
      document.removeEventListener('pointerdown', onPointerDown, true);
    };
  }, [open, anchorRef]);

  if (!open || typeof document === 'undefined') return null;

  function chooseForm(form) {
    if (form === info.formChoice) return;
    onSetForm?.(nodeId, form);
  }

  function chooseLayout(layout) {
    if (info.form !== 'points') return;
    if (layout === 'horizontal') {
      if (info.marker === 'horizontal') return;
      onSetForm?.(nodeId, 'horizontal');
    } else {
      // 自动识别为列表时已是纵列；显式横排（含回退纵列）切回纵列时写回 #形态:列表
      if (info.marker === 'points' || info.marker === null) return;
      onSetForm?.(nodeId, 'points');
    }
  }

  function chooseColor(key) {
    if (key === null) {
      if (!info.hasColorMarker) return;
    } else if (currentColor === key) {
      return;
    }
    onSetColor?.(nodeId, key);
  }

  return createPortal(
    <div
      ref={panelRef}
      className="card-menu"
      role="dialog"
      aria-label="卡片更多操作"
      aria-modal="false"
      data-card-menu-node={nodeId}
      tabIndex={-1}
      onPointerDown={(e) => e.stopPropagation()}
      onMouseDown={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
    >
      <div className="card-menu-inspect-row">
        <button
          type="button"
          className="card-menu-action card-menu-inspect-btn"
          data-menu-action="open-inspector"
          title="打开属性面板"
          onClick={() => onOpenInspector?.(nodeId)}
        >
          <InspectorIcon size={15} />
          <span>打开属性面板…</span>
        </button>
      </div>

      <section className="card-menu-group" aria-label="卡片形态">
        <div className="card-menu-title">卡片形态</div>
        <div className="card-menu-form-grid" role="group" aria-label="选择卡片形态">
          {FORM_OPTIONS.map((option) => {
            const Icon = option.icon;
            const active = info.formChoice === option.value;
            return (
              <button
                key={option.value}
                type="button"
                className={`card-menu-form-btn ${active ? 'is-active' : ''}`.trim()}
                data-form={option.value}
                aria-pressed={active}
                title={option.title}
                onClick={() => chooseForm(option.value)}
              >
                <Icon size={24} />
                <span>{option.label}</span>
                {active && <CheckIcon size={11} className="card-menu-check" />}
              </button>
            );
          })}
        </div>

        {info.form === 'points' && (
          <div className="card-menu-subrow" aria-label="列表排列">
            <div className="card-menu-seg" role="group" aria-label="列表排列方式">
              <button
                type="button"
                className={`card-menu-seg-btn ${arrangement === 'vertical' ? 'is-active' : ''}`.trim()}
                data-layout="vertical"
                aria-pressed={arrangement === 'vertical'}
                title="纵列排列：01/02/03 编号与发丝线分隔"
                onClick={() => chooseLayout('vertical')}
              >
                纵列
              </button>
              <button
                type="button"
                className={`card-menu-seg-btn ${arrangement === 'horizontal' ? 'is-active' : ''}`.trim()}
                data-layout="horizontal"
                aria-pressed={arrangement === 'horizontal'}
                title="横排分栏（2–3 条短要点）"
                onClick={() => chooseLayout('horizontal')}
              >
                横排
              </button>
            </div>
            {fallbackNotice ? (
              <p className="card-menu-note is-fallback" role="status">
                {fallbackNotice}
              </p>
            ) : (
              <p className="card-menu-note">2–3 条短要点可横排；第 4 条或长句自动回退纵列。</p>
            )}
          </div>
        )}
      </section>

      <section className="card-menu-group" aria-label="卡片颜色">
        <div className="card-menu-title">卡片颜色</div>
        <div className="card-menu-colors color-palette" role="group" aria-label="选择卡片颜色">
          <button
            type="button"
            className={`color-chip card-menu-color ${!currentColor ? 'is-active' : ''}`.trim()}
            data-color="default"
            aria-pressed={!currentColor}
            aria-label="默认（不使用颜色）"
            title="默认（不使用颜色）"
            onClick={() => chooseColor(null)}
          >
            <span className="color-swatch" aria-hidden="true" />
          </button>
          {CARD_COLOR_OPTIONS.map((option) => {
            const active = currentColor === option.key;
            return (
              <button
                key={option.key}
                type="button"
                className={`color-chip card-menu-color ${active ? 'is-active' : ''}`.trim()}
                data-color={option.key}
                aria-pressed={active}
                aria-label={`卡片颜色：${option.label}`}
                title={`卡片颜色：${option.label}`}
                onClick={() => chooseColor(option.key)}
              >
                <span className="color-swatch" aria-hidden="true" />
              </button>
            );
          })}
        </div>
      </section>

      {info.form === 'compare' && (
        <section className="card-menu-group card-menu-compare" aria-label="对照卡操作">
          <div className="card-menu-title">对照卡</div>
          <div className="card-menu-compare-actions">
            <button
              type="button"
              className="card-menu-action"
              data-menu-action="swap-compare"
              title="连条目与栏头一起互换左右栏（可撤销）"
              onClick={() => onSwapCompare?.(nodeId)}
            >
              <SwapIcon size={15} />
              <span>互换左右栏</span>
            </button>
            <button
              type="button"
              className="card-menu-action"
              data-menu-action="edit-compare-headers"
              title="打开属性面板并聚焦左栏头输入框"
              onClick={() => onEditCompareHeaders?.(nodeId)}
            >
              <EditIcon size={14} />
              <span>编辑栏头…</span>
            </button>
          </div>
        </section>
      )}

      <div className="card-menu-danger">
        <button
          type="button"
          className="card-menu-delete"
          data-menu-action="delete-card"
          title="删除整张卡片（会先弹出确认框，可撤销）"
          onClick={() => onRequestDelete?.(nodeId)}
        >
          <TrashIcon size={14} />
          <span>删除卡片…</span>
        </button>
      </div>
    </div>,
    document.body,
  );
}
