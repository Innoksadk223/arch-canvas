import { useEffect, useSyncExternalStore } from 'react';

/**
 * 画布底纹偏好：点阵（默认）、细方格、十字、纯色。
 * - 纯函数配置同时驱动 React Flow 底纹、外观面板缩略预览与图片导出，避免三处各写一套。
 * - 本地记忆写入 localStorage；写入失败（隐私模式/配额不足/被禁用）时保持原底纹不变并回传原因，供界面提示回滚。
 * - 模块级 store 用 useSyncExternalStore 订阅，切换即时生效，也能跟随 storage 事件跨标签同步。
 */

export const CANVAS_BG_STORAGE_KEY = 'arch-canvas:canvas-bg';

export const CANVAS_BG_MODES = [
  {
    key: 'dots',
    label: '点阵',
    hint: '默认 · 细点阵纸面',
    variant: 'dots',
    gap: 22,
    size: 1.4,
    lineWidth: 0,
    colorVar: '--bg-dot',
  },
  {
    key: 'grid',
    label: '细方格',
    hint: '轻细方格 · 便于对齐',
    variant: 'lines',
    gap: 16,
    size: 1,
    lineWidth: 0.75,
    colorVar: '--bg-grid',
  },
  {
    key: 'cross',
    label: '十字',
    hint: '十字刻度 · 安静定位',
    variant: 'cross',
    gap: 28,
    size: 5,
    lineWidth: 1,
    colorVar: '--bg-cross',
  },
  {
    key: 'solid',
    label: '纯色',
    hint: '纯色纸面 · 无底纹',
    variant: 'solid',
    gap: 0,
    size: 0,
    lineWidth: 0,
    colorVar: '',
  },
];

export const CANVAS_BG_DEFAULT = 'dots';

const MODE_BY_KEY = new Map(CANVAS_BG_MODES.map((mode) => [mode.key, mode]));

export function normalizeCanvasBg(value) {
  return typeof value === 'string' && MODE_BY_KEY.has(value) ? value : CANVAS_BG_DEFAULT;
}

export function getCanvasBgConfig(key) {
  return MODE_BY_KEY.get(normalizeCanvasBg(key)) || MODE_BY_KEY.get(CANVAS_BG_DEFAULT);
}

/** 把偏好写入给定存储；成功返回 true，任何异常都吞掉并返回 false 由调用方回滚与提示 */
export function persistCanvasBg(mode, storage) {
  if (!storage) return false;
  try {
    storage.setItem(CANVAS_BG_STORAGE_KEY, normalizeCanvasBg(mode));
    return true;
  } catch {
    return false;
  }
}

function readStoredBg() {
  if (typeof window === 'undefined') return CANVAS_BG_DEFAULT;
  try {
    return normalizeCanvasBg(window.localStorage.getItem(CANVAS_BG_STORAGE_KEY));
  } catch {
    return CANVAS_BG_DEFAULT;
  }
}

function applyCanvasBgAttr(mode) {
  if (typeof document === 'undefined') return;
  document.documentElement.dataset.canvasBg = normalizeCanvasBg(mode);
}

let currentBgMode = readStoredBg();
let storageListenerBound = false;
const bgListeners = new Set();

function emitBgChange() {
  for (const listener of bgListeners) listener();
}

function ensureStorageListener() {
  if (storageListenerBound || typeof window === 'undefined') return;
  storageListenerBound = true;
  window.addEventListener('storage', (event) => {
    if (event.key !== CANVAS_BG_STORAGE_KEY) return;
    const next = normalizeCanvasBg(event.newValue);
    if (next === currentBgMode) return;
    currentBgMode = next;
    applyCanvasBgAttr(next);
    emitBgChange();
  });
}

export function getCanvasBgMode() {
  return currentBgMode;
}

/**
 * 切换并持久化画布底纹。
 * @returns {{ ok: boolean, mode: string, message?: string }}
 */
export function setCanvasBg(next) {
  if (typeof next !== 'string' || !MODE_BY_KEY.has(next)) {
    return { ok: false, mode: currentBgMode, message: '未知的背景样式，已保持原背景' };
  }
  if (next === currentBgMode) {
    applyCanvasBgAttr(currentBgMode);
    return { ok: true, mode: currentBgMode };
  }
  const storage = typeof window !== 'undefined' ? window.localStorage : null;
  if (!persistCanvasBg(next, storage)) {
    return { ok: false, mode: currentBgMode, message: '背景偏好未能保存，已恢复原来的背景' };
  }
  currentBgMode = next;
  applyCanvasBgAttr(next);
  emitBgChange();
  return { ok: true, mode: next };
}

// 仅测试用：重置模块内状态
export function __resetCanvasBgForTest(mode = CANVAS_BG_DEFAULT) {
  currentBgMode = normalizeCanvasBg(mode);
}

export function subscribeCanvasBg(listener) {
  ensureStorageListener();
  bgListeners.add(listener);
  return () => bgListeners.delete(listener);
}

export function getCanvasBgSnapshot() {
  return currentBgMode;
}

if (typeof document !== 'undefined') applyCanvasBgAttr(currentBgMode);

/** 供组件订阅的画布底纹 key；Canvas 与外观面板共用同一份状态 */
export function useCanvasBg() {
  const mode = useSyncExternalStore(subscribeCanvasBg, getCanvasBgSnapshot, () => CANVAS_BG_DEFAULT);
  useEffect(() => {
    applyCanvasBgAttr(mode);
  }, [mode]);
  return mode;
}
