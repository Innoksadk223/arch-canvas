import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Handle, Position, useUpdateNodeInternals } from '@xyflow/react';
import { isImeComposing } from '../utils/dom.js';
import { normalizeDetailText } from '../utils/archDsl.js';
import { resolveCard, setSolved, subtask, formatSubtask } from '../utils/cardTypes.js';
import DecisionBranches from './DecisionBranches.jsx';
import { COLUMN_GAP, detailLayout } from '../utils/detailLayout.js';
import {
  getSelectionFormatState,
  toggleInlineFormat,
  toggleLineFormat,
} from '../utils/cardMarkdown.js';
import AutoGrowTextarea from './AutoGrowTextarea.jsx';
import CardMenu from './CardMenu.jsx';
import CardRichText from './CardRichText.jsx';
import SelectionFormatToolbar from './SelectionFormatToolbar.jsx';
import {
  BranchDownIcon,
  CloseIcon,
  CompareCardIcon,
  DecisionCardIcon,
  ListCardIcon,
  MoreIcon,
  PlusIcon,
  QuestionCardIcon,
  SiblingIcon,
  TaskCardIcon,
} from './Icons.jsx';

/** 按语义给标签配色：确认/终点→绿；待确认/风险→赭；起点/并行/汇合→主色；其余中性 */
function tagTone(tag) {
  const t = String(tag || '');
  if (/已确认|已完成|终点|通过|完成|定稿/.test(t)) return 'ok';
  if (/待确认|风险|阻塞|待定|待补|问题/.test(t)) return 'warn';
  if (/起点|并行|汇合|主路径|关键|进行|展开/.test(t)) return 'accent';
  return '';
}

// 保留旧答复的原始前缀，普通句子如“结论是否可信？”仍是追问。
function pointParts(form, text) {
  const task = form === 'task' && subtask(text);
  if (task) return { kind: 'task', done: task.done, text: task.text, prefix: formatSubtask('', task.done) };
  const prefix = form === 'question' && text.match(/^\s*(?:答(?:复)?\s*[一二三四五六七八九十\d]*|已定(?:方向)?|结论|定论)\s*[:：]\s*/u)?.[0];
  if (prefix) return { kind: 'answer', prefix, text: text.slice(prefix.length) };
  return { kind: 'plain', text, prefix: '' };
}

/** 标题保持单行：键入/粘贴时把硬换行折成空格 */
function singleLineText(raw) {
  return String(raw ?? '').replace(/[\r\n]+/g, ' ');
}

/** 编辑框文本值：保留 \n（统一 CRLF → LF），不再压扁多行 */
function multilineText(raw) {
  return String(raw ?? '').replace(/\r\n?/g, '\n');
}

/**
 * 按点击坐标在静态文本里取字符偏移（插入光标位置）。
 * 逐字测量 Range 的视口矩形，与 event.clientX / clientY 同坐标系：
 * 画布 CSS transform 缩放后依然准确，也不依赖 Safari 缺失的 caretPositionFromPoint。
 */
function getTextOffsetFromPoint(el, clientX, clientY) {
  if (!el || !Number.isFinite(clientX) || !Number.isFinite(clientY)) return null;
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  const nodes = [];
  let current = walker.nextNode();
  while (current) {
    if (current.data.length > 0) nodes.push(current);
    current = walker.nextNode();
  }
  if (nodes.length === 0) return 0;

  const range = document.createRange();
  const chars = [];
  let base = 0;
  for (const node of nodes) {
    const len = node.data.length;
    for (let i = 0; i < len; i += 1) {
      range.setStart(node, i);
      range.setEnd(node, i + 1);
      const rect = range.getBoundingClientRect();
      if (rect.width > 0 || rect.height > 0) chars.push({ index: base + i, rect });
    }
    base += len;
  }
  if (chars.length === 0) return base;

  // 先找垂直方向最近的一行（rect 为视口坐标，已包含画布缩放）
  let nearest = chars[0];
  let nearestDist = Infinity;
  for (const item of chars) {
    const r = item.rect;
    const dist = clientY < r.top ? r.top - clientY : clientY > r.bottom ? clientY - r.bottom : 0;
    if (dist < nearestDist) {
      nearestDist = dist;
      nearest = item;
    }
  }
  const lineMid = (nearest.rect.top + nearest.rect.bottom) / 2;
  const tolerance = Math.max(4, nearest.rect.height * 0.45);
  const line = chars.filter((item) => Math.abs((item.rect.top + item.rect.bottom) / 2 - lineMid) <= tolerance);

  // 行内按字符中线判断插在字前还是字后；点在行尾右侧则落到最后一个字之后
  let offset = line[line.length - 1].index + 1;
  for (const item of line) {
    const mid = item.rect.left + item.rect.width / 2;
    if (clientX < mid) {
      offset = item.index;
      break;
    }
  }
  return offset;
}

/**
 * 画布节点：低饱和实体纸卡，6 种形态各有克制的构图差异（禁止单侧彩条）：
 *   - 通用 general（232px）：只有极淡编号 + 标题 + 简介 + 细节 + 标签，不贴形态徽标
 *   - 任务 task（232px）：顶栏「任务」胶囊 + 标题左侧 15×15 实体勾选框（乐观切换 #状态:完成）
 *   - 判断 decision（232px）：条件出口直接关联下游连线
 *   - 问题 question（232px）：微暖琥珀双层细描边、左侧线条问号印记、Q1/Q2 追问、答复条松绿提示点
 *   - 列表 points（372px）：纵列 01/02/03 发丝线 或 2–3 条横排分栏（超限自动回退纵列）
 *   - 对照 compare（372px）：1px 竖直中缝分隔左右双栏，栏头胶囊 + 逐条原地编辑/续写/删除
 * 所有原地编辑：Enter 提交并续写、Esc 取消、blur 提交、空内容提交删除该条。
 * 移动模式（isPanMode）下组件内全部交互 early-return，且不给 nodrag/nopan，保证压卡拖只平移画布。
 */
export default function ArchNode({ id, data }) {
  const {
    title = '',
    detail = '',
    details = [],
    tags = [],
    layoutDir = 'LR',
    isSelected = false,
    isMultiSelected = false,
    isSynced = false,
    isPanMode = false,
    isMenuOpen = false,
    onMenuOpenChange,
    onCommitField,
    onSetNodeForm,
    onSetNodeColumns,
    onSetNodeColor,
    onEditCompareHeaders,
    onRequestDeleteNode,
    onStartEdit,
    onEndEdit,
    onQuickSerial,
    onQuickSibling,
    onNodeHoverChange,
    onOpenInspector,
    onToggleTaskDone,
    onSetNodeTaskDone,
    onUpdateCompareColumns,
    onSwapCompareColumns,
    onAddCompareItem,
    onUpdateCompareItem,
    onRemoveCompareItem,
    onSetCompareTitles,
  } = data || {};

  const [editing, setEditing] = useState(null); // 'title' | 'detail' | 'point' | 'compare' | null
  const [draft, setDraft] = useState('');
  const [pointEdit, setPointEdit] = useState(null); // { index: number|null, insertAt: number|null, isNew: boolean }
  const [compareEdit, setCompareEdit] = useState(null); // { side: 'left'|'right', index, insertAt, isNew }
  const [checkPop, setCheckPop] = useState(false);
  const [morphSeq, setMorphSeq] = useState(0);
  const [selection, setSelection] = useState({ start: 0, end: 0 });
  const composingRef = useRef(false);
  const editingRef = useRef(null);
  const inputRef = useRef(null);
  const pendingCaretRef = useRef(null);
  const pendingSelectionRef = useRef(null);
  const moreBtnRef = useRef(null);
  const lastFocusKeyRef = useRef(null);
  const lastEditableClickRef = useRef({ key: null, at: 0 });
  const callbacksRef = useRef({ onEndEdit });
  callbacksRef.current = { onEndEdit };
  const isPanModeRef = useRef(isPanMode);
  isPanModeRef.current = isPanMode;
  const isMultiSelectedRef = useRef(isMultiSelected);
  isMultiSelectedRef.current = isMultiSelected;
  const updateNodeInternals = useUpdateNodeInternals();

  const info = useMemo(
    () => resolveCard({ title, detail, details, tags }),
    [title, detail, details, tags],
  );
  const form = info.form;
  const visibleTags = info.visibleTags;
  const dragClass = isPanMode ? '' : 'nodrag nopan';
  const detailText = String(detail ?? '').trim();
  const compareCols = info.compare;

  // 要点/细节/追问行：跳过空行；正在编辑的新行作为虚拟行插在指定位置（提交前不落盘）
  const pointRows = useMemo(() => {
    const base = Array.isArray(details) ? details : [];
    const edit = editing === 'point' ? pointEdit : null;
    const out = [];
    let number = 1;
    let insertedNew = false;
    const pushNew = () => {
      out.push({ key: '__new__', isNew: true, index: null, insertAt: edit.insertAt, text: '', kind: edit.kind, number: number++ });
      insertedNew = true;
    };
    for (let i = 0; i < base.length; i += 1) {
      if (edit && edit.isNew && !insertedNew && edit.insertAt === i) pushNew();
      const text = String(base[i] ?? '');
      const isEditingThis = edit && !edit.isNew && edit.index === i;
      if (text.trim() || isEditingThis) {
        out.push({ key: String(i), isNew: false, index: i, insertAt: null, ...pointParts(form, text), number: number++ });
      }
    }
    if (edit && edit.isNew && !insertedNew) pushNew();
    if (form === 'question') {
      out.sort((a, b) => Number(a.kind === 'answer') - Number(b.kind === 'answer'));
      out.forEach((row, i) => { row.number = i + 1; });
    }
    return out;
  }, [details, editing, pointEdit, form]);

  // 对照卡双栏行：来自 resolveCard().compare，编辑中的新增行作为虚拟行呈现
  const compareRows = useMemo(() => {
    const cols = info.compare || { left: [], right: [] };
    const edit = editing === 'compare' ? compareEdit : null;
    const build = (side) => {
      const base = Array.isArray(cols[side]) ? cols[side] : [];
      const out = [];
      let insertedNew = false;
      const pushNew = (at) => {
        out.push({ key: '__new__', side, isNew: true, index: null, insertAt: at, text: '', number: out.length + 1 });
        insertedNew = true;
      };
      for (let i = 0; i < base.length; i += 1) {
        if (edit && edit.isNew && edit.side === side && !insertedNew && edit.insertAt === i) pushNew(i);
        const text = String(base[i] ?? '');
        const isEditingThis = edit && !edit.isNew && edit.side === side && edit.index === i;
        if (text.trim() || isEditingThis) {
          out.push({ key: String(i), side, isNew: false, index: i, insertAt: null, text, number: out.length + 1 });
        }
      }
      if (edit && edit.isNew && edit.side === side && !insertedNew) {
        // 保持与编辑会话一致的 insertAt（提交时才按最新栏长度夹紧），否则数据与状态分批到达时会丢焦点
        pushNew(edit.insertAt ?? base.length);
      }
      return out;
    };
    return { left: build('left'), right: build('right') };
  }, [info.compare, editing, compareEdit]);

  // 横排只适用于 2–3 条短要点；第 4 条或长句回退纵列（输入过程中不因草稿长度跳形）
  let displayLayout = info.layout;
  if (form === 'points' && displayLayout === 'horizontal' && (pointRows.length < 2 || pointRows.length > 3)) {
    displayLayout = 'vertical';
  }

  // 以单栏自然高度排版，offsetHeight 不含画布缩放。输入时锁定已有分组，避免移动输入框丢失选区。
  const cardRef = useRef(null);
  const [measured, setMeasured] = useState(null);
  const columns = info.canSplit && !pointRows.some(row => row.kind === 'answer') && info.columnChoice !== 1 && (editing || measured?.info === info) ? measured : null;
  const columnCount = columns?.starts.length ?? 1;
  useLayoutEffect(() => {
    if (editing || pointRows.some(row => row.kind === 'answer') || !info.canSplit || info.columnChoice === 1 || measured?.info === info) return;
    const card = cardRef.current;
    const rows = Array.from(card.querySelectorAll('.node-point'), (el, i) => el.offsetHeight + (i ? 0 : 1));
    const plan = detailLayout(rows, card.offsetWidth, card.offsetHeight, info.columnChoice);
    setMeasured({ info, ...plan });
  }, [info, editing, measured, pointRows]);

  // 排版方向 / 形态 / 排列 / 内容行 / 勾选态变化时，通知 React Flow 重新测量连接点与卡片外框
  useEffect(() => {
    updateNodeInternals(id);
  }, [id, layoutDir, form, displayLayout, columnCount, pointRows, compareRows, info.taskDone, info.color, visibleTags, updateNodeInternals]);

  // 卸载保护：若编辑中卡片被移除（切方案/外部同步），把编辑态计数还回去
  useEffect(
    () => () => {
      if (editingRef.current) {
        editingRef.current = null;
        pendingCaretRef.current = null;
        callbacksRef.current.onEndEdit?.();
      }
    },
    [],
  );

  // 面板打开后若进入移动模式或原地编辑，立即收起（父层也会同步关闭）
  useEffect(() => {
    if (!isMenuOpen) return;
    if (isPanMode || editing) onMenuOpenChange?.(id, false);
  }, [isMenuOpen, isPanMode, editing, id, onMenuOpenChange]);

  // 切入移动模式时取消任何进行中的原地编辑（不提交草稿），保持卡片锁定待览
  useEffect(() => {
    if (!isPanMode) return;
    if (editingRef.current) {
      editingRef.current = null;
      composingRef.current = false;
      pendingCaretRef.current = null;
      setEditing(null);
      setPointEdit(null);
      setCompareEdit(null);
      callbacksRef.current.onEndEdit?.();
    }
  }, [isPanMode]);

  // 进入或切换编辑行时聚焦：光标落到双击/点击取到的字符位置（不再全选或跳到末尾）
  useLayoutEffect(() => {
    if (!editing) {
      lastFocusKeyRef.current = null;
      return;
    }
    const el = inputRef.current;
    if (!el) return;
    const focusKey =
      editing === 'title' || editing === 'detail'
        ? editing
        : editing === 'point'
          ? `point:${pointEdit?.isNew ? 'new' : pointEdit?.index}:${pointEdit?.insertAt ?? ''}`
          : `compare:${compareEdit?.side}:${compareEdit?.isNew ? 'new' : compareEdit?.index}:${compareEdit?.insertAt ?? ''}`;
    if (lastFocusKeyRef.current === focusKey) return;
    lastFocusKeyRef.current = focusKey;
    const pending = pendingCaretRef.current;
    pendingCaretRef.current = null;
    el.focus({ preventScroll: true });
    const len = el.value.length;
    const caret = pending === null || pending === undefined ? len : Math.max(0, Math.min(pending, len));
    try {
      el.setSelectionRange(caret, caret);
    } catch {
      /* 忽略 */
    }
  }, [
    editing,
    pointEdit?.index,
    pointEdit?.insertAt,
    pointEdit?.isNew,
    compareEdit?.side,
    compareEdit?.index,
    compareEdit?.insertAt,
    compareEdit?.isNew,
  ]);

  // 格式化操作后恢复精确的新选区（等 React 把新 value 提交给 textarea 再落选区）
  useLayoutEffect(() => {
    const el = inputRef.current;
    const pending = pendingSelectionRef.current;
    if (!el || !pending) return;
    pendingSelectionRef.current = null;
    try {
      el.focus({ preventScroll: true });
    } catch {
      /* 忽略 */
    }
    try {
      el.setSelectionRange(pending.start, pending.end);
    } catch {
      /* 忽略 */
    }
    syncSelection(el);
  }, [draft]);

  // 编辑中内容变化（Shift+Enter 换行、粘贴多行）时同步卡片外框与连线锤点
  useEffect(() => {
    if (!editing) return;
    updateNodeInternals(id);
  }, [id, editing, draft, updateNodeInternals]);

  // 任务完成态变化（卡面点击或抽屉开关）时触发一次弹簧 pop
  const prevDoneRef = useRef(info.taskDone);
  const popTimerRef = useRef(null);
  useEffect(() => {
    if (prevDoneRef.current === info.taskDone) return;
    prevDoneRef.current = info.taskDone;
    setCheckPop(true);
    clearTimeout(popTimerRef.current);
    popTimerRef.current = setTimeout(() => setCheckPop(false), 380);
    return () => clearTimeout(popTimerRef.current);
  }, [info.taskDone]);
  useEffect(
    () => () => {
      clearTimeout(popTimerRef.current);
    },
    [],
  );

  // 形态切换时触发一次柔和的入场微动效（只动 transform / opacity，不动宽高）
  const prevFormRef = useRef(form);
  useEffect(() => {
    if (prevFormRef.current === form) return;
    prevFormRef.current = form;
    setMorphSeq((n) => n + 1);
  }, [form]);

  /**
   * 可编辑文字的点击防护：
   * 1) 阻止冒泡，避免第一次点击就选中节点并打开属性抽屉（抽屉会盖住右列 / 小屏卡片，导致第二次点击落空）；
   * 2) 记录同一目标的快速连续点击，即使浏览器没有补发 dblclick（如部分自动化连续鼠标点击），
   *    第二次点击也能直接进入原地编辑；原生 dblclick 触发时由 editingRef 去重。
   */
  function handleEditableClick(event, key, begin) {
    if (isPanModeRef.current) return;
    // Shift / Cmd(Ctrl) 修饰点选交给节点统一加选/反选，不拦冒泡也不进入编辑
    if (event && (event.shiftKey || event.metaKey || event.ctrlKey)) return;
    // 多选批量态下不进入单卡原地编辑，也不拦截冒泡（点击交给节点选择逻辑）
    if (isMultiSelectedRef.current) return;
    event.stopPropagation();
    const now = Date.now();
    const last = lastEditableClickRef.current;
    if (last.key === key && now - last.at <= 400) {
      lastEditableClickRef.current = { key: null, at: 0 };
      begin(event);
    } else {
      lastEditableClickRef.current = { key, at: now };
    }
  }

  /** 点击富文本 DOM 时不再做不准确的字符偏移定位，平滑聚焦到末尾；纯单行文本仍按点击位置落光标 */
  function caretFromClick(target, sourceText, event) {
    if (!event || !target) return null;
    if (!sourceText) return 0;
    if (typeof target.querySelector === 'function' && target.querySelector('[data-card-md]')) return null;
    return getTextOffsetFromPoint(target, event.clientX, event.clientY);
  }

  function resetSelection() {
    pendingSelectionRef.current = null;
    setSelection({ start: 0, end: 0 });
  }

  function syncSelection(el) {
    if (!el) return;
    const start = typeof el.selectionStart === 'number' ? el.selectionStart : 0;
    const end = typeof el.selectionEnd === 'number' ? el.selectionEnd : start;
    setSelection((prev) => (prev.start === start && prev.end === end ? prev : { start, end }));
  }

  function beginEdit(field, event) {
    if (isPanModeRef.current || isMultiSelectedRef.current) return;
    if (event) {
      event.stopPropagation();
      event.preventDefault?.();
    }
    if (editingRef.current) return;
    const sourceText = field === 'title' ? title : detail;
    const target = event?.currentTarget;
    pendingCaretRef.current = caretFromClick(target, sourceText, event);
    editingRef.current = { field };
    composingRef.current = false;
    resetSelection();
    setDraft(field === 'title' ? title : detail);
    setPointEdit(null);
    setCompareEdit(null);
    setEditing(field);
    onStartEdit?.();
  }

  function finishEdit(commit) {
    const field = editingRef.current?.field;
    if (!field || field === 'point' || field === 'compare') return;
    const prev = field === 'title' ? title : detail;
    let next;
    if (field === 'title') {
      next = singleLineText(draft).trim();
      if (!next) next = prev; // 标题不允许清空，空值自动还原
    } else {
      next = normalizeDetailText(draft);
    }
    editingRef.current = null;
    composingRef.current = false;
    pendingCaretRef.current = null;
    resetSelection();
    setEditing(null);
    setPointEdit(null);
    setCompareEdit(null);
    onEndEdit?.();
    if (commit && next !== prev) {
      onCommitField?.(id, field, next, { coalesce: false });
    }
  }

  // 编辑态应用行内 / 行级格式（按钮与快捷键共用）
  function applyFormat(kind) {
    const el = inputRef.current;
    if (!el) return;
    const value = String(draft ?? '');
    const start = typeof el.selectionStart === 'number' ? el.selectionStart : value.length;
    const end = typeof el.selectionEnd === 'number' ? el.selectionEnd : start;
    const isLineFormat = kind === 'heading' || kind === 'list' || kind === 'quote';
    const result = isLineFormat
      ? toggleLineFormat(value, start, end, kind)
      : toggleInlineFormat(value, start, end, kind);
    if (result.value === value && result.start === start && result.end === end) return;
    pendingSelectionRef.current = { start: result.start, end: result.end };
    setDraft(result.value);
  }

  /** 编辑快捷键：⌘/Ctrl+B 加粗、I 斜体、E 行内代码、Shift+H 高亮、Shift+X 删除线 */
  function handleFormatShortcut(e, field) {
    const mod = e.metaKey || e.ctrlKey;
    if (!mod || e.altKey) return false;
    if (field !== 'detail' && field !== 'point' && field !== 'compare') return false;
    const key = String(e.key || '').toLowerCase();
    let kind = null;
    if (!e.shiftKey) {
      if (key === 'b') kind = 'bold';
      else if (key === 'i') kind = 'italic';
      else if (key === 'e') kind = 'code';
    } else {
      if (key === 'h') kind = 'highlight';
      else if (key === 'x') kind = 'strike';
    }
    if (!kind) return false;
    e.preventDefault();
    e.stopPropagation();
    applyFormat(kind);
    return true;
  }

  function handleKeyDown(e) {
    e.stopPropagation();
    if (isImeComposing(e) || composingRef.current) return; // 中文输入法选词回车不提交
    const field = editingRef.current?.field;
    if (field === 'title' && e.key === 'Tab' && !e.shiftKey && !compareCols?.hasExplicitTitles) {
      e.preventDefault();
      finishEdit(true);
      beginEdit('detail');
      return;
    }
    if (field !== 'title' && handleFormatShortcut(e, field)) return;
    if (e.key === 'Enter') {
      // Shift+Enter 在简介里插入换行；普通 Enter 提交保存
      if (field !== 'title' && e.shiftKey) {
        requestAnimationFrame(() => {
          if (inputRef.current) syncSelection(inputRef.current);
          updateNodeInternals(id);
        });
        return;
      }
      e.preventDefault();
      finishEdit(true);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      finishEdit(false);
    }
  }

  function handleBlur() {
    if (!editingRef.current) return;
    if (editingRef.current.field === 'point' || editingRef.current.field === 'compare') return;
    finishEdit(true);
  }

  // ---------- 任务勾选框（乐观切换完成态，不打开抽屉、不拖卡） ----------
  function handleToggleTask(event) {
    if (isPanModeRef.current || isMultiSelectedRef.current) return;
    if (event && (event.shiftKey || event.metaKey || event.ctrlKey)) return;
    if (event) {
      event.stopPropagation();
      event.preventDefault?.();
    }
    onToggleTaskDone?.(id);
  }

  function stopControlEvent(event) {
    event.stopPropagation();
  }

  // ---------- 要点 / 细节 / 追问 逐条编辑 ----------
  function commitDetails(next) {
    onCommitField?.(id, 'details', next, { coalesce: false });
  }

  function isEditingRow(row) {
    const ref = editingRef.current;
    if (!ref || ref.field !== 'point') return false;
    if (ref.isNew) return Boolean(row.isNew && ref.insertAt === row.insertAt);
    return !row.isNew && ref.index === row.index;
  }

  function startPointSession(session, draftValue) {
    editingRef.current = { field: 'point', ...session };
    composingRef.current = false;
    resetSelection();
    setDraft(draftValue);
    setCompareEdit(null);
    setPointEdit(session);
    setEditing('point');
  }

  function stopPointEdit() {
    if (!editingRef.current || editingRef.current.field !== 'point') return;
    editingRef.current = null;
    composingRef.current = false;
    pendingCaretRef.current = null;
    resetSelection();
    setEditing(null);
    setPointEdit(null);
    onEndEdit?.();
  }

  function beginPointEdit(index, event) {
    if (isPanModeRef.current || isMultiSelectedRef.current) return;
    if (event) {
      event.stopPropagation();
      event.preventDefault?.();
    }
    if (editingRef.current) return;
    const { text: sourceText, kind, prefix } = pointParts(form, String(details[index] ?? ''));
    const target = event?.currentTarget;
    pendingCaretRef.current = caretFromClick(target, sourceText, event);
    onStartEdit?.();
    startPointSession({ index, insertAt: null, isNew: false, kind, prefix }, sourceText);
  }

  function openNewPoint(insertAt, event, kind = 'plain') {
    if (isPanModeRef.current || isMultiSelectedRef.current) return;
    if (event) {
      event.stopPropagation();
      event.preventDefault?.();
    }
    if (editingRef.current) return;
    pendingCaretRef.current = null;
    onStartEdit?.();
    startPointSession({ index: null, insertAt, isNew: true, kind }, '');
  }

  function submitPoint(commit, { advance = false } = {}) {
    if (isPanModeRef.current) {
      stopPointEdit();
      return;
    }
    const ref = editingRef.current;
    if (!ref || ref.field !== 'point') return;
    const base = Array.isArray(details) ? details : [];
    const text = normalizeDetailText(draft);
    const prefix = ref.prefix ?? (ref.kind === 'answer' ? '结论: ' : ref.kind === 'task' ? '[ ] ' : '');
    const next = text ? prefix + text : '';
    if (ref.kind === 'answer') advance = false;
    const horizontal = form === 'points' && displayLayout === 'horizontal';
    const nonEmptyCount = base.filter((d) => String(d ?? '').trim()).length;

    if (!ref.isNew) {
      const idx = ref.index;
      const prev = String(base[idx] ?? '').trim();
      if (!next) {
        // 空内容提交：删除该条
        if (commit) {
          const filtered = base.filter((_, i) => i !== idx);
          if (filtered.length !== base.length) commitDetails(filtered);
        }
        stopPointEdit();
        return;
      }
      if (commit && next !== prev) {
        const updated = base.map((d, i) => (i === idx ? next : d));
        commitDetails(updated);
      }
      if (commit && advance && (!horizontal || nonEmptyCount < 3)) {
        // 光标留在其后新增的空白要点上继续编辑（提交前是虚拟行，不写入空要点）
        pendingCaretRef.current = null;
        startPointSession({ index: null, insertAt: idx + 1, isNew: true, kind: ref.kind }, '');
        return;
      }
      stopPointEdit();
      return;
    }

    // 新增的虚拟要点
    if (!next) {
      stopPointEdit();
      return;
    }
    if (!commit) {
      stopPointEdit();
      return;
    }
    const at = Math.max(0, Math.min(ref.insertAt ?? base.length, base.length));
    const inserted = [...base.slice(0, at), next, ...base.slice(at)];
    commitDetails(inserted);
    if (advance && (!horizontal || nonEmptyCount + 1 < 3)) {
      pendingCaretRef.current = null;
      startPointSession({ index: null, insertAt: at + 1, isNew: true, kind: ref.kind }, '');
      return;
    }
    stopPointEdit();
  }

  function handlePointKeyDown(e, row) {
    e.stopPropagation();
    if (isImeComposing(e) || composingRef.current) return;
    if (!isEditingRow(row)) return;
    if (handleFormatShortcut(e, 'point')) return;
    if (e.key === 'Enter') {
      if (e.shiftKey) {
        requestAnimationFrame(() => {
          if (inputRef.current) syncSelection(inputRef.current);
          updateNodeInternals(id);
        });
        return;
      }
      e.preventDefault();
      submitPoint(true, { advance: true });
    } else if (e.key === 'Escape') {
      e.preventDefault();
      stopPointEdit();
    }
  }

  function handlePointBlur(row) {
    if (!isEditingRow(row)) return;
    submitPoint(true, { advance: false });
  }

  function handleDeletePoint(row, event) {
    if (event) {
      event.stopPropagation();
      event.preventDefault?.();
    }
    if (isPanModeRef.current) return;
    if (row.isNew) {
      if (isEditingRow(row)) stopPointEdit();
      return;
    }
    const base = Array.isArray(details) ? details : [];
    const wasEditing =
      editingRef.current?.field === 'point' &&
      !editingRef.current?.isNew &&
      editingRef.current?.index === row.index;
    if (wasEditing) stopPointEdit();
    const next = base.filter((_, i) => i !== row.index);
    if (next.length !== base.length) commitDetails(next);
  }

  function handleAddPoint(event) {
    if (isPanModeRef.current || isMultiSelectedRef.current) return;
    if (event) {
      event.stopPropagation();
      event.preventDefault?.();
    }
    if (editingRef.current) return;
    const base = Array.isArray(details) ? details : [];
    openNewPoint(base.length);
  }

  // ---------- 对照卡双栏逐条编辑 ----------
  function isEditingCompareRow(row) {
    const ref = editingRef.current;
    if (!ref || ref.field !== 'compare') return false;
    if (ref.side !== row.side) return false;
    if (ref.isNew) return Boolean(row.isNew && ref.insertAt === row.insertAt);
    return !row.isNew && ref.index === row.index;
  }

  function startCompareSession(session, draftValue) {
    editingRef.current = { field: 'compare', ...session };
    composingRef.current = false;
    resetSelection();
    setDraft(draftValue);
    setPointEdit(null);
    setCompareEdit(session);
    setEditing('compare');
  }

  function stopCompareEdit() {
    if (!editingRef.current || editingRef.current.field !== 'compare') return;
    editingRef.current = null;
    composingRef.current = false;
    pendingCaretRef.current = null;
    resetSelection();
    setEditing(null);
    setCompareEdit(null);
    onEndEdit?.();
  }

  function beginCompareEdit(side, index, event) {
    if (isPanModeRef.current || isMultiSelectedRef.current) return;
    if (event) {
      event.stopPropagation();
      event.preventDefault?.();
    }
    if (editingRef.current) return;
    const cols = info.compare || { left: [], right: [] };
    const value = String(cols[side]?.[index] ?? '');
    const target = event?.currentTarget;
    pendingCaretRef.current = caretFromClick(target, value, event);
    onStartEdit?.();
    startCompareSession({ side, index, insertAt: null, isNew: false }, value);
  }

  function openNewCompareItem(side, insertAt, event) {
    if (isPanModeRef.current || isMultiSelectedRef.current) return;
    if (event) {
      event.stopPropagation();
      event.preventDefault?.();
    }
    if (editingRef.current) return;
    const cols = info.compare || { left: [], right: [] };
    const base = Array.isArray(cols[side]) ? cols[side] : [];
    const at = insertAt === null || insertAt === undefined ? base.length : insertAt;
    pendingCaretRef.current = null;
    onStartEdit?.();
    startCompareSession({ side, index: null, insertAt: at, isNew: true }, '');
  }

  function submitCompareItem(commit, { advance = false } = {}) {
    if (isPanModeRef.current) {
      stopCompareEdit();
      return;
    }
    const ref = editingRef.current;
    if (!ref || ref.field !== 'compare') return;
    const side = ref.side;
    const next = normalizeDetailText(draft);
    const cols = info.compare || { left: [], right: [] };
    const base = Array.isArray(cols[side]) ? cols[side] : [];

    if (!ref.isNew) {
      const idx = ref.index;
      const prev = String(base[idx] ?? '').trim();
      if (!next) {
        if (commit && idx >= 0 && idx < base.length) onRemoveCompareItem?.(id, side, idx);
        stopCompareEdit();
        return;
      }
      if (commit && next !== prev) onUpdateCompareItem?.(id, side, idx, next);
      if (commit && advance) {
        // 光标留在同栏其后新增的空白条目上继续编辑（提交前是虚拟行，不落盘）
        pendingCaretRef.current = null;
        startCompareSession({ side, index: null, insertAt: idx + 1, isNew: true }, '');
        return;
      }
      stopCompareEdit();
      return;
    }

    // 新增虚拟条目
    if (!next || !commit) {
      stopCompareEdit();
      return;
    }
    const at = Math.max(0, Math.min(ref.insertAt ?? base.length, base.length));
    onAddCompareItem?.(id, side, next, at);
    if (advance) {
      pendingCaretRef.current = null;
      startCompareSession({ side, index: null, insertAt: at + 1, isNew: true }, '');
      return;
    }
    stopCompareEdit();
  }

  function handleCompareKeyDown(e, row) {
    e.stopPropagation();
    if (isImeComposing(e) || composingRef.current) return;
    if (!isEditingCompareRow(row)) return;
    if (handleFormatShortcut(e, 'compare')) return;
    if (e.key === 'Enter') {
      if (e.shiftKey) {
        requestAnimationFrame(() => {
          if (inputRef.current) syncSelection(inputRef.current);
          updateNodeInternals(id);
        });
        return;
      }
      e.preventDefault();
      submitCompareItem(true, { advance: true });
    } else if (e.key === 'Escape') {
      e.preventDefault();
      stopCompareEdit();
    }
  }

  function handleCompareBlur(row) {
    if (!isEditingCompareRow(row)) return;
    submitCompareItem(true, { advance: false });
  }

  function handleDeleteCompareItem(side, index, event) {
    if (event) {
      event.stopPropagation();
      event.preventDefault?.();
    }
    if (isPanModeRef.current) return;
    const wasEditing =
      editingRef.current?.field === 'compare' &&
      !editingRef.current?.isNew &&
      editingRef.current?.side === side &&
      editingRef.current?.index === index;
    if (wasEditing) stopCompareEdit();
    onRemoveCompareItem?.(id, side, index);
  }

  const shownTitle = title || '未命名节点';
  const shownTags = visibleTags.slice(0, 3);
  const extraTags = visibleTags.length - shownTags.length;
  const canFormatField = editing === 'detail' || editing === 'point' || editing === 'compare';
  const toolbarOpen = canFormatField && selection.end > selection.start && !isPanMode;
  const formatState = useMemo(
    () => (toolbarOpen ? getSelectionFormatState(draft, selection.start, selection.end) : {}),
    [toolbarOpen, draft, selection.start, selection.end],
  );

  function renderTitle() {
    if (editing === 'title') {
      return (
        <AutoGrowTextarea
          ref={inputRef}
          className={`node-inline-input node-title-input ${dragClass}`.trim()}
          rows={1}
          value={draft}
          aria-label="编辑卡片标题"
          placeholder="输入卡片标题"
          onChange={(e) => setDraft(singleLineText(e.target.value))}
          onCompositionStart={() => {
            composingRef.current = true;
          }}
          onCompositionEnd={(e) => {
            composingRef.current = false;
            setDraft(singleLineText(e.currentTarget.value));
          }}
          onKeyDown={handleKeyDown}
          onBlur={handleBlur}
          onMouseDown={(e) => e.stopPropagation()}
          onClick={(e) => e.stopPropagation()}
          onDoubleClick={(e) => e.stopPropagation()}
        />
      );
    }
    return (
      <h3
        className="node-title"
        onClick={(e) => handleEditableClick(e, 'title', (ev) => beginEdit('title', ev))}
        onDoubleClick={(e) => beginEdit('title', e)}
      >
        {shownTitle}
      </h3>
    );
  }

  function renderDesc() {
    if (compareCols?.hasExplicitTitles) return null;
    if (!detailText && editing !== 'detail') {
      if ((!isSelected && editing !== 'title') || isMultiSelected || isPanMode) return null;
      return (
        <button type="button" className="card-action add-intro nodrag nopan"
          onMouseDown={e => { e.preventDefault(); e.stopPropagation(); }}
          onClick={e => {
            if (editingRef.current?.field === 'title') finishEdit(true);
            beginEdit('detail', e);
          }}>
          <PlusIcon size={12} />一句话简介
        </button>
      );
    }

    if (editing === 'detail') {
      return (
        <AutoGrowTextarea
          ref={inputRef}
          className={`node-inline-input node-desc-input ${dragClass}`.trim()}
          rows={1}
          value={draft}
          aria-label={form === 'compare' ? '编辑对照卡简介' : '编辑卡片简介'}
          placeholder="一句话说明这张卡片要做什么"
          onChange={(e) => {
            setDraft(multilineText(e.target.value));
            syncSelection(e.currentTarget);
          }}
          onCompositionStart={() => {
            composingRef.current = true;
          }}
          onCompositionEnd={(e) => {
            composingRef.current = false;
            setDraft(multilineText(e.currentTarget.value));
          }}
          onSelect={(e) => syncSelection(e.currentTarget)}
          onKeyUp={(e) => syncSelection(e.currentTarget)}
          onMouseUp={(e) => syncSelection(e.currentTarget)}
          onKeyDown={handleKeyDown}
          onBlur={handleBlur}
          onMouseDown={(e) => e.stopPropagation()}
          onClick={(e) => e.stopPropagation()}
          onDoubleClick={(e) => e.stopPropagation()}
        />
      );
    }
    return (
      <div
        className={`node-desc ${dragClass}`.trim()}
        onClick={(e) => handleEditableClick(e, 'detail', (ev) => beginEdit('detail', ev))}
        onDoubleClick={(e) => beginEdit('detail', e)}
      >
        <CardRichText text={detail} />
      </div>
    );
  }

  function renderPointRow(row) {
    const rowEditing = editing === 'point' && isEditingRow(row);
    const isAnswer = row.kind === 'answer';
    const isCheck = row.kind === 'task';
    const pointUnit = isAnswer ? '结论' : isCheck ? '子任务' : form === 'points' ? '要点' : form === 'question' ? '追问' : '细节';
    const numberText = form === 'question' ? `Q${row.number}` : String(row.number).padStart(2, '0');
    function changeTask(e, convert) {
      e.stopPropagation();
      const value = convert && isCheck ? row.text : formatSubtask(row.text, isCheck && !row.done);
      commitDetails(details.map((d, i) => i === row.index ? value : d));
    }
    return (
      <li key={row.key} className={`node-point${isAnswer ? ' is-answer' : ''}`.trim()}>
        {form === 'task' && !rowEditing ? (
          <button type="button" className={`node-point-no task-item ${dragClass}`}
            disabled={isPanMode || isMultiSelected}
            role={isCheck ? 'checkbox' : undefined} aria-checked={isCheck ? row.done : undefined}
            aria-label={isCheck ? `子任务 ${row.text}` : `将第 ${row.number} 条转为子任务`}
            title={isCheck ? '切换子任务完成状态' : '转为子任务'}
            onClick={e => changeTask(e, false)}>
            {isCheck ? (row.done ? '☑' : '☐') : numberText}
          </button>
        ) : isAnswer ? (
          <span className="node-point-no node-point-no--answer" aria-hidden="true">
            <span className="node-answer-dot" />
          </span>
        ) : (
          <span className="node-point-no">{numberText}</span>
        )}
        {rowEditing ? (
          <AutoGrowTextarea
            ref={inputRef}
            className={`node-point-input ${dragClass}`.trim()}
            rows={1}
            value={draft}
            aria-label={`编辑第 ${row.number} 条${pointUnit}`}
            placeholder={
              form === 'points'
                ? '输入要点，回车继续下一条'
                : isAnswer ? '写下结论' : form === 'question'
                  ? '输入追问或线索，回车继续下一条'
                  : `输入${pointUnit}，回车继续下一条`
            }
            onChange={(e) => {
              setDraft(multilineText(e.target.value));
              syncSelection(e.currentTarget);
            }}
            onCompositionStart={() => {
              composingRef.current = true;
            }}
            onCompositionEnd={(e) => {
              composingRef.current = false;
              setDraft(multilineText(e.currentTarget.value));
            }}
            onSelect={(e) => syncSelection(e.currentTarget)}
            onKeyUp={(e) => syncSelection(e.currentTarget)}
            onMouseUp={(e) => syncSelection(e.currentTarget)}
            onKeyDown={(e) => handlePointKeyDown(e, row)}
            onBlur={() => handlePointBlur(row)}
            onMouseDown={(e) => e.stopPropagation()}
            onClick={(e) => e.stopPropagation()}
            onDoubleClick={(e) => e.stopPropagation()}
          />
        ) : (
          <div
            className={`node-point-text ${dragClass}`.trim()}
            onClick={(e) => handleEditableClick(e, `point:${row.index}`, (ev) => beginPointEdit(row.index, ev))}
            onDoubleClick={(e) => beginPointEdit(row.index, e)}
          >
            <CardRichText text={row.text} />
          </div>
        )}
        {isCheck && !rowEditing && (
          <button type="button" className={`card-action task-plain ${dragClass}`}
            disabled={isPanMode || isMultiSelected} title="转为普通说明" aria-label={`将第 ${row.number} 条转为普通说明`}
            onMouseDown={(e) => e.stopPropagation()}
            onClick={e => changeTask(e, true)}>≡</button>
        )}
        {!rowEditing && (
          <button
            type="button"
            className={`node-point-del ${dragClass}`.trim()}
            title={row.isNew ? '取消新增' : `删除这条${pointUnit}`}
            aria-label={row.isNew ? `取消第 ${row.number} 条${pointUnit}` : `删除第 ${row.number} 条${pointUnit}`}
            disabled={isPanMode}
            tabIndex={isPanMode ? -1 : undefined}
            onMouseDown={(e) => e.stopPropagation()}
            onClick={(e) => handleDeletePoint(row, e)}
            onDoubleClick={(e) => e.stopPropagation()}
          >
            <CloseIcon size={11} />
          </button>
        )}
      </li>
    );
  }

  function renderPoints() {
    const hasRows = pointRows.length > 0;
    const answerAt = pointRows.findIndex(row => row.kind === 'answer');
    const horizontal = form === 'points' && displayLayout === 'horizontal';
    const canAct = !isPanMode && !isMultiSelected;
    const showDetailAdd = (form === 'general' || form === 'decision') && canAct && (isSelected || editing === 'title' || editing === 'detail' || editing === 'point');
    if (!hasRows && !showDetailAdd && !['points', 'question', 'task'].includes(form)) return null;
    return (
      <>
        {answerAt >= 0 ? (
          <div className="node-points is-vertical question-sections">
            {answerAt > 0 && <ol>{pointRows.slice(0, answerAt).map(renderPointRow)}</ol>}
            <div className="card-meta answer-heading">结论</div>
            <ol>{pointRows.slice(answerAt).map(renderPointRow)}</ol>
          </div>
        ) : columnCount > 1 ? (
          <div className="node-points is-vertical detail-columns" style={{ '--detail-gap': COLUMN_GAP + 'px' }}>
            {columns.starts.map((start, i) => (
              <ol key={i} start={start + 1} className="detail-column">
                {pointRows.slice(start, columns.starts[i + 1]).map(renderPointRow)}
              </ol>
            ))}
          </div>
        ) : hasRows && (
          <ol className={`node-points ${horizontal ? 'is-horizontal' : 'is-vertical'}`}>
            {pointRows.map((row) => renderPointRow(row))}
          </ol>
        )}
        {showDetailAdd && (
          <button type="button" className={`card-action add-detail ${dragClass}`}
            onMouseDown={e => { e.preventDefault(); e.stopPropagation(); }}
            onClick={e => {
              if (editingRef.current?.field === 'title' || editingRef.current?.field === 'detail') finishEdit(true);
              openNewPoint(details.length, e, 'plain');
            }}>
            <PlusIcon size={12} />细节
          </button>
        )}
        {form === 'task' && (
          <div className="card-actions">
            <div className="card-action-group">
              <button type="button" className={`card-action task-add-detail ${dragClass}`} disabled={!canAct}
                onMouseDown={e => { e.preventDefault(); e.stopPropagation(); }}
                onClick={e => openNewPoint(details.length, e, 'plain')}><PlusIcon size={12} />细节</button>
              <button type="button" className={`card-action task-add-sub ${dragClass}`} disabled={!canAct}
                onMouseDown={e => { e.preventDefault(); e.stopPropagation(); }}
                onClick={e => openNewPoint(details.length, e, 'task')}><PlusIcon size={12} />子任务</button>
            </div>
            {info.progress && <span className="card-meta task-count">{info.progress.done} / {info.progress.total}</span>}
          </div>
        )}
        {form === 'question' && (
          <div className="card-actions">
            <button type="button" className={`card-action ${dragClass}`} disabled={!canAct}
              onMouseDown={e => { e.preventDefault(); e.stopPropagation(); }}
              onClick={e => openNewPoint(details.length, e, 'answer')}><PlusIcon size={12} />结论</button>
            <button type="button" className={`card-action card-meta solved-toggle ${dragClass}`}
              aria-pressed={info.solved} disabled={!canAct} onClick={e => {
                e.stopPropagation();
                onCommitField(id, 'tags', setSolved(tags, !info.solved), { coalesce: false });
              }}>{info.solved ? '✓ 已解' : '待解'}</button>
          </div>
        )}
        {form === 'points' && (
          <button
            type="button"
            className={`node-point-add ${dragClass}`.trim()}
            title="在末尾新增一条要点"
            disabled={isPanMode}
            tabIndex={isPanMode ? -1 : undefined}
            onMouseDown={(e) => e.stopPropagation()}
            onClick={handleAddPoint}
            onDoubleClick={(e) => e.stopPropagation()}
          >
            <PlusIcon size={11} />
            <span>添加要点</span>
          </button>
        )}
      </>
    );
  }

  function renderCompareItem(row, sideLabel) {
    const rowEditing = editing === 'compare' && isEditingCompareRow(row);
    return (
      <li key={row.key} className="node-point node-compare-item">
        {rowEditing ? (
          <AutoGrowTextarea
            ref={inputRef}
            className={`node-point-input ${dragClass}`.trim()}
            rows={1}
            value={draft}
            aria-label={`编辑${sideLabel}第 ${row.number} 条`}
            placeholder={`输入内容，回车继续下一条`}
            onChange={(e) => {
              setDraft(multilineText(e.target.value));
              syncSelection(e.currentTarget);
            }}
            onCompositionStart={() => {
              composingRef.current = true;
            }}
            onCompositionEnd={(e) => {
              composingRef.current = false;
              setDraft(multilineText(e.currentTarget.value));
            }}
            onSelect={(e) => syncSelection(e.currentTarget)}
            onKeyUp={(e) => syncSelection(e.currentTarget)}
            onMouseUp={(e) => syncSelection(e.currentTarget)}
            onKeyDown={(e) => handleCompareKeyDown(e, row)}
            onBlur={() => handleCompareBlur(row)}
            onMouseDown={(e) => e.stopPropagation()}
            onClick={(e) => e.stopPropagation()}
            onDoubleClick={(e) => e.stopPropagation()}
          />
        ) : (
          <div
            className={`node-point-text ${dragClass}`.trim()}
            onClick={(e) =>
              handleEditableClick(e, `compare:${row.side}:${row.index}`, (ev) => beginCompareEdit(row.side, row.index, ev))
            }
            onDoubleClick={(e) => beginCompareEdit(row.side, row.index, e)}
          >
            <CardRichText text={row.text} />
          </div>
        )}
        {!rowEditing && (
          <button
            type="button"
            className={`node-point-del node-compare-del ${dragClass}`.trim()}
            title={row.isNew ? '取消新增' : `删除${sideLabel}这条内容`}
            aria-label={row.isNew ? `取消${sideLabel}第 ${row.number} 条` : `删除${sideLabel}第 ${row.number} 条`}
            disabled={isPanMode}
            tabIndex={isPanMode ? -1 : undefined}
            onMouseDown={(e) => e.stopPropagation()}
            onClick={(e) => handleDeleteCompareItem(row.side, row.index, e)}
            onDoubleClick={(e) => e.stopPropagation()}
          >
            <CloseIcon size={11} />
          </button>
        )}
      </li>
    );
  }

  function renderCompare() {
    const cols = compareCols || { left: [], right: [], leftTitle: '左栏', rightTitle: '右栏' };
    const sides = [
      { key: 'left', label: '左栏', title: cols.leftTitle || '左栏' },
      { key: 'right', label: '右栏', title: cols.rightTitle || '右栏' },
    ];
    return (
      <div className="node-compare-cols">
        {sides.map(({ key, label, title: colTitle }) => (
          <div key={key} className={`node-compare-col is-${key}`} data-side={key}>
            <div className="node-compare-col-head">
              <span className="node-compare-head" title={`${label}栏头：${colTitle}`}>
                {colTitle}
              </span>
            </div>
            <ol className="node-compare-list">
              {compareRows[key].map((row) => renderCompareItem(row, label))}
            </ol>
            <button
              type="button"
              className={`node-compare-add ${dragClass}`.trim()}
              title={`向${colTitle}添加一条`}
              aria-label={`向${colTitle}添加一条`}
              disabled={isPanMode}
              tabIndex={isPanMode ? -1 : undefined}
              onMouseDown={(e) => e.stopPropagation()}
              onClick={(e) => openNewCompareItem(key, null, e)}
              onDoubleClick={(e) => e.stopPropagation()}
            >
              <PlusIcon size={11} />
              <span>添一条</span>
            </button>
          </div>
        ))}
      </div>
    );
  }

  function renderBadge() {
    if (form === 'general') return null;
    if (form === 'task') {
      return (
        <span className="node-type-badge node-type-badge--task">
          <TaskCardIcon size={11} />
          <span>任务</span>
        </span>
      );
    }
    if (form === 'decision') {
      return (
        <span className="node-type-badge node-type-badge--decision">
          <DecisionCardIcon size={11} />
          <span>判断</span>
        </span>
      );
    }
    if (form === 'question') {
      return (
        <span className="node-type-badge node-type-badge--question">
          <QuestionCardIcon size={11} />
          <span>问题</span>
        </span>
      );
    }
    if (form === 'points') {
      return (
        <span
          className="node-type-badge node-type-badge--points"
          title={info.horizontalFallback ? '标记为横排，当前按纵列显示：超出横排限制' : '列表卡'}
        >
          <ListCardIcon size={11} />
          <span>列表</span>
        </span>
      );
    }
    return (
      <span className="node-type-badge node-type-badge--compare">
        <CompareCardIcon size={11} />
        <span>对照</span>
      </span>
    );
  }

  return (
    <article
      ref={cardRef}
      style={columnCount > 1 ? { width: columns.width } : undefined}
      data-columns={columnCount}
      className={[
        'node-card',
        info.compact ? 'node-card--idea' : `node-card--${form}`,
        form === 'points' ? `node-card--points-${displayLayout}` : '',
        isSelected ? 'selected' : '',
        isMultiSelected ? 'multi-selected is-multi-selected' : '',
        isSynced ? 'is-synced' : '',
        isMenuOpen ? 'is-menu-open' : '',
        editing ? 'is-editing' : '',
        form === 'task' && info.taskDone ? 'is-task-done' : '',
        isPanMode ? 'is-pan-locked' : '',
      ]
        .filter(Boolean)
        .join(' ')}
      data-node-id={id}
      data-multi-selected={isMultiSelected ? 'true' : undefined}
      data-card-form={form}
      data-card-color={info.color || undefined}
      data-points-layout={form === 'points' ? displayLayout : undefined}
      data-task-done={form === 'task' ? String(Boolean(info.taskDone)) : undefined}
      onPointerEnter={(e) => {
        if (e.pointerType === 'touch') return;
        if (editingRef.current || isPanModeRef.current) return;
        onNodeHoverChange?.(id, true);
      }}
      onPointerLeave={(e) => {
        if (e.pointerType === 'touch') return;
        onNodeHoverChange?.(id, false);
      }}
    >
      <Handle
        type="target"
        id="in"
        position={layoutDir === 'TB' ? Position.Top : Position.Left}
        className="port port-in"
        isConnectableStart={false}
        aria-label={`把连线接到卡片 ${id}`}
      />
      <Handle
        type="source"
        id="out"
        position={layoutDir === 'TB' ? Position.Bottom : Position.Right}
        className="port port-out"
        aria-label={`从卡片 ${id} 拖出连线`}
      />

      <div
        key={morphSeq}
        className={`node-body${morphSeq > 0 ? ' card-morph-in' : ''}`}
        data-morph-seq={morphSeq}
      >
        <div className="node-head">
          <span className="node-id" title={`卡片编号：${id}`}>
            {id}
          </span>
          <span className="node-head-right">
            {form === 'question' && (
              <button
                type="button"
                className={`node-question-add ${dragClass}`.trim()}
                title="补充一条追问 / 线索 / 已定方向"
                aria-label="补充追问"
                disabled={isPanMode}
                tabIndex={isPanMode ? -1 : undefined}
                onMouseDown={(e) => e.stopPropagation()}
                onPointerDown={(e) => e.stopPropagation()}
                onClick={handleAddPoint}
                onDoubleClick={(e) => e.stopPropagation()}
              >
                <PlusIcon size={10} />
                <span>补充追问</span>
              </button>
            )}
            {renderBadge()}
          </span>
        </div>

        {form === 'task' ? (
          <div className="node-task-row">
            <button
              type="button"
              className={`task-check ${info.taskDone ? 'is-done' : ''} ${checkPop ? 'is-popping' : ''} ${dragClass}`.trim()}
              role="checkbox"
              aria-checked={Boolean(info.taskDone)}
              aria-label={
                info.taskDone
                  ? `任务已完成：${shownTitle}，点击恢复为未完成`
                  : `任务未完成：${shownTitle}，点击标记为已完成`
              }
              title={info.taskDone ? '已完成 · 点击恢复未完成' : '未完成 · 点击标记完成'}
              disabled={isPanMode}
              tabIndex={isPanMode ? -1 : undefined}
              onMouseDown={(e) => e.stopPropagation()}
              onPointerDown={(e) => e.stopPropagation()}
              onClick={handleToggleTask}
              onDoubleClick={(e) => e.stopPropagation()}
            >
              <svg className="task-check-mark" viewBox="0 0 16 16" aria-hidden="true" focusable="false">
                <path d="M3.6 8.4 6.6 11.2 12.4 4.8" />
              </svg>
            </button>
            {renderTitle()}
          </div>
        ) : form === 'question' ? (
          <div className="node-question-titlewrap">
            <QuestionCardIcon size={15} className="node-question-mark" />
            {renderTitle()}
          </div>
        ) : (
          renderTitle()
        )}

        {renderDesc()}

        {form === 'compare' ? renderCompare() : renderPoints()}
        {form === 'decision' && <DecisionBranches id={id} data={data} />}

        {(shownTags.length > 0 || extraTags > 0) && (
          <div className="node-tags">
            {shownTags.map((tag) => (
              <span key={tag} className={`node-tag ${tagTone(tag)}`.trim()}>
                {tag}
              </span>
            ))}
            {extraTags > 0 && (
              <span className="node-tag node-tag-more" title={visibleTags.slice(3).join('、')}>
                +{extraTags}
              </span>
            )}
          </div>
        )}
      </div>

      <div className={`node-quick ${isPanMode || isMultiSelected ? '' : 'nodrag nopan'}`.trim()}>
        <button
          type="button"
          className="quick-chip nodrag nopan"
          title="新增下游卡片（鼠标选中后按 Tab；键盘聚焦卡片时 Tab 切换焦点）"
          disabled={isPanMode || isMultiSelected}
          tabIndex={isPanMode || isMultiSelected ? -1 : undefined}
          onMouseDown={(e) => e.stopPropagation()}
          onClick={(e) => {
            e.stopPropagation();
            if (isPanModeRef.current || isMultiSelectedRef.current) return;
            onQuickSerial?.(id);
          }}
          onDoubleClick={(e) => e.stopPropagation()}
        >
          <BranchDownIcon size={12} />
          <span>下游</span>
          <span className="quick-kbd" aria-hidden="true">
            Tab
          </span>
        </button>
        <button
          type="button"
          className="quick-chip nodrag nopan"
          title="新增并列兄弟卡片（鼠标选中后按 Enter，共享上游连线；键盘聚焦卡片时 Enter/空格打开属性）"
          disabled={isPanMode || isMultiSelected}
          tabIndex={isPanMode || isMultiSelected ? -1 : undefined}
          onMouseDown={(e) => e.stopPropagation()}
          onClick={(e) => {
            e.stopPropagation();
            if (isPanModeRef.current || isMultiSelectedRef.current) return;
            onQuickSibling?.(id);
          }}
          onDoubleClick={(e) => e.stopPropagation()}
        >
          <SiblingIcon size={12} />
          <span>并列</span>
          <span className="quick-kbd" aria-hidden="true">
            ↵
          </span>
        </button>
        <button
          ref={moreBtnRef}
          type="button"
          className={`quick-chip quick-chip-more nodrag nopan ${isMenuOpen ? 'is-open' : ''}`.trim()}
          title="更多卡片操作：形态、细节排版、颜色、对照卡与删除"
          aria-haspopup="dialog"
          aria-expanded={Boolean(isMenuOpen)}
          disabled={isPanMode || isMultiSelected}
          tabIndex={isPanMode || isMultiSelected ? -1 : undefined}
          onPointerDown={(e) => e.stopPropagation()}
          onMouseDown={(e) => e.stopPropagation()}
          onClick={(e) => {
            e.stopPropagation();
            if (isPanModeRef.current || isMultiSelectedRef.current || editingRef.current) return;
            onMenuOpenChange?.(id, !isMenuOpen);
          }}
          onDoubleClick={(e) => e.stopPropagation()}
        >
          <MoreIcon size={12} />
          <span>更多</span>
        </button>
      </div>

      <CardMenu
        open={Boolean(isMenuOpen) && !isPanMode && !isMultiSelected && !editing}
        nodeId={id}
        title={title}
        detail={detail}
        details={details}
        tags={tags}
        anchorRef={moreBtnRef}
        onClose={() => onMenuOpenChange?.(id, false)}
        onSetForm={onSetNodeForm}
        onSetColor={onSetNodeColor}
        columnCount={columnCount}
        onSetColumns={onSetNodeColumns}
        onSwapCompare={onSwapCompareColumns}
        onEditCompareHeaders={onEditCompareHeaders}
        onOpenInspector={onOpenInspector}
        onRequestDelete={onRequestDeleteNode}
      />

      <SelectionFormatToolbar
        open={toolbarOpen}
        anchorRef={inputRef}
        state={formatState}
        onFormat={applyFormat}
      />
    </article>
  );
}
