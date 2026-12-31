import React, { useEffect, useMemo, useRef, useState } from 'react';
import { CARD_COLOR_OPTIONS, resolveCard } from '../utils/cardTypes.js';
import {
  AlignLeftIcon,
  AlignTopIcon,
  CloseIcon,
  CompareCardIcon,
  DistributeIcon,
  GeneralCardIcon,
  DecisionCardIcon,
  ListCardIcon,
  QuestionCardIcon,
  TaskCardIcon,
  TrashIcon,
} from './Icons.jsx';

const FORM_OPTIONS = [
  { value: 'general', label: '通用', Icon: GeneralCardIcon },
  { value: 'task', label: '任务', Icon: TaskCardIcon },
  { value: 'question', label: '问题', Icon: QuestionCardIcon },
  { value: 'decision', label: '判断', Icon: DecisionCardIcon },
  { value: 'points', label: '列表', Icon: ListCardIcon },
  { value: 'compare', label: '对照', Icon: CompareCardIcon },
];

const CLOSE_MS = 130;

/**
 * 多选批量浮条：仅在选中 ≥2 张卡片时浮出，位于底部 Dock 上方居中呼吸位。
 * - 左侧计数徽章 + 发丝分隔线 + 颜色/形态微弹窗 + 对齐整理组 + 分隔线 + 删除/取消
 * - 物理弹簧进场（200ms）与 130ms 优雅淡出卸载；点击外部或 Esc 收起微弹窗
 */
export default function MultiSelectionBar({ store }) {
  const {
    doc,
    multiSelection,
    batchSetNodeColor,
    batchSetNodeForm,
    batchAlignNodes,
    openDeleteNodesDialog,
    clearSelection,
  } = store;
  const liveIds = Array.isArray(multiSelection) && multiSelection.length >= 2 ? multiSelection : [];
  const active = liveIds.length >= 2;
  const idsKey = liveIds.join('|');

  const [renderedIds, setRenderedIds] = useState(active ? liveIds : []);
  const [closing, setClosing] = useState(false);
  const [popover, setPopover] = useState(null); // 'color' | 'form' | null
  const rootRef = useRef(null);
  const closeTimerRef = useRef(null);

  useEffect(() => {
    if (liveIds.length >= 2) {
      if (closeTimerRef.current) {
        clearTimeout(closeTimerRef.current);
        closeTimerRef.current = null;
      }
      setRenderedIds(liveIds);
      setClosing(false);
      return undefined;
    }
    if (renderedIds.length >= 2) {
      const reduceMotion =
        typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
      setPopover(null);
      if (reduceMotion) {
        setClosing(false);
        setRenderedIds([]);
        return undefined;
      }
      setClosing(true);
      closeTimerRef.current = setTimeout(() => {
        closeTimerRef.current = null;
        setClosing(false);
        setRenderedIds([]);
      }, CLOSE_MS);
    }
    return undefined;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, idsKey]);

  useEffect(
    () => () => {
      if (closeTimerRef.current) clearTimeout(closeTimerRef.current);
    },
    [],
  );

  // 点击浮条外部或按 Esc 关闭微弹窗（捕获阶段，避免同时清空多选）
  useEffect(() => {
    if (!popover) return undefined;
    const onPointerDown = (e) => {
      if (rootRef.current && !rootRef.current.contains(e.target)) setPopover(null);
    };
    const onKeyDown = (e) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      e.stopPropagation();
      setPopover(null);
    };
    window.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('keydown', onKeyDown, true);
    };
  }, [popover]);

  const idSet = useMemo(() => new Set(renderedIds), [renderedIds]);
  const selectedNodes = useMemo(
    () => (doc?.nodes || []).filter((n) => idSet.has(n.id)),
    [doc?.nodes, idSet],
  );
  const colors = selectedNodes.map((n) => resolveCard(n).color || null);
  const uniformColor = colors.length && colors.every((c) => c === colors[0]) ? colors[0] : undefined;
  const forms = selectedNodes.map((n) => resolveCard(n).formChoice || resolveCard(n).form);
  const uniformForm = forms.length && forms.every((f) => f === forms[0]) ? forms[0] : undefined;

  if (renderedIds.length < 2) return null;
  const uniformFormOption = FORM_OPTIONS.find((o) => o.value === uniformForm) || null;
  const FormTriggerIcon = uniformFormOption?.Icon || GeneralCardIcon;

  function togglePopover(next) {
    setPopover((prev) => (prev === next ? null : next));
  }

  function handleColor(color) {
    batchSetNodeColor(renderedIds, color === 'default' ? null : color);
    setPopover(null);
  }

  function handleForm(form) {
    batchSetNodeForm(renderedIds, form);
    setPopover(null);
  }

  return (
    <div
      ref={rootRef}
      className={`multi-bar${closing ? ' is-closing' : ''}`}
      role="toolbar"
      aria-label="多选批量操作"
    >
      <span className="multi-count" aria-live="polite">
        已选 <b>{renderedIds.length}</b> 张
      </span>
      <span className="multi-sep" aria-hidden="true" />

      <div className="multi-actions">
        <div className="multi-pop-wrap">
          <button
            type="button"
            className={`multi-btn${popover === 'color' ? ' is-open' : ''}`.trim()}
            aria-haspopup="menu"
            aria-expanded={popover === 'color'}
            aria-label="批量修改颜色"
            title="批量修改卡片颜色"
            onClick={() => togglePopover('color')}
          >
            <span
              className="multi-trigger-dot"
              data-color={uniformColor === undefined ? 'mixed' : uniformColor || 'default'}
              aria-hidden="true"
            />
            <span className="multi-btn-label">颜色</span>
          </button>
          {popover === 'color' && (
            <div className="multi-popover multi-color-pop" role="menu" aria-label="批量卡片颜色">
              <button
                type="button"
                className={`color-chip multi-color-btn${uniformColor === null ? ' is-active' : ''}`.trim()}
                data-color="default"
                role="menuitem"
                aria-label="默认纸色"
                title="默认纸色（移除颜色标记）"
                onClick={() => handleColor('default')}
              >
                <span className="color-swatch" aria-hidden="true" />
              </button>
              {CARD_COLOR_OPTIONS.map((option) => (
                <button
                  key={option.key}
                  type="button"
                  className={`color-chip multi-color-btn${uniformColor === option.key ? ' is-active' : ''}`.trim()}
                  data-color={option.key}
                  role="menuitem"
                  aria-label={option.label}
                  title={option.label}
                  onClick={() => handleColor(option.key)}
                >
                  <span className="color-swatch" aria-hidden="true" />
                </button>
              ))}
            </div>
          )}
        </div>

        <div className="multi-pop-wrap">
          <button
            type="button"
            className={`multi-btn${popover === 'form' ? ' is-open' : ''}`.trim()}
            aria-haspopup="menu"
            aria-expanded={popover === 'form'}
            aria-label="批量修改形态"
            title="批量修改卡片形态"
            onClick={() => togglePopover('form')}
          >
            <FormTriggerIcon size={14} />
            <span className="multi-btn-label">形态</span>
          </button>
          {popover === 'form' && (
            <div className="multi-popover multi-form-pop" role="menu" aria-label="批量卡片形态">
              {FORM_OPTIONS.map((opt) => {
                const Icon = opt.Icon;
                const isActive = uniformForm === opt.value;
                return (
                  <button
                    key={opt.value}
                    type="button"
                    className={`multi-form-option${isActive ? ' is-active' : ''}`.trim()}
                    role="menuitemradio"
                    aria-checked={isActive}
                    title={`批量设为「${opt.label}」`}
                    onClick={() => handleForm(opt.value)}
                  >
                    <Icon size={20} />
                    <span>{opt.label}</span>
                  </button>
                );
              })}
            </div>
          )}
        </div>

        <div className="multi-align-group" role="group" aria-label="批量整理对齐">
          <button
            type="button"
            className="multi-icon-btn"
            aria-label="左对齐"
            title="左对齐：整组卡片左边对齐"
            onClick={() => batchAlignNodes(renderedIds, 'left')}
          >
            <AlignLeftIcon size={15} />
          </button>
          <button
            type="button"
            className="multi-icon-btn"
            aria-label="顶对齐"
            title="顶对齐：整组卡片顶端对齐"
            onClick={() => batchAlignNodes(renderedIds, 'top')}
          >
            <AlignTopIcon size={15} />
          </button>
          <button
            type="button"
            className="multi-icon-btn"
            aria-label="均匀整理"
            title="均匀整理：沿当前排版方向等距分布"
            onClick={() => batchAlignNodes(renderedIds, 'distribute')}
          >
            <DistributeIcon size={15} />
          </button>
        </div>
      </div>

      <span className="multi-sep" aria-hidden="true" />

      <button
        type="button"
        className="multi-icon-btn multi-delete-btn"
        aria-label="批量删除"
        title="批量删除选中的卡片…（Delete）"
        onClick={() => openDeleteNodesDialog()}
      >
        <TrashIcon size={15} />
      </button>
      <button
        type="button"
        className="multi-icon-btn multi-clear-btn"
        aria-label="取消选择"
        title="取消选择（Esc）"
        onClick={() => clearSelection()}
      >
        <CloseIcon size={14} />
      </button>
    </div>
  );
}
