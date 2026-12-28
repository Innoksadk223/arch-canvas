#!/usr/bin/env node
/**
 * arch-canvas 核心自测脚本
 * 运行：node arch-canvas/server/test-core.mjs
 *
 * 覆盖：DSL 解析/序列化往返与幂等、容错边界、预置示例校验、
 *      REST 接口 CRUD、布局/语义分离、删除备份、SSE（API 写入与外部文件改动）。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import http from 'node:http';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import {
  parseArchMd,
  serializeArchMd,
  normalizeNodes,
  normalizeLayout,
  pruneLayoutToNodes,
  containsLayoutData,
} from '../shared/dsl.mjs';
import { createApp, PROJECT_ROOT } from './index.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PRESETS_DIR = path.join(__dirname, 'presets');
const TMP_ROOT = path.join(PROJECT_ROOT, '.tmp', `test-core-${Date.now()}-${process.pid}`);
const BOARDS_DIR = path.join(TMP_ROOT, 'boards');
const BACKUP_DIR = path.join(TMP_ROOT, '.backup');

let passed = 0;
const failures = [];

async function test(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log(`  ✓ ${name}`);
  } catch (err) {
    failures.push({ name, err });
    console.error(`  ✗ ${name}`);
    console.error(`    ${err && err.stack ? err.stack.split('\n').slice(0, 4).join('\n    ') : err}`);
  }
}

function section(title) {
  console.log(`\n▶ ${title}`);
}

// ---------------------------------------------------------------------------
// 测试数据
// ---------------------------------------------------------------------------
const SAMPLE_MD = `# 研究方案
> 串联与并联都覆盖

## 节点
- [a] 起点 | 明确问题 #起点 #已确认
  - 第一条细节
  - 第二条细节
- [b] 分支一 | 查文献 #并行
- [c] 分支二
- [d] 汇合 | 交叉印证 #汇合
- [e] 终点 | 成稿 #终点
- [f] 独立节点

## 连线
a -> b, c
b, c -> d : 证据汇合
d -> e
e -> f : 润色
`;

function sampleBoard() {
  return {
    title: '结构化测试方案',
    desc: '验证串并联保存',
    nodes: [
      { id: 'n1', title: '立题', detail: '明确研究问题', details: ['界定概念'], tags: ['起点', '已确认'] },
      { id: 'n2', title: '文献', detail: '综述', details: [], tags: ['并行'] },
      { id: 'n3', title: '访谈', detail: '田野', details: [], tags: ['并行'] },
      { id: 'n4', title: '印证', detail: '交叉比对', details: ['排除孤证'], tags: ['汇合'] },
    ],
    edges: [
      { id: 'n1->n2', source: 'n1', target: 'n2', label: '' },
      { id: 'n1->n3', source: 'n1', target: 'n3', label: '' },
      { id: 'n2->n4', source: 'n2', target: 'n4', label: '证据汇合' },
      { id: 'n3->n4', source: 'n3', target: 'n4', label: '证据汇合' },
    ],
  };
}

// ---------------------------------------------------------------------------
// SSE 客户端工具
// ---------------------------------------------------------------------------
function openSse(url) {
  const events = [];
  const waiters = [];
  let buffer = '';
  let resHeaders = null;
  const req = http.get(url, { headers: { Accept: 'text/event-stream' } }, (res) => {
    resHeaders = res.headers;
    res.setEncoding('utf8');
    res.on('data', (chunk) => {
      buffer += chunk;
      let idx;
      while ((idx = buffer.indexOf('\n\n')) !== -1) {
        const raw = buffer.slice(0, idx);
        buffer = buffer.slice(idx + 2);
        const dataLines = raw
          .split('\n')
          .filter((l) => l.startsWith('data:'))
          .map((l) => l.slice(5).trimStart());
        if (!dataLines.length) continue;
        let ev;
        try {
          ev = JSON.parse(dataLines.join('\n'));
        } catch {
          continue;
        }
        events.push(ev);
        for (let i = waiters.length - 1; i >= 0; i--) {
          const w = waiters[i];
          if (w.from <= events.length - 1 && w.match(ev, events.length - 1)) {
            waiters.splice(i, 1);
            clearTimeout(w.timer);
            w.resolve(ev);
          }
        }
      }
    });
  });
  req.on('error', () => {});

  return {
    events,
    get headers() {
      return resHeaders;
    },
    waitFor(predicate, { timeout = 4000, from = 0, label = 'sse' } = {}) {
      for (let i = from; i < events.length; i++) {
        if (predicate(events[i], i)) return Promise.resolve(events[i]);
      }
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          const idx = waiters.findIndex((w) => w.timer === timer);
          if (idx >= 0) waiters.splice(idx, 1);
          reject(
            new Error(
              `等待 SSE 事件超时（${label}），已收到：${JSON.stringify(events.map((e) => e.type + ':' + (e.id || '')))}`,
            ),
          );
        }, timeout);
        waiters.push({ match: predicate, resolve, timer, from });
      });
    },
    close() {
      req.destroy();
    },
  };
}

/** 原始 HTTP 请求工具：允许自定义 Host / Origin / Content-Type，验证服务端安全策略 */
function rawRequest(base, urlPath, { method = 'GET', headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const u = new URL(urlPath, base);
    const finalHeaders = { ...headers };
    const hasLength = finalHeaders['Content-Length'] !== undefined || finalHeaders['content-length'] !== undefined;
    const hasTransfer = finalHeaders['Transfer-Encoding'] !== undefined || finalHeaders['transfer-encoding'] !== undefined;
    if (body !== undefined && !hasLength && !hasTransfer) {
      finalHeaders['Content-Length'] = String(Buffer.byteLength(body));
    }
    const req = http.request(
      {
        hostname: u.hostname,
        port: u.port,
        path: u.pathname + u.search,
        method,
        headers: finalHeaders,
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          let json = null;
          try {
            json = JSON.parse(text);
          } catch {
            json = null;
          }
          resolve({ status: res.statusCode, headers: res.headers, text, json });
        });
      },
    );
    req.on('error', reject);
    if (body !== undefined) req.write(body);
    req.end();
  });
}

/** 使用指定 keep-alive Agent 发请求，用于验证 413 后同连接下一请求不复位 */
function requestWithAgent(agent, base, urlPath, { method = 'GET', headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const u = new URL(urlPath, base);
    const req = http.request(
      {
        hostname: u.hostname,
        port: u.port,
        path: u.pathname + u.search,
        method,
        headers,
        agent,
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          let json = null;
          try {
            json = JSON.parse(text);
          } catch {
            json = null;
          }
          resolve({
            status: res.statusCode,
            headers: res.headers,
            text,
            json,
            reusedSocket: req.reusedSocket === true,
          });
        });
      },
    );
    req.on('error', reject);
    if (body !== undefined) req.write(body);
    req.end();
  });
}

function runCommand(command, args, options = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { ...options, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (d) => {
      stdout += d;
    });
    child.stderr.on('data', (d) => {
      stderr += d;
    });
    child.on('error', reject);
    child.on('close', (code, signal) => resolve({ code, signal, stdout, stderr }));
  });
}

async function getFreePorts(count) {
  const servers = [];
  try {
    for (let i = 0; i < count; i++) {
      const s = net.createServer();
      await new Promise((resolve, reject) => {
        s.once('error', reject);
        s.listen(0, '127.0.0.1', resolve);
      });
      servers.push(s);
    }
    return servers.map((s) => s.address().port);
  } finally {
    await Promise.all(servers.map((s) => new Promise((resolve) => s.close(resolve))));
  }
}

async function waitUntil(check, timeoutMs = 3000, label = '条件') {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (await check()) return true;
    await new Promise((r) => setTimeout(r, 30));
  }
  throw new Error(`等待超时：${label}`);
}

async function waitForProcessExit(pid, timeoutMs = 3000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      process.kill(pid, 0);
    } catch (err) {
      if (err && err.code === 'ESRCH') return true;
    }
    await new Promise((r) => setTimeout(r, 50));
  }
  return false;
}

async function stopProcessByPid(pid) {
  if (!pid) return;
  try {
    process.kill(pid, 'SIGTERM');
  } catch {
    /* ignore */
  }
  if (!(await waitForProcessExit(pid, 2000))) {
    try {
      process.kill(pid, 'SIGKILL');
    } catch {
      /* ignore */
    }
    await waitForProcessExit(pid, 1000);
  }
}

async function makeLauncherFixture(dir, mode = 'normal') {
  await fsp.mkdir(path.join(dir, 'web', 'dist'), { recursive: true });
  await fsp.writeFile(path.join(dir, 'web', 'dist', 'index.html'), '<!doctype html><title>fixture</title>', 'utf8');
  if (mode === 'unhealthy') {
    await fsp.mkdir(path.join(dir, 'server'), { recursive: true });
    const dummy = `import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
const port = Number(process.env.PORT || 4173);
fs.writeFileSync(path.join(process.cwd(), 'started.pid'), String(process.pid));
http
  .createServer((req, res) => {
    res.statusCode = 503;
    res.setHeader('Content-Type', 'text/plain');
    res.end('not ready');
  })
  .listen(port, '127.0.0.1');
`;
    await fsp.writeFile(path.join(dir, 'server', 'index.mjs'), dummy, 'utf8');
    return;
  }
  await fsp.cp(path.join(PROJECT_ROOT, 'server'), path.join(dir, 'server'), { recursive: true });
  await fsp.cp(path.join(PROJECT_ROOT, 'shared'), path.join(dir, 'shared'), { recursive: true });
}

function launcherEnv(fixtureDir, ports, extra = {}) {
  return {
    ...process.env,
    ARCH_CANVAS_PROJECT_DIR: fixtureDir,
    ARCH_CANVAS_LOG_DIR: path.join(fixtureDir, '.tmp'),
    ARCH_CANVAS_NODE_BIN: process.execPath,
    ARCH_CANVAS_PORT_PRIMARY: String(ports[0]),
    ARCH_CANVAS_PORT_FALLBACK: String(ports[1]),
    ARCH_CANVAS_OPEN_BROWSER: '0',
    ARCH_CANVAS_HEALTH_ATTEMPTS: '50',
    ARCH_CANVAS_HEALTH_INTERVAL: '0.1',
    ARCH_CANVAS_LOCK_WAIT_ATTEMPTS: '150',
    ...extra,
  };
}

// ---------------------------------------------------------------------------
// 主流程
// ---------------------------------------------------------------------------
let app;
let server;
let baseUrl;
let sse;

try {
  await fsp.rm(TMP_ROOT, { recursive: true, force: true });
  await fsp.mkdir(TMP_ROOT, { recursive: true });

  // ======================= 1. DSL 解析 =======================
  section('1. DSL 解析（串联 / 分叉 / 汇合 / 标签 / 缩进详情）');

  await test('解析标题、说明、6 个节点与标签/缩进详情', () => {
    const p = parseArchMd(SAMPLE_MD);
    assert.equal(p.title, '研究方案');
    assert.equal(p.desc, '串联与并联都覆盖');
    assert.equal(p.nodes.length, 6);
    assert.deepEqual(p.nodes[0], {
      id: 'a',
      title: '起点',
      detail: '明确问题',
      details: ['第一条细节', '第二条细节'],
      tags: ['起点', '已确认'],
    });
    assert.deepEqual(p.nodes[1], { id: 'b', title: '分支一', detail: '查文献', details: [], tags: ['并行'] });
    assert.deepEqual(p.nodes[2], { id: 'c', title: '分支二', detail: '', details: [], tags: [] });
    assert.deepEqual(p.nodes[3], { id: 'd', title: '汇合', detail: '交叉印证', details: [], tags: ['汇合'] });
    assert.deepEqual(p.nodes[5], { id: 'f', title: '独立节点', detail: '', details: [], tags: [] });
  });

  await test('解析连线：分叉、汇合、链式、关系标签与规范 id', () => {
    const p = parseArchMd(SAMPLE_MD);
    assert.deepEqual(
      p.edges.map((e) => [e.id, e.source, e.target, e.label]),
      [
        ['a->b', 'a', 'b', ''],
        ['a->c', 'a', 'c', ''],
        ['b->d', 'b', 'd', '证据汇合'],
        ['c->d', 'c', 'd', '证据汇合'],
        ['d->e', 'd', 'e', ''],
        ['e->f', 'e', 'f', '润色'],
      ],
    );
  });

  await test('容错：全角箭头冒号、悬空边、自环、重复边、重复节点、未知行、空板', () => {
    const messy = `# 容错测试
> 说明

## 节点
- [x] 起点 | 简介 #甲
- [y] 终点

- [x] 重复节点应被忽略
## 连线
x → y ： 全角标签
x -> x
x -> ghost
y -> x
x -> y : 重复应被忽略
这是一行无关文字

## 未知小节
- [z] 另一节里的节点 | 也应能解析
`;
    const p = parseArchMd(messy);
    assert.equal(p.title, '容错测试');
    assert.equal(p.nodes.length, 2, '未知二级标题段内的 - [z] 不应被解析为节点');
    assert.equal(p.nodes[0].title, '起点');
    assert.deepEqual(
      p.nodes.map((n) => n.id),
      ['x', 'y'],
    );
    assert.deepEqual(
      p.edges.map((e) => [e.id, e.label]),
      [
        ['x->y', '全角标签'],
        ['y->x', ''],
      ],
    );

    const empty = parseArchMd('');
    assert.deepEqual(empty, { title: '', desc: '', nodes: [], edges: [] });
    const onlyTitle = parseArchMd('# 只有标题\n');
    assert.deepEqual(onlyTitle, { title: '只有标题', desc: '', nodes: [], edges: [] });
    const noPipe = parseArchMd('# T\n\n## 节点\n- [q] 无简介节点\n');
    assert.deepEqual(noPipe.nodes[0], { id: 'q', title: '无简介节点', detail: '', details: [], tags: [] });
    // 不抛错即可
    parseArchMd(undefined);
    parseArchMd('## 连线\n\n## 节点\n');
  });

  await test('标签只认行尾空白后的 #xxx，标题中间 # 不当标签', () => {
    const p = parseArchMd(`# 标题\n\n## 节点\n- [t] C# 与 #1 版本 #标签一 #标签二\n- [u] 中间 #不是标签 结尾 #真标签\n`);
    assert.equal(p.nodes[0].title, 'C# 与 #1 版本');
    assert.deepEqual(p.nodes[0].tags, ['标签一', '标签二']);
    assert.equal(p.nodes[1].title, '中间 #不是标签 结尾');
    assert.deepEqual(p.nodes[1].tags, ['真标签']);
  });

  await test('修复复现 1：标题中的 # 不被误转为标签（parse → serialize → parse 字段完全一致）', () => {
    const md = '# 标题 #测试\n> 说明\n\n## 节点\n- [a] 议题 #1 | 说明 #待定\n- [b] 无简介 #2 |\n- [c] 仅标题 #3\n\n## 连线\na -> b\n';
    const p1 = parseArchMd(md);
    assert.equal(p1.nodes[0].title, '议题 #1');
    assert.equal(p1.nodes[0].detail, '说明');
    assert.deepEqual(p1.nodes[0].tags, ['待定']);
    assert.equal(p1.nodes[1].title, '无简介 #2');
    assert.deepEqual(p1.nodes[1].tags, []);
    // 仅标题且行尾形似标签：属于行尾标签语义
    assert.equal(p1.nodes[2].title, '仅标题');
    assert.deepEqual(p1.nodes[2].tags, ['3']);

    const s1 = serializeArchMd(p1);
    assert.ok(s1.includes('- [a] 议题 #1 | 说明 #待定'), `序列化不应把标题里的 #1 移到标签，实际：${s1}`);
    const p2 = parseArchMd(s1);
    assert.deepEqual(p2, p1);
    assert.equal(serializeArchMd(p2), s1);

    // 结构化保存：标题末尾形似标签且无简介时，也不得被回读误转
    const structured = {
      title: '结构化',
      desc: '',
      nodes: [
        { id: 'x', title: '议题 #1', detail: '说明', details: [], tags: ['待定'] },
        { id: 'y', title: '结尾 #2', detail: '', details: [], tags: ['甲'] },
      ],
      edges: [],
    };
    const s2 = serializeArchMd(structured);
    const back = parseArchMd(s2);
    assert.deepEqual(back.nodes, structured.nodes);
    assert.equal(serializeArchMd(back), s2);
  });

  await test('修复复现 2：缩进详情的原序与重复项在往返后完整保留', () => {
    const md = '# 详情\n\n## 节点\n- [b] 复核节点 | 说明\n  - 复核\n  - 复核\n  - 第二步\n  - 复核\n- [c] 无详情\n\n## 连线\nb -> c\n';
    const p1 = parseArchMd(md);
    assert.deepEqual(p1.nodes[0].details, ['复核', '复核', '第二步', '复核']);

    const s1 = serializeArchMd(p1);
    assert.equal((s1.match(/^  - 复核$/gm) || []).length, 3, '重复的详情项应全部保留');
    const p2 = parseArchMd(s1);
    assert.deepEqual(p2, p1, 'parse → serialize → parse 节点字段与详情应完全一致');
    assert.equal(serializeArchMd(p2), s1);

    // 结构化保存同样不得去重
    const s2 = serializeArchMd({ title: 'T', nodes: [{ id: 'q', title: 'Q', details: ['要点', '要点'] }], edges: [] });
    assert.deepEqual(parseArchMd(s2).nodes[0].details, ['要点', '要点']);
  });

  await test('多行正文与要点：parse(serialize(doc)) 无损往返，续行不污染标签', () => {
    const detail = [
      '**第一段** 说明与 ==高亮== 以及 `代码`',
      '',
      '### 小标题',
      '- 列表一',
      '• 圆点列表',
      '> 引用一行',
      '---',
      '| 带竖线 | 文本 |',
      '首行里的 #1 与 C# 不是标签',
      '尾部字面 #不是标签',
      '反斜杠 \\ 与 \\# 字面量',
    ].join('\n');
    const multiDetailItem = [
      '第一行要点',
      '第二行 **加粗**',
      '',
      '• 子列表',
      '### 小标题',
      '> 引用',
      '---',
      '| a | b |',
      '#不是标签',
    ].join('\n');
    const structured = {
      title: '多行往返',
      desc: '单行说明',
      nodes: [
        { id: 'm1', title: '多行节点', detail, details: ['单行要点', multiDetailItem], tags: ['甲', '形态:列表'] },
        {
          id: 'm2',
          title: '对照条目多行',
          detail: '',
          details: ['左: 第一行\n第二行', '右: 甲\n\n乙'],
          tags: [],
        },
        {
          id: 'm3',
          title: '首行尾标签样文本',
          detail: '首行说明 #首行标签\n结尾 #正文标签',
          details: [],
          tags: ['真标签'],
        },
      ],
      edges: [
        { source: 'm1', target: 'm2' },
        { source: 'm2', target: 'm3' },
      ],
    };
    const md = serializeArchMd(structured);
    const p1 = parseArchMd(md);
    assert.deepEqual(p1.nodes, structured.nodes, '多行 detail/details 应 100% 无损往返');
    assert.equal(serializeArchMd(p1), md, '多行序列化应幂等');
    assert.deepEqual(p1.nodes[0].tags, ['甲', '形态:列表'], '续行里的 # 文本不得变成标签');
    assert.equal(p1.nodes[0].detail.includes('### 小标题'), true);
    assert.equal(p1.nodes[0].detail.includes('尾部字面 #不是标签'), true);
    assert.equal(p1.nodes[0].detail.includes('| 带竖线 | 文本 |'), true);
    assert.equal(p1.nodes[0].detail.includes('反斜杠 \\ 与 \\# 字面量'), true);
    assert.equal(p1.nodes[1].details[0], '左: 第一行\n第二行');
    assert.equal(p1.nodes[1].details[1], '右: 甲\n\n乙');
    assert.ok(md.includes('\n  |\n'), '空行续行应写成 2 空格 + |');
    assert.ok(md.includes('\n    |\n'), '要点内空行续行应写成 4 空格 + |');

    // 单行内容序列化与现行格式 100% 一致
    const single = serializeArchMd({
      title: 'T',
      nodes: [{ id: 's', title: 'S', detail: '一行说明', details: ['单条'], tags: ['标签'] }],
      edges: [],
    });
    assert.ok(single.includes('- [s] S | 一行说明 #标签\n  - 单条'), single);

    // CRLF 统一规范为 \\n，首尾空白行去除、段落空行保留
    const crlf = {
      title: 'T',
      nodes: [
        {
          id: 'c',
          title: 'C',
          detail: '第一行\r\n\r\n第二行  ',
          details: ['甲\r\n乙', '\n\r\n末行\n\n'],
          tags: [],
        },
      ],
      edges: [],
    };
    const back = parseArchMd(serializeArchMd(crlf));
    assert.equal(back.nodes[0].detail, '第一行\n\n第二行');
    assert.deepEqual(back.nodes[0].details, ['甲\n乙', '末行']);
  });

  await test('修复复现 3：汇合边顺序不同时不得压缩（保留 c, b -> d 原序）', () => {
    const md = '# 边序\n\n## 节点\n- [a] A\n- [b] B\n- [c] C\n- [d] D\n\n## 连线\na -> b, c\nc, b -> d\n';
    const p1 = parseArchMd(md);
    assert.deepEqual(
      p1.edges.map((e) => [e.source, e.target]),
      [
        ['a', 'b'],
        ['a', 'c'],
        ['c', 'd'],
        ['b', 'd'],
      ],
    );
    const s1 = serializeArchMd(p1);
    assert.ok(s1.includes('a -> b, c'), `应保留分叉行，实际：${s1}`);
    assert.ok(s1.includes('c, b -> d'), `汇合节点顺序不同应保留独立行 c, b -> d，实际：${s1}`);
    assert.equal(s1.includes('a -> b, c -> d'), false, '顺序不一致时不得压缩为一条链');
    const p2 = parseArchMd(s1);
    assert.deepEqual(p2, p1, 'parse → serialize → parse 边数组原序应完全一致');
    assert.deepEqual(
      p2.edges.map((e) => [e.source, e.target]),
      [
        ['a', 'b'],
        ['a', 'c'],
        ['c', 'd'],
        ['b', 'd'],
      ],
    );
    assert.equal(serializeArchMd(p2), s1);
  });

  await test('低-2 容错：剥离 BOM；跳过 ``` 围栏代码块；未知二级标题内不解析节点与连线', () => {
    const md = [
      '\uFEFF# BOM 标题',
      '> 带 BOM 的方案说明',
      '',
      '```markdown',
      '# 假标题',
      '> 假说明',
      '',
      '## 节点',
      '- [fake1] 假节点 | 假简介 #假标签',
      '  - 假细节',
      '',
      '## 连线',
      'fake1 -> fake2',
      '```',
      '',
      '## 节点',
      '- [real1] 真节点 | 真简介 #真标签',
      '- [real2] 另一真节点',
      '',
      '## 连线',
      'real1 -> real2 : 真连线',
      '',
      '## 未知小节',
      '- [ghost] 不应解析的节点 | 说明 #乱入',
      'real1 -> ghost : 不应解析的连线',
      '',
      '```',
      '- [ghost2] 围栏里的假节点',
      'real2 -> ghost2',
      '```',
      '',
    ].join('\n');
    const p = parseArchMd(md);
    assert.equal(p.title, 'BOM 标题');
    assert.equal(p.desc, '带 BOM 的方案说明');
    assert.deepEqual(
      p.nodes.map((n) => n.id),
      ['real1', 'real2'],
      '只解析真实节点段，围栏与未知段里的节点都不应生效',
    );
    assert.deepEqual(
      p.edges.map((e) => [e.id, e.label]),
      [['real1->real2', '真连线']],
      '只解析真实连线段，围栏与未知段里的箭头都不应生效',
    );
    assert.equal(
      p.nodes.some((n) => ['fake1', 'ghost', 'ghost2'].includes(n.id)),
      false,
    );
    assert.equal(parseArchMd('\uFEFF# 仅标题').title, '仅标题', 'BOM 后仅标题也能识别');
    const tilted = parseArchMd('# T\n\n~~~\n## 节点\n- [x] 假节点\n~~~\n\n## 节点\n- [y] 真节点\n');
    assert.deepEqual(tilted.nodes.map((n) => n.id), ['y'], '波浪号围栏同样跳过');
  });

  await test('中-1 标签歧义：标题/简介结尾 #文本 往返不误当标签、不触发形态/颜色标记', () => {
    const structured = {
      title: '歧义往返',
      desc: '',
      nodes: [
        { id: 'a', title: '普通标题', detail: '说明 #重点', details: [], tags: [] },
        { id: 'b', title: '普通标题', detail: '说明 #形态:想法', details: [], tags: [] },
        { id: 'c', title: '普通标题', detail: '说明 #颜色:松绿', details: [], tags: [] },
        { id: 'd', title: '标题结尾 #重点', detail: '', details: [], tags: [] },
        { id: 'e', title: '标题结尾 #形态:想法', detail: '', details: [], tags: [] },
        { id: 'f', title: '标题结尾 #颜色:雾蓝', detail: '', details: [], tags: ['真标签'] },
        {
          id: 'g',
          title: '含 # 的标题',
          detail: '说明 #重点 #形态:想法 #真实标签',
          details: [],
          tags: ['真实标签'],
        },
        {
          id: 'h',
          title: 'C# 路径',
          detail: '反斜杠 \\#不是转义 #重点',
          details: [],
          tags: ['颜色:松绿', '形态:要点'],
        },
        { id: 'i', title: '混合', detail: '', details: [], tags: [] },
      ],
      edges: [{ source: 'a', target: 'b', label: '' }],
    };
    const md = serializeArchMd(structured);
    const back = parseArchMd(md);
    assert.deepEqual(back.nodes, structured.nodes, 'parse(serialize(...)) 节点字段应完全一致');
    assert.equal(serializeArchMd(back), md, '序列化应幂等');

    // 文本里的 #形态:/#颜色: 不得进入 tags（不会误触发隐藏形态/颜色标记）
    assert.equal(back.nodes[1].detail, '说明 #形态:想法');
    assert.deepEqual(back.nodes[1].tags, []);
    assert.equal(back.nodes[2].detail, '说明 #颜色:松绿');
    assert.deepEqual(back.nodes[2].tags, []);
    assert.equal(back.nodes[3].title, '标题结尾 #重点');
    assert.deepEqual(back.nodes[3].tags, []);
    assert.equal(back.nodes[4].title, '标题结尾 #形态:想法');
    assert.deepEqual(back.nodes[4].tags, []);
    assert.equal(back.nodes[5].title, '标题结尾 #颜色:雾蓝');
    assert.deepEqual(back.nodes[5].tags, ['真标签']);
    assert.equal(back.nodes[6].detail, '说明 #重点 #形态:想法 #真实标签');
    assert.deepEqual(back.nodes[6].tags, ['真实标签']);
    assert.equal(back.nodes[7].detail, '反斜杠 \\#不是转义 #重点');
    assert.deepEqual(back.nodes[7].tags, ['颜色:松绿', '形态:要点']);

    // 旧语法向后兼容：未转义的行尾 #标签 仍然是标签
    const legacy = parseArchMd('# 旧语法\n\n## 节点\n- [p] 标题 | 说明 #重点 #形态:想法\n- [q] 仅标题 #终点\n');
    assert.equal(legacy.nodes[0].detail, '说明');
    assert.deepEqual(legacy.nodes[0].tags, ['重点', '形态:想法']);
    assert.equal(legacy.nodes[1].title, '仅标题');
    assert.deepEqual(legacy.nodes[1].tags, ['终点']);

    // 含空格 / # / | 的标签样文本不按标签解析，仍作为正文完整保留
    const odd = parseArchMd(
      '# 奇形\n\n## 节点\n- [r] 标题 | 简介 #带 空格\n- [s] 标题 | 简介 #a#b\n- [t] 标题 | 简介 #a|b\n',
    );
    for (const n of odd.nodes) assert.deepEqual(n.tags, []);
    assert.equal(odd.nodes[0].detail, '简介 #带 空格');
    assert.equal(odd.nodes[1].detail, '简介 #a#b');
    assert.equal(odd.nodes[2].detail, '简介 #a|b');
    const oddMd = serializeArchMd(odd);
    assert.deepEqual(parseArchMd(oddMd), odd, '含非法标签样文本应作为正文稳定往返');
    assert.equal(serializeArchMd(parseArchMd(oddMd)), oddMd);
  });

  await test('中-1 标签校验：含空白/#/| 的标签被拒绝或规范化，与前端口径一致且往返稳定', () => {
    const input = {
      title: '标签规范',
      desc: '',
      nodes: [
        {
          id: 'n1',
          title: '节点',
          detail: '',
          details: [],
          tags: [
            '正常',
            '带 空格',
            '带#号',
            'a|b',
            '#前缀',
            ' 前后空白 ',
            '##双前缀',
            '',
            '   ',
            '重复',
            '重复',
          ],
        },
      ],
      edges: [],
    };
    const normalized = normalizeNodes(input.nodes);
    assert.deepEqual(normalized[0].tags, ['正常', '前缀', '前后空白', '双前缀', '重复']);
    const md = serializeArchMd(input);
    const back = parseArchMd(md);
    assert.deepEqual(back.nodes[0].tags, ['正常', '前缀', '前后空白', '双前缀', '重复']);
    assert.equal(serializeArchMd(back), md);
    assert.equal(md.includes('带 空格'), false);
    assert.equal(md.includes('带#号'), false);
    assert.equal(md.includes('a|b'), false);

    // 合法标签（含隐藏标记与全角冒号）完整往返
    const validTags = ['待确认', '颜色:松绿', '形态：横排', '颜色：雾蓝', '形态:要点'];
    const validMd = serializeArchMd({
      title: 'T',
      nodes: [{ id: 'n', title: 'N', tags: validTags }],
      edges: [],
    });
    assert.deepEqual(parseArchMd(validMd).nodes[0].tags, validTags);
    assert.equal(serializeArchMd(parseArchMd(validMd)), validMd);
  });

  // ======================= 2. 序列化 =======================
  section('2. 序列化（往返、幂等、边序稳定、零坐标）');

  await test('serialize → parse 往返一致，且再次序列化完全幂等', () => {
    const p1 = parseArchMd(SAMPLE_MD);
    const md1 = serializeArchMd(p1);
    const p2 = parseArchMd(md1);
    assert.deepEqual(p2, p1);
    assert.equal(serializeArchMd(p2), md1);

    // 压缩成极简连线写法
    assert.ok(md1.includes('a -> b, c'), '分叉应压缩为 a -> b, c');
    assert.ok(md1.includes('b, c -> d : 证据汇合'), '汇合应压缩为 b, c -> d : 证据汇合');
    assert.ok(md1.includes('a -> b, c'), '保留原序');
  });

  await test('串联链自动压缩为 a -> b -> c', () => {
    const md = serializeArchMd({
      title: '链测试',
      desc: '',
      nodes: [
        { id: 'a', title: 'A' },
        { id: 'b', title: 'B' },
        { id: 'c', title: 'C' },
      ],
      edges: [
        { source: 'a', target: 'b' },
        { source: 'b', target: 'c' },
      ],
    });
    assert.ok(md.includes('a -> b -> c'), '应输出 a -> b -> c');
    const reparsed = parseArchMd(md);
    assert.deepEqual(
      reparsed.edges.map((e) => [e.source, e.target]),
      [
        ['a', 'b'],
        ['b', 'c'],
      ],
    );
  });

  await test('分叉接汇合可压为 a -> b, c -> d 且解析后边序与语义不变', () => {
    const board = {
      title: '菱形',
      desc: '',
      nodes: ['a', 'b', 'c', 'd'].map((id) => ({ id, title: id.toUpperCase() })),
      edges: [
        { source: 'a', target: 'b', label: '链路' },
        { source: 'a', target: 'c', label: '链路' },
        { source: 'b', target: 'd', label: '链路' },
        { source: 'c', target: 'd', label: '链路' },
      ],
    };
    const md = serializeArchMd(board);
    assert.ok(md.includes('a -> b, c -> d : 链路'), '应输出 a -> b, c -> d : 链路，实际：' + md);
    const p = parseArchMd(md);
    assert.deepEqual(
      p.edges.map((e) => [e.source, e.target, e.label]),
      board.edges.map((e) => [e.source, e.target, e.label]),
    );
    assert.equal(serializeArchMd(p), md);
  });

  await test('不同标签交替时仍保持 edges 原序（revision 稳定）', () => {
    const board = {
      title: '顺序',
      nodes: ['a', 'b', 'c', 'd', 'e', 'f'].map((id) => ({ id, title: id.toUpperCase() })),
      edges: [
        { source: 'a', target: 'b', label: '' },
        { source: 'c', target: 'd', label: '甲' },
        { source: 'e', target: 'f', label: '' },
        { source: 'b', target: 'c', label: '' },
      ],
    };
    const md = serializeArchMd(board);
    const p = parseArchMd(md);
    assert.deepEqual(
      p.edges.map((e) => [e.source, e.target, e.label]),
      [
        ['a', 'b', ''],
        ['c', 'd', '甲'],
        ['e', 'f', ''],
        ['b', 'c', ''],
      ],
    );
    assert.equal(serializeArchMd(p), md);
  });

  await test('标题/方案说明保持单行；卡片正文与要点保留换行；序列化不含任何坐标或布局信息', () => {
    const md = serializeArchMd({
      title: '标题\n第二行',
      desc: '说明\r\n换行',
      nodes: [{ id: 'n1', title: '节点\n换行', detail: '简介\n换行', tags: ['标签'], details: ['细\n节'] }],
      edges: [{ source: 'n1', target: 'n1' }],
    });
    assert.ok(md.startsWith('# 标题 第二行\n> 说明 换行\n'));
    assert.ok(md.includes('- [n1] 节点 换行 | 简介 #标签\n  | 换行\n  - 细\n    | 节\n'), md);
    assert.equal(containsLayoutData(md), false);
    assert.equal(md.includes('"positions"'), false);
    assert.equal(md.includes('"viewport"'), false);
    assert.equal(md.includes('zoom'), false);
    assert.equal(containsLayoutData(serializeArchMd(parseArchMd(SAMPLE_MD))), false);
  });

  await test('layout 规范化：缺失时为稳定空值 {positions:{}, viewport:null}', () => {
    assert.deepEqual(normalizeLayout(undefined), { positions: {}, viewport: null });
    assert.deepEqual(normalizeLayout({}), { positions: {}, viewport: null });
    assert.deepEqual(normalizeLayout({ positions: { a: { x: '1.234', y: 2 }, bad: { x: 'NaN', y: 1 } } }), {
      positions: { a: { x: 1.23, y: 2 } },
      viewport: null,
    });
    assert.deepEqual(normalizeLayout({ viewport: { x: 1, y: 2, zoom: 0.5 } }).viewport, { x: 1, y: 2, zoom: 0.5 });
  });

  await test('layout 规范化：edgeBends 可选字段（无弯折不带 key，非法条目被丢弃）', () => {
    const empty = normalizeLayout({ positions: {}, viewport: null });
    assert.equal('edgeBends' in empty, false, '无弯折时不应出现 edgeBends key');
    const norm = normalizeLayout({
      edgeBends: {
        'n1->n2': { dx: '30.126', dy: -12 },
        'n1->n2-zero': { dx: 0.1, dy: 0.1 },
        bad: { dx: 1, dy: 1 },
        'n2->n2': { dx: 1, dy: 1 },
        'n1->n2->n3': { dx: 1, dy: 1 },
        'n3->n4': { dx: 'NaN', dy: 5 },
      },
    });
    assert.deepEqual(norm.edgeBends, { 'n1->n2': { dx: 30.13, dy: -12 } });
    const pruned = pruneLayoutToNodes(
      { positions: { n1: { x: 0, y: 0 } }, edgeBends: { 'n1->n2': { dx: 10, dy: 0 }, 'n2->n3': { dx: 5, dy: 5 } } },
      [{ id: 'n1' }],
      [{ id: 'n2->n3', source: 'n2', target: 'n3' }],
    );
    assert.deepEqual(pruned.edgeBends, { 'n2->n3': { dx: 5, dy: 5 } });
    assert.equal('edgeBends' in pruneLayoutToNodes({ edgeBends: { 'n1->n2': { dx: 5, dy: 0 } } }, [], []), false);
  });

  // ======================= 3. 预置示例 =======================
  section('3. 预置中文示例方案（含分叉与汇合、独立布局缓存）');

  await test('server/presets 下保留 2 套示例，均含分叉、汇合、标签、缩进详情且零坐标', async () => {
    const mdFiles = (await fsp.readdir(PRESETS_DIR)).filter((f) => f.endsWith('.arch.md'));
    assert.ok(mdFiles.length >= 2, `应至少有 2 套示例，实际 ${mdFiles.length}`);
    for (const file of mdFiles.slice(0, 2)) {
      const id = file.slice(0, -'.arch.md'.length);
      const md = await fsp.readFile(path.join(PRESETS_DIR, file), 'utf8');
      const p = parseArchMd(md);
      assert.ok(p.nodes.length >= 8, `${id} 节点数应 >= 8`);
      assert.ok(/[\u4e00-\u9fa5]{3,}/.test(p.title), `${id} 标题应为中文`);
      const outDeg = new Map();
      const inDeg = new Map();
      for (const e of p.edges) {
        outDeg.set(e.source, (outDeg.get(e.source) || 0) + 1);
        inDeg.set(e.target, (inDeg.get(e.target) || 0) + 1);
      }
      assert.ok([...outDeg.values()].some((d) => d >= 2), `${id} 应包含并联分叉`);
      assert.ok([...inDeg.values()].some((d) => d >= 2), `${id} 应包含并联汇合`);
      assert.ok(p.edges.some((e) => e.label), `${id} 应包含带标签连线`);
      assert.ok(p.nodes.some((n) => n.tags.length > 0), `${id} 应包含 #标签`);
      assert.ok(p.nodes.some((n) => n.details.length > 0), `${id} 应包含缩进详情`);
      assert.equal(containsLayoutData(md), false, `${id} 不应包含坐标`);
      // 预置示例为规范输出，往返完全幂等
      assert.equal(serializeArchMd(p), md, `${id} 序列化应幂等`);
      // 独立布局缓存存在且包含全部节点坐标
      const layoutFile = path.join(PRESETS_DIR, `${id}.layout.json`);
      const layout = JSON.parse(await fsp.readFile(layoutFile, 'utf8'));
      assert.equal(layout.version, 1);
      for (const n of p.nodes) assert.ok(layout.positions[n.id], `${id} 布局缺少节点 ${n.id} 的坐标`);
      assert.ok(layout.viewport && layout.viewport.zoom > 0, `${id} 布局应含视口`);
    }
  });

  // ======================= 4. 启动服务 =======================
  section('4. 启动本地服务（临时测试目录）');

  app = await createApp({
    boardsDir: BOARDS_DIR,
    backupDir: BACKUP_DIR,
    // 强制隔离前端构建产物：即使真实 web/dist 已存在，也固定验证占位页分支
    webDistDir: path.join(TMP_ROOT, 'no-dist'),
    seed: false,
    watch: true,
    quiet: true,
  });
  server = app.server;
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const port = server.address().port;
  baseUrl = `http://127.0.0.1:${port}`;

  async function api(method, urlPath, body, opts = {}) {
    const init = { method, headers: {} };
    if (body !== undefined && body !== null && !opts.rawBody) {
      init.headers['Content-Type'] = 'application/json';
      init.body = JSON.stringify(body);
    } else if (opts.rawBody !== undefined) {
      init.headers['Content-Type'] = 'application/json';
      init.body = opts.rawBody;
    }
    const res = await fetch(baseUrl + urlPath, init);
    const text = await res.text();
    let json = null;
    try {
      json = JSON.parse(text);
    } catch {
      json = null;
    }
    return { status: res.status, json, text, headers: res.headers };
  }

  await test('健康检查返回真实 boardsDir，初始空列表', async () => {
    const h = await api('GET', '/api/health');
    assert.equal(h.status, 200);
    assert.equal(h.json.ok, true);
    assert.equal(h.json.service, 'arch-canvas');
    assert.equal(h.json.boardsDir, path.resolve(BOARDS_DIR));
    assert.ok(path.isAbsolute(h.json.boardsDir), 'boardsDir 应为绝对路径');
    const list = await api('GET', '/api/boards');
    assert.equal(list.status, 200);
    assert.deepEqual(list.json, { boards: [] });
  });

  await test('无 web/dist 时托管占位页：GET / 返回 200 HTML；不支持的方法 405；OPTIONS 无 Origin 返回 204 且无通配 ACAO', async () => {
    const home = await api('GET', '/');
    assert.equal(home.status, 200);
    assert.match(home.headers.get('content-type') || '', /text\/html/);
    assert.match(home.text, /ArchCanvas 后端服务已启动/);
    assert.equal(home.headers.get('access-control-allow-origin'), null, '静态/占位页不应返回通配 CORS');
    const opt = await fetch(baseUrl + '/api/boards', { method: 'OPTIONS' });
    assert.equal(opt.status, 204);
    assert.equal(opt.headers.get('access-control-allow-origin'), null, '无 Origin 的 OPTIONS 不应返回 ACAO');
    const patch = await api('PATCH', '/api/boards');
    assert.equal(patch.status, 405);
    assert.ok(patch.json && patch.json.error);
  });

  await test('有 web/dist 时托管前端静态产物：首页、SPA 回退、静态资源 MIME 与缺失资源 404', async () => {
    // 用独立的临时 web/dist 夹具验证，不依赖也不改动真实 web/dist
    const fixtureDist = path.join(TMP_ROOT, 'fixture-dist');
    await fsp.mkdir(path.join(fixtureDist, 'assets'), { recursive: true });
    await fsp.writeFile(
      path.join(fixtureDist, 'index.html'),
      '<!doctype html><html lang="zh-CN"><head><title>架构画板</title></head><body><div id="root">正式首页</div><script type="module" src="/assets/app.js"></script></body></html>',
      'utf8',
    );
    await fsp.writeFile(path.join(fixtureDist, 'assets', 'app.js'), 'console.log("arch-canvas");\n', 'utf8');

    const distApp = await createApp({
      boardsDir: path.join(TMP_ROOT, 'dist-boards'),
      backupDir: path.join(TMP_ROOT, 'dist-backup'),
      webDistDir: fixtureDist,
      seed: false,
      watch: false,
      quiet: true,
    });
    await new Promise((resolve, reject) => {
      distApp.server.once('error', reject);
      distApp.server.listen(0, '127.0.0.1', resolve);
    });
    const distBase = `http://127.0.0.1:${distApp.server.address().port}`;
    try {
      const home = await fetch(`${distBase}/`);
      assert.equal(home.status, 200);
      assert.match(home.headers.get('content-type') || '', /text\/html/);
      const homeHtml = await home.text();
      assert.ok(homeHtml.includes('正式首页'), '应返回 web/dist/index.html 而非占位页');
      assert.equal(homeHtml.includes('ArchCanvas 后端服务已启动'), false);

      const spa = await fetch(`${distBase}/boards/anything`);
      assert.equal(spa.status, 200);
      assert.ok((await spa.text()).includes('正式首页'), '无扩展名路径应 SPA 回退到 index.html');

      const asset = await fetch(`${distBase}/assets/app.js`);
      assert.equal(asset.status, 200);
      assert.match(asset.headers.get('content-type') || '', /javascript/);
      assert.ok((await asset.text()).includes('arch-canvas'));

      const missing = await fetch(`${distBase}/assets/missing.js`);
      assert.equal(missing.status, 404, '缺失的静态资源不应回退为 index.html');

      const apiStill = await fetch(`${distBase}/api/health`);
      assert.equal(apiStill.status, 200);
      assert.equal((await apiStill.json()).ok, true);

      // /api 精确路径必须 404 JSON，不能回退到 SPA index.html
      const apiRoot = await fetch(`${distBase}/api`);
      assert.equal(apiRoot.status, 404, '有 web/dist 时 GET /api 也应返回 404');
      assert.match(apiRoot.headers.get('content-type') || '', /application\/json/);
      const apiRootBody = await apiRoot.json();
      assert.ok(apiRootBody && apiRootBody.error, 'GET /api 应返回中文错误 JSON');
      assert.equal((await (await fetch(`${distBase}/`)).text()).includes('正式首页'), true);
    } finally {
      await distApp.close();
    }
  });

  // ======================= 5. REST CRUD =======================
  section('5. REST 接口：新建 / 读取 / 保存 / 复制 / 列表 / 删除备份');

  let boardId;
  let board1;

  await test('POST /api/boards 新建空白板：自动生成 URL 安全 id，返回 201 + Board', async () => {
    const res = await api('POST', '/api/boards', { title: '结构化测试方案' });
    assert.equal(res.status, 201);
    board1 = res.json;
    boardId = board1.id;
    assert.match(boardId, /^[a-z0-9-]+$/, 'id 必须是 URL 安全字符');
    assert.equal(board1.title, '结构化测试方案');
    assert.deepEqual(board1.nodes, []);
    assert.deepEqual(board1.edges, []);
    assert.deepEqual(board1.layout, { positions: {}, viewport: null });
    assert.match(board1.revision, /^[0-9a-f]{8}$/);
    assert.ok(board1.archMd.includes('# 结构化测试方案'));
    assert.ok(board1.updatedAt && !Number.isNaN(Date.parse(board1.updatedAt)));
    assert.ok(fs.existsSync(path.join(BOARDS_DIR, `${boardId}.arch.md`)));
    assert.ok(fs.existsSync(path.join(BOARDS_DIR, '.layout', `${boardId}.layout.json`)));
  });

  await test('GET /api/boards/:id 读取与列表元信息一致；不存在的 id 返回 404；非法 id 返回 400', async () => {
    const got = await api('GET', `/api/boards/${boardId}`);
    assert.equal(got.status, 200);
    assert.deepEqual(got.json, board1);

    const list = await api('GET', '/api/boards');
    assert.equal(list.status, 200);
    assert.equal(list.json.boards.length, 1);
    assert.deepEqual(list.json.boards[0], {
      id: boardId,
      title: board1.title,
      desc: '',
      nodeCount: 0,
      edgeCount: 0,
      revision: board1.revision,
      updatedAt: board1.updatedAt,
    });

    const missing = await api('GET', '/api/boards/not-exists');
    assert.equal(missing.status, 404);
    assert.ok(missing.json.error);
    const bad = await api('GET', '/api/boards/bad%2Fid');
    assert.equal(bad.status, 400);
    assert.ok(bad.json.error);
  });

  await test('PUT 结构化保存：写 .arch.md 与 .layout.json 分离，清理僵尸坐标，返回完整 Board', async () => {
    const sb = sampleBoard();
    const positions = { n1: { x: 10, y: 20 }, n2: { x: 150, y: 0 }, n3: { x: 150, y: 120 }, ghost: { x: 999, y: 999 } };
    const res = await api('PUT', `/api/boards/${boardId}`, {
      nodes: sb.nodes,
      edges: sb.edges,
      title: sb.title,
      desc: sb.desc,
      layout: { positions, viewport: { x: 3, y: 4, zoom: 1.1 } },
      clientId: 'cli-1',
    });
    assert.equal(res.status, 200);
    const b = res.json;
    assert.equal(b.id, boardId);
    assert.equal(b.title, sb.title);
    assert.equal(b.desc, sb.desc);
    assert.deepEqual(b.nodes, sb.nodes);
    assert.deepEqual(b.edges, sb.edges);
    assert.deepEqual(b.layout.positions, {
      n1: { x: 10, y: 20 },
      n2: { x: 150, y: 0 },
      n3: { x: 150, y: 120 },
    });
    assert.deepEqual(b.layout.viewport, { x: 3, y: 4, zoom: 1.1 });
    assert.match(b.revision, /^[0-9a-f]{8}$/);
    assert.notEqual(b.revision, board1.revision);

    // .arch.md 极简且无坐标
    assert.equal(containsLayoutData(b.archMd), false);
    assert.ok(b.archMd.includes('n1 -> n2, n3'));
    assert.ok(b.archMd.includes('n2, n3 -> n4 : 证据汇合'));
    assert.ok(b.archMd.includes('#起点 #已确认'));
    assert.ok(b.archMd.includes('  - 界定概念'));
    const diskMd = await fsp.readFile(path.join(BOARDS_DIR, `${boardId}.arch.md`), 'utf8');
    assert.equal(diskMd, b.archMd);

    // 独立布局文件包含坐标与视口
    const diskLayout = JSON.parse(await fsp.readFile(path.join(BOARDS_DIR, '.layout', `${boardId}.layout.json`), 'utf8'));
    assert.equal(diskLayout.version, 1);
    assert.deepEqual(diskLayout.positions, b.layout.positions);
    assert.deepEqual(diskLayout.viewport, b.layout.viewport);
    assert.equal(diskLayout.positions.ghost, undefined, '僵尸坐标应被清理');

    // 再 GET 应完全一致（revision 稳定）
    const again = await api('GET', `/api/boards/${boardId}`);
    assert.deepEqual(again.json, b);
    board1 = b;
  });

  await test('PUT 仅保存视口：positions 与语义保持不变，viewport 更新', async () => {
    const before = (await api('GET', `/api/boards/${boardId}`)).json;
    const res = await api('PUT', `/api/boards/${boardId}`, {
      layout: { viewport: { x: 12, y: -8, zoom: 0.75 } },
      clientId: 'cli-1',
    });
    assert.equal(res.status, 200);
    const b = res.json;
    assert.deepEqual(b.layout.positions, before.layout.positions);
    assert.deepEqual(b.layout.viewport, { x: 12, y: -8, zoom: 0.75 });
    assert.deepEqual(b.nodes, before.nodes);
    assert.deepEqual(b.edges, before.edges);
    assert.equal(b.archMd, before.archMd);
    assert.notEqual(b.revision, before.revision, '视口变化应产生新 revision');
    board1 = b;
  });

  await test('PUT 结构化删除节点：悬空连线被清理、坐标不留僵尸、archMd 同步更新', async () => {
    const before = (await api('GET', `/api/boards/${boardId}`)).json;
    const keptNodes = before.nodes.filter((n) => n.id !== 'n2');
    const positions = {
      n1: before.layout.positions.n1,
      n3: before.layout.positions.n3,
      n4: { x: 320, y: 60 },
    };
    const res = await api('PUT', `/api/boards/${boardId}`, {
      nodes: keptNodes,
      edges: before.edges.filter((e) => e.source !== 'n2' && e.target !== 'n2'),
      layout: { positions },
      clientId: 'cli-1',
    });
    assert.equal(res.status, 200);
    const b = res.json;
    assert.deepEqual(b.nodes.map((n) => n.id), ['n1', 'n3', 'n4']);
    assert.deepEqual(
      b.edges.map((e) => e.id),
      ['n1->n3', 'n3->n4'],
    );
    assert.deepEqual(Object.keys(b.layout.positions).sort(), ['n1', 'n3', 'n4']);
    assert.equal(b.layout.viewport.zoom, 0.75, '未传 viewport 时保留旧视口');
    assert.equal(b.archMd.includes('n2'), false);
    board1 = b;
  });

  await test('PUT archMd 源码保存：按原文解析，未知节点坐标被清理', async () => {
    const raw = `# 源码保存测试
> 直接写极简文本

## 节点
- [n1] 立题 | 保留节点 #起点
- [n9] 新节点 | 来自源码保存

## 连线
n1 -> n9 : 新连线
`;
    const res = await api('PUT', `/api/boards/${boardId}`, { archMd: raw, clientId: 'cli-1' });
    assert.equal(res.status, 200);
    const b = res.json;
    assert.equal(b.title, '源码保存测试');
    assert.equal(b.desc, '直接写极简文本');
    assert.deepEqual(b.nodes.map((n) => n.id), ['n1', 'n9']);
    assert.deepEqual(
      b.edges.map((e) => [e.id, e.label]),
      [['n1->n9', '新连线']],
    );
    assert.deepEqual(Object.keys(b.layout.positions), ['n1']);
    assert.equal(b.archMd, raw);
    board1 = b;
  });

  await test('PUT 连线弯折 edgeBends：整表覆盖、清理失效边、仅存视口时保留、null 清空，落盘一致', async () => {
    const before = (await api('GET', `/api/boards/${boardId}`)).json;
    assert.equal('edgeBends' in before.layout, false, '未设弯折时布局不含 edgeBends');
    const res = await api('PUT', `/api/boards/${boardId}`, {
      layout: {
        edgeBends: {
          'n1->n9': { dx: 44.567, dy: -18 },
          'n1->ghost': { dx: 10, dy: 10 },
          'n9->n1': { dx: 10, dy: 10 },
        },
      },
      clientId: 'cli-1',
    });
    assert.equal(res.status, 200);
    const b = res.json;
    assert.deepEqual(b.layout.edgeBends, { 'n1->n9': { dx: 44.57, dy: -18 } });
    assert.deepEqual(b.layout.positions, before.layout.positions);
    assert.notEqual(b.revision, before.revision, '弯折变化应产生新 revision');
    const disk = JSON.parse(await fsp.readFile(path.join(BOARDS_DIR, '.layout', `${boardId}.layout.json`), 'utf8'));
    assert.deepEqual(disk.edgeBends, { 'n1->n9': { dx: 44.57, dy: -18 } });

    const vpRes = await api('PUT', `/api/boards/${boardId}`, { layout: { viewport: { x: 1, y: 2, zoom: 0.9 } } });
    assert.equal(vpRes.status, 200);
    assert.deepEqual(vpRes.json.layout.edgeBends, { 'n1->n9': { dx: 44.57, dy: -18 } }, '仅存视口时保留弯折');

    const clearRes = await api('PUT', `/api/boards/${boardId}`, { layout: { edgeBends: null } });
    assert.equal(clearRes.status, 200);
    assert.equal('edgeBends' in clearRes.json.layout, false, 'null 清空后布局不再含 edgeBends');
    const diskAfter = JSON.parse(await fsp.readFile(path.join(BOARDS_DIR, '.layout', `${boardId}.layout.json`), 'utf8'));
    assert.equal('edgeBends' in diskAfter, false);

    // 留一条弯折给后续「复制方案」用例：复制必须带走 edgeBends
    const again = await api('PUT', `/api/boards/${boardId}`, {
      layout: { edgeBends: { 'n1->n9': { dx: 12, dy: 6 } } },
    });
    assert.deepEqual(again.json.layout.edgeBends, { 'n1->n9': { dx: 12, dy: 6 } });
    board1 = again.json;
  });

  await test('PUT 校验：不存在的方案 404；非法 JSON 400；GET 仍正常', async () => {
    const nf = await api('PUT', '/api/boards/nope-board', { title: 'x' });
    assert.equal(nf.status, 404);
    assert.ok(nf.json.error);
    const badJson = await api('PUT', `/api/boards/${boardId}`, null, { rawBody: '{bad json' });
    assert.equal(badJson.status, 400);
    assert.ok(badJson.json.error);
    const got = await api('GET', `/api/boards/${boardId}`);
    assert.equal(got.status, 200);
    assert.equal(got.json.title, '源码保存测试');
  });

  let copyId;
  await test('POST 复制方案：带上 nodes/edges/layout/desc，title 用传入值，源方案不受影响', async () => {
    const source = (await api('GET', `/api/boards/${boardId}`)).json;
    const res = await api('POST', '/api/boards', { copyFrom: boardId, title: '对比方案 B' });
    assert.equal(res.status, 201);
    const copy = res.json;
    copyId = copy.id;
    assert.notEqual(copyId, boardId);
    assert.match(copyId, /^[a-z0-9-]+$/);
    assert.equal(copy.title, '对比方案 B');
    assert.equal(copy.desc, source.desc);
    assert.deepEqual(copy.nodes, source.nodes);
    assert.deepEqual(copy.edges, source.edges);
    assert.deepEqual(copy.layout, source.layout);
    assert.ok(fs.existsSync(path.join(BOARDS_DIR, `${copyId}.arch.md`)));
    assert.ok(fs.existsSync(path.join(BOARDS_DIR, '.layout', `${copyId}.layout.json`)));
    // 源方案不变
    const sourceAfter = (await api('GET', `/api/boards/${boardId}`)).json;
    assert.equal(sourceAfter.revision, source.revision);
  });

  await test('POST 校验：显式重复 id 返回 409；copyFrom 不存在返回 404；列表按 id 升序', async () => {
    const dup = await api('POST', '/api/boards', { id: boardId, title: '重复' });
    assert.equal(dup.status, 409);
    const noSrc = await api('POST', '/api/boards', { copyFrom: 'no-such-board', title: 'x' });
    assert.equal(noSrc.status, 404);
    const third = await api('POST', '/api/boards', { title: '独立第三板' });
    assert.equal(third.status, 201);
    const list = await api('GET', '/api/boards');
    const ids = list.json.boards.map((b) => b.id);
    assert.deepEqual(ids, [...ids].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)), '列表应按 id 升序');
    assert.equal(ids.length, 3);
    for (const meta of list.json.boards) {
      assert.equal(typeof meta.nodeCount, 'number');
      assert.equal(typeof meta.edgeCount, 'number');
      assert.match(meta.revision, /^[0-9a-f]{8}$/);
    }
  });

  // ======================= 6. SSE =======================
  section('6. SSE 热同步（hello / API 保存 / 外部改文件 / 外部新建与删除）');

  sse = openSse(`${baseUrl}/api/events`);
  let hello;
  let cursor = 0;

  await test('SSE 连接：Content-Type 为 text/event-stream，立即收到 hello', async () => {
    hello = await sse.waitFor((e) => e.type === 'hello', { label: 'hello' });
    assert.ok(Array.isArray(hello.boards));
    assert.ok(hello.boards.includes(boardId));
    assert.ok(hello.boards.includes(copyId));
    assert.equal(typeof hello.ts, 'number');
    assert.match(String(sse.headers['content-type'] || ''), /text\/event-stream/);
    assert.match(String(sse.headers['cache-control'] || ''), /no-cache/);
    assert.notEqual(sse.headers['access-control-allow-origin'], '*', 'SSE 不应返回通配 ACAO');
  });

  await test('API PUT 广播 board.updated(source=api)，revision 与响应及后续 GET 一致', async () => {
    cursor = sse.events.length;
    const before = (await api('GET', `/api/boards/${boardId}`)).json;
    const res = await api('PUT', `/api/boards/${boardId}`, {
      nodes: before.nodes,
      edges: before.edges,
      layout: { viewport: { x: 1, y: 1, zoom: 1.2 } },
      clientId: 'cli-sse',
    });
    assert.equal(res.status, 200);
    const ev = await sse.waitFor((e) => e.type === 'board.updated' && e.id === boardId && e.source === 'api', {
      from: cursor,
      label: 'api board.updated',
    });
    assert.equal(ev.revision, res.json.revision);
    assert.equal(ev.updatedAt, res.json.updatedAt);
    assert.equal(ev.clientId, 'cli-sse');
    const got = (await api('GET', `/api/boards/${boardId}`)).json;
    assert.equal(got.revision, ev.revision);
  });

  await test('外部直接修改 .arch.md → 推送 board.updated(source=external)，revision 与 GET 一致', async () => {
    cursor = sse.events.length;
    const file = path.join(BOARDS_DIR, `${boardId}.arch.md`);
    const before = await fsp.readFile(file, 'utf8');
    const edited = before.replace(
      '## 连线',
      '- [n10] 外部新增节点 | AI 直接改文件 #外部\n\n## 连线',
    ) + '';
    // 追加一条连线到末尾，确保参与解析
    const withEdge = edited.trimEnd() + '\nn9 -> n10 : 外部补线\n';
    await fsp.writeFile(file, withEdge, 'utf8');

    const ev = await sse.waitFor((e) => e.type === 'board.updated' && e.id === boardId && e.source === 'external', {
      from: cursor,
      timeout: 5000,
      label: 'external board.updated',
    });
    const got = (await api('GET', `/api/boards/${boardId}`)).json;
    assert.equal(ev.revision, got.revision, 'external 事件的 revision 应与下次 GET 一致');
    assert.equal(ev.updatedAt, got.updatedAt);
    assert.ok(got.nodes.some((n) => n.id === 'n10'), '外部新增节点应被解析');
    assert.ok(got.edges.some((e) => e.id === 'n9->n10' && e.label === '外部补线'));
    // 外部改动不写布局，布局保持不变
    assert.deepEqual(Object.keys(got.layout.positions), ['n1']);
  });

  await test('外部新建 .arch.md → 推送 board.created + board.updated(external)', async () => {
    cursor = sse.events.length;
    const extId = 'external-new-board';
    const extMd = `# 外部新建方案\n> 由 AI 直接写入\n\n## 节点\n- [p1] 起始节点 | 说明 #起点\n- [p2] 终止节点\n\n## 连线\np1 -> p2 : 完成\n`;
    await fsp.writeFile(path.join(BOARDS_DIR, `${extId}.arch.md`), extMd, 'utf8');
    const created = await sse.waitFor((e) => e.type === 'board.created' && e.id === extId, {
      from: cursor,
      timeout: 5000,
      label: 'external board.created',
    });
    assert.equal(created.title, '外部新建方案');
    const updated = await sse.waitFor((e) => e.type === 'board.updated' && e.id === extId && e.source === 'external', {
      from: cursor,
      timeout: 5000,
      label: 'external new board.updated',
    });
    const got = (await api('GET', `/api/boards/${extId}`)).json;
    assert.equal(got.revision, updated.revision);
    assert.equal(got.nodes.length, 2);
    assert.deepEqual(got.layout, { positions: {}, viewport: null }, '新板无布局时应返回稳定空值');

    // 外部删除该文件 → 推 board.deleted(external)
    cursor = sse.events.length;
    await fsp.rm(path.join(BOARDS_DIR, `${extId}.arch.md`));
    const deleted = await sse.waitFor((e) => e.type === 'board.deleted' && e.id === extId, {
      from: cursor,
      timeout: 5000,
      label: 'external board.deleted',
    });
    assert.equal(deleted.source, 'external');
    const afterDel = await api('GET', `/api/boards/${extId}`);
    assert.equal(afterDel.status, 404);
  });

  await test('自身 API 写入不会产生多余 external 回声事件', async () => {
    const from = sse.events.length;
    const before = (await api('GET', `/api/boards/${copyId}`)).json;
    const res = await api('PUT', `/api/boards/${copyId}`, {
      nodes: before.nodes,
      edges: before.edges,
      title: before.title,
      desc: before.desc,
      layout: { viewport: { x: 2, y: 2, zoom: 1 } },
      clientId: 'cli-echo',
    });
    assert.equal(res.status, 200);
    await sse.waitFor((e) => e.type === 'board.updated' && e.id === copyId && e.source === 'api', {
      from,
      label: 'api echo',
    });
    // 等待超过防抖窗口，确认没有 external 回声
    await new Promise((r) => setTimeout(r, 350));
    const externalEcho = sse.events.slice(from).filter((e) => e.id === copyId && e.source === 'external');
    assert.equal(externalEcho.length, 0, '自身写入不应触发 external 事件');
  });

  await test('写入 UI 状态与下划线元数据文件不会触发 board.* 外部同步事件', async () => {
    const from = sse.events.length;
    const put = await api('PUT', '/api/ui-state', { lastBoardId: boardId });
    assert.equal(put.status, 200);
    // 直接改写 _ui-state.json（模拟外部/其他进程写入）与下划线开头的元数据 .arch.md，watcher 都必须忽略
    const uiFile = path.join(BOARDS_DIR, '.layout', '_ui-state.json');
    const currentState = JSON.parse(await fsp.readFile(uiFile, 'utf8'));
    await fsp.writeFile(uiFile, JSON.stringify({ ...currentState, recentBoardIds: [boardId] }, null, 2), 'utf8');
    const metaFile = path.join(BOARDS_DIR, '_meta-probe.arch.md');
    await fsp.writeFile(metaFile, '# 下划线元数据不应被当成方案\n', 'utf8');
    await new Promise((r) => setTimeout(r, 350));
    const listDuring = (await api('GET', '/api/boards')).json.boards.map((b) => b.id);
    assert.equal(listDuring.includes('_meta-probe'), false, '下划线元数据文件存在时也不应出现在方案列表');
    await fsp.rm(metaFile, { force: true });
    await new Promise((r) => setTimeout(r, 250));
    const leaked = sse.events
      .slice(from)
      .filter((e) => e && typeof e.type === 'string' && e.type.startsWith('board.'));
    assert.deepEqual(leaked, [], '写 UI 状态 / 下划线元数据不应广播任何 board.* SSE 事件');
  });

  // ======================= 7. 删除备份 =======================
  section('7. DELETE 删除方案：先备份到 .backup/ 再删除');

  await test('删除方案前完整备份 .arch.md 与 .layout.json，原文件消失，SSE 推 board.deleted', async () => {
    const mdFile = path.join(BOARDS_DIR, `${copyId}.arch.md`);
    const layFile = path.join(BOARDS_DIR, '.layout', `${copyId}.layout.json`);
    const mdBefore = await fsp.readFile(mdFile, 'utf8');
    const layBefore = await fsp.readFile(layFile, 'utf8');
    cursor = sse.events.length;

    const res = await api('DELETE', `/api/boards/${copyId}`, { clientId: 'cli-del' });
    assert.equal(res.status, 200);
    assert.equal(res.json.ok, true);
    assert.equal(res.json.id, copyId);
    assert.ok(Array.isArray(res.json.backup));
    assert.equal(res.json.backup.length, 2, '应备份语义文件与布局文件');

    const backupMd = res.json.backup.find((p) => p.endsWith('.arch.md'));
    const backupLay = res.json.backup.find((p) => p.endsWith('.layout.json'));
    assert.ok(backupMd && backupMd.startsWith(BACKUP_DIR), '语义备份应位于 .backup 目录');
    assert.ok(backupLay && backupLay.startsWith(BACKUP_DIR), '布局备份应位于 .backup 目录');
    assert.equal(await fsp.readFile(backupMd, 'utf8'), mdBefore);
    assert.equal(await fsp.readFile(backupLay, 'utf8'), layBefore);

    assert.equal(fs.existsSync(mdFile), false, '原 .arch.md 应已删除');
    assert.equal(fs.existsSync(layFile), false, '原 .layout.json 应已删除');
    const gone = await api('GET', `/api/boards/${copyId}`);
    assert.equal(gone.status, 404);
    const list = await api('GET', '/api/boards');
    assert.equal(list.json.boards.some((b) => b.id === copyId), false);

    const ev = await sse.waitFor((e) => e.type === 'board.deleted' && e.id === copyId, {
      from: cursor,
      label: 'api board.deleted',
    });
    assert.equal(ev.source, 'api');
    assert.equal(ev.clientId, 'cli-del');
  });

  await test('删除不存在的方案返回 404；备份文件保留在 .backup 中可恢复', async () => {
    const nf = await api('DELETE', '/api/boards/no-such-board');
    assert.equal(nf.status, 404);
    const backups = await fsp.readdir(BACKUP_DIR);
    assert.ok(backups.some((f) => f.includes(copyId) && f.endsWith('.arch.md')));
    assert.ok(backups.some((f) => f.includes(copyId) && f.endsWith('.layout.json')));
  });

  await test('只剩最后一份方案时 DELETE 返回 200 并备份删除：boards 为空、重启仍为空；多份与并发删除正常', async () => {
    const guardRoot = path.join(TMP_ROOT, 'guard');
    const guardBoards = path.join(guardRoot, 'boards');
    const guardBackup = path.join(guardRoot, 'backup');
    await fsp.mkdir(path.join(guardBoards, '.layout'), { recursive: true });
    const mdA =
      '# 唯一保留方案\n> 删除保护测试\n\n## 节点\n- [a] 节点一 | 说明 #起点\n- [b] 节点二\n\n## 连线\na -> b : 保留连线\n';
    const layoutA =
      JSON.stringify(
        { version: 1, positions: { a: { x: 1, y: 2 }, b: { x: 3, y: 4 } }, viewport: { x: 0, y: 0, zoom: 1 } },
        null,
        2,
      ) + '\n';
    await fsp.writeFile(path.join(guardBoards, 'only-one.arch.md'), mdA, 'utf8');
    await fsp.writeFile(path.join(guardBoards, '.layout', 'only-one.layout.json'), layoutA, 'utf8');

    const startGuard = async () => {
      const guardApp = await createApp({
        boardsDir: guardBoards,
        backupDir: guardBackup,
        watch: false,
        quiet: true,
      });
      await new Promise((resolve, reject) => {
        guardApp.server.once('error', reject);
        guardApp.server.listen(0, '127.0.0.1', resolve);
      });
      return { guardApp, gBase: `http://127.0.0.1:${guardApp.server.address().port}` };
    };

    let { guardApp, gBase } = await startGuard();
    try {
      // 1) 只有 1 份：最后一份也允许删除，返回 200 + 完整备份，原文件与布局消失
      const del = await fetch(`${gBase}/api/boards/only-one`, {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ clientId: 'guard-test' }),
      });
      assert.equal(del.status, 200, '最后一份方案 DELETE 应返回 200');
      const delBody = await del.json();
      assert.equal(delBody.ok, true);
      assert.equal(delBody.id, 'only-one');
      assert.ok(Array.isArray(delBody.backup));
      assert.equal(delBody.backup.length, 2, '最后一份删除也应备份语义与布局两个文件');
      const backupMd = delBody.backup.find((f) => f.endsWith('.arch.md'));
      const backupLay = delBody.backup.find((f) => f.endsWith('.layout.json'));
      assert.ok(backupMd && backupMd.startsWith(guardBackup), '语义备份应位于 .backup 目录');
      assert.ok(backupLay && backupLay.startsWith(guardBackup), '布局备份应位于 .backup 目录');
      assert.equal(await fsp.readFile(backupMd, 'utf8'), mdA);
      assert.equal(await fsp.readFile(backupLay, 'utf8'), layoutA);
      assert.equal(fs.existsSync(path.join(guardBoards, 'only-one.arch.md')), false, '原 .arch.md 应已删除');
      assert.equal(fs.existsSync(path.join(guardBoards, '.layout', 'only-one.layout.json')), false, '原 layout 应已删除');
      const gone = await fetch(`${gBase}/api/boards/only-one`);
      assert.equal(gone.status, 404);
      const listAfterLast = await (await fetch(`${gBase}/api/boards`)).json();
      assert.deepEqual(listAfterLast.boards, [], '删除最后一份后 boards 列表应为空');

      // 2) 删除不存在的方案仍返回 404
      const nf = await fetch(`${gBase}/api/boards/no-such-board`, { method: 'DELETE' });
      assert.equal(nf.status, 404);
    } finally {
      await guardApp.close();
    }

    // 3) 空目录重启：仍为空，不自动生成预置示例；备份保留
    ({ guardApp, gBase } = await startGuard());
    try {
      const listRestart = await (await fetch(`${gBase}/api/boards`)).json();
      assert.deepEqual(listRestart.boards, [], '空目录重启后 boards 仍应为空');
      const mdFiles = (await fsp.readdir(guardBoards)).filter((f) => f.endsWith('.arch.md'));
      assert.deepEqual(mdFiles, [], '重启后不应自动生成任何 .arch.md');
      const layoutFiles = (await fsp.readdir(path.join(guardBoards, '.layout'))).filter((f) =>
        f.endsWith('.layout.json'),
      );
      assert.deepEqual(layoutFiles, [], '重启后不应自动生成任何方案布局文件（.layout/_ui-state.json 属于界面状态）');
      const keptBackups = (await fsp.readdir(guardBackup)).filter((f) => f.includes('only-one'));
      assert.equal(keptBackups.length, 2, '备份应在重启后保留');
    } finally {
      await guardApp.close();
    }

    // 4) 多份删除行为不变：先删一份另一份仍在，再删最后一份也成功
    ({ guardApp, gBase } = await startGuard());
    try {
      const createdA = await fetch(`${gBase}/api/boards`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: 'multi-a', title: '多份一' }),
      });
      assert.equal(createdA.status, 201);
      const createdB = await fetch(`${gBase}/api/boards`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: 'multi-b', title: '多份二' }),
      });
      assert.equal(createdB.status, 201);
      const listTwo = await (await fetch(`${gBase}/api/boards`)).json();
      assert.deepEqual(listTwo.boards.map((b) => b.id).sort(), ['multi-a', 'multi-b']);

      const delA = await fetch(`${gBase}/api/boards/multi-a`, { method: 'DELETE' });
      assert.equal(delA.status, 200);
      const delABody = await delA.json();
      assert.equal(delABody.ok, true);
      assert.ok(delABody.backup.some((f) => f.endsWith('.arch.md')), '多份删除仍应备份 .arch.md');
      assert.ok(delABody.backup.some((f) => f.endsWith('.layout.json')), '多份删除仍应备份 layout');
      assert.equal(fs.existsSync(path.join(guardBoards, 'multi-a.arch.md')), false);
      assert.equal(fs.existsSync(path.join(guardBoards, 'multi-b.arch.md')), true, '未删的方案应保留');
      const listOne = await (await fetch(`${gBase}/api/boards`)).json();
      assert.deepEqual(listOne.boards.map((b) => b.id), ['multi-b']);

      const delB = await fetch(`${gBase}/api/boards/multi-b`, { method: 'DELETE' });
      assert.equal(delB.status, 200);
      const delBBody = await delB.json();
      assert.equal(delBBody.ok, true);
      assert.ok(delBBody.backup.some((f) => f.endsWith('.arch.md')));
      const listEmpty = await (await fetch(`${gBase}/api/boards`)).json();
      assert.deepEqual(listEmpty.boards, [], '删完多份后 boards 应为空');

      // 5) 并发删除：删除队列串行执行，两份同时删都成功且不互相踩踏
      const raceA = await fetch(`${gBase}/api/boards`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: 'race-one', title: '并发一' }),
      });
      assert.equal(raceA.status, 201);
      const raceB = await fetch(`${gBase}/api/boards`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: 'race-two', title: '并发二' }),
      });
      assert.equal(raceB.status, 201);
      const [r1, r2] = await Promise.all([
        fetch(`${gBase}/api/boards/race-one`, { method: 'DELETE' }),
        fetch(`${gBase}/api/boards/race-two`, { method: 'DELETE' }),
      ]);
      assert.deepEqual([r1.status, r2.status], [200, 200], '并发删除两份都应返回 200');
      const listAfterRace = await (await fetch(`${gBase}/api/boards`)).json();
      assert.deepEqual(listAfterRace.boards, [], '并发删除后 boards 应为空');
      const remainMd = (await fsp.readdir(guardBoards)).filter((f) => f.endsWith('.arch.md'));
      assert.deepEqual(remainMd, []);

      // 同一份并发删两次：串行队列保证一次 200、一次 404，只产生一份备份
      const same = await fetch(`${gBase}/api/boards`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: 'race-same', title: '并发同份' }),
      });
      assert.equal(same.status, 201);
      const [s1, s2] = await Promise.all([
        fetch(`${gBase}/api/boards/race-same`, { method: 'DELETE' }),
        fetch(`${gBase}/api/boards/race-same`, { method: 'DELETE' }),
      ]);
      assert.deepEqual([s1.status, s2.status].sort((a, b) => a - b), [200, 404], '同份并发删除应一次成功一次 404');
      const sameBackups = (await fsp.readdir(guardBackup)).filter((f) => f.includes('race-same'));
      assert.equal(sameBackups.filter((f) => f.endsWith('.arch.md')).length, 1, '同份并发删除只应产生一份语义备份');
      assert.equal(sameBackups.filter((f) => f.endsWith('.layout.json')).length, 1, '同份并发删除只应产生一份布局备份');
    } finally {
      await guardApp.close();
    }
  });

  // ======================= 8. 并发写与 CORS/Origin/Host/Content-Type =======================
  section('8. 写操作并发安全（PUT/DELETE 按 id 串行）与 CORS/Origin/Host/Content-Type');

  await test('隔离临时目录中并发 PUT/DELETE 12 轮不复活：删除成功后 .arch.md/.layout 不存在，PUT 只可能先成功或后到 404', async () => {
    const results = [];
    for (let round = 1; round <= 12; round++) {
      const id = `race-put-del-${round}`;
      const created = await api('POST', '/api/boards', { id, title: `并发删除测试 ${round}` });
      assert.equal(created.status, 201, `第 ${round} 轮创建应成功`);
      const mdFile = path.join(BOARDS_DIR, `${id}.arch.md`);
      const layFile = path.join(BOARDS_DIR, '.layout', `${id}.layout.json`);
      assert.equal(fs.existsSync(mdFile), true);
      assert.equal(fs.existsSync(layFile), true);

      const putBody = {
        nodes: [{ id: 'n1', title: '并发写节点', detail: '竞态保存内容', details: ['竞态细节'], tags: ['并发'] }],
        edges: [],
        title: `并发写回标题 ${round}`,
        desc: '若删除后复活则本内容会出现在磁盘',
        layout: { positions: { n1: { x: 10, y: 20 } }, viewport: { x: 0, y: 0, zoom: 1 } },
        clientId: `race-put-${round}`,
      };
      // 交替发起顺序，覆盖 PUT 先到（先保存后删除）与 DELETE 先到（在途 PUT 排队后得 404）两种竞态
      const putCall = () => api('PUT', `/api/boards/${id}`, putBody);
      const delCall = () => api('DELETE', `/api/boards/${id}`, { clientId: `race-del-${round}` });
      let putRes;
      let delRes;
      if (round % 2 === 1) {
        [putRes, delRes] = await Promise.all([putCall(), delCall()]);
      } else {
        [delRes, putRes] = await Promise.all([delCall(), putCall()]);
      }

      assert.equal(delRes.status, 200, `第 ${round} 轮 DELETE 应返回 200`);
      assert.ok(
        [200, 404].includes(putRes.status),
        `第 ${round} 轮 PUT 只能返回 200（先于删除完成）或 404（删除后到达），实际 ${putRes.status}: ${putRes.text}`,
      );
      if (putRes.status === 404) {
        assert.ok(putRes.json && /不存在/.test(putRes.json.error), `第 ${round} 轮 404 应返回中文错误`);
      }

      // 等过 fs.watch 防抖窗口，确认 watcher / 在途写入都不会把已删文件写回复活
      await new Promise((r) => setTimeout(r, 150));
      assert.equal(fs.existsSync(mdFile), false, `第 ${round} 轮 .arch.md 删除后不应复活`);
      assert.equal(fs.existsSync(layFile), false, `第 ${round} 轮 .layout.json 删除后不应复活`);
      const got = await api('GET', `/api/boards/${id}`);
      assert.equal(got.status, 404, `第 ${round} 轮被删方案 GET 应返回 404`);
      const list = await api('GET', '/api/boards');
      assert.equal(
        list.json.boards.some((b) => b.id === id),
        false,
        `第 ${round} 轮列表不应包含已删方案`,
      );
      const backups = (await fsp.readdir(BACKUP_DIR)).filter((f) => f.startsWith(`${id}.`));
      assert.ok(backups.some((f) => f.endsWith('.arch.md')), `第 ${round} 轮删除应保留语义备份`);
      assert.ok(backups.some((f) => f.endsWith('.layout.json')), `第 ${round} 轮删除应保留布局备份`);
      results.push([putRes.status, delRes.status]);
    }
    assert.equal(results.length, 12);
  });

  await test('DELETE 完成之后到达的 PUT 返回 404 且不写回文件', async () => {
    const id = 'seq-put-after-delete';
    const created = await api('POST', '/api/boards', { id, title: '顺序删除后写入' });
    assert.equal(created.status, 201);
    const del = await api('DELETE', `/api/boards/${id}`, { clientId: 'seq-del' });
    assert.equal(del.status, 200);
    assert.equal(fs.existsSync(path.join(BOARDS_DIR, `${id}.arch.md`)), false);
    assert.equal(fs.existsSync(path.join(BOARDS_DIR, '.layout', `${id}.layout.json`)), false);
    const put = await api('PUT', `/api/boards/${id}`, {
      nodes: [{ id: 'n1', title: '不应写回' }],
      edges: [],
      title: '复活尝试',
      layout: { positions: { n1: { x: 1, y: 1 } } },
    });
    assert.equal(put.status, 404);
    assert.ok(put.json && /方案不存在/.test(put.json.error));
    assert.equal(fs.existsSync(path.join(BOARDS_DIR, `${id}.arch.md`)), false, 'PUT 404 后不得写回 .arch.md');
    assert.equal(fs.existsSync(path.join(BOARDS_DIR, '.layout', `${id}.layout.json`)), false, 'PUT 404 后不得写回 layout');
    assert.equal((await api('GET', `/api/boards/${id}`)).status, 404);
  });

  await test('CORS/Origin：恶意 Origin 的 OPTIONS/GET/POST 被拒且无通配 ACAO；同源与 loopback 开发源正常', async () => {
    const port = server.address().port;
    const sameOrigin = `http://127.0.0.1:${port}`;
    const viteOrigin = 'http://localhost:5173';

    const evilHealth = await rawRequest(baseUrl, '/api/health', { headers: { Origin: 'https://evil.example' } });
    assert.equal(evilHealth.status, 403);
    assert.ok(evilHealth.json && /跨源|仅允许/.test(evilHealth.json.error), '应返回中文拒绝原因');
    assert.equal(evilHealth.headers['access-control-allow-origin'], undefined, '恶意 Origin 不得返回 ACAO');
    assert.equal(evilHealth.json.boardsDir, undefined, '恶意跨源不得泄露 boardsDir');

    const evilList = await rawRequest(baseUrl, '/api/boards', { headers: { Origin: 'https://evil.example' } });
    assert.equal(evilList.status, 403);
    assert.equal(evilList.headers['access-control-allow-origin'], undefined);
    assert.ok(evilList.json && evilList.json.error);

    const evilOpt = await rawRequest(baseUrl, '/api/boards', {
      method: 'OPTIONS',
      headers: { Origin: 'https://evil.example', 'Access-Control-Request-Method': 'POST' },
    });
    assert.equal(evilOpt.status, 403, '恶意 Origin 的 OPTIONS 必须被拒绝');
    assert.equal(evilOpt.headers['access-control-allow-origin'], undefined);
    assert.ok(evilOpt.json && evilOpt.json.error);

    const evilId = 'evil-origin-post';
    const evilPost = await rawRequest(baseUrl, '/api/boards', {
      method: 'POST',
      headers: { Origin: 'https://evil.example', 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: evilId, title: '恶意跨源新建' }),
    });
    assert.equal(evilPost.status, 403);
    assert.equal(evilPost.headers['access-control-allow-origin'], undefined);
    assert.equal(fs.existsSync(path.join(BOARDS_DIR, `${evilId}.arch.md`)), false, '恶意跨源 POST 不得落盘');
    assert.equal((await api('GET', `/api/boards/${evilId}`)).status, 404);

    // 合法 loopback 开发源（含 Vite 5173）：预检放行并回显具体 Origin
    const viteOpt = await rawRequest(baseUrl, '/api/boards', {
      method: 'OPTIONS',
      headers: {
        Origin: viteOrigin,
        'Access-Control-Request-Method': 'PUT',
        'Access-Control-Request-Headers': 'content-type',
      },
    });
    assert.equal(viteOpt.status, 204);
    assert.equal(viteOpt.headers['access-control-allow-origin'], viteOrigin);
    assert.notEqual(viteOpt.headers['access-control-allow-origin'], '*');
    assert.match(String(viteOpt.headers['access-control-allow-methods']), /PUT/);
    assert.match(String(viteOpt.headers['access-control-allow-headers']), /Content-Type/i);
    assert.match(String(viteOpt.headers.vary), /Origin/);

    // 跨源 loopback 开发源可读接口，但 health 不返回 boardsDir
    const viteHealth = await rawRequest(baseUrl, '/api/health', { headers: { Origin: viteOrigin } });
    assert.equal(viteHealth.status, 200);
    assert.equal(viteHealth.headers['access-control-allow-origin'], viteOrigin);
    assert.equal(viteHealth.json.ok, true);
    assert.equal(viteHealth.json.boardsDir, undefined, '跨源 loopback 请求不应拿到 boardsDir');

    const viteList = await rawRequest(baseUrl, '/api/boards', { headers: { Origin: viteOrigin } });
    assert.equal(viteList.status, 200);
    assert.equal(viteList.headers['access-control-allow-origin'], viteOrigin);
    assert.ok(Array.isArray(viteList.json.boards));

    // 同源（Origin 与 Host 一致）：health 保留 boardsDir
    const sameHealth = await rawRequest(baseUrl, '/api/health', { headers: { Origin: sameOrigin } });
    assert.equal(sameHealth.status, 200);
    assert.equal(sameHealth.headers['access-control-allow-origin'], sameOrigin);
    assert.equal(sameHealth.json.boardsDir, path.resolve(BOARDS_DIR));

    // localhost 与 IPv6 回环开发源同样允许
    for (const o of ['http://localhost:5173', 'http://[::1]:5173']) {
      const r = await rawRequest(baseUrl, '/api/boards', { headers: { Origin: o } });
      assert.equal(r.status, 200, `${o} 应允许`);
      assert.equal(r.headers['access-control-allow-origin'], o);
      assert.notEqual(r.headers['access-control-allow-origin'], '*');
    }

    // 无 Origin 的 OPTIONS 仍允许直连，但不返回通配 ACAO
    const noOriginOpt = await rawRequest(baseUrl, '/api/boards', { method: 'OPTIONS' });
    assert.equal(noOriginOpt.status, 204);
    assert.equal(noOriginOpt.headers['access-control-allow-origin'], undefined);

    // 伪装成 loopback 前缀的域名必须拒绝
    const fakeLoop = await rawRequest(baseUrl, '/api/health', {
      headers: { Origin: 'https://localhost.evil.example' },
    });
    assert.equal(fakeLoop.status, 403);
    assert.equal(fakeLoop.json.boardsDir, undefined);
  });

  await test('Host 校验：非 loopback Host 被拒（防 DNS rebinding）返回中文错误且无 ACAO，loopback Host 正常', async () => {
    const port = server.address().port;
    const evilHost = await rawRequest(baseUrl, '/api/health', { headers: { Host: `evil.example:${port}` } });
    assert.equal(evilHost.status, 403);
    assert.ok(evilHost.json && /Host|回环/.test(evilHost.json.error), '应返回中文 Host 校验错误');
    assert.equal(evilHost.headers['access-control-allow-origin'], undefined);
    assert.equal(evilHost.json.boardsDir, undefined);

    const evilHostList = await rawRequest(baseUrl, '/api/boards', { headers: { Host: 'evil.example' } });
    assert.equal(evilHostList.status, 403);
    assert.equal(evilHostList.headers['access-control-allow-origin'], undefined);

    // 恶意 Host 即使附带 loopback Origin 仍拒绝
    const evilHostGoodOrigin = await rawRequest(baseUrl, '/api/boards', {
      headers: { Host: `evil.example:${port}`, Origin: `http://127.0.0.1:${port}` },
    });
    assert.equal(evilHostGoodOrigin.status, 403);
    assert.equal(evilHostGoodOrigin.headers['access-control-allow-origin'], undefined);

    for (const host of [`127.0.0.1:${port}`, `localhost:${port}`, `[::1]:${port}`]) {
      const ok = await rawRequest(baseUrl, '/api/health', { headers: { Host: host } });
      assert.equal(ok.status, 200, `Host ${host} 应允许`);
      assert.equal(ok.json.boardsDir, path.resolve(BOARDS_DIR));
    }

    // 静态/占位页在无 Origin 时也不带通配 ACAO
    const home = await rawRequest(baseUrl, '/');
    assert.equal(home.status, 200);
    assert.notEqual(home.headers['access-control-allow-origin'], '*');
    assert.equal(home.headers['access-control-allow-origin'], undefined);
  });

  await test('写接口 Content-Type：带请求体必须 application/json，非 JSON 返回 415 中文错误且无副作用', async () => {
    const id = 'ctype-guard';
    const created = await api('POST', '/api/boards', { id, title: '内容类型校验' });
    assert.equal(created.status, 201);
    const mdFile = path.join(BOARDS_DIR, `${id}.arch.md`);

    // POST 有请求体但缺 Content-Type
    const postNoType = await rawRequest(baseUrl, '/api/boards', {
      method: 'POST',
      headers: { 'Content-Length': String(Buffer.byteLength('{"title":"x"}')) },
      body: '{"title":"x"}',
    });
    assert.equal(postNoType.status, 415);
    assert.ok(postNoType.json && /application\/json/.test(postNoType.json.error));

    // POST text/plain
    const postText = await rawRequest(baseUrl, '/api/boards', {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain' },
      body: JSON.stringify({ id: 'ctype-evil', title: 'x' }),
    });
    assert.equal(postText.status, 415);
    assert.equal(fs.existsSync(path.join(BOARDS_DIR, 'ctype-evil.arch.md')), false, '非 JSON POST 不得落盘');

    // PUT text/plain 不得改动方案
    const before = (await api('GET', `/api/boards/${id}`)).json;
    const putText = await rawRequest(baseUrl, `/api/boards/${id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'text/plain' },
      body: JSON.stringify({ title: '被污染标题' }),
    });
    assert.equal(putText.status, 415);
    assert.ok(putText.json && /application\/json/.test(putText.json.error));
    const afterPut = (await api('GET', `/api/boards/${id}`)).json;
    assert.equal(afterPut.revision, before.revision, '非 JSON PUT 不应改变 revision');
    assert.equal(afterPut.title, before.title);

    // DELETE text/plain 不得删除
    const delText = await rawRequest(baseUrl, `/api/boards/${id}`, {
      method: 'DELETE',
      headers: { 'Content-Type': 'text/plain' },
      body: '{"clientId":"x"}',
    });
    assert.equal(delText.status, 415);
    assert.equal(fs.existsSync(mdFile), true, '非 JSON DELETE 不得删除方案');
    assert.equal((await api('GET', `/api/boards/${id}`)).status, 200);

    // application/json; charset=utf-8 正常；DELETE 无请求体无 Content-Type 正常
    const okPut = await rawRequest(baseUrl, `/api/boards/${id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json; charset=utf-8' },
      body: JSON.stringify({ nodes: [], edges: [], title: '合法 JSON 保存' }),
    });
    assert.equal(okPut.status, 200);
    assert.equal(okPut.json.title, '合法 JSON 保存');

    const okDel = await rawRequest(baseUrl, `/api/boards/${id}`, { method: 'DELETE' });
    assert.equal(okDel.status, 200);
    assert.equal(fs.existsSync(mdFile), false);
  });

  // ======================= 9. 预置示例保留与空目录不自动播种 =======================
  section('9. 预置示例保留 & 空 boards 不自动播种');

  await test('用预置示例复制出的临时 boards 目录启动：列表含 2 套示例，布局与语义合并正确', async () => {
    const fixtureBoardsDir = path.join(TMP_ROOT, 'preset-fixture-boards');
    const fixtureLayoutDir = path.join(fixtureBoardsDir, '.layout');
    await fsp.mkdir(fixtureLayoutDir, { recursive: true });
    const presetMds = (await fsp.readdir(PRESETS_DIR)).filter((f) => f.endsWith('.arch.md'));
    for (const f of presetMds) {
      await fsp.copyFile(path.join(PRESETS_DIR, f), path.join(fixtureBoardsDir, f));
      const id = f.slice(0, -'.arch.md'.length);
      const lp = path.join(PRESETS_DIR, `${id}.layout.json`);
      if (fs.existsSync(lp)) {
        await fsp.copyFile(lp, path.join(fixtureLayoutDir, `${id}.layout.json`));
      }
    }
    const presetApp = await createApp({
      boardsDir: fixtureBoardsDir,
      backupDir: path.join(TMP_ROOT, 'preset-backup'),
      watch: false,
      quiet: true,
    });
    await new Promise((resolve, reject) => {
      presetApp.server.once('error', reject);
      presetApp.server.listen(0, '127.0.0.1', resolve);
    });
    const p = presetApp.server.address().port;
    try {
      const list = await (await fetch(`http://127.0.0.1:${p}/api/boards`)).json();
      const ids = list.boards.map((b) => b.id);
      assert.ok(ids.includes('thesis-argument'));
      assert.ok(ids.includes('ai-research-pipeline'));
      const board = await (await fetch(`http://127.0.0.1:${p}/api/boards/thesis-argument`)).json();
      assert.ok(board.nodes.length >= 8);
      assert.ok(board.edges.some((e) => e.label === '三角互证'));
      assert.ok(board.layout.positions.n1, '应合并独立布局坐标');
      assert.ok(board.layout.viewport && board.layout.viewport.zoom > 0);
      assert.equal(containsLayoutData(board.archMd), false);
    } finally {
      await presetApp.close();
    }
  });

  await test('boards 目录为空时启动保持为空（不自动写入预置示例），重启后仍为空且 server/presets 原样保留', async () => {
    const emptyBoardsDir = path.join(TMP_ROOT, 'empty-boards');
    const emptyBackupDir = path.join(TMP_ROOT, 'empty-backup');
    const presetsBefore = (await fsp.readdir(PRESETS_DIR)).filter((f) => f.endsWith('.arch.md')).sort();
    assert.deepEqual(presetsBefore, ['ai-research-pipeline.arch.md', 'thesis-argument.arch.md']);

    // 连跑两轮（模拟重启）：即使旧调用传入 seed: true 也不应再自动播种
    for (let round = 1; round <= 2; round++) {
      const emptyApp = await createApp({
        boardsDir: emptyBoardsDir,
        backupDir: emptyBackupDir,
        seed: true,
        watch: false,
        quiet: true,
      });
      await new Promise((resolve, reject) => {
        emptyApp.server.once('error', reject);
        emptyApp.server.listen(0, '127.0.0.1', resolve);
      });
      const p = emptyApp.server.address().port;
      try {
        const list = await (await fetch(`http://127.0.0.1:${p}/api/boards`)).json();
        assert.deepEqual(list.boards, [], `第 ${round} 次启动 boards 应保持为空`);
        const health = await (await fetch(`http://127.0.0.1:${p}/api/health`)).json();
        assert.equal(health.boardsDir, path.resolve(emptyBoardsDir));
        const mdFiles = (await fsp.readdir(emptyBoardsDir)).filter((f) => f.endsWith('.arch.md'));
        assert.deepEqual(mdFiles, [], `第 ${round} 次启动不应生成任何 .arch.md`);
        const layoutFiles = await fsp.readdir(path.join(emptyBoardsDir, '.layout'));
        assert.deepEqual(layoutFiles, [], `第 ${round} 次启动不应生成任何布局文件`);
      } finally {
        await emptyApp.close();
      }
    }

    const presetsAfter = (await fsp.readdir(PRESETS_DIR)).filter((f) => f.endsWith('.arch.md')).sort();
    assert.deepEqual(presetsAfter, presetsBefore, 'server/presets 应原样保留，不被复制或改动');
  });

  // ======================= 9b. UI 状态持久化（上次打开方案） =======================
  section('9b. UI 状态持久化：读写、重启保留、删除回退、不污染 listBoards');

  const uiBoardsDir = path.join(TMP_ROOT, 'ui-state-boards');
  const uiBackupDir = path.join(TMP_ROOT, 'ui-state-backup');
  const uiStateFile = path.join(uiBoardsDir, '.layout', '_ui-state.json');

  async function startUiApp() {
    const uiApp = await createApp({
      boardsDir: uiBoardsDir,
      backupDir: uiBackupDir,
      webDistDir: path.join(TMP_ROOT, 'no-dist'),
      watch: false,
      quiet: true,
    });
    await new Promise((resolve, reject) => {
      uiApp.server.once('error', reject);
      uiApp.server.listen(0, '127.0.0.1', resolve);
    });
    return { uiApp, base: `http://127.0.0.1:${uiApp.server.address().port}` };
  }

  async function uiApi(base, method, urlPath, body) {
    const init = { method, headers: {} };
    if (body !== undefined && body !== null) {
      init.headers['Content-Type'] = 'application/json';
      init.body = JSON.stringify(body);
    }
    const res = await fetch(base + urlPath, init);
    const text = await res.text();
    let json = null;
    try {
      json = JSON.parse(text);
    } catch {
      json = null;
    }
    return { status: res.status, json, text };
  }

  await test('GET/PUT /api/ui-state 读写与校验：记住方案、维护最近顺序、拒绝非法 ID、不污染 listBoards', async () => {
    const { uiApp, base } = await startUiApp();
    try {
      const initial = await uiApi(base, 'GET', '/api/ui-state');
      assert.equal(initial.status, 200);
      assert.deepEqual(initial.json, { lastBoardId: null, recentBoardIds: [] });

      const createdA = await uiApi(base, 'POST', '/api/boards', { id: 'ui-a', title: '方案甲' });
      assert.equal(createdA.status, 201);
      const createdB = await uiApi(base, 'POST', '/api/boards', { id: 'ui-b', title: '方案乙' });
      assert.equal(createdB.status, 201);
      const copied = await uiApi(base, 'POST', '/api/boards', { copyFrom: 'ui-a', id: 'ui-a-copy', title: '方案甲副本' });
      assert.equal(copied.status, 201);

      // 新建 / 复制自动把新方案记为最近打开
      let state = (await uiApi(base, 'GET', '/api/ui-state')).json;
      assert.equal(state.lastBoardId, 'ui-a-copy');
      assert.deepEqual(state.recentBoardIds, ['ui-a-copy', 'ui-b', 'ui-a']);

      // 切换上报：lastBoardId 置前，最近顺序去重
      const putA = await uiApi(base, 'PUT', '/api/ui-state', { lastBoardId: 'ui-a' });
      assert.equal(putA.status, 200);
      assert.deepEqual(putA.json, { lastBoardId: 'ui-a', recentBoardIds: ['ui-a', 'ui-a-copy', 'ui-b'] });

      // 不存在的合法格式 ID：不残留死 ID，自动回退到有效方案
      const putDead = await uiApi(base, 'PUT', '/api/ui-state', { lastBoardId: 'board-deleted-long-ago' });
      assert.equal(putDead.status, 200);
      assert.equal(putDead.json.lastBoardId, 'ui-a');
      assert.deepEqual(putDead.json.recentBoardIds, ['ui-a', 'ui-a-copy', 'ui-b']);

      // 非法格式 / 非字符串数组 → 400
      const badId = await uiApi(base, 'PUT', '/api/ui-state', { lastBoardId: '../evil' });
      assert.equal(badId.status, 400);
      const badRecent = await uiApi(base, 'PUT', '/api/ui-state', { recentBoardIds: 'not-an-array' });
      assert.equal(badRecent.status, 400);
      const badRecentItem = await uiApi(base, 'PUT', '/api/ui-state', { recentBoardIds: [123] });
      assert.equal(badRecentItem.status, 400);
      const badMethod = await uiApi(base, 'POST', '/api/ui-state', {});
      assert.equal(badMethod.status, 405);

      // /api/boards 保持数组契约，不出现 _ui-state；状态文件位于 .layout 下
      const list = await uiApi(base, 'GET', '/api/boards');
      assert.equal(list.status, 200);
      assert.deepEqual(Object.keys(list.json), ['boards']);
      assert.deepEqual(list.json.boards.map((b) => b.id).sort(), ['ui-a', 'ui-a-copy', 'ui-b']);
      assert.equal(list.json.boards.some((b) => b.id.includes('_ui-state')), false);
      const diskState = JSON.parse(await fsp.readFile(uiStateFile, 'utf8'));
      assert.equal(diskState.version, 1);
      assert.equal(diskState.lastBoardId, 'ui-a');
      assert.deepEqual(diskState.recentBoardIds, ['ui-a', 'ui-a-copy', 'ui-b']);

      // 普通布局保存/读取不受 UI 状态文件影响
      const putLayout = await uiApi(base, 'PUT', '/api/boards/ui-a', {
        layout: { positions: { n1: { x: 12, y: 34 } }, viewport: { x: 1, y: 2, zoom: 1 } },
      });
      assert.equal(putLayout.status, 200);
      assert.ok(fs.existsSync(uiStateFile), '布局保存不能清理 _ui-state.json');
      const gotA = await uiApi(base, 'GET', '/api/boards/ui-a');
      assert.equal(gotA.status, 200);
      assert.deepEqual(gotA.json.layout.viewport, { x: 1, y: 2, zoom: 1 });
    } finally {
      await uiApp.close();
    }
  });

  await test('删除上次打开的方案：自动回退到有效方案并清理最近列表，删空后回到 null', async () => {
    // 复用上一条测试留下的 boards/ui-state（ui-a, ui-a-copy, ui-b；last=ui-a）
    const { uiApp, base } = await startUiApp();
    try {
      const setB = await uiApi(base, 'PUT', '/api/ui-state', { lastBoardId: 'ui-b' });
      assert.equal(setB.status, 200);
      assert.equal(setB.json.lastBoardId, 'ui-b');
      assert.deepEqual(setB.json.recentBoardIds[0], 'ui-b');

      const delB = await uiApi(base, 'DELETE', '/api/boards/ui-b', { clientId: 'test' });
      assert.equal(delB.status, 200);
      const afterDel = (await uiApi(base, 'GET', '/api/ui-state')).json;
      assert.ok(afterDel.lastBoardId && afterDel.lastBoardId !== 'ui-b', '删除上次打开项后应回退到其他有效方案');
      assert.equal(afterDel.recentBoardIds.includes('ui-b'), false, '已删除 ID 不应残留在最近列表');
      const remainingIds = (await uiApi(base, 'GET', '/api/boards')).json.boards.map((b) => b.id);
      assert.equal(remainingIds.includes(afterDel.lastBoardId), true, '回退的 lastBoardId 必须在当前列表中');

      // 删光：lastBoardId 回到 null
      for (const id of remainingIds) {
        const del = await uiApi(base, 'DELETE', `/api/boards/${id}`, {});
        assert.equal(del.status, 200);
      }
      const emptyState = (await uiApi(base, 'GET', '/api/ui-state')).json;
      assert.deepEqual(emptyState, { lastBoardId: null, recentBoardIds: [] });
    } finally {
      await uiApp.close();
    }
  });

  await test('重启服务后 UI 状态不丢失；磁盘上的死 ID 在 GET 时被清理并立即写回', async () => {
    const { uiApp: app1, base: base1 } = await startUiApp();
    try {
      await uiApi(base1, 'POST', '/api/boards', { id: 'ui-c', title: '方案丙' });
      await uiApi(base1, 'POST', '/api/boards', { id: 'ui-d', title: '方案丁' });
      const put = await uiApi(base1, 'PUT', '/api/ui-state', { lastBoardId: 'ui-c' });
      assert.equal(put.status, 200);
      assert.deepEqual(put.json, { lastBoardId: 'ui-c', recentBoardIds: ['ui-c', 'ui-d'] });
    } finally {
      await app1.close();
    }

    // 模拟服务重启：同一 boards 目录重新启动，状态从磁盘恢复
    const { uiApp: app2, base: base2 } = await startUiApp();
    try {
      const restored = await uiApi(base2, 'GET', '/api/ui-state');
      assert.equal(restored.status, 200);
      assert.deepEqual(restored.json, { lastBoardId: 'ui-c', recentBoardIds: ['ui-c', 'ui-d'] });
      const list = (await uiApi(base2, 'GET', '/api/boards')).json;
      assert.deepEqual(Object.keys(list), ['boards']);
      assert.deepEqual(list.boards.map((b) => b.id).sort(), ['ui-c', 'ui-d']);
    } finally {
      await app2.close();
    }

    // 模拟外部删文件 + 文件中残留死 ID：GET 自动回退并写回干净状态
    await fsp.writeFile(
      uiStateFile,
      JSON.stringify({ version: 1, lastBoardId: 'ghost-dead', recentBoardIds: ['ghost-dead', 'ui-c'] }),
      'utf8',
    );
    await fsp.rm(path.join(uiBoardsDir, 'ui-c.arch.md'), { force: true });
    const { uiApp: app3, base: base3 } = await startUiApp();
    try {
      const cleaned = await uiApi(base3, 'GET', '/api/ui-state');
      assert.equal(cleaned.status, 200);
      assert.deepEqual(cleaned.json, { lastBoardId: 'ui-d', recentBoardIds: ['ui-d'] });
      const rewritten = JSON.parse(await fsp.readFile(uiStateFile, 'utf8'));
      assert.equal(rewritten.lastBoardId, 'ui-d');
      assert.deepEqual(rewritten.recentBoardIds, ['ui-d']);
      const list = (await uiApi(base3, 'GET', '/api/boards')).json;
      assert.deepEqual(Object.keys(list), ['boards']);
      assert.deepEqual(list.boards.map((b) => b.id), ['ui-d']);
    } finally {
      await app3.close();
    }
  });

  // ======================= 10. REST 边界 / 413 =======================
  section('10. REST 边界：PUT 仅改 title/desc、DELETE 坏 JSON、/api 404、方法 405、413 排空');

  await test('PUT 仅传 title/desc 生效（节点、连线、布局与既有转义内容保持不变）', async () => {
    const id = 'rest-title-desc';
    const created = await api('POST', '/api/boards', { id, title: '旧标题', desc: '旧说明' });
    assert.equal(created.status, 201);
    const seeded = await api('PUT', `/api/boards/${id}`, {
      nodes: [{ id: 'a', title: '节点 A', detail: '简介 #重点', details: ['细节'], tags: ['标签'] }],
      edges: [],
      layout: { positions: { a: { x: 12, y: 34 } }, viewport: { x: 1, y: 2, zoom: 1.25 } },
    });
    assert.equal(seeded.status, 200);
    const before = seeded.json;

    const onlyTitle = await api('PUT', `/api/boards/${id}`, { title: '新标题' });
    assert.equal(onlyTitle.status, 200);
    assert.equal(onlyTitle.json.title, '新标题');
    assert.equal(onlyTitle.json.desc, before.desc);
    assert.deepEqual(onlyTitle.json.nodes, before.nodes);
    assert.deepEqual(onlyTitle.json.edges, before.edges);
    assert.deepEqual(onlyTitle.json.layout, before.layout);
    assert.notEqual(onlyTitle.json.revision, before.revision);
    assert.ok(onlyTitle.json.archMd.includes('# 新标题'));
    assert.ok(onlyTitle.json.archMd.includes('简介 \\#重点'), '仅改标题也不得丢掉简介里的转义 # 文本');
    assert.equal(onlyTitle.json.nodes[0].detail, '简介 #重点');

    const titleDesc = await api('PUT', `/api/boards/${id}`, { title: '最终标题', desc: '最终说明' });
    assert.equal(titleDesc.status, 200);
    assert.equal(titleDesc.json.title, '最终标题');
    assert.equal(titleDesc.json.desc, '最终说明');
    assert.deepEqual(titleDesc.json.nodes, before.nodes);
    assert.deepEqual(titleDesc.json.layout, before.layout);
    const got = (await api('GET', `/api/boards/${id}`)).json;
    assert.equal(got.title, '最终标题');
    assert.equal(got.desc, '最终说明');
    const meta = (await api('GET', '/api/boards')).json.boards.find((b) => b.id === id);
    assert.equal(meta.title, '最终标题');
    assert.equal(meta.desc, '最终说明');

    const clearDesc = await api('PUT', `/api/boards/${id}`, { desc: '' });
    assert.equal(clearDesc.status, 200);
    assert.equal(clearDesc.json.title, '最终标题');
    assert.equal(clearDesc.json.desc, '');
    assert.deepEqual(clearDesc.json.nodes, before.nodes);
  });

  await test('DELETE 请求体 JSON 损坏返回 400 且不删除方案、不产生备份', async () => {
    const id = 'rest-delete-bad-json';
    const created = await api('POST', '/api/boards', { id, title: '坏 JSON 删除保护' });
    assert.equal(created.status, 201);
    const bad = await rawRequest(baseUrl, `/api/boards/${id}`, {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: '{"clientId": ',
    });
    assert.equal(bad.status, 400);
    assert.ok(bad.json && /JSON/.test(bad.json.error), '应返回中文 JSON 错误');
    assert.equal(fs.existsSync(path.join(BOARDS_DIR, `${id}.arch.md`)), true, '坏 JSON 不得删除 .arch.md');
    assert.equal(fs.existsSync(path.join(BOARDS_DIR, '.layout', `${id}.layout.json`)), true);
    assert.equal((await api('GET', `/api/boards/${id}`)).status, 200);
    const backups = (await fsp.readdir(BACKUP_DIR)).filter((f) => f.startsWith(`${id}.`));
    assert.deepEqual(backups, [], '坏 JSON 不得产生备份');

    const ok = await api('DELETE', `/api/boards/${id}`, { clientId: 'ok' });
    assert.equal(ok.status, 200);
    assert.equal(fs.existsSync(path.join(BOARDS_DIR, `${id}.arch.md`)), false);
  });

  await test('/api 精确路径返回 404 JSON；已匹配路由方法不符统一 405 中文错误', async () => {
    const apiRoot = await api('GET', '/api');
    assert.equal(apiRoot.status, 404);
    assert.match(apiRoot.headers.get('content-type') || '', /application\/json/);
    assert.ok(apiRoot.json && apiRoot.json.error);
    assert.equal(apiRoot.text.includes('<html'), false, 'GET /api 不得回退 SPA/占位页 HTML');

    const postHealth = await api('POST', '/api/health', {});
    assert.equal(postHealth.status, 405);
    assert.ok(postHealth.json && /不支持的方法/.test(postHealth.json.error));
    assert.match(String(postHealth.headers.get('allow') || ''), /GET/);

    const postEvents = await api('POST', '/api/events', {});
    assert.equal(postEvents.status, 405);
    assert.ok(postEvents.json && postEvents.json.error);

    const patchBoard = await api('PATCH', '/api/boards/rest-title-desc', { title: 'x' });
    assert.equal(patchBoard.status, 405);
    assert.ok(patchBoard.json && /不支持的方法/.test(patchBoard.json.error));
    assert.match(String(patchBoard.headers.get('allow') || ''), /PUT/);

    const putBoards = await api('PUT', '/api/boards', {});
    assert.equal(putBoards.status, 405);
    assert.ok(putBoards.json && putBoards.json.error);
  });

  await test('6MB 请求返回 413 并排空请求体，同 keep-alive 连接下一请求不再 ECONNRESET', async () => {
    const agent = new http.Agent({ keepAlive: true, maxSockets: 1 });
    try {
      const bigBody = JSON.stringify({ title: '超大请求', desc: 'x'.repeat(6 * 1024 * 1024) });
      const tooBig = await requestWithAgent(agent, baseUrl, '/api/boards', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': String(Buffer.byteLength(bigBody)),
        },
        body: bigBody,
      });
      assert.equal(tooBig.status, 413);
      assert.ok(tooBig.json && /过大|5MB/.test(tooBig.json.error));
      const listAfter = await api('GET', '/api/boards');
      assert.equal(listAfter.json.boards.some((b) => b.title === '超大请求'), false, '超限请求不应产生方案');

      const next = await requestWithAgent(agent, baseUrl, '/api/health', {});
      assert.equal(next.status, 200, '413 后同连接下一请求应正常返回 200，不能 ECONNRESET');
      assert.equal(next.json.ok, true);
      assert.equal(next.json.service, 'arch-canvas');
      assert.equal(next.reusedSocket, true, '第二请求应复用同一 keep-alive 连接');
    } finally {
      agent.destroy();
    }
  });

  // ======================= 11. 关闭服务（POST /api/shutdown） =======================
  section('11. 关闭服务：POST /api/shutdown 同源校验、优雅关闭与真实进程退出');

  await test('POST /api/shutdown 权限与方法：跨源 403、非 POST 405 均不触发关闭，服务保持可用', async () => {
    let shutdownCalls = 0;
    const guardShutdownApp = await createApp({
      boardsDir: path.join(TMP_ROOT, 'shutdown-guard-boards'),
      backupDir: path.join(TMP_ROOT, 'shutdown-guard-backup'),
      webDistDir: path.join(TMP_ROOT, 'no-dist'),
      watch: false,
      quiet: true,
      onShutdown: () => {
        shutdownCalls += 1;
      },
    });
    await new Promise((resolve, reject) => {
      guardShutdownApp.server.once('error', reject);
      guardShutdownApp.server.listen(0, '127.0.0.1', resolve);
    });
    const guardPort = guardShutdownApp.server.address().port;
    const guardBase = `http://127.0.0.1:${guardPort}`;
    const guardSameOrigin = `http://127.0.0.1:${guardPort}`;
    try {
      // GET / PUT 等非 POST：405 中文错误，带 Allow: POST，不关闭
      for (const method of ['GET', 'PUT', 'DELETE']) {
        const r = await rawRequest(guardBase, '/api/shutdown', {
          method,
          headers: { Origin: guardSameOrigin },
        });
        assert.equal(r.status, 405, `${method} /api/shutdown 应返回 405`);
        assert.ok(r.json && /不支持的方法/.test(r.json.error), `${method} 应返回中文 405 错误`);
        assert.match(String(r.headers.allow || ''), /POST/);
      }

      // 跨源（含 loopback 开发源）：403 中文错误，不关闭
      const devOrigin = await rawRequest(guardBase, '/api/shutdown', {
        method: 'POST',
        headers: { Origin: 'http://localhost:5173' },
      });
      assert.equal(devOrigin.status, 403, '跨源 loopback 开发源必须被拒绝');
      assert.ok(devOrigin.json && /跨源|同源/.test(devOrigin.json.error), '应返回中文跨源拒绝原因');

      const hostMismatch = await rawRequest(guardBase, '/api/shutdown', {
        method: 'POST',
        headers: { Origin: `http://localhost:${guardPort}` },
      });
      assert.equal(hostMismatch.status, 403, 'Origin host 与 Host 不一致必须被拒绝');
      assert.ok(hostMismatch.json && /跨源|同源/.test(hostMismatch.json.error));

      const evilOrigin = await rawRequest(guardBase, '/api/shutdown', {
        method: 'POST',
        headers: { Origin: 'https://evil.example' },
      });
      assert.equal(evilOrigin.status, 403);
      assert.ok(evilOrigin.json && evilOrigin.json.error);

      const evilHost = await rawRequest(guardBase, '/api/shutdown', {
        method: 'POST',
        headers: { Host: `evil.example:${guardPort}`, Origin: guardSameOrigin },
      });
      assert.equal(evilHost.status, 403, '非 loopback Host 必须被拒绝');
      assert.ok(evilHost.json && /Host|回环/.test(evilHost.json.error));

      await new Promise((r) => setTimeout(r, 80));
      assert.equal(shutdownCalls, 0, '被拒请求不得触发 onShutdown');
      const health = await rawRequest(guardBase, '/api/health', {});
      assert.equal(health.status, 200, '被拒请求后服务应保持正常');
      assert.equal(health.json.service, 'arch-canvas');
    } finally {
      await guardShutdownApp.close();
    }
    assert.equal(shutdownCalls, 0, '关闭测试实例不应调用 onShutdown');
  });

  await test('POST /api/shutdown 同源（带同源 Origin / 无 Origin）成功：200 约定 JSON、onShutdown 一次、SSE 与连接关闭、端口释放', async () => {
    const scenarios = [
      { name: '同源 127.0.0.1 Origin', origin: true },
      { name: '同源 localhost Origin', origin: 'localhost' },
      { name: '无 Origin 本机直连', origin: false },
    ];
    for (const [scenarioIndex, scenario] of scenarios.entries()) {
      let shutdownCalls = 0;
      const shutdownApp = await createApp({
        boardsDir: path.join(TMP_ROOT, `shutdown-ok-boards-${scenarioIndex}`),
        backupDir: path.join(TMP_ROOT, 'shutdown-ok-backup'),
        webDistDir: path.join(TMP_ROOT, 'no-dist'),
        watch: false,
        quiet: true,
        onShutdown: async () => {
          shutdownCalls += 1;
          await new Promise((r) => setTimeout(r, 20));
        },
      });
      await new Promise((resolve, reject) => {
        shutdownApp.server.once('error', reject);
        shutdownApp.server.listen(0, '127.0.0.1', resolve);
      });
      const port = shutdownApp.server.address().port;
      const base = `http://127.0.0.1:${port}`;
      const agent = new http.Agent({ keepAlive: true, maxSockets: 2 });
      let rawSocket = null;
      let sseReq = null;
      let sseClosed = false;
      try {
        // 建立一条 SSE 长连接与一条空闲 TCP 连接，验证不会阻塞关闭
        let sseReadyResolve;
        const sseReady = new Promise((resolve) => {
          sseReadyResolve = resolve;
        });
        sseReq = http.get(`${base}/api/events`, (res) => {
          res.setEncoding('utf8');
          res.on('data', () => {});
          res.on('end', () => {
            sseClosed = true;
          });
          res.on('close', () => {
            sseClosed = true;
          });
          sseReadyResolve();
        });
        sseReq.on('error', () => {
          sseClosed = true;
          sseReadyResolve();
        });
        await Promise.race([sseReady, new Promise((r) => setTimeout(r, 1000))]);

        const keep = await requestWithAgent(agent, base, '/api/health', {});
        assert.equal(keep.status, 200);

        rawSocket = net.createConnection(port, '127.0.0.1');
        let rawSocketClosed = false;
        rawSocket.on('close', () => {
          rawSocketClosed = true;
        });
        rawSocket.on('error', () => {
          rawSocketClosed = true;
        });
        await new Promise((resolve, reject) => {
          rawSocket.once('connect', resolve);
          rawSocket.once('error', reject);
        });

        const headers = {};
        if (scenario.origin === true) headers.Origin = base;
        else if (scenario.origin === 'localhost') {
          headers.Host = `localhost:${port}`;
          headers.Origin = `http://localhost:${port}`;
        }
        const res = await rawRequest(base, '/api/shutdown', { method: 'POST', headers });
        assert.equal(res.status, 200, `${scenario.name} 应返回 200`);
        assert.match(String(res.headers['content-type'] || ''), /application\/json/);
        assert.deepEqual(res.json, { ok: true, service: 'arch-canvas', stopping: true });

        await waitUntil(() => shutdownCalls >= 1, 2000, `${scenario.name} onShutdown 被调用`);
        assert.equal(shutdownCalls, 1, `${scenario.name} onShutdown 应只调用一次`);
        await new Promise((r) => setTimeout(r, 60));
        assert.equal(shutdownCalls, 1, `${scenario.name} 延迟后 onShutdown 仍只调用一次`);

        await waitUntil(() => sseClosed, 1500, `${scenario.name} SSE 连接关闭`);
        await waitUntil(() => rawSocketClosed, 1500, `${scenario.name} 空闲 TCP 连接关闭`);

        // 关闭后端口应释放（server.close 完成）
        await waitUntil(
          () =>
            new Promise((resolve) => {
              const probe = net.createServer();
              probe.once('error', () => resolve(false));
              probe.listen(port, '127.0.0.1', () => probe.close(() => resolve(true)));
            }),
          1500,
          `${scenario.name} 端口释放`,
        );

        // close() 幂等，不得再次触发 onShutdown
        await shutdownApp.close();
        assert.equal(shutdownCalls, 1, `${scenario.name} 重复 close 不应再次调用 onShutdown`);
      } finally {
        try {
          rawSocket?.destroy();
        } catch {
          /* ignore */
        }
        try {
          sseReq?.destroy();
        } catch {
          /* ignore */
        }
        agent.destroy();
        await shutdownApp.close();
      }
    }
  });

  await test('真实 spawn startServer 进程：POST 关闭后进程退出、端口释放、SSE/keep-alive 不阻塞、仅匹配当前 PID 时清理 server.pid', async () => {
    const port = (await getFreePorts(1))[0];
    const spawnFixtureServer = async (fixture, onSpawn) => {
      await fsp.mkdir(path.join(fixture, 'server'), { recursive: true });
      await fsp.mkdir(path.join(fixture, 'shared'), { recursive: true });
      await fsp.mkdir(path.join(fixture, '.tmp'), { recursive: true });
      await fsp.copyFile(path.join(PROJECT_ROOT, 'server', 'index.mjs'), path.join(fixture, 'server', 'index.mjs'));
      await fsp.copyFile(path.join(PROJECT_ROOT, 'shared', 'dsl.mjs'), path.join(fixture, 'shared', 'dsl.mjs'));
      const child = spawn(process.execPath, [path.join(fixture, 'server', 'index.mjs')], {
        cwd: fixture,
        env: { ...process.env, HOST: '127.0.0.1', PORT: String(port) },
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      onSpawn?.(child);
      let stdout = '';
      let stderr = '';
      let spawnError = null;
      child.on('error', (err) => {
        spawnError = err;
      });
      child.stdout.setEncoding('utf8');
      child.stderr.setEncoding('utf8');
      child.stdout.on('data', (d) => {
        stdout += d;
      });
      child.stderr.on('data', (d) => {
        stderr += d;
      });
      const exited = new Promise((resolve) => {
        child.once('exit', (code, signal) => resolve({ code, signal }));
      });
      const base = `http://127.0.0.1:${port}`;
      await waitUntil(
        async () => {
          try {
            const r = await fetch(`${base}/api/health`);
            return r.status === 200;
          } catch {
            return false;
          }
        },
        4000,
        `子进程启动健康检查（spawnError: ${spawnError ? spawnError.message : '无'}，stderr: ${stderr.slice(0, 300)}）`,
      );
      return { child, base, exited, getStdout: () => stdout, getStderr: () => stderr };
    };

    const postShutdownAndVerifyExit = async (fixtureName, pidContentFn, expectPidRemoved) => {
      const fixture = path.join(TMP_ROOT, fixtureName);
      const pidFile = path.join(fixture, '.tmp', 'server.pid');
      let child = null;
      let exitedResolved = false;
      let agent = null;
      let sseReq = null;
      try {
        const started = await spawnFixtureServer(fixture, (spawned) => {
          child = spawned;
        });
        child = started.child;
        started.exited.then(() => {
          exitedResolved = true;
        });
        const base = started.base;
        const pidContent = pidContentFn(child.pid);
        await fsp.writeFile(pidFile, `${pidContent}\n`, 'utf8');

        // 打开 SSE 与 keep-alive 连接，确保它们不会阻止独立进程退出
        let sseClosed = false;
        let sseReadyResolve;
        const sseReady = new Promise((resolve) => {
          sseReadyResolve = resolve;
        });
        sseReq = http.get(`${base}/api/events`, (res) => {
          res.setEncoding('utf8');
          res.on('data', () => {});
          res.on('end', () => {
            sseClosed = true;
          });
          res.on('close', () => {
            sseClosed = true;
          });
          sseReadyResolve();
        });
        sseReq.on('error', () => {
          sseClosed = true;
          sseReadyResolve();
        });
        await Promise.race([sseReady, new Promise((r) => setTimeout(r, 1000))]);
        agent = new http.Agent({ keepAlive: true, maxSockets: 1 });
        const keep = await requestWithAgent(agent, base, '/api/health', {});
        assert.equal(keep.status, 200);

        const res = await rawRequest(base, '/api/shutdown', {
          method: 'POST',
          headers: { Origin: base },
        });
        assert.equal(res.status, 200, `子进程 POST /api/shutdown 应返回 200（stderr: ${started.getStderr().slice(0, 300)}）`);
        assert.deepEqual(res.json, { ok: true, service: 'arch-canvas', stopping: true });

        const exitResult = await Promise.race([
          started.exited,
          new Promise((resolve) => setTimeout(() => resolve({ timeout: true }), 3000)),
        ]);
        assert.equal(exitResult.timeout, undefined, `独立服务进程应在 3 秒内退出（stdout: ${started.getStdout()} stderr: ${started.getStderr()}）`);
        assert.equal(exitResult.code, 0, `独立服务进程应以 0 退出（stderr: ${started.getStderr()}）`);
        assert.equal(exitResult.signal, null, '独立服务进程应正常退出而非被信号杀死');

        await waitUntil(
          () =>
            new Promise((resolve) => {
              const probe = net.createServer();
              probe.once('error', () => resolve(false));
              probe.listen(port, '127.0.0.1', () => probe.close(() => resolve(true)));
            }),
          2000,
          '独立进程退出后端口释放',
        );
        await waitUntil(() => sseClosed, 1500, '独立进程退出后 SSE 连接关闭');

        if (expectPidRemoved) {
          assert.equal(fs.existsSync(pidFile), false, 'PID 文件内容等于当前进程 PID 时应被清理');
        } else {
          assert.equal(fs.existsSync(pidFile), true, 'PID 文件内容不等于当前进程 PID 时不得删除');
          assert.equal((await fsp.readFile(pidFile, 'utf8')).trim(), String(pidContent));
        }
      } finally {
        try {
          sseReq?.destroy();
        } catch {
          /* ignore */
        }
        agent?.destroy();
        if (child && !exitedResolved) {
          await stopProcessByPid(child.pid);
        }
        await fsp.rm(fixture, { recursive: true, force: true });
      }
    };

    await postShutdownAndVerifyExit('shutdown-spawn-match', (pid) => String(pid), true);
    await postShutdownAndVerifyExit('shutdown-spawn-mismatch', () => String(process.pid), false);
  });

  // ======================= 12. 启动脚本 =======================
  section('12. 启动脚本：健康检查超时清理、并发启动锁、正常启动与复用');

  await test('启动脚本：正常启动写 PID 且释放锁，再次启动复用服务不覆盖 PID', async () => {
    const fixture = path.join(TMP_ROOT, 'launcher-normal');
    await fsp.mkdir(fixture, { recursive: true });
    await makeLauncherFixture(fixture);
    const ports = await getFreePorts(2);
    const env = launcherEnv(fixture, ports);
    const script = path.join(PROJECT_ROOT, 'scripts', 'launch-arch-canvas.sh');
    const pidFile = path.join(fixture, '.tmp', 'server.pid');
    const lockDir = path.join(fixture, '.tmp', 'launch.lock');
    let pid = 0;
    try {
      const first = await runCommand('/bin/bash', [script], { env });
      assert.equal(first.code, 0, `首次启动应成功：${first.stderr}`);
      assert.equal(fs.existsSync(pidFile), true, '首次启动应写入 PID 文件');
      pid = Number((await fsp.readFile(pidFile, 'utf8')).trim());
      assert.ok(Number.isInteger(pid) && pid > 0, 'PID 文件应为数字进程号');
      assert.equal(fs.existsSync(lockDir), false, '启动结束应释放启动锁');
      const health = await fetch(`http://127.0.0.1:${ports[0]}/api/health`);
      assert.equal(health.status, 200);
      assert.equal((await health.json()).service, 'arch-canvas');

      const second = await runCommand('/bin/bash', [script], { env });
      assert.equal(second.code, 0, `复用启动应成功：${second.stderr}`);
      assert.equal((await fsp.readFile(pidFile, 'utf8')).trim(), String(pid), '复用服务时不得覆盖 PID');
      assert.equal(fs.existsSync(lockDir), false, '复用启动结束应释放锁');
      const health2 = await fetch(`http://127.0.0.1:${ports[0]}/api/health`);
      assert.equal(health2.status, 200);
      assert.equal((await health2.json()).service, 'arch-canvas');
    } finally {
      if (!pid && fs.existsSync(pidFile)) {
        try {
          pid = Number((await fsp.readFile(pidFile, 'utf8')).trim()) || 0;
        } catch {
          /* ignore */
        }
      }
      await stopProcessByPid(pid);
      await fsp.rm(fixture, { recursive: true, force: true });
    }
  });

  await test('启动脚本：并发启动加锁不双起、不覆盖 PID', async () => {
    const fixture = path.join(TMP_ROOT, 'launcher-concurrent');
    await fsp.mkdir(fixture, { recursive: true });
    await makeLauncherFixture(fixture);
    const ports = await getFreePorts(2);
    const env = launcherEnv(fixture, ports);
    const script = path.join(PROJECT_ROOT, 'scripts', 'launch-arch-canvas.sh');
    const pidFile = path.join(fixture, '.tmp', 'server.pid');
    const lockDir = path.join(fixture, '.tmp', 'launch.lock');
    let pid = 0;
    try {
      const [r1, r2] = await Promise.all([
        runCommand('/bin/bash', [script], { env }),
        runCommand('/bin/bash', [script], { env }),
      ]);
      assert.equal(r1.code, 0, `并发启动 A 应成功：${r1.stderr}`);
      assert.equal(r2.code, 0, `并发启动 B 应成功：${r2.stderr}`);
      assert.equal(fs.existsSync(pidFile), true, '并发启动后应有唯一 PID 文件');
      pid = Number((await fsp.readFile(pidFile, 'utf8')).trim());
      assert.ok(Number.isInteger(pid) && pid > 0);
      assert.doesNotThrow(() => process.kill(pid, 0), 'PID 应指向存活的服务进程');
      const health = await fetch(`http://127.0.0.1:${ports[0]}/api/health`);
      assert.equal(health.status, 200);
      assert.equal(fs.existsSync(lockDir), false, '两个启动流程结束后锁应已释放');
      const log = await fsp.readFile(path.join(fixture, '.tmp', 'server.log'), 'utf8');
      assert.equal((log.match(/服务已启动/g) || []).length, 1, '日志只应出现一次服务启动，说明没有双起');
      assert.equal(/EADDRINUSE|启动失败/.test(log), false, '并发启动不应出现端口占用或启动失败');
    } finally {
      if (!pid && fs.existsSync(pidFile)) {
        try {
          pid = Number((await fsp.readFile(pidFile, 'utf8')).trim()) || 0;
        } catch {
          /* ignore */
        }
      }
      await stopProcessByPid(pid);
      await fsp.rm(fixture, { recursive: true, force: true });
    }
  });

  await test('启动脚本：健康检查超时杀掉已启动子进程并清理 PID 与锁', async () => {
    const fixture = path.join(TMP_ROOT, 'launcher-timeout');
    await fsp.mkdir(fixture, { recursive: true });
    await makeLauncherFixture(fixture, 'unhealthy');
    const ports = await getFreePorts(2);
    const env = launcherEnv(fixture, ports, {
      ARCH_CANVAS_HEALTH_ATTEMPTS: '4',
      ARCH_CANVAS_HEALTH_INTERVAL: '0.1',
    });
    const script = path.join(PROJECT_ROOT, 'scripts', 'launch-arch-canvas.sh');
    const pidFile = path.join(fixture, '.tmp', 'server.pid');
    const lockDir = path.join(fixture, '.tmp', 'launch.lock');
    const startedPidFile = path.join(fixture, 'started.pid');
    let startedPid = 0;
    try {
      const result = await runCommand('/bin/bash', [script], { env });
      assert.equal(result.code, 1, '健康检查超时应以非零退出');
      assert.match(result.stderr, /没有按时启动/);
      assert.equal(fs.existsSync(pidFile), false, '超时后应清理 PID 文件');
      assert.equal(fs.existsSync(lockDir), false, '超时后应释放启动锁');
      assert.equal(fs.existsSync(startedPidFile), true, '测试夹具服务应已启动过');
      startedPid = Number((await fsp.readFile(startedPidFile, 'utf8')).trim());
      assert.ok(Number.isInteger(startedPid) && startedPid > 0);
      let alive = false;
      try {
        process.kill(startedPid, 0);
        alive = true;
      } catch {
        alive = false;
      }
      assert.equal(alive, false, '健康检查失败后子进程必须已被杀掉，不能残留');
    } finally {
      if (startedPid) await stopProcessByPid(startedPid);
      await fsp.rm(fixture, { recursive: true, force: true });
    }
  });
} catch (err) {
  failures.push({ name: '测试主流程未捕获异常', err });
  console.error('\n未捕获异常：', err);
} finally {
  try {
    sse?.close();
  } catch {
    /* ignore */
  }
  try {
    await app?.close();
  } catch {
    /* ignore */
  }
  try {
    await fsp.rm(TMP_ROOT, { recursive: true, force: true });
  } catch {
    /* ignore */
  }
}

// 清理空的 .tmp 目录（若为空）
try {
  const tmpDir = path.join(PROJECT_ROOT, '.tmp');
  if (fs.existsSync(tmpDir) && fs.readdirSync(tmpDir).length === 0) fs.rmdirSync(tmpDir);
} catch {
  /* ignore */
}

console.log('');
if (failures.length > 0) {
  console.error(`✗ 失败 ${failures.length} 项 / 通过 ${passed} 项`);
  for (const f of failures) console.error(`  - ${f.name}`);
  process.exitCode = 1;
} else {
  console.log(`✓ 全部通过：${passed} 项断言组`);
}
