#!/usr/bin/env node
/**
 * 画板导航纯函数自测：全画板搜索、节点一跳邻域、搜索结果索引循环
 * 运行：node web/test-boardNavigation.mjs
 */
import assert from 'node:assert/strict';
import { parseArchMd } from '../shared/dsl.mjs';
import {
  searchBoard,
  focusNeighborhood,
  stepSearchIndex,
} from './src/utils/boardNavigation.js';

let passed = 0;
const failures = [];
function test(name, fn) {
  try {
    fn();
    passed += 1;
    console.log(`  ✓ ${name}`);
  } catch (err) {
    failures.push({ name, err });
    console.error(`  ✗ ${name}\n    ${err && err.message}`);
  }
}
function section(title) {
  console.log(`\n▶ ${title}`);
}

function resultIds(results) {
  return results.map((r) => `${r.kind}:${r.id}`);
}
function sortedSet(set) {
  return [...set].sort();
}
function neighborhoodView(n) {
  return {
    nodeIds: sortedSet(n.nodeIds),
    edgeIds: sortedSet(n.edgeIds),
    upstream: sortedSet(n.upstream),
    downstream: sortedSet(n.downstream),
    undirected: sortedSet(n.undirected),
  };
}
function assertEmptyNeighborhood(n) {
  for (const key of ['nodeIds', 'edgeIds', 'upstream', 'downstream', 'undirected']) {
    assert.ok(n[key] instanceof Set, `${key} 必须是 Set`);
    assert.equal(n[key].size, 0, `${key} 应为空`);
  }
}

// ---------------------------------------------------------------------------
section('空输入与容错');

test('searchBoard：空 query / 纯空白 / 空文档返回 []，不抛错', () => {
  const doc = { nodes: [{ id: 'n1', title: '认证中心' }], edges: [] };
  assert.deepEqual(searchBoard(null, '认证'), []);
  assert.deepEqual(searchBoard(undefined, '认证'), []);
  assert.deepEqual(searchBoard({}, '认证'), []);
  assert.deepEqual(searchBoard({ nodes: [], edges: [] }, '认证'), []);
  assert.deepEqual(searchBoard(doc, ''), []);
  assert.deepEqual(searchBoard(doc, '   \t\n　 '), []);
  assert.deepEqual(searchBoard(doc, null), []);
  assert.deepEqual(searchBoard(doc, undefined), []);
  assert.deepEqual(searchBoard(doc, '认证'), [searchBoard(doc, '认证')[0]]);
});

test('searchBoard：跳过畸形节点 / 畸形与悬空连线，不抛错', () => {
  const doc = {
    nodes: [null, 42, {}, { id: 'n1', title: '可搜节点' }],
    edges: [
      null,
      {},
      { id: 'self', source: 'n1', target: 'n1', label: '自环词' },
      { id: 'ghost', source: 'n1', target: '不存在', label: '悬空词' },
    ],
  };
  assert.deepEqual(resultIds(searchBoard(doc, '可搜')), ['node:n1']);
  assert.deepEqual(searchBoard(doc, '自环词'), []);
  assert.deepEqual(searchBoard(doc, '悬空词'), []);
});

test('focusNeighborhood：空文档 / 不存在的 nodeId 返回五个空 Set', () => {
  assertEmptyNeighborhood(focusNeighborhood(null, 'a'));
  assertEmptyNeighborhood(focusNeighborhood(undefined, 'a'));
  assertEmptyNeighborhood(focusNeighborhood({}, 'a'));
  assertEmptyNeighborhood(focusNeighborhood({ nodes: [], edges: [] }, 'a'));
  assertEmptyNeighborhood(focusNeighborhood({ nodes: [{ id: 'a' }], edges: [] }, ''));
  assertEmptyNeighborhood(focusNeighborhood({ nodes: [{ id: 'a' }], edges: [] }, 'ghost'));
  assertEmptyNeighborhood(focusNeighborhood({ nodes: [{ id: 'a' }], edges: [] }, null));
});

// ---------------------------------------------------------------------------
section('搜索匹配：大小写、中文、中英混排、多关键词');

test('大小写不敏感：标题 / 正文 / 标签 / 连线关系均忽略大小写', () => {
  const doc = {
    nodes: [
      { id: 'n1', title: 'Authentication Flow', detail: 'Uses JWT tokens', details: [], tags: ['Security'] },
      { id: 'n2', title: 'Cache', detail: 'LRU policy', details: [], tags: [] },
    ],
    edges: [{ id: 'n1->n2', source: 'n1', target: 'n2', label: 'Depends On' }],
  };
  assert.deepEqual(resultIds(searchBoard(doc, 'auth')), ['node:n1', 'edge:n1->n2']);
  assert.deepEqual(resultIds(searchBoard(doc, 'AUTH')), ['node:n1', 'edge:n1->n2']);
  assert.deepEqual(resultIds(searchBoard(doc, 'jwt')), ['node:n1']);
  assert.deepEqual(resultIds(searchBoard(doc, 'security')), ['node:n1']);
  assert.deepEqual(resultIds(searchBoard(doc, 'lru')), ['node:n2']);
  assert.deepEqual(resultIds(searchBoard(doc, 'depends')), ['edge:n1->n2']);
  assert.deepEqual(resultIds(searchBoard(doc, 'DEPENDS ON')), ['edge:n1->n2']);

  const edgeResult = searchBoard(doc, 'depends')[0];
  assert.equal(edgeResult.title, 'Authentication Flow → Cache');
  assert.ok(edgeResult.snippet.includes('Depends On'));
  assert.ok(edgeResult.snippet.includes('Authentication Flow'));
  assert.deepEqual(Object.keys(edgeResult).sort(), ['id', 'kind', 'snippet', 'title']);
});

test('中文、中英混排、多关键词全部命中', () => {
  const doc = {
    nodes: [
      {
        id: 'n1',
        title: '统一认证流程',
        detail: '接入 OAuth 2.0 与 JWT 校验',
        details: ['令牌刷新机制'],
        tags: ['待确认'],
      },
      { id: 'n2', title: '订单服务', detail: '完全无关的说明', details: [], tags: [] },
    ],
    edges: [],
  };
  assert.deepEqual(resultIds(searchBoard(doc, '认证')), ['node:n1']);
  assert.deepEqual(resultIds(searchBoard(doc, '统一认证流程')), ['node:n1']);
  assert.deepEqual(resultIds(searchBoard(doc, 'oauth')), ['node:n1']);
  assert.deepEqual(resultIds(searchBoard(doc, 'oauth 校验')), ['node:n1']);
  assert.deepEqual(resultIds(searchBoard(doc, 'OAuth 认证')), ['node:n1']);
  assert.deepEqual(resultIds(searchBoard(doc, '认证 令牌')), ['node:n1']);
  assert.deepEqual(resultIds(searchBoard(doc, '认证　令牌')), ['node:n1'], '全角空格也应分词');
  assert.deepEqual(resultIds(searchBoard(doc, '  oauth   jwt  ')), ['node:n1']);
  // 任一关键词未命中则整条不返回
  assert.deepEqual(searchBoard(doc, '认证 不存在'), []);
  assert.deepEqual(searchBoard(doc, 'oauth 订单'), []);
});

// ---------------------------------------------------------------------------
section('搜索匹配：Markdown 剥离');

test('Markdown：加粗 / 斜体 / 删除线 / 代码 / 高亮 / 链接 / 标题 / 列表 / 任务项按可见文字匹配', () => {
  const doc = {
    nodes: [
      {
        id: 'm1',
        title: '渲染检查',
        detail:
          '**重点**与 *斜体*、~~删除线~~、`行内代码`、==高亮==、[文档链接](https://example.com/hidden-url)',
        details: ['### 小标题\n- 列表项一\n- 列表项二', '- [x] 已完成任务项'],
        tags: ['可见'],
      },
    ],
    edges: [],
  };
  const zh = searchBoard(doc, '重点');
  assert.deepEqual(resultIds(zh), ['node:m1']);
  assert.ok(zh[0].snippet.includes('重点'));
  assert.equal(zh[0].snippet.includes('**'), false, '摘要不应带加粗标记');

  for (const word of ['斜体', '删除线', '行内代码', '高亮', '文档链接', '小标题', '列表项二', '已完成任务项']) {
    assert.deepEqual(resultIds(searchBoard(doc, word)), ['node:m1'], `应匹配可见文字：${word}`);
  }
  const listHit = searchBoard(doc, '列表项二')[0];
  assert.ok(listHit.snippet.includes('列表项二'));
  assert.equal(listHit.snippet.includes('###'), false);
  assert.equal(listHit.snippet.includes('- '), false);
  assert.equal(listHit.snippet.includes('[x]'), false);

  // 链接地址不是可见文字，不参与匹配
  assert.deepEqual(searchBoard(doc, 'hidden-url'), []);
  assert.deepEqual(searchBoard(doc, 'example'), []);
  // 可见标签仍可匹配（带不带 # 都行）
  assert.deepEqual(resultIds(searchBoard(doc, '可见')), ['node:m1']);
  assert.deepEqual(resultIds(searchBoard(doc, '#可见')), ['node:m1']);
});

// ---------------------------------------------------------------------------
section('搜索匹配：隐藏标记过滤与可见标签');

test('隐藏标记（形态/颜色/状态）不进入搜索，可见标签可匹配且摘要清晰', () => {
  const doc = {
    nodes: [
      {
        id: 'h1',
        title: '界面整理',
        detail: '只有普通说明',
        details: [],
        tags: [
          '形态:任务',
          '颜色:松绿',
          '状态:完成',
          '形态：通用',
          '颜色：未知色',
          '状态：未完成',
          '待确认',
          'VIP',
        ],
      },
    ],
    edges: [],
  };
  for (const hidden of ['任务', '松绿', '完成', '通用', '未知色', '形态', '颜色', '状态']) {
    assert.deepEqual(searchBoard(doc, hidden), [], `隐藏标记不应命中：${hidden}`);
  }
  const plain = searchBoard(doc, '待确认');
  assert.deepEqual(resultIds(plain), ['node:h1']);
  assert.ok(plain[0].snippet.includes('#待确认'));
  assert.deepEqual(resultIds(searchBoard(doc, '#待确认')), ['node:h1']);

  const vip = searchBoard(doc, 'vip');
  assert.deepEqual(resultIds(vip), ['node:h1']);
  assert.ok(vip[0].snippet.includes('#VIP'));
  assert.deepEqual(resultIds(searchBoard(doc, '#VIP')), ['node:h1']);
});

// ---------------------------------------------------------------------------
section('搜索匹配：连线关系与端点');

test('连线关系标签与端点：三种方向标题、关系摘要、端点命中排序靠后', () => {
  const doc = {
    nodes: [
      { id: 'a', title: '用户', detail: '', details: [], tags: [] },
      { id: 'b', title: '订单', detail: '', details: [], tags: [] },
      { id: 'c', title: '库存', detail: '', details: [], tags: [] },
    ],
    edges: [
      { id: 'a->b', source: 'a', target: 'b', label: '提交订单' },
      { id: 'b->c', source: 'b', target: 'c', label: '锁定库存', direction: 'both' },
      { id: 'a->c', source: 'a', target: 'c', label: '', direction: 'none' },
    ],
  };

  const relation = searchBoard(doc, '提交');
  assert.deepEqual(resultIds(relation), ['edge:a->b']);
  assert.equal(relation[0].title, '用户 → 订单');
  assert.ok(relation[0].snippet.includes('提交订单'));
  assert.ok(relation[0].snippet.includes('用户'));
  assert.ok(relation[0].snippet.includes('订单'));

  const both = searchBoard(doc, '锁定');
  assert.deepEqual(resultIds(both), ['edge:b->c']);
  assert.equal(both[0].title, '订单 <-> 库存');

  const none = searchBoard(doc, '库存').find((r) => r.kind === 'edge' && r.id === 'a->c');
  assert.ok(none, '无标签连线应通过端点标题命中');
  assert.equal(none.title, '用户 -- 库存');
  assert.ok(none.snippet.includes('库存'));
  assert.ok(none.snippet.includes('--'));

  // 查节点标题：节点标题命中排第一，端点命中的连线排在后（按文档顺序）
  const byEndpoint = searchBoard(doc, '用户');
  assert.deepEqual(resultIds(byEndpoint), ['node:a', 'edge:a->b', 'edge:a->c']);
  assert.equal(byEndpoint[0].title, '用户');

  const byStock = searchBoard(doc, '库存');
  assert.deepEqual(resultIds(byStock), ['node:c', 'edge:b->c', 'edge:a->c']);
});

// ---------------------------------------------------------------------------
section('搜索匹配：排序、去重、截断与纯函数');

test('排序优先级：标题 → 正文/要点 → 可见标签 → 连线关系 → 连线端点，且去重', () => {
  const doc = {
    nodes: [
      { id: 'x', title: '无关节点', detail: '没有匹配', details: [], tags: [] },
      { id: 'g', title: '另一节点', detail: '正文', details: [], tags: ['核心授权'] },
      { id: 'b', title: '普通节点', detail: '包含核心授权的说明', details: [], tags: [] },
      { id: 't', title: '核心授权', detail: '说明', details: [], tags: [] },
      { id: 't', title: '重复的核心授权', detail: '说明', details: [], tags: [] },
      { id: 'y', title: '终点', detail: '', details: [], tags: [] },
    ],
    edges: [
      { id: 't->y', source: 't', target: 'y', label: '普通关系' },
      { id: 'x->y', source: 'x', target: 'y', label: '核心授权' },
      { id: 'x->y', source: 'x', target: 'y', label: '核心授权' },
    ],
  };
  const results = searchBoard(doc, '核心授权');
  assert.deepEqual(resultIds(results), [
    'node:t',
    'node:b',
    'node:g',
    'edge:x->y',
    'edge:t->y',
  ]);
  // 无重复项：kind+id 唯一
  const keys = results.map((r) => `${r.kind}:${r.id}`);
  assert.equal(new Set(keys).size, keys.length);
  // 重复调用结果完全一致
  assert.deepEqual(searchBoard(doc, '核心授权'), results);
  // 每项只含契约字段
  for (const item of results) {
    assert.deepEqual(Object.keys(item).sort(), ['id', 'kind', 'snippet', 'title']);
  }
});

test('同级结果保持文档顺序，输入顺序不同则顺序随文档稳定变化', () => {
  const nodes = [
    { id: 'n1', title: '甲', detail: '共同词', details: [], tags: [] },
    { id: 'n2', title: '乙', detail: '共同词', details: [], tags: [] },
  ];
  assert.deepEqual(resultIds(searchBoard({ nodes, edges: [] }, '共同词')), ['node:n1', 'node:n2']);
  assert.deepEqual(resultIds(searchBoard({ nodes: nodes.slice().reverse(), edges: [] }, '共同词')), [
    'node:n2',
    'node:n1',
  ]);
});

test('长正文摘要围绕命中词截断并带省略号', () => {
  const detail = `${'前缀'.repeat(20)}关键命中${'后缀'.repeat(20)}`;
  const doc = {
    nodes: [{ id: 'l1', title: '长文节点', detail, details: [], tags: [] }],
    edges: [],
  };
  const hit = searchBoard(doc, '关键命中')[0];
  assert.ok(hit.snippet.includes('关键命中'));
  assert.ok(hit.snippet.startsWith('…'));
  assert.ok(hit.snippet.endsWith('…'));
  assert.ok(Array.from(hit.snippet).length <= 80, `摘要过长：${Array.from(hit.snippet).length}`);
});

test('纯函数：searchBoard 不修改输入 doc', () => {
  const doc = {
    nodes: [{ id: 'a', title: '节点', detail: '**内容**', details: ['要点'], tags: ['标签', '形态:任务'] }],
    edges: [{ id: 'a->b', source: 'a', target: 'b', label: '关系' }],
  };
  const snapshot = JSON.parse(JSON.stringify(doc));
  searchBoard(doc, '内容');
  assert.deepEqual(doc, snapshot);
});

// ---------------------------------------------------------------------------
section('真实的 .arch.md 解析产物联动');

test('parseArchMd 产物：Markdown / 隐藏标记 / 方向标题 / 邻域一致', () => {
  const parsed = parseArchMd(`# 示例板

## 节点
- [a] 认证中心 | 处理 **登录** 请求 #待确认 #形态:任务
  - 令牌签发
- [b] 订单服务
- [c] 缓存

## 连线
a -> b : 调用
b <-> c : 同步
c -- a : 共享
`);

  const login = searchBoard(parsed, '登录');
  assert.deepEqual(resultIds(login), ['node:a']);
  assert.equal(login[0].snippet.includes('**'), false);
  assert.deepEqual(resultIds(searchBoard(parsed, '待确认')), ['node:a']);
  assert.deepEqual(searchBoard(parsed, '任务'), [], '隐藏形态标记不应被搜到');

  const call = searchBoard(parsed, '调用');
  assert.deepEqual(resultIds(call), ['edge:a->b']);
  assert.equal(call[0].title, '认证中心 → 订单服务');

  const b = focusNeighborhood(parsed, 'b');
  assert.deepEqual(neighborhoodView(b), {
    nodeIds: ['a', 'b', 'c'],
    edgeIds: ['a->b', 'b->c'],
    upstream: ['a', 'c'],
    downstream: ['c'],
    undirected: [],
  });

  const c = focusNeighborhood(parsed, 'c');
  assert.deepEqual(neighborhoodView(c), {
    nodeIds: ['a', 'b', 'c'],
    edgeIds: ['b->c', 'c->a'],
    upstream: ['b'],
    downstream: ['b'],
    undirected: ['a'],
  });
});

// ---------------------------------------------------------------------------
section('focusNeighborhood：方向语义与边界');

test('forward / both / none 三种方向语义', () => {
  const doc = {
    nodes: [{ id: 'a' }, { id: 'b' }, { id: 'c' }, { id: 'd' }],
    edges: [
      { id: 'a->b', source: 'a', target: 'b' },
      { id: 'b->c', source: 'b', target: 'c', direction: 'both' },
      { id: 'c->d', source: 'c', target: 'd', direction: 'none' },
    ],
  };
  assert.deepEqual(neighborhoodView(focusNeighborhood(doc, 'a')), {
    nodeIds: ['a', 'b'],
    edgeIds: ['a->b'],
    upstream: [],
    downstream: ['b'],
    undirected: [],
  });
  assert.deepEqual(neighborhoodView(focusNeighborhood(doc, 'b')), {
    nodeIds: ['a', 'b', 'c'],
    edgeIds: ['a->b', 'b->c'],
    upstream: ['a', 'c'],
    downstream: ['c'],
    undirected: [],
  });
  assert.deepEqual(neighborhoodView(focusNeighborhood(doc, 'c')), {
    nodeIds: ['b', 'c', 'd'],
    edgeIds: ['b->c', 'c->d'],
    upstream: ['b'],
    downstream: ['b'],
    undirected: ['d'],
  });
  assert.deepEqual(neighborhoodView(focusNeighborhood(doc, 'd')), {
    nodeIds: ['c', 'd'],
    edgeIds: ['c->d'],
    upstream: [],
    downstream: [],
    undirected: ['c'],
  });
});

test('双向边（<->）与两条互指的 forward 边：对方同时进入 upstream 与 downstream', () => {
  const bothDoc = {
    nodes: [{ id: 'a' }, { id: 'b' }],
    edges: [{ id: 'a->b', source: 'a', target: 'b', direction: '<->' }],
  };
  assert.deepEqual(neighborhoodView(focusNeighborhood(bothDoc, 'a')), {
    nodeIds: ['a', 'b'],
    edgeIds: ['a->b'],
    upstream: ['b'],
    downstream: ['b'],
    undirected: [],
  });

  const mutualDoc = {
    nodes: [{ id: 'a' }, { id: 'b' }],
    edges: [
      { id: 'a->b', source: 'a', target: 'b' },
      { id: 'b->a', source: 'b', target: 'a' },
    ],
  };
  for (const [center, other] of [
    ['a', 'b'],
    ['b', 'a'],
  ]) {
    assert.deepEqual(neighborhoodView(focusNeighborhood(mutualDoc, center)), {
      nodeIds: ['a', 'b'],
      edgeIds: ['a->b', 'b->a'],
      upstream: [other],
      downstream: [other],
      undirected: [],
    });
  }
});

test('环：只取一跳邻域，只含与中心直接相连的边，不会无限扩展', () => {
  const doc = {
    nodes: [{ id: 'a' }, { id: 'b' }, { id: 'c' }],
    edges: [
      { id: 'a->b', source: 'a', target: 'b' },
      { id: 'b->c', source: 'b', target: 'c' },
      { id: 'c->a', source: 'c', target: 'a' },
    ],
  };
  assert.deepEqual(neighborhoodView(focusNeighborhood(doc, 'a')), {
    nodeIds: ['a', 'b', 'c'],
    edgeIds: ['a->b', 'c->a'],
    upstream: ['c'],
    downstream: ['b'],
    undirected: [],
  });
  assert.deepEqual(neighborhoodView(focusNeighborhood(doc, 'b')), {
    nodeIds: ['a', 'b', 'c'],
    edgeIds: ['a->b', 'b->c'],
    upstream: ['a'],
    downstream: ['c'],
    undirected: [],
  });
});

test('平行 / 重复边：所有直接连线 id 都进入 edgeIds（Set 去重）', () => {
  const doc = {
    nodes: [{ id: 'a' }, { id: 'b' }],
    edges: [
      { id: 'p1', source: 'a', target: 'b', label: '甲' },
      { id: 'p2', source: 'a', target: 'b', label: '乙' },
      { id: 'p1', source: 'a', target: 'b', label: '重复' },
    ],
  };
  assert.deepEqual(neighborhoodView(focusNeighborhood(doc, 'a')), {
    nodeIds: ['a', 'b'],
    edgeIds: ['p1', 'p2'],
    upstream: [],
    downstream: ['b'],
    undirected: [],
  });
});

test('孤立节点：只有自身，其余集合为空', () => {
  const doc = {
    nodes: [{ id: 'a' }, { id: 'b' }, { id: 'c' }],
    edges: [{ id: 'b->c', source: 'b', target: 'c' }],
  };
  assert.deepEqual(neighborhoodView(focusNeighborhood(doc, 'a')), {
    nodeIds: ['a'],
    edgeIds: [],
    upstream: [],
    downstream: [],
    undirected: [],
  });
  assert.deepEqual(neighborhoodView(focusNeighborhood(doc, 'b')), {
    nodeIds: ['b', 'c'],
    edgeIds: ['b->c'],
    upstream: [],
    downstream: ['c'],
    undirected: [],
  });
});

test('脏连线：缺端点 / 悬空端点 / 自环忽略；缺 id 的有效边回退生成 id；非法方向回退 forward', () => {
  const doc = {
    nodes: [{ id: 'a' }, { id: 'b' }],
    edges: [
      null,
      42,
      {},
      { id: 'no-source', target: 'a' },
      { id: 'no-target', source: 'a' },
      { id: 'ghost-target', source: 'a', target: 'ghost' },
      { id: 'ghost-source', source: 'ghost', target: 'a' },
      { id: 'self', source: 'a', target: 'a' },
      { id: 'ok', source: 'a', target: 'b', direction: 'forward' },
      { source: 'a', target: 'b' },
    ],
  };
  assert.deepEqual(neighborhoodView(focusNeighborhood(doc, 'a')), {
    nodeIds: ['a', 'b'],
    edgeIds: ['a->b', 'ok'],
    upstream: [],
    downstream: ['b'],
    undirected: [],
  });

  const weirdDirection = {
    nodes: [{ id: 'a' }, { id: 'b' }],
    edges: [{ id: 'bad-dir', source: 'a', target: 'b', direction: '不合法方向' }],
  };
  assert.deepEqual(neighborhoodView(focusNeighborhood(weirdDirection, 'a')), {
    nodeIds: ['a', 'b'],
    edgeIds: ['bad-dir'],
    upstream: [],
    downstream: ['b'],
    undirected: [],
  });

  const aliases = {
    nodes: [{ id: 'a' }, { id: 'b' }],
    edges: [{ id: 'alias', source: 'a', target: 'b', direction: '无向' }],
  };
  assert.deepEqual(neighborhoodView(focusNeighborhood(aliases, 'a')), {
    nodeIds: ['a', 'b'],
    edgeIds: ['alias'],
    upstream: [],
    downstream: [],
    undirected: ['b'],
  });
});

test('纯函数：focusNeighborhood 不修改输入 doc', () => {
  const doc = {
    nodes: [{ id: 'a' }, { id: 'b' }],
    edges: [{ id: 'a->b', source: 'a', target: 'b', direction: 'both' }],
  };
  const snapshot = JSON.parse(JSON.stringify(doc));
  focusNeighborhood(doc, 'a');
  focusNeighborhood(doc, 'b');
  assert.deepEqual(doc, snapshot);
});

// ---------------------------------------------------------------------------
section('stepSearchIndex：回车 / Shift+回车循环');

test('空结果 / 非法长度返回 -1', () => {
  assert.equal(stepSearchIndex(0, 0, 1), -1);
  assert.equal(stepSearchIndex(-1, 0, -1), -1);
  assert.equal(stepSearchIndex(0, -3, 1), -1);
  assert.equal(stepSearchIndex(0, NaN, 1), -1);
  assert.equal(stepSearchIndex(0, 'abc', 1), -1);
});

test('未选中（-1 / null / 越界）时：向下从 0 开始，向上从最后一项开始', () => {
  assert.equal(stepSearchIndex(-1, 3, 1), 0);
  assert.equal(stepSearchIndex(-1, 3, -1), 2);
  assert.equal(stepSearchIndex(null, 3, 1), 0);
  assert.equal(stepSearchIndex(undefined, 3, -1), 2);
  assert.equal(stepSearchIndex(9, 3, 1), 0);
  assert.equal(stepSearchIndex(9, 3, -1), 2);
});

test('有效索引循环步进、默认 delta=1、单条结果原地不动', () => {
  assert.equal(stepSearchIndex(0, 3, 1), 1);
  assert.equal(stepSearchIndex(1, 3, 1), 2);
  assert.equal(stepSearchIndex(2, 3, 1), 0);
  assert.equal(stepSearchIndex(0, 3, -1), 2);
  assert.equal(stepSearchIndex(2, 3, -1), 1);
  assert.equal(stepSearchIndex(1, 3), 2, '默认 delta 为 1');
  assert.equal(stepSearchIndex(1, 3, 0), 1);
  assert.equal(stepSearchIndex(-1, 3, 0), 0);
  assert.equal(stepSearchIndex(0, 3, 4), 1);
  assert.equal(stepSearchIndex(0, 1, 1), 0);
  assert.equal(stepSearchIndex(0, 1, -1), 0);
  assert.equal(stepSearchIndex(-1, 1, -1), 0);
});

// ---------------------------------------------------------------------------
console.log(`\n画板导航自测：${passed} 项通过${failures.length ? `，${failures.length} 项失败` : ''}`);
if (failures.length) {
  console.error(`✗ 失败 ${failures.length} 项`);
  for (const f of failures) console.error(`- ${f.name}: ${f.err?.stack || f.err}`);
  process.exit(1);
} else {
  console.log('全部通过 ✅');
}
