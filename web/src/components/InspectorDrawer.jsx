import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  CloseIcon,
  CompareCardIcon,
  CopyIcon,
  FocusIcon,
  GeneralCardIcon,
  IdeaCardIcon,
  ListCardIcon,
  PlusIcon,
  QuestionCardIcon,
  SourceIcon,
  SwapIcon,
  TaskCardIcon,
  TrashIcon,
} from './Icons.jsx';
import { estimateTokens } from '../utils/tokens.js';
import { normalizeDetailText, normalizeEdgeDirection } from '../utils/archDsl.js';
import { formatUpdatedAt, isImeComposing } from '../utils/dom.js';
import { clearLocalFocus, requestLocalFocus, useLocalFocus } from '../utils/navView.js';
import AutoGrowTextarea from './AutoGrowTextarea.jsx';
import {
  CARD_COLOR_OPTIONS,
  FORM_LABELS,
  HORIZONTAL_MAX_CHARS,
  HORIZONTAL_MAX_POINTS,
  HORIZONTAL_MIN_POINTS,
  resolveCard,
} from '../utils/cardTypes.js';

const COMMON_TAGS = ['起点', '并行', '汇合', '终点', '主流程', '待确认', '已确认'];

/** 自动形态：与 Icons.jsx 同规格的 24×24 / 1.75px 描边线条小图标（四向微芒，表示按内容自动判定） */
function AutoFormIcon({ size = 13 }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.75"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
      className="icon"
    >
      <path d="M12 4.6v3.1M12 16.3v3.1M4.6 12h3.1M16.3 12h3.1" />
      <path d="M6.9 6.9 9 9M15 15l2.1 2.1M17.1 6.9 15 9M9 15l-2.1 2.1" />
      <circle cx="12" cy="12" r="1.7" />
    </svg>
  );
}

/** 6 形态 + 自动：带线条图标的紧凑两行网格（4 列） */
const FORM_SEGMENTS = [
  { value: 'auto', label: '自动', icon: AutoFormIcon, title: '按内容自动判定形态（不写形态标记）' },
  { value: 'general', label: '通用', icon: GeneralCardIcon, title: '固定为通用卡：最安静的实体纸卡' },
  { value: 'task', label: '任务', icon: TaskCardIcon, title: '固定为任务卡：带可点击勾选框' },
  { value: 'idea', label: '想法', icon: IdeaCardIcon, title: '固定为想法卡：放大的一句宣言，不显示简介' },
  { value: 'question', label: '问题', icon: QuestionCardIcon, title: '固定为问题卡：聚焦待解疑问与追问' },
  { value: 'points', label: '列表', icon: ListCardIcon, title: '固定为列表卡：纵列或横排清单' },
  { value: 'compare', label: '对照', icon: CompareCardIcon, title: '固定为对照卡：左右双栏对比' },
];

const FORM_HINTS = {
  general: '最安静的实体纸卡：只有编号、标题、简介与细节，不贴形态徽标。',
  task: '任务卡：标题左侧带勾选框，完成态用隐藏标记 #状态:完成 存回，不污染普通标签。',
  idea: '想法卡：标题放大为一句宣言，不显示简介；简介内容仍会保留在源码里。',
  question: '问题卡：聚焦一个待解疑问，下方承接追问 / 线索 / 已定方向。',
  points: '列表卡：纵列用 01/02/03 发丝线分隔；2–3 条短要点可横排分栏，超限自动回退纵列。',
  compare: '对照卡：左右双栏 1px 中缝，栏头与条目都可编辑；无前缀条目按前半 / 后半自动分栏。',
};

const COMPARE_TITLE_MAX = 12;

const EDGE_DIRECTION_SEGMENTS = [
  { value: 'forward', label: '单向 →', title: '单向连线：箭头指向终点，流光从起点滑向终点' },
  { value: 'both', label: '双向 ↔', title: '双向连线：两端各一枚开放箭头，悬停呈双向呼吸微流光' },
  { value: 'none', label: '无向 —', title: '无向连线：干净素线无箭头，表示弱关联' },
];

const EDGE_DIRECTION_HINTS = {
  forward: '箭头只画在终点；流光从起点滑向终点，表示有先后或因果。',
  both: '两端各一枚开放箭头；悬停时双向呼吸微流光，表示互相影响。',
  none: '两端均无箭头，保持干净素线；悬停与选中只加亮描边，表示无方向关联。',
};

/** 横排标记回退纵列时，按实际内容列出具体原因；多因同时成立用「；」合并 */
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

function MoveUpIcon({ size = 14 }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.75"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
      className="icon"
    >
      <path d="M12 19V5" />
      <path d="m6.5 10.5 5.5-5.5 5.5 5.5" />
    </svg>
  );
}

function MoveDownIcon({ size = 14 }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.75"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
      className="icon"
    >
      <path d="M12 5v14" />
      <path d="m6.5 13.5 5.5 5.5 5.5-5.5" />
    </svg>
  );
}

/**
 * 提交式输入框：本地草稿在失去焦点或回车时才写回 store。
 * 这样自动形态只会在提交后重算，键入过程中不会跳形（标题 / 简介 / 要点通用）。
 */
function CommitField({ value, onCommit, onEnter, multiline = false, inputRef = null, className = '', ...rest }) {
  const [draft, setDraft] = useState(String(value ?? ''));
  const focusedRef = useRef(false);
  const dirtyRef = useRef(false);
  const composingRef = useRef(false);
  const latestRef = useRef({ value, draft, onCommit, onEnter });
  latestRef.current = { value, draft, onCommit, onEnter };

  useEffect(() => {
    if (!focusedRef.current) {
      setDraft(String(value ?? ''));
      dirtyRef.current = false;
    }
  }, [value]);

  function normalize(raw) {
    if (multiline) return normalizeDetailText(raw);
    return String(raw ?? '').replace(/[\r\n]+/g, ' ').trim();
  }

  /** 单行字段把硬换行折成空格；多行字段保留 \n，仅规范 CRLF */
  function singleLine(raw) {
    return String(raw ?? '').replace(/[\r\n]+/g, ' ');
  }

  function draftText(raw) {
    if (multiline) return String(raw ?? '').replace(/\r\n?/g, '\n');
    return singleLine(raw);
  }

  function commitDraft(raw) {
    const normalized = normalize(raw);
    dirtyRef.current = false;
    setDraft(normalized);
    const prev = String(latestRef.current.value ?? '');
    if (normalized !== prev) latestRef.current.onCommit?.(normalized);
    return normalized;
  }

  function handleFocus() {
    focusedRef.current = true;
  }

  function handleChange(e) {
    dirtyRef.current = true;
    setDraft(draftText(e.target.value));
  }

  function handleBlur() {
    if (!focusedRef.current && !dirtyRef.current) return;
    focusedRef.current = false;
    if (!dirtyRef.current) return;
    commitDraft(latestRef.current.draft);
  }

  function handleKeyDown(e) {
    e.stopPropagation();
    if (isImeComposing(e) || composingRef.current) return; // 输入法选词回车不提交
    if (multiline && e.key === 'Enter' && e.shiftKey) return; // Shift+Enter 在属性抽屉里也插入换行
    if (e.key === 'Enter') {
      e.preventDefault();
      const normalized = normalize(latestRef.current.draft);
      dirtyRef.current = false;
      focusedRef.current = false;
      setDraft(normalized);
      if (latestRef.current.onEnter) latestRef.current.onEnter(normalized);
      else {
        const prev = String(latestRef.current.value ?? '');
        if (normalized !== prev) latestRef.current.onCommit?.(normalized);
      }
      e.currentTarget.blur();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      dirtyRef.current = false;
      focusedRef.current = false;
      setDraft(String(latestRef.current.value ?? ''));
      e.currentTarget.blur();
    }
  }

  const common = {
    ref: inputRef,
    className,
    value: draft,
    onFocus: handleFocus,
    onChange: handleChange,
    onCompositionStart: () => {
      composingRef.current = true;
    },
    onCompositionEnd: (e) => {
      composingRef.current = false;
      setDraft(draftText(e.currentTarget.value));
    },
    onKeyDown: handleKeyDown,
    onBlur: handleBlur,
    ...rest,
  };

  if (multiline) return <AutoGrowTextarea {...common} />;
  return <input type="text" {...common} />;
}

/** 右侧渐进披露抽屉：默认收起；点击节点/AI 按钮滑出。含「属性」与「AI 源码」两个页签 */
export default function InspectorDrawer({ store }) {
  const {
    drawerOpen,
    drawerTab,
    setDrawerTab,
    closeDrawer,
    doc,
    selectedNode,
    selectedEdge,
    selection,
    updateNodeField,
    setNodeForm,
    setNodeColor,
    inspectorFocus,
    consumeInspectorFocus,
    setNodeTaskDone,
    swapCompareColumns,
    addCompareItem,
    updateCompareItem,
    removeCompareItem,
    setCompareTitles,
    addNodeTag,
    removeNodeTag,
    updateBoardTitle,
    updateBoardDesc,
    updateEdgeLabel,
    updateEdgeDirection,
    reverseEdge,
    edgeBends,
    resetEdgeBend,
    deleteSelection,
    addSerialChild,
    addSibling,
    addBoardNode,
    liveArchMd,
    sourceDraft,
    sourceDirty,
    sourceSaving,
    updateSourceDraft,
    resetSourceDraft,
    saveSourceDraft,
    copyArchMd,
    externalPending,
    tokenEstimate,
    openDialog,
    saveLocation,
    copySavePath,
  } = store;
  const localFocus = useLocalFocus();
  const isFocusCenter = Boolean(selectedNode && localFocus?.centerId === selectedNode.id);

  const [tagInput, setTagInput] = useState('');
  const [compareDrafts, setCompareDrafts] = useState({ left: '', right: '' });
  const tagInputRef = useRef(null);
  const composingRef = useRef(false);
  const compareComposingRef = useRef(false);
  const detailRefs = useRef(new Map());
  const compareLeftInputRef = useRef(null);
  const pendingDetailFocusRef = useRef(null);

  // 切换选中对象时清空标签输入框与待聚焦的要点行
  useEffect(() => {
    setTagInput('');
    setCompareDrafts({ left: '', right: '' });
    composingRef.current = false;
    compareComposingRef.current = false;
    pendingDetailFocusRef.current = null;
    detailRefs.current.clear();
  }, [selection?.type, selection?.id]);

  const sourceValue = sourceDraft ?? liveArchMd;
  const draftTokens = useMemo(() => estimateTokens(sourceValue), [sourceValue]);
  const resolved = useMemo(() => (selectedNode ? resolveCard(selectedNode) : null), [selectedNode]);

  // 回车 / 添加要点后，把焦点移到新插入的要点行
  useEffect(() => {
    const idx = pendingDetailFocusRef.current;
    if (idx === null) return;
    const el = detailRefs.current.get(idx);
    if (el) {
      pendingDetailFocusRef.current = null;
      el.focus();
    }
  }, [selectedNode?.details]);

  // 卡片菜单「编辑栏头…」：抽屉打开属性页后聚焦左栏头输入框
  useEffect(() => {
    if (!inspectorFocus || inspectorFocus.field !== 'compare-left') return undefined;
    if (!drawerOpen || drawerTab !== 'inspect') return undefined;
    if (!selectedNode || selectedNode.id !== inspectorFocus.nodeId) return undefined;
    if (resolved?.form !== 'compare') return undefined;
    const raf = requestAnimationFrame(() => {
      const el = compareLeftInputRef.current;
      if (!el) return;
      try {
        el.focus({ preventScroll: true });
        el.select?.();
      } catch {
        /* 忽略焦点失败 */
      }
      consumeInspectorFocus?.();
    });
    return () => cancelAnimationFrame(raf);
  }, [inspectorFocus, drawerOpen, drawerTab, selectedNode, resolved?.form, consumeInspectorFocus]);

  if (!drawerOpen) return null;

  const tab = drawerTab === 'source' ? 'source' : 'inspect';
  const hasDoc = Boolean(doc.id);

  function submitTag() {
    if (!selectedNode || composingRef.current) return;
    const raw = tagInput;
    if (!raw.trim()) return;
    const ok = addNodeTag(selectedNode.id, raw);
    if (ok) setTagInput('');
  }

  function handleTagKeyDown(e) {
    e.stopPropagation();
    if (isImeComposing(e) || composingRef.current) return;
    if (e.key === 'Enter') {
      e.preventDefault();
      submitTag();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      setTagInput('');
      tagInputRef.current?.blur();
    }
  }

  const isPoints = resolved?.form === 'points';
  const isTask = resolved?.form === 'task';
  const isIdea = resolved?.form === 'idea';
  const isQuestion = resolved?.form === 'question';
  const isCompare = resolved?.form === 'compare';
  const compare = isCompare ? resolved?.compare : null;
  const visibleNodeTags = resolved?.visibleTags || [];
  const detailUnit = isPoints ? '要点' : isQuestion ? '追问' : '细节';
  const listLike = isPoints || isQuestion;
  const arrangement = resolved?.marker === 'horizontal' ? 'horizontal' : 'vertical';
  const fallbackNotice = describeHorizontalFallback(resolved);
  const formChoice = resolved?.formChoice || 'auto';
  const formHint =
    formChoice === 'auto'
      ? `按内容自动判定，当前识别为「${FORM_LABELS[resolved?.autoForm] || '通用'}」；选择具体形态会写入 #形态: 隐藏标记。`
      : FORM_HINTS[resolved?.form] || '';

  function updateDetailAt(node, index, value) {
    const next = node.details.map((d, i) => (i === index ? value : d));
    if (next[index] === node.details[index]) return;
    updateNodeField(node.id, 'details', next, { coalesce: false });
  }

  function removeDetailAt(node, index) {
    const next = node.details.filter((_, i) => i !== index);
    updateNodeField(node.id, 'details', next, { coalesce: false });
  }

  function addDetailRow(node) {
    pendingDetailFocusRef.current = node.details.length;
    updateNodeField(node.id, 'details', [...node.details, ''], { coalesce: false });
  }

  function moveDetail(node, index, delta) {
    const target = index + delta;
    if (target < 0 || target >= node.details.length) return;
    const next = node.details.slice();
    const tmp = next[index];
    next[index] = next[target];
    next[target] = tmp;
    updateNodeField(node.id, 'details', next, { coalesce: false });
  }

  function handleDetailEnter(node, index, value) {
    if (!listLike) {
      updateDetailAt(node, index, value);
      return;
    }
    const next = node.details.slice();
    next[index] = value;
    next.splice(index + 1, 0, '');
    pendingDetailFocusRef.current = index + 1;
    updateNodeField(node.id, 'details', next, { coalesce: false });
  }

  function chooseForm(form) {
    if (!selectedNode) return;
    // 自动态下选择任何显式形态都会写入对应隐藏标记；已是当前选择则不重复写入
    if (resolved?.formChoice === form) return;
    setNodeForm(selectedNode.id, form);
  }

  function chooseColor(color) {
    if (!selectedNode) return;
    if (color) {
      if (!CARD_COLOR_OPTIONS.some((o) => o.key === color)) return;
      if (resolved?.color === color) return;
    } else if (!resolved?.hasColorMarker) {
      return;
    }
    setNodeColor(selectedNode.id, color || null);
  }

  function chooseLayout(layout) {
    if (!selectedNode || !resolved || resolved.form !== 'points') return;
    if (layout === 'horizontal') {
      if (resolved.marker === 'horizontal') return;
      setNodeForm(selectedNode.id, 'horizontal');
    } else {
      // 自动识别为列表时已是纵列；显式横排（含回退纵列）切回纵列时写回 #形态:列表
      if (resolved.marker === 'points' || resolved.marker === null) return;
      setNodeForm(selectedNode.id, 'points');
    }
  }

  // ---------- 对照卡：栏头 / 互换 / 分栏条目管理（渐进披露，仅对照形态出现） ----------
  function commitCompareTitle(side, rawValue) {
    if (!selectedNode || !compare) return;
    const clean = String(rawValue ?? '').trim().slice(0, COMPARE_TITLE_MAX);
    const left = side === 'left' ? clean : compare.leftTitle;
    const right = side === 'right' ? clean : compare.rightTitle;
    if (left === compare.leftTitle && right === compare.rightTitle) return;
    setCompareTitles(selectedNode.id, left, right);
  }

  function handleCompareSwap() {
    if (!selectedNode || !compare) return;
    swapCompareColumns(selectedNode.id);
    setCompareDrafts({ left: '', right: '' });
  }

  function handleCompareAddChange(side, value) {
    setCompareDrafts((prev) => ({ ...prev, [side]: String(value ?? '').replace(/\r\n?/g, '\n') }));
  }

  function submitCompareAdd(side) {
    if (!selectedNode || !compare) return;
    if (compareComposingRef.current) return;
    const text = normalizeDetailText(compareDrafts[side]);
    if (!text) return;
    addCompareItem(selectedNode.id, side, text);
    setCompareDrafts((prev) => ({ ...prev, [side]: '' }));
  }

  function handleCompareAddKeyDown(e, side) {
    e.stopPropagation();
    if (isImeComposing(e) || compareComposingRef.current) return;
    if (e.key === 'Enter' && e.shiftKey) return; // Shift+Enter 插入换行
    if (e.key === 'Enter') {
      e.preventDefault();
      submitCompareAdd(side);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      setCompareDrafts((prev) => ({ ...prev, [side]: '' }));
      e.currentTarget.blur();
    }
  }

  function handleSourceKeyDown(e) {
    const mod = e.metaKey || e.ctrlKey;
    if (mod && (e.key === 's' || e.key === 'S' || e.key === 'Enter')) {
      e.preventDefault();
      e.stopPropagation();
      if (!sourceSaving) saveSourceDraft(e.currentTarget.value);
    }
  }

  return (
    <aside className="inspector" aria-label="属性与源码抽屉">
      <div className="insp-head">
        <div
          className="insp-tabs"
          role="tablist"
          aria-label="抽屉页签"
          data-active-tab={tab}
        >
          <span className="insp-tab-indicator" aria-hidden="true" />
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'inspect'}
            className={`insp-tab ${tab === 'inspect' ? 'is-active' : ''}`.trim()}
            onClick={() => setDrawerTab('inspect')}
          >
            属性
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'source'}
            className={`insp-tab ${tab === 'source' ? 'is-active' : ''}`.trim()}
            onClick={() => setDrawerTab('source')}
          >
            AI 源码
          </button>
        </div>
        <button
          type="button"
          className="icon-btn insp-close"
          aria-label="收起抽屉"
          title="收起抽屉（Esc）"
          onClick={closeDrawer}
        >
          <CloseIcon size={15} />
        </button>
      </div>

      {tab === 'inspect' && (
        <div className="insp-body">
          {selectedNode ? (
            <section key={`node-${selectedNode.id}`} className="insp-section" aria-label="卡片属性">
              <div className="insp-node-head">
                <span className="insp-kicker">卡片</span>
                <span className="insp-id-pill">{selectedNode.id}</span>
                <span className="insp-meta">
                  上游 {doc.edges.filter((e) => e.target === selectedNode.id).length} · 下游{' '}
                  {doc.edges.filter((e) => e.source === selectedNode.id).length}
                </span>
                <button
                  type="button"
                  className={`insp-focus-btn ${isFocusCenter ? 'is-active' : ''}`.trim()}
                  aria-pressed={isFocusCenter}
                  aria-label={isFocusCenter ? '退出局部聚焦' : '聚焦卡片上下游'}
                  title={
                    isFocusCenter
                      ? '退出局部聚焦，恢复全图（Esc）'
                      : '只聚焦这张卡片的上游/下游/无向关联，其余卡片与连线退后'
                  }
                  onClick={() => {
                    if (isFocusCenter) clearLocalFocus();
                    else requestLocalFocus(doc, selectedNode.id);
                  }}
                >
                  <FocusIcon size={12} />
                  <span>{isFocusCenter ? '退出聚焦' : '聚焦上下游'}</span>
                </button>
              </div>

              <div className="insp-field insp-form-field">
                <span className="insp-label">卡片形态</span>
                <div className="insp-seg insp-form-seg" role="group" aria-label="卡片形态">
                  {FORM_SEGMENTS.map((seg) => {
                    const active = resolved?.formChoice === seg.value;
                    const Icon = seg.icon;
                    return (
                      <button
                        key={seg.value}
                        type="button"
                        className={`seg-btn ${active ? 'is-active' : ''}`.trim()}
                        data-form={seg.value}
                        aria-pressed={active}
                        title={seg.title}
                        onClick={() => chooseForm(seg.value)}
                      >
                        <Icon size={13} />
                        <span>{seg.label}</span>
                      </button>
                    );
                  })}
                </div>

                {isTask && (
                  <div className="insp-subfield insp-task-field">
                    <div className="insp-switch-row">
                      <span className="insp-switch-copy">
                        <span className="insp-switch-title">完成状态</span>
                        <span className="insp-switch-desc">
                          {resolved?.taskDone ? '已完成 · 写入 #状态:完成' : '未完成 · 不写状态标记'}
                        </span>
                      </span>
                      <button
                        type="button"
                        role="switch"
                        aria-checked={Boolean(resolved?.taskDone)}
                        aria-label="任务完成状态"
                        className={`insp-switch ${resolved?.taskDone ? 'is-on' : ''}`.trim()}
                        title={resolved?.taskDone ? '点击恢复为未完成' : '点击标记为已完成'}
                        onClick={() => setNodeTaskDone(selectedNode.id, !resolved?.taskDone)}
                      >
                        <span className="insp-switch-knob" aria-hidden="true" />
                      </button>
                    </div>
                    <span className="insp-hint">与卡面勾选框同步；只在源码里多一条 #状态:完成，随时可撤销。</span>
                  </div>
                )}

                {isPoints && (
                  <div className="insp-subfield insp-layout-field">
                    <span className="insp-sublabel">列表排列</span>
                    <div className="insp-seg insp-layout-seg" role="group" aria-label="列表排列">
                      <button
                        type="button"
                        className={`seg-btn ${arrangement === 'vertical' ? 'is-active' : ''}`.trim()}
                        data-layout="vertical"
                        aria-pressed={arrangement === 'vertical'}
                        title="纵列排列：01/02/03 编号与发丝线分隔"
                        onClick={() => chooseLayout('vertical')}
                      >
                        纵列
                      </button>
                      <button
                        type="button"
                        className={`seg-btn ${arrangement === 'horizontal' ? 'is-active' : ''}`.trim()}
                        data-layout="horizontal"
                        aria-pressed={arrangement === 'horizontal'}
                        title="横排分栏（2–3 条短要点）"
                        onClick={() => chooseLayout('horizontal')}
                      >
                        横排
                      </button>
                    </div>
                    {fallbackNotice ? (
                      <p className="insp-hint insp-fallback-hint" role="status">
                        {fallbackNotice}
                      </p>
                    ) : (
                      <span className="insp-hint">2–3 条短要点横排分栏；第 4 条或长句自动回退纵列显示。</span>
                    )}
                  </div>
                )}

                {isCompare && compare && (
                  <div className="insp-subfield insp-compare-field">
                    <span className="insp-sublabel">左右栏头</span>
                    <div className="compare-titles-row">
                      <CommitField
                        inputRef={compareLeftInputRef}
                        className="insp-input compare-title-input"
                        aria-label="左栏栏头"
                        value={compare.leftTitle}
                        placeholder="左栏"
                        maxLength={COMPARE_TITLE_MAX}
                        onCommit={(v) => commitCompareTitle('left', v)}
                      />
                      <span className="compare-title-sep" aria-hidden="true">
                        vs
                      </span>
                      <CommitField
                        className="insp-input compare-title-input"
                        aria-label="右栏栏头"
                        value={compare.rightTitle}
                        placeholder="右栏"
                        maxLength={COMPARE_TITLE_MAX}
                        onCommit={(v) => commitCompareTitle('right', v)}
                      />
                    </div>
                    <div className="compare-actions-row">
                      <button
                        type="button"
                        className="btn btn-ghost btn-small compare-swap-btn"
                        title="连条目与栏头一起互换左右栏"
                        onClick={handleCompareSwap}
                      >
                        <SwapIcon size={13} />
                        <span>互换左右栏</span>
                      </button>
                      <span className="insp-hint compare-title-hint">
                        栏头各 ≤{COMPARE_TITLE_MAX} 字；都设回「左栏 / 右栏」会移除栏头。
                      </span>
                    </div>
                    <p className="insp-hint compare-title-note">
                      {compare.hasExplicitTitles
                        ? '自定义栏头写在简介位置，原简介会被栏头替换；两栏都设回「左栏 / 右栏」即可移除栏头、恢复简介。'
                        : '当前未设自定义栏头，标题下的简介正常显示；设置栏头会占用简介位置。'}
                    </p>
                    <div className="compare-manage" aria-label="对照卡分栏条目管理">
                      {['left', 'right'].map((side) => {
                        const items = Array.isArray(compare[side]) ? compare[side] : [];
                        const colTitle = side === 'left' ? compare.leftTitle : compare.rightTitle;
                        const sideLabel = side === 'left' ? '左栏' : '右栏';
                        return (
                          <div key={side} className="compare-col-block" data-side={side}>
                            <div className="compare-col-head">
                              <span className="compare-col-dot" aria-hidden="true" />
                              <span className="compare-col-name">{colTitle}</span>
                              <span className="compare-col-count">{items.length} 条</span>
                            </div>
                            {items.length === 0 ? (
                              <p className="insp-hint">这一栏还没有条目，可在下方添加或在卡面点击「添一条」。</p>
                            ) : (
                              <ul className="compare-item-list">
                                {items.map((item, index) => (
                                  <li key={index} className="compare-item-row">
                                    <CommitField
                                      multiline
                                      className="insp-input compare-item-input"
                                      value={item}
                                      placeholder="输入内容，清空提交即删除"
                                      aria-label={`${sideLabel}第 ${index + 1} 条`}
                                      onCommit={(v) => updateCompareItem(selectedNode.id, side, index, v)}
                                    />
                                    <button
                                      type="button"
                                      className="row-icon-btn compare-item-del"
                                      title="删除这条"
                                      aria-label={`删除${sideLabel}第 ${index + 1} 条`}
                                      onClick={() => removeCompareItem(selectedNode.id, side, index)}
                                    >
                                      <TrashIcon size={14} />
                                    </button>
                                  </li>
                                ))}
                              </ul>
                            )}
                            <div className="compare-add-row">
                              <AutoGrowTextarea
                                className="insp-input compare-add-input"
                                rows={1}
                                value={compareDrafts[side]}
                                placeholder={`添加一条到${colTitle}，回车确认，Shift+回车换行`}
                                aria-label={`添加一条到${sideLabel}`}
                                onChange={(e) => handleCompareAddChange(side, e.target.value)}
                                onCompositionStart={() => {
                                  compareComposingRef.current = true;
                                }}
                                onCompositionEnd={(e) => {
                                  compareComposingRef.current = false;
                                  handleCompareAddChange(side, e.currentTarget.value);
                                }}
                                onKeyDown={(e) => handleCompareAddKeyDown(e, side)}
                              />
                              <button
                                type="button"
                                className="btn btn-ghost btn-small"
                                title={`添加到${sideLabel}末尾`}
                                disabled={!String(compareDrafts[side] ?? '').trim()}
                                onClick={() => submitCompareAdd(side)}
                              >
                                <PlusIcon size={12} />
                                <span>添加</span>
                              </button>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}

                <p className="insp-hint insp-form-hint">{formHint}</p>
              </div>

              <label className="insp-field">
                <span className="insp-label">标题</span>
                <CommitField
                  className="insp-input"
                  aria-label="卡片标题"
                  value={selectedNode.title}
                  placeholder="一句话标题"
                  onCommit={(v) => updateNodeField(selectedNode.id, 'title', v, { coalesce: false })}
                />
              </label>

              {(!isCompare || (compare && !compare.hasExplicitTitles)) && (
                <label className="insp-field">
                  <span className="insp-label">{isCompare ? '简介（可选）' : '一句话简介'}</span>
                  <CommitField
                    multiline
                    className="insp-input insp-textarea"
                    rows={2}
                    aria-label={isCompare ? '对照卡简介（可选）' : '一句话简介'}
                    value={selectedNode.detail}
                    placeholder={
                      isIdea
                        ? '想法卡不显示简介（会保留在源码中）'
                        : isCompare
                          ? '未设置自定义栏头时显示在标题下方'
                          : '这张卡片要做什么？'
                    }
                    onCommit={(v) => updateNodeField(selectedNode.id, 'detail', v, { coalesce: false })}
                  />
                  {isIdea && (
                    <span className="insp-hint">想法卡只展示放大标题；简介会保留在源码中，切回其他形态可继续显示。</span>
                  )}
                  {isCompare && (
                    <span className="insp-hint">这里编辑的是简介；若写入「A vs B」样式会自动识别为栏头。</span>
                  )}
                </label>
              )}

              {!isCompare && (
                <div className="insp-field">
                  <span className="insp-label">{isPoints ? '要点' : isQuestion ? '追问 / 线索' : '展开细节'}</span>
                  {isPoints ? (
                    <p className="insp-hint">按回车可在下方新增一条要点；卡面双击可逐条编辑，清空内容提交会删除该条。</p>
                  ) : isQuestion ? (
                    <p className="insp-hint">
                      按回车可续写一条追问；条目以「答：」「已定」「结论」开头时，卡面会自动出现松绿答复提示点（不改原文）。
                    </p>
                  ) : (
                    <p className="insp-hint">
                      细节会直接显示在卡片上，并写入 .arch.md 的缩进子项；点击下方按钮可新增，卡面双击可逐条编辑。
                    </p>
                  )}
                  {selectedNode.details.length === 0 && (
                    <p className="insp-hint">
                      {isPoints
                        ? '还没有要点。可直接在卡面点击「添加要点」，或在下方添加一条。'
                        : isQuestion
                          ? '还没有追问。可直接在卡面点击「补充追问」，或在下方添加一条。'
                          : '还没有细节要点。添加一条后，卡片上会直接显示这条内容。'}
                    </p>
                  )}
                  <ul className="detail-list">
                    {selectedNode.details.map((d, index) => (
                      <li key={index} className="detail-row">
                        <span className="detail-bullet" aria-hidden="true">
                          ·
                        </span>
                        <CommitField
                          multiline
                          className="insp-input detail-input"
                          value={d}
                          placeholder={
                            isPoints
                              ? '写一条要点，回车新增下一条'
                              : isQuestion
                                ? '写一条追问，回车新增下一条'
                                : '补充一条具体说明或验收要点'
                          }
                          aria-label={`第 ${index + 1} 条${detailUnit}`}
                          inputRef={(el) => {
                            if (el) detailRefs.current.set(index, el);
                            else detailRefs.current.delete(index);
                          }}
                          onCommit={(v) => updateDetailAt(selectedNode, index, v)}
                          onEnter={(v) => handleDetailEnter(selectedNode, index, v)}
                        />
                        <button
                          type="button"
                          className="row-icon-btn detail-move detail-move-up"
                          title="上移"
                          aria-label={`上移第 ${index + 1} 条${detailUnit}`}
                          disabled={index === 0}
                          onClick={() => moveDetail(selectedNode, index, -1)}
                        >
                          <MoveUpIcon size={14} />
                        </button>
                        <button
                          type="button"
                          className="row-icon-btn detail-move detail-move-down"
                          title="下移"
                          aria-label={`下移第 ${index + 1} 条${detailUnit}`}
                          disabled={index === selectedNode.details.length - 1}
                          onClick={() => moveDetail(selectedNode, index, 1)}
                        >
                          <MoveDownIcon size={14} />
                        </button>
                        <button
                          type="button"
                          className="row-icon-btn detail-del"
                          title={`删除这条${detailUnit}`}
                          aria-label={`删除第 ${index + 1} 条${detailUnit}`}
                          onClick={() => removeDetailAt(selectedNode, index)}
                        >
                          <TrashIcon size={14} />
                        </button>
                      </li>
                    ))}
                  </ul>
                  <button
                    type="button"
                    className="btn btn-ghost btn-small detail-add"
                    onClick={() => addDetailRow(selectedNode)}
                  >
                    <PlusIcon size={13} />
                    <span>{isQuestion ? '补充追问' : `添加一条${detailUnit}`}</span>
                  </button>
                </div>
              )}

              <div className="insp-field">
                <span className="insp-label">标签</span>
                <div className="tag-editor">
                  {visibleNodeTags.map((tag) => (
                    <span key={tag} className="tag-chip">
                      <span>{tag}</span>
                      <button
                        type="button"
                        className="tag-chip-remove"
                        title={`移除标签「${tag}」`}
                        aria-label={`移除标签 ${tag}`}
                        onClick={() => removeNodeTag(selectedNode.id, tag)}
                      >
                        <CloseIcon size={11} />
                      </button>
                    </span>
                  ))}
                  {visibleNodeTags.length === 0 && <span className="insp-hint">还没有标签</span>}
                </div>
                <div className="tag-add-row">
                  <input
                    ref={tagInputRef}
                    className="insp-input tag-input"
                    type="text"
                    value={tagInput}
                    placeholder="输入标签后回车，例如：待确认"
                    aria-label="添加标签"
                    onChange={(e) => setTagInput(e.target.value)}
                    onCompositionStart={() => {
                      composingRef.current = true;
                    }}
                    onCompositionEnd={(e) => {
                      composingRef.current = false;
                      setTagInput(e.currentTarget.value);
                    }}
                    onKeyDown={handleTagKeyDown}
                  />
                  <button
                    type="button"
                    className="btn btn-ghost btn-small"
                    onClick={submitTag}
                    disabled={!tagInput.trim()}
                  >
                    添加
                  </button>
                </div>
                <div className="tag-suggest-row" aria-label="常用标签">
                  {COMMON_TAGS.map((t) => (
                    <button
                      key={t}
                      type="button"
                      className={`tag-suggest ${visibleNodeTags.includes(t) ? 'is-used' : ''}`.trim()}
                      title={visibleNodeTags.includes(t) ? `标签「${t}」已添加` : `添加常用标签「${t}」`}
                      onClick={() => addNodeTag(selectedNode.id, t)}
                    >
                      {t}
                    </button>
                  ))}
                </div>
                <p className="insp-hint insp-tag-note">
                  标签不能包含空格、# 或 |；形态与颜色标记由属性面板统一管理，不会出现在标签里。
                </p>
              </div>

              <div className="insp-field insp-color-field">
                <span
                  className="insp-label"
                  title="颜色以隐藏标记（如 #颜色:松绿）写入 .arch.md，不会出现在普通标签里；选「默认」移除标记。"
                >
                  卡片颜色
                </span>
                <div className="color-palette" role="group" aria-label="卡片颜色">
                  <button
                    type="button"
                    className={`color-chip ${!resolved?.color ? 'is-active' : ''}`.trim()}
                    data-color="default"
                    aria-pressed={!resolved?.color}
                    aria-label="默认（不使用颜色）"
                    title="默认（不使用颜色）"
                    onClick={() => chooseColor(null)}
                  >
                    <span className="color-swatch" aria-hidden="true" />
                  </button>
                  {CARD_COLOR_OPTIONS.map((option) => {
                    const active = resolved?.color === option.key;
                    return (
                      <button
                        key={option.key}
                        type="button"
                        className={`color-chip ${active ? 'is-active' : ''}`.trim()}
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
              </div>

              <div className="insp-actions">
                <button
                  type="button"
                  className="btn btn-ghost btn-small"
                  title="新增下游卡片（快捷键 Tab）"
                  onClick={() => addSerialChild(selectedNode.id)}
                >
                  新增下游
                </button>
                <button
                  type="button"
                  className="btn btn-ghost btn-small"
                  title="新增并列兄弟卡片（快捷键 Enter）"
                  onClick={() => addSibling(selectedNode.id)}
                >
                  新增并列
                </button>
                <button
                  type="button"
                  className="btn btn-danger-ghost btn-small"
                  title="删除当前卡片（快捷键 Delete）"
                  onClick={() => deleteSelection()}
                >
                  <TrashIcon size={13} />
                  <span>删除卡片</span>
                </button>
              </div>
            </section>
          ) : selectedEdge ? (
            <section key={`edge-${selectedEdge.id}`} className="insp-section" aria-label="连线属性">
              {(() => {
                const edgeDir = normalizeEdgeDirection(selectedEdge.direction);
                const dirSymbol = edgeDir === 'both' ? '↔' : edgeDir === 'none' ? '—' : '→';
                const canReverse = edgeDir === 'forward';
                const reverseTitle = canReverse
                  ? '反转方向：交换起点与终点，并保留弯折与标签'
                  : '仅单向连线可反转方向；双向与无向连线没有方向可反';
                return (
                  <>
                    <div className="insp-node-head">
                      <span className="insp-kicker">连线</span>
                      <span className="insp-meta">
                        {selectedEdge.source} {dirSymbol} {selectedEdge.target}
                      </span>
                    </div>
                    <div className="insp-field">
                      <span className="insp-label">连线方向</span>
                      <div className="insp-direction-row">
                        <div
                          className="insp-seg insp-direction-seg"
                          data-direction={edgeDir}
                          role="group"
                          aria-label="连线方向"
                        >
                          <span className="insp-direction-indicator" aria-hidden="true" />
                          {EDGE_DIRECTION_SEGMENTS.map((seg) => {
                            const active = edgeDir === seg.value;
                            return (
                              <button
                                key={seg.value}
                                type="button"
                                className={`seg-btn ${active ? 'is-active' : ''}`.trim()}
                                data-direction={seg.value}
                                aria-pressed={active}
                                title={seg.title}
                                onClick={() => updateEdgeDirection(selectedEdge.id, seg.value)}
                              >
                                {seg.label}
                              </button>
                            );
                          })}
                        </div>
                        <span className="insp-reverse-wrap" title={reverseTitle}>
                          <button
                            type="button"
                            className="btn btn-ghost btn-small insp-reverse-btn"
                            disabled={!canReverse}
                            aria-label={canReverse ? '反转连线方向' : '当前方向不可反转'}
                            title={reverseTitle}
                            onClick={() => reverseEdge(selectedEdge.id)}
                          >
                            <SwapIcon size={13} />
                            <span>反转方向</span>
                          </button>
                        </span>
                      </div>
                      <span className="insp-hint">{EDGE_DIRECTION_HINTS[edgeDir]}</span>
                    </div>
                    <label className="insp-field">
                      <span className="insp-label">关系标签</span>
                      <input
                        className="insp-input"
                        type="text"
                        aria-label="关系标签"
                        value={selectedEdge.label}
                        placeholder="例如：证据汇合、条件通过"
                        onChange={(e) =>
                          updateEdgeLabel(selectedEdge.id, e.target.value, { coalesce: true, trim: false })
                        }
                      />
                      <span className="insp-hint">也可以直接在画布上点击连线，在浮层里修改标签。</span>
                    </label>
                    {edgeBends && edgeBends[selectedEdge.id] ? (
                      <div className="insp-field">
                        <span className="insp-label">走线</span>
                        <button
                          type="button"
                          className="btn btn-ghost btn-small insp-reset-bend"
                          title="清除这条连线的手动弯折，恢复默认曲线（也可以直接双击连线）"
                          onClick={() => resetEdgeBend(selectedEdge.id)}
                        >
                          <span>重置走线</span>
                        </button>
                        <span className="insp-hint">
                          这条连线已手动掰弯；点「重置走线」或直接双击连线可恢复默认曲线。
                        </span>
                      </div>
                    ) : null}
                    <div className="insp-actions">
                      <button
                        type="button"
                        className="btn btn-danger-ghost btn-small"
                        onClick={() => deleteSelection()}
                      >
                        <TrashIcon size={13} />
                        <span>删除这条连线</span>
                      </button>
                    </div>
                  </>
                );
              })()}
            </section>
          ) : (
            <section key="overview" className="insp-section" aria-label="方案概览">
              <div className="insp-node-head">
                <span className="insp-kicker">方案概览</span>
                <span className="insp-meta">
                  {doc.nodes.length} 张卡片 · {doc.edges.length} 条连线 · 约 {tokenEstimate} 词元
                </span>
              </div>

              <label className="insp-field">
                <span className="insp-label">方案名称</span>
                <input
                  className="insp-input"
                  type="text"
                  aria-label="方案名称"
                  value={doc.title}
                  placeholder="给这份方案起个名字"
                  onChange={(e) => updateBoardTitle(e.target.value)}
                  onBlur={() => {
                    if (!doc.title.trim()) updateBoardTitle('未命名方案', { coalesce: false });
                  }}
                />
              </label>

              <label className="insp-field">
                <span className="insp-label">一句话说明</span>
                <AutoGrowTextarea
                  className="insp-input insp-textarea"
                  rows={2}
                  aria-label="一句话说明"
                  value={doc.desc}
                  placeholder="这份架构要达成的目标或背景"
                  onChange={(e) => updateBoardDesc(e.target.value)}
                />
              </label>

              <div className="insp-field">
                <span className="insp-label">快捷操作</span>
                <ul className="shortcut-list">
                  <li>
                    <kbd>双击</kbd>
                    <span>卡片标题或简介，原地编辑</span>
                  </li>
                  <li>
                    <kbd>拖动</kbd>
                    <span>卡片圆点手柄，连到另一张卡片</span>
                  </li>
                  <li>
                    <kbd>Tab</kbd>
                    <span>为选中卡片新增下游串联；焦点在卡片或连线上时，Tab 改为切换焦点</span>
                  </li>
                  <li>
                    <kbd>Enter</kbd>
                    <span>为选中卡片新增并列兄弟（共享上游）；聚焦卡片或连线时，Enter/空格打开属性</span>
                  </li>
                  <li>
                    <kbd>Delete</kbd>
                    <span>删除选中的卡片或连线；聚焦卡片或连线时直接删除焦点项</span>
                  </li>
                  <li>
                    <kbd>⌘ Z</kbd>
                    <span>撤销，加 Shift 重做</span>
                  </li>
                </ul>
              </div>

              <div className="insp-actions">
                <button type="button" className="btn btn-ghost btn-small" onClick={() => addBoardNode()}>
                  <PlusIcon size={13} />
                  <span>新增卡片</span>
                </button>
                <button
                  type="button"
                  className="btn btn-ghost btn-small"
                  onClick={() => openDialog({ type: 'rename', defaultValue: doc.title })}
                >
                  重命名方案
                </button>
              </div>
            </section>
          )}

          <footer className="insp-foot">
            <span>版本 {doc.revision || '—'}</span>
            <span>更新于 {formatUpdatedAt(doc.updatedAt) || '—'}</span>
          </footer>
        </div>
      )}

      {tab === 'source' && (
        <div className="insp-body">
          <div className="source-head">
            <div className="source-file">
              <SourceIcon size={15} />
              <span className="source-path" title={saveLocation || `boards/${doc.id}.arch.md`}>
                {saveLocation || `boards/${doc.id}.arch.md`}
              </span>
            </div>
          </div>
          <div className="source-meta-row">
            <button
              type="button"
              className="source-copy-path"
              disabled={!saveLocation}
              onClick={() => copySavePath()}
              title={saveLocation ? `复制保存路径：${saveLocation}` : '保存位置尚未获取'}
              aria-label="复制保存路径"
            >
              <CopyIcon size={12} />
              <span>复制路径</span>
            </button>
            <span className="token-badge" title="当前源码的大模型词元粗估">
              约 {draftTokens} 词元
            </span>
          </div>

          <p className="insp-hint source-hint">
            这里是给 AI 和人共读的精简源码：只写卡片语义与连线，不写坐标。直接修改后保存，画布会按结果重建；AI 在外部改动同一文件时会自动刷新。
          </p>

          {externalPending && (
            <div className="source-notice" role="status">
              检测到外部修改，保存当前编辑或离开输入框后会自动同步。
            </div>
          )}

          <textarea
            className="source-editor nodrag nowheel"
            value={sourceValue}
            disabled={!hasDoc}
            spellCheck={false}
            autoCapitalize="off"
            autoCorrect="off"
            aria-label="方案 .arch.md 源码"
            placeholder={hasDoc ? '' : '请先新建或打开一份方案'}
            onChange={(e) => updateSourceDraft(e.target.value)}
            onKeyDown={handleSourceKeyDown}
          />

          <div className="source-status-row">
            <span className={`source-state ${sourceDirty ? 'is-dirty' : 'is-clean'}`.trim()}>
              {sourceDirty ? '有未保存修改' : '与当前画布一致'}
            </span>
            <span className="insp-meta">快捷键：⌘S 或 ⌘Enter 保存</span>
          </div>

          <div className="source-actions">
            <button
              type="button"
              className="btn btn-primary btn-small"
              disabled={!hasDoc || !sourceDirty || sourceSaving}
              onClick={() => saveSourceDraft(sourceValue)}
            >
              {sourceSaving ? '正在保存…' : '保存源码并同步'}
            </button>
            <button
              type="button"
              className="btn btn-ghost btn-small"
              disabled={!hasDoc || !sourceDirty || sourceSaving}
              onClick={() => resetSourceDraft()}
              title="放弃源码里的修改，恢复为当前画布序列化出的精简文本"
            >
              重置为画布版本
            </button>
            <button
              type="button"
              className="btn btn-ghost btn-small"
              disabled={!hasDoc}
              onClick={() => copyArchMd()}
              title="复制当前画布的精简 .arch.md（不含未保存的源码修改）"
            >
              <CopyIcon size={13} />
              <span>复制精简 .arch.md</span>
            </button>
          </div>

          <footer className="insp-foot">
            <span>保存后按 .arch.md 规范回写</span>
            <span>版本 {doc.revision || '—'}</span>
          </footer>
        </div>
      )}
    </aside>
  );
}
