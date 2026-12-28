#!/usr/bin/env node
/**
 * 方案偏好纯函数自测：URL hash/query 解析、初始方案选择优先级、死 ID 回退、切换器排序与过滤
 * 运行：node web/test-boardPrefs.mjs
 */
import assert from 'node:assert/strict';
import {
  parseBoardIdFromLocation,
  normalizeUiState,
  pickInitialBoardId,
  sortBoardsForSwitcher,
  filterBoardsForSwitcher,
} from './src/utils/boardPrefs.js';

let passed = 0;
const failures = [];
function test(name, fn) {
  try {
    fn();
    passed += 1;
  } catch (err) {
    failures.push({ name, err });
    console.error(`  ✗ ${name}\n    ${err && err.message}`);
  }
}

const boards = [
  { id: 'a', title: '甲方案', desc: '证据链', nodeCount: 2, updatedAt: '2026-01-01T00:00:00.000Z' },
  { id: 'b', title: '乙方案', desc: '田野调查', nodeCount: 4, updatedAt: '2026-01-03T00:00:00.000Z' },
  { id: 'c', title: '丙方案', desc: 'Review 提纲', nodeCount: 1, updatedAt: '2026-01-02T00:00:00.000Z' },
];

test('parseBoardIdFromLocation：支持 query 与 hash 多种写法', () => {
  assert.equal(parseBoardIdFromLocation({ search: '?board=a', hash: '' }), 'a');
  assert.equal(parseBoardIdFromLocation({ search: '?boardId=b', hash: '' }), 'b');
  assert.equal(parseBoardIdFromLocation({ search: '?id=c', hash: '' }), 'c');
  assert.equal(parseBoardIdFromLocation({ search: '', hash: '#board=a' }), 'a');
  assert.equal(parseBoardIdFromLocation({ search: '', hash: '#board/a' }), 'a');
  assert.equal(parseBoardIdFromLocation({ search: '', hash: '#boardId=b' }), 'b');
  assert.equal(parseBoardIdFromLocation({ search: '', hash: '#c' }), 'c');
  assert.equal(parseBoardIdFromLocation({ search: '', hash: '#/board=%E4%B8%AD%E6%96%87' }), '中文');
  assert.equal(parseBoardIdFromLocation({ search: '?foo=1', hash: '' }), null);
  assert.equal(parseBoardIdFromLocation(null), null);
});

test('normalizeUiState：过滤非法项、去重并保留 lastBoardId', () => {
  assert.deepEqual(normalizeUiState(null), { lastBoardId: null, recentBoardIds: [] });
  assert.deepEqual(normalizeUiState({ lastBoardId: ' a ', recentBoardIds: ['a', 'b', 'a', 42, '', 'c'] }), {
    lastBoardId: 'a',
    recentBoardIds: ['a', 'b', 'c'],
  });
});

test('pickInitialBoardId：优先级 URL → 服务端 lastBoardId → localStorage → 列表第一张', () => {
  const serverState = { lastBoardId: 'b', recentBoardIds: ['b', 'a'] };
  assert.equal(pickInitialBoardId({ boards, urlId: 'c', serverState, localId: 'a' }).source, 'url');
  assert.equal(pickInitialBoardId({ boards, urlId: 'c', serverState, localId: 'a' }).id, 'c');
  assert.equal(pickInitialBoardId({ boards, urlId: null, serverState, localId: 'a' }).source, 'server');
  assert.equal(pickInitialBoardId({ boards, urlId: null, serverState, localId: 'a' }).id, 'b');
  assert.equal(
    pickInitialBoardId({ boards, urlId: null, serverState: { lastBoardId: 'dead', recentBoardIds: [] }, localId: 'a' }).source,
    'local',
  );
  assert.equal(
    pickInitialBoardId({ boards, urlId: null, serverState: { lastBoardId: 'dead', recentBoardIds: [] }, localId: 'a' }).id,
    'a',
  );
  assert.equal(pickInitialBoardId({ boards, urlId: null, serverState: null, localId: 'dead' }).source, 'first');
  assert.equal(pickInitialBoardId({ boards, urlId: null, serverState: null, localId: 'dead' }).id, 'a');
});

test('pickInitialBoardId：记住的 ID 已被删除时自动落回第一张有效方案，空列表返回 null', () => {
  const pick = pickInitialBoardId({
    boards,
    urlId: 'board-my6wfclm',
    serverState: { lastBoardId: 'board-my6wfclm', recentBoardIds: ['board-my6wfclm'] },
    localId: 'board-my6wfclm',
  });
  assert.equal(pick.id, 'a');
  assert.equal(pick.source, 'first');
  assert.deepEqual(pickInitialBoardId({ boards: [], urlId: 'a', serverState: null, localId: 'a' }), {
    id: null,
    source: 'none',
  });
});

test('sortBoardsForSwitcher：当前置顶，其次最近打开顺序，再按更新时间倒序', () => {
  const sorted = sortBoardsForSwitcher(boards, { currentId: 'a', recentBoardIds: ['a', 'c'] });
  assert.deepEqual(sorted.map((b) => b.id), ['a', 'c', 'b']);
  const byTime = sortBoardsForSwitcher(boards, { currentId: null, recentBoardIds: [] });
  assert.deepEqual(byTime.map((b) => b.id), ['b', 'c', 'a']);
  const currentPinned = sortBoardsForSwitcher(boards, { currentId: 'a', recentBoardIds: [] });
  assert.equal(currentPinned[0].id, 'a');
});

test('filterBoardsForSwitcher：按标题、ID、描述大小写不敏感实时过滤', () => {
  assert.deepEqual(filterBoardsForSwitcher(boards, '').map((b) => b.id), ['a', 'b', 'c']);
  assert.deepEqual(filterBoardsForSwitcher(boards, '乙').map((b) => b.id), ['b']);
  assert.deepEqual(filterBoardsForSwitcher(boards, 'C').map((b) => b.id), ['c']);
  assert.deepEqual(filterBoardsForSwitcher(boards, 'review').map((b) => b.id), ['c']);
  assert.deepEqual(filterBoardsForSwitcher(boards, '田野').map((b) => b.id), ['b']);
  assert.deepEqual(filterBoardsForSwitcher(boards, '不存在的词'), []);
});

if (failures.length > 0) {
  console.error(`✗ 失败 ${failures.length} 项 / 通过 ${passed} 项`);
  process.exitCode = 1;
} else {
  console.log(`✓ 方案偏好自测全部通过：${passed} 项`);
}
