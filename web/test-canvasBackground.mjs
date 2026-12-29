import assert from 'node:assert/strict';
import {
  CANVAS_BG_DEFAULT,
  CANVAS_BG_MODES,
  CANVAS_BG_STORAGE_KEY,
  getCanvasBgConfig,
  normalizeCanvasBg,
  persistCanvasBg,
} from './src/utils/canvasBackground.js';

// 四种模式齐备且命名明确，默认点阵
assert.deepEqual(CANVAS_BG_MODES.map((m) => m.key), ['dots', 'grid', 'cross', 'solid']);
assert.deepEqual(CANVAS_BG_MODES.map((m) => m.label), ['点阵', '细方格', '十字', '纯色']);
assert.equal(CANVAS_BG_DEFAULT, 'dots');
assert.equal(normalizeCanvasBg(null), 'dots');
assert.equal(normalizeCanvasBg('unknown'), 'dots');
assert.equal(normalizeCanvasBg('cross'), 'cross');
assert.equal(getCanvasBgConfig('solid').variant, 'solid');
assert.equal(getCanvasBgConfig('grid').colorVar, '--bg-grid');
assert.equal(getCanvasBgConfig('cross').colorVar, '--bg-cross');

// 本地存储成功写入
const store = new Map();
const okStorage = { setItem: (k, v) => store.set(k, v) };
assert.equal(persistCanvasBg('grid', okStorage), true);
assert.equal(store.get(CANVAS_BG_STORAGE_KEY), 'grid');

// 写入异常（配额/隐私模式）返回 false，由界面回滚并提示
const throwing = {
  setItem() {
    throw new Error('QuotaExceededError');
  },
};
assert.equal(persistCanvasBg('solid', throwing), false);
assert.equal(persistCanvasBg('grid', null), false);

console.log('✓ 画布背景偏好自测全部通过：4 种模式、默认回退、本地写入与失败回滚');
