#!/usr/bin/env node
/**
 * arch-canvas 本地双向同步服务（零外部依赖，只用 Node 原生模块）
 *
 * 职责：
 *  - 托管前端静态产物 web/dist（构建后单进程打开；不存在时给出后端就绪页）
 *  - REST API：GET/POST/PUT/DELETE /api/boards
 *  - SSE：GET /api/events，AI 外部改 boards/*.arch.md 或 API 保存时实时推送
 *  - 语义文件 boards/<id>.arch.md 与坐标文件 boards/.layout/<id>.layout.json 严格分离
 *  - 删除前把 .arch.md 与 .layout.json 备份到 arch-canvas/.backup/
 */
import http from 'node:http';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import {
  parseArchMd,
  serializeArchMd,
  normalizeNodes,
  normalizeEdges,
  normalizeLayout,
  pruneLayoutToNodes,
  emptyLayout,
  sanitizeBoardId,
} from '../shared/dsl.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
export const PROJECT_ROOT = path.resolve(__dirname, '..');

const DEFAULT_HOST = '127.0.0.1';
const DEFAULT_PORT = 4173;
const MAX_BODY_BYTES = 5 * 1024 * 1024;
const WATCH_DEBOUNCE_MS = 90;

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
};

function oneLine(value) {
  return String(value ?? '')
    .replace(/[\r\n]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function computeRevision(archMd, layout) {
  const norm = normalizeLayout(layout);
  // 仅在确有弯折数据时把 edgeBends 纳入摘要：无弯折画板的 revision 与旧版完全一致
  const canonical = JSON.stringify(
    norm.edgeBends
      ? { positions: norm.positions, viewport: norm.viewport, edgeBends: norm.edgeBends }
      : { positions: norm.positions, viewport: norm.viewport },
  );
  return crypto
    .createHash('sha1')
    .update(String(archMd))
    .update('\n::layout::\n')
    .update(canonical)
    .digest('hex')
    .slice(0, 8);
}

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

const LOOPBACK_HOSTNAMES = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);

/** 解析并校验 Host：仅允许本机回环主机名，防 DNS rebinding；返回规范化 host/port */
function parseLoopbackHostHeader(hostHeader) {
  if (!hostHeader || typeof hostHeader !== 'string') return null;
  const raw = hostHeader.trim();
  if (!raw || /[\s/\\]/.test(raw)) return null;
  let url;
  try {
    url = new URL(`http://${raw}`);
  } catch {
    return null;
  }
  if (url.username || url.password) return null;
  if (url.pathname !== '/' || url.search || url.hash) return null;
  const hostname = url.hostname.toLowerCase();
  if (!LOOPBACK_HOSTNAMES.has(hostname)) return null;
  return { hostname, host: url.host.toLowerCase() };
}

/** 解析 Origin：缺省视为本机直连；存在时必须是 http(s) 的 loopback 具体来源 */
function parseOriginHeader(originHeader) {
  if (originHeader === undefined || originHeader === null) {
    return { present: false, allowed: false };
  }
  const raw = String(originHeader).trim();
  if (!raw || raw === 'null') return { present: true, allowed: false };
  let url;
  try {
    url = new URL(raw);
  } catch {
    return { present: true, allowed: false };
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    return { present: true, allowed: false };
  }
  if (url.username || url.password) return { present: true, allowed: false };
  if (!LOOPBACK_HOSTNAMES.has(url.hostname.toLowerCase())) {
    return { present: true, allowed: false };
  }
  if ((url.pathname && url.pathname !== '/') || url.search || url.hash) {
    return { present: true, allowed: false };
  }
  return { present: true, allowed: true, origin: url.origin, host: url.host.toLowerCase() };
}

function requestHasBody(req) {
  const lenHeader = req.headers['content-length'];
  if (lenHeader !== undefined) {
    const len = Number(lenHeader);
    if (Number.isFinite(len) && len > 0) return true;
  }
  return Boolean(req.headers['transfer-encoding']);
}

function isJsonContentType(req) {
  const raw = req.headers['content-type'];
  if (!raw) return false;
  const mediaType = String(raw).split(';')[0].trim().toLowerCase();
  return mediaType === 'application/json';
}

/** 写接口（POST/PUT/DELETE）带请求体时必须 application/json，否则 415 */
function assertJsonWriteRequest(req, method) {
  if (method !== 'POST' && method !== 'PUT' && method !== 'DELETE') return;
  const hasBody = requestHasBody(req);
  const hasContentType = req.headers['content-type'] !== undefined;
  if (!hasBody && !hasContentType) return;
  if (!isJsonContentType(req)) {
    req.resume?.();
    throw new HttpError(415, '请求体必须使用 Content-Type: application/json');
  }
}

/**
 * 创建 arch-canvas 应用（不自动 listen，方便测试与嵌入）。
 * @param {object} [options]
 * @param {string} [options.boardsDir]
 * @param {string} [options.backupDir]
 * @param {string} [options.webDistDir]
 * @param {boolean} [options.watch] 默认 true
 * @param {boolean} [options.quiet] 默认 false
 * @param {(() => void | Promise<void>)} [options.onShutdown] POST /api/shutdown 关闭完成后调用（createApp 不退出进程）
 */
export async function createApp(options = {}) {
  const boardsDir = path.resolve(options.boardsDir || path.join(PROJECT_ROOT, 'boards'));
  const backupDir = path.resolve(options.backupDir || path.join(PROJECT_ROOT, '.backup'));
  const layoutDir = path.join(boardsDir, '.layout');
  const webDistDir = path.resolve(options.webDistDir || path.join(PROJECT_ROOT, 'web', 'dist'));
  const quiet = options.quiet === true;
  const log = (...args) => {
    if (!quiet) console.log('[arch-canvas]', ...args);
  };

  await fsp.mkdir(boardsDir, { recursive: true });
  await fsp.mkdir(layoutDir, { recursive: true });
  await fsp.mkdir(backupDir, { recursive: true });

  /** @type {Map<string, string>} boardId -> 最近一次已知 revision */
  const knownRevs = new Map();
  /** @type {Map<string, NodeJS.Timeout>} */
  const watchTimers = new Map();
  /** @type {Set<{res: import('node:http').ServerResponse}>} */
  const sseClients = new Set();

  const mdPath = (id) => path.join(boardsDir, `${id}.arch.md`);
  const layoutPath = (id) => path.join(layoutDir, `${id}.layout.json`);
  // UI 状态与单个方案的布局文件同放 .layout/，但文件名不是 <id>.layout.json：
  // listBoards 只扫描 boards/*.arch.md，readLayout/prune 只读具体方案 layoutPath，不会把它当方案或布局。
  const uiStatePath = path.join(layoutDir, '_ui-state.json');
  const UI_STATE_RECENT_LIMIT = 30;

  function isValidBoardId(id) {
    return typeof id === 'string' && id.length > 0 && sanitizeBoardId(id) === id;
  }

  function sanitizeRecentIds(value) {
    if (!Array.isArray(value)) return [];
    const out = [];
    const seen = new Set();
    for (const raw of value) {
      if (typeof raw !== 'string') continue;
      const id = raw.trim();
      if (!id || !isValidBoardId(id) || seen.has(id)) continue;
      seen.add(id);
      out.push(id);
      if (out.length >= UI_STATE_RECENT_LIMIT) break;
    }
    return out;
  }

  function emptyUiState() {
    return { lastBoardId: null, recentBoardIds: [] };
  }

  async function readUiStateRaw() {
    try {
      const raw = await fsp.readFile(uiStatePath, 'utf8');
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return emptyUiState();
      const lastRaw =
        typeof parsed.lastBoardId === 'string' && parsed.lastBoardId.trim() ? parsed.lastBoardId.trim() : null;
      const lastBoardId = lastRaw && isValidBoardId(lastRaw) ? lastRaw : null;
      let recentBoardIds = sanitizeRecentIds(parsed.recentBoardIds);
      if (lastBoardId) recentBoardIds = [lastBoardId, ...recentBoardIds.filter((id) => id !== lastBoardId)];
      return { lastBoardId, recentBoardIds: recentBoardIds.slice(0, UI_STATE_RECENT_LIMIT) };
    } catch (err) {
      if (err && err.code === 'ENOENT') return emptyUiState();
      if (err instanceof SyntaxError) {
        log('UI 状态文件解析失败，按空状态处理');
        return emptyUiState();
      }
      throw err;
    }
  }

  async function writeUiStateRaw(state) {
    await fsp.mkdir(layoutDir, { recursive: true });
    const payload = {
      version: 1,
      lastBoardId: state.lastBoardId || null,
      recentBoardIds: sanitizeRecentIds(state.recentBoardIds),
      updatedAt: new Date().toISOString(),
    };
    await writeFileAtomic(uiStatePath, JSON.stringify(payload, null, 2) + '\n');
  }

  /** 把持久化的 UI 状态与当前真实方案列表对齐：清掉不存在的死 ID，并回退到有效方案 */
  function reconcileUiState(state, ids) {
    const exists = new Set(ids);
    const recent = sanitizeRecentIds(state.recentBoardIds).filter((id) => exists.has(id));
    let last = state.lastBoardId && exists.has(state.lastBoardId) ? state.lastBoardId : null;
    if (last) {
      const idx = recent.indexOf(last);
      if (idx >= 0) recent.splice(idx, 1);
      recent.unshift(last);
    } else if (recent.length) {
      last = recent[0];
    } else if (ids.length) {
      last = ids[0];
      recent.unshift(last);
    }
    return {
      lastBoardId: last,
      recentBoardIds: sanitizeRecentIds(recent).filter((id) => exists.has(id)),
    };
  }

  function sameUiState(a, b) {
    return (
      (a?.lastBoardId || null) === (b?.lastBoardId || null) &&
      Array.isArray(a?.recentBoardIds) &&
      Array.isArray(b?.recentBoardIds) &&
      a.recentBoardIds.length === b.recentBoardIds.length &&
      a.recentBoardIds.every((id, i) => id === b.recentBoardIds[i])
    );
  }

  let uiStateQueue = Promise.resolve();

  /** UI 状态的读取-清理-写回串行化，避免并发 PUT / 新建 / 删除互相覆盖 */
  function withUiStateLock(task) {
    const run = uiStateQueue.then(task);
    uiStateQueue = run.catch(() => {});
    return run;
  }

  async function readConsistentUiState(idsInput) {
    const ids = idsInput || (await listBoardIds());
    const raw = await readUiStateRaw();
    const next = reconcileUiState(raw, ids);
    if (!sameUiState(raw, next)) await writeUiStateRaw(next);
    return next;
  }

  async function recordUiStateLastBoard(id) {
    return withUiStateLock(async () => {
      const ids = await listBoardIds();
      const raw = await readUiStateRaw();
      const next = reconcileUiState({ lastBoardId: id, recentBoardIds: [id, ...raw.recentBoardIds] }, ids);
      await writeUiStateRaw(next);
      return next;
    });
  }

  async function handleUiStateAfterDelete(id) {
    return withUiStateLock(async () => {
      const ids = await listBoardIds();
      const raw = await readUiStateRaw();
      const recent = raw.recentBoardIds.filter((x) => x !== id);
      const last = raw.lastBoardId === id ? recent[0] || null : raw.lastBoardId;
      const next = reconcileUiState({ lastBoardId: last, recentBoardIds: recent }, ids);
      await writeUiStateRaw(next);
      return next;
    });
  }

  function handleGetUiState() {
    return withUiStateLock(async () => ({ status: 200, body: await readConsistentUiState() }));
  }

  function handlePutUiState(body) {
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      return Promise.reject(new HttpError(400, '请求体必须是 JSON 对象'));
    }
    const hasLast = Object.prototype.hasOwnProperty.call(body, 'lastBoardId');
    const hasRecent = Object.prototype.hasOwnProperty.call(body, 'recentBoardIds');
    if (hasLast && body.lastBoardId !== null && typeof body.lastBoardId !== 'string') {
      return Promise.reject(new HttpError(400, 'lastBoardId 必须是字符串或 null'));
    }
    let requestedLast = null;
    if (hasLast && typeof body.lastBoardId === 'string') {
      requestedLast = body.lastBoardId.trim();
      if (requestedLast && !isValidBoardId(requestedLast)) {
        return Promise.reject(new HttpError(400, 'lastBoardId 不合法'));
      }
    }
    let recentInput = null;
    if (hasRecent) {
      if (!Array.isArray(body.recentBoardIds)) {
        return Promise.reject(new HttpError(400, 'recentBoardIds 必须是字符串数组'));
      }
      for (const item of body.recentBoardIds) {
        if (typeof item !== 'string') {
          return Promise.reject(new HttpError(400, 'recentBoardIds 必须是字符串数组'));
        }
        const trimmed = item.trim();
        if (trimmed && !isValidBoardId(trimmed)) {
          return Promise.reject(new HttpError(400, 'recentBoardIds 含不合法方案 id'));
        }
      }
      recentInput = sanitizeRecentIds(body.recentBoardIds);
    }
    return withUiStateLock(async () => {
      const ids = await listBoardIds();
      const exists = new Set(ids);
      const raw = await readUiStateRaw();
      let recent = (recentInput !== null ? recentInput : raw.recentBoardIds).filter((id) => exists.has(id));
      let last = hasLast ? null : raw.lastBoardId && exists.has(raw.lastBoardId) ? raw.lastBoardId : null;
      if (hasLast && requestedLast && exists.has(requestedLast)) last = requestedLast;
      if (last) recent = [last, ...recent.filter((id) => id !== last)];
      // 若传入了不存在或已失效的 lastBoardId，reconcile 会回退到最近/首个有效方案，避免残留死 ID
      const next = reconcileUiState({ lastBoardId: last, recentBoardIds: recent }, ids);
      await writeUiStateRaw(next);
      return { status: 200, body: next };
    });
  }

  async function listBoardIds() {
    const entries = await fsp.readdir(boardsDir, { withFileTypes: true });
    const ids = [];
    for (const ent of entries) {
      if (!ent.isFile()) continue;
      if (isMetaFileName(ent.name)) continue; // 下划线/点开头的是元数据文件，不是方案
      if (!ent.name.endsWith('.arch.md')) continue;
      const id = ent.name.slice(0, -'.arch.md'.length);
      if (isValidBoardId(id)) ids.push(id);
    }
    // 稳定按 id 升序（不依赖 locale，保存不跳标签位置）
    ids.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    return ids;
  }

  /** boards 根目录下的下划线/点开头文件一律视为元数据（如 _ui-state.json、_notes.arch.md），不当作方案 */
  function isMetaFileName(name) {
    return typeof name !== 'string' || !name || name.startsWith('_') || name.startsWith('.');
  }

  async function readLayout(id) {
    try {
      const raw = await fsp.readFile(layoutPath(id), 'utf8');
      const parsed = JSON.parse(raw);
      return normalizeLayout(parsed);
    } catch (err) {
      if (err && err.code === 'ENOENT') return emptyLayout();
      if (err instanceof SyntaxError) {
        log(`布局文件 ${id}.layout.json 解析失败，按空布局处理`);
        return emptyLayout();
      }
      throw err;
    }
  }

  async function readBoard(id) {
    const file = mdPath(id);
    let md;
    let stat;
    try {
      stat = await fsp.stat(file);
      md = await fsp.readFile(file, 'utf8');
    } catch (err) {
      if (err && err.code === 'ENOENT') return null;
      throw err;
    }
    const parsed = parseArchMd(md);
    const layout = pruneLayoutToNodes(await readLayout(id), parsed.nodes, parsed.edges);
    return {
      id,
      title: parsed.title || '未命名方案',
      desc: parsed.desc || '',
      nodes: parsed.nodes,
      edges: parsed.edges,
      layout,
      archMd: md,
      revision: computeRevision(md, layout),
      updatedAt: stat.mtime.toISOString(),
    };
  }

  async function readBoardMeta(id) {
    const board = await readBoard(id);
    if (!board) return null;
    return {
      id: board.id,
      title: board.title,
      desc: board.desc,
      nodeCount: board.nodes.length,
      edgeCount: board.edges.length,
      revision: board.revision,
      updatedAt: board.updatedAt,
    };
  }

  async function writeFileAtomic(file, content) {
    const tmp = `${file}.tmp-${process.pid}-${crypto.randomBytes(4).toString('hex')}`;
    await fsp.writeFile(tmp, content, 'utf8');
    await fsp.rename(tmp, file);
  }

  async function writeBoardFiles(id, archMd, layout) {
    const normLayout = normalizeLayout(layout);
    const rev = computeRevision(archMd, normLayout);
    // 先登记 revision 再落盘，避免 fs.watch 把自己写入误判为外部修改
    knownRevs.set(id, rev);
    await fsp.mkdir(boardsDir, { recursive: true });
    await fsp.mkdir(layoutDir, { recursive: true });
    await writeFileAtomic(mdPath(id), archMd);
    const layoutFile = { version: 1, positions: normLayout.positions, viewport: normLayout.viewport };
    if (normLayout.edgeBends) layoutFile.edgeBends = normLayout.edgeBends;
    await writeFileAtomic(layoutPath(id), JSON.stringify(layoutFile, null, 2) + '\n');
    return rev;
  }

  function makeAutoId(title) {
    const base =
      String(title || '')
        .toLowerCase()
        .normalize('NFKD')
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 32) || `board-${Date.now().toString(36)}`;
    let id = base;
    let n = 2;
    while (fs.existsSync(mdPath(id))) id = `${base}-${n++}`;
    return id;
  }

  function broadcast(payload) {
    if (sseClients.size === 0) return;
    const chunk = `data: ${JSON.stringify(payload)}\n\n`;
    for (const client of sseClients) {
      try {
        client.res.write(chunk);
      } catch {
        sseClients.delete(client);
      }
    }
  }

  /** @type {Map<string, Promise<void>>} 方案 id -> 该 id 写操作/外部检查串行队列尾 */
  const boardLocks = new Map();

  /**
   * 按方案 id 串行化操作（PUT / DELETE / 外部文件检查共用）。
   * 队列尾吞掉异常以免前一个失败堵死后续操作；调用方仍拿到原始 Promise 的异常。
   */
  function withBoardLock(id, task) {
    const prev = boardLocks.get(id) || Promise.resolve();
    const run = prev.then(() => task());
    const tail = run
      .catch(() => {})
      .finally(() => {
        if (boardLocks.get(id) === tail) boardLocks.delete(id);
      });
    boardLocks.set(id, tail);
    return run;
  }

  // ---------- SSE 心跳 ----------
  const heartbeat = setInterval(() => {
    for (const client of sseClients) {
      try {
        client.res.write(`: ping ${Date.now()}\n\n`);
      } catch {
        sseClients.delete(client);
      }
    }
  }, 25000);
  heartbeat.unref?.();

  // ---------- 外部文件监听（AI 改 boards/*.arch.md） ----------
  async function handleExternalChange(id) {
    const file = mdPath(id);
    if (!fs.existsSync(file)) {
      if (knownRevs.has(id)) {
        knownRevs.delete(id);
        log(`检测到外部删除：${id}.arch.md`);
        try {
          await handleUiStateAfterDelete(id);
        } catch (err) {
          log(`清理 UI 状态失败：${err.message}`);
        }
        broadcast({ type: 'board.deleted', id, source: 'external' });
      }
      return;
    }
    try {
      const board = await readBoard(id);
      if (!board) return;
      const prev = knownRevs.get(id);
      if (prev === board.revision) return;
      const isNew = !knownRevs.has(id);
      knownRevs.set(id, board.revision);
      if (isNew) {
        broadcast({ type: 'board.created', id, title: board.title, source: 'external' });
      }
      log(`检测到外部更新：${id}.arch.md (rev ${board.revision})`);
      broadcast({
        type: 'board.updated',
        id,
        revision: board.revision,
        updatedAt: board.updatedAt,
        source: 'external',
      });
    } catch (err) {
      log(`读取外部变更失败 ${id}: ${err.message}`);
    }
  }

  /** 只把 boards 根目录下的 <id>.arch.md 视作方案文件；忽略 .layout/**、_ui-state.json 与任何下划线/点开头的元数据文件 */
  function watchableBoardId(filename) {
    if (!filename) return null;
    const name = String(filename);
    if (!name || name.includes('/') || name.includes('\\')) return null;
    if (isMetaFileName(name)) return null; // 显式忽略 _ui-state.json 等下划线元数据
    if (!name.endsWith('.arch.md')) return null;
    const id = name.slice(0, -'.arch.md'.length);
    if (!id || !isValidBoardId(id)) return null;
    return id;
  }

  let watcher = null;
  if (options.watch !== false) {
    try {
      watcher = fs.watch(boardsDir, { persistent: true }, (_eventType, filename) => {
        const id = watchableBoardId(filename);
        if (!id) return;
        clearTimeout(watchTimers.get(id));
        watchTimers.set(
          id,
          setTimeout(() => {
            watchTimers.delete(id);
            // 外部变更检查只读不写文件，排到该 id 串行队列避免与 PUT/DELETE 竞态
            withBoardLock(id, () => handleExternalChange(id)).catch(() => {});
          }, WATCH_DEBOUNCE_MS),
        );
      });
      watcher.on('error', (err) => log(`文件监听异常：${err.message}`));
    } catch (err) {
      log(`无法监听 boards 目录：${err.message}`);
    }
  }

  // 说明：启动时不再自动向 boards 写入预置示例；boards 为空就保持为空，
  // server/presets/ 仅作为示例母本保留，由用户/界面手动新建或复制。

  // ---------- 启动时登记现有 revision ----------
  async function refreshKnownRevs() {
    for (const id of await listBoardIds()) {
      try {
        const board = await readBoard(id);
        if (board) knownRevs.set(id, board.revision);
      } catch {
        /* 忽略损坏文件，读取时按空容错 */
      }
    }
  }
  await refreshKnownRevs();

  // ---------- API 处理 ----------
  async function handleListBoards() {
    const ids = await listBoardIds();
    const boards = [];
    for (const id of ids) {
      const meta = await readBoardMeta(id);
      if (meta) boards.push(meta);
    }
    return { status: 200, body: { boards } };
  }

  async function handleCreateBoard(body) {
    const src = body || {};
    const requestedId = src.id !== undefined && src.id !== null && String(src.id).trim() !== '' ? sanitizeBoardId(src.id) : '';
    const copyFrom = src.copyFrom ? String(src.copyFrom).trim() : '';

    let sourceBoard = null;
    if (copyFrom) {
      if (!isValidBoardId(copyFrom)) throw new HttpError(400, 'copyFrom 方案 id 不合法');
      sourceBoard = await readBoard(copyFrom);
      if (!sourceBoard) throw new HttpError(404, `要复制的方案不存在：${copyFrom}`);
    }

    let id = requestedId;
    if (id) {
      if (!isValidBoardId(id)) throw new HttpError(400, '方案 id 不合法');
      if (fs.existsSync(mdPath(id))) throw new HttpError(409, `同名方案已存在：${id}`);
    } else {
      const seedTitle = src.title !== undefined ? oneLine(src.title) : sourceBoard ? `${sourceBoard.title} 副本` : '';
      id = makeAutoId(seedTitle);
    }

    if (sourceBoard) {
      const title = src.title !== undefined ? oneLine(src.title) || `${sourceBoard.title} 副本` : `${sourceBoard.title} 副本`;
      const desc = src.desc !== undefined ? oneLine(src.desc) : sourceBoard.desc;
      const archMd = serializeArchMd({ title, desc, nodes: sourceBoard.nodes, edges: sourceBoard.edges });
      await writeBoardFiles(id, archMd, sourceBoard.layout);
    } else {
      const title = src.title !== undefined ? oneLine(src.title) || '未命名方案' : '未命名方案';
      const desc = src.desc !== undefined ? oneLine(src.desc) : '';
      const archMd = serializeArchMd({ title, desc, nodes: [], edges: [] });
      await writeBoardFiles(id, archMd, emptyLayout());
    }

    const board = await readBoard(id);
    try {
      await recordUiStateLastBoard(id);
    } catch (err) {
      log(`更新 UI 状态失败：${err.message}`);
    }
    broadcast({ type: 'board.created', id, title: board.title });
    broadcast({
      type: 'board.updated',
      id,
      revision: board.revision,
      updatedAt: board.updatedAt,
      source: 'api',
      clientId: body && body.clientId ? body.clientId : null,
    });
    return { status: 201, body: board };
  }

  async function handleGetBoard(id) {
    if (!isValidBoardId(id)) throw new HttpError(400, '方案 id 不合法');
    const board = await readBoard(id);
    if (!board) throw new HttpError(404, `方案不存在：${id}`);
    return { status: 200, body: board };
  }

  function handlePutBoard(id, body) {
    if (!isValidBoardId(id)) return Promise.reject(new HttpError(400, '方案 id 不合法'));
    return withBoardLock(id, () => performPutBoard(id, body));
  }

  async function performPutBoard(id, body) {
    if (!isValidBoardId(id)) throw new HttpError(400, '方案 id 不合法');
    // 取得该 id 的锁后重新读取：若等待期间已被 DELETE 删除，直接 404 且绝不写回
    const current = await readBoard(id);
    if (!current) throw new HttpError(404, `方案不存在：${id}`);
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      throw new HttpError(400, '请求体必须是 JSON 对象');
    }

    const structured = Array.isArray(body.nodes) || Array.isArray(body.edges);
    const hasArchMd = typeof body.archMd === 'string';

    let title = current.title;
    let desc = current.desc;
    let nodes = current.nodes;
    let edges = current.edges;

    if (hasArchMd) {
      const parsed = parseArchMd(body.archMd);
      title = parsed.title || current.title;
      desc = parsed.desc;
      nodes = parsed.nodes;
      edges = parsed.edges;
    } else if (structured) {
      nodes = normalizeNodes(body.nodes !== undefined ? body.nodes : current.nodes);
      const ids = nodes.map((n) => n.id);
      edges = normalizeEdges(body.edges !== undefined ? body.edges : current.edges, ids);
      if (body.title !== undefined) title = oneLine(body.title) || title;
      if (body.desc !== undefined) desc = oneLine(body.desc);
    } else {
      if (body.title !== undefined) title = oneLine(body.title) || title;
      if (body.desc !== undefined) desc = oneLine(body.desc);
    }

    // 语义正文：结构化保存走规范化序列化；源码保存保留原文；
    // 仅 title/desc 保存必须重建头部使其生效；仅布局保存沿用当前原文
    let finalArchMd;
    if (hasArchMd) {
      finalArchMd = body.archMd;
    } else if (structured) {
      finalArchMd = serializeArchMd({ title, desc, nodes, edges });
    } else if (title !== current.title || desc !== current.desc) {
      finalArchMd = serializeArchMd({ title, desc, nodes, edges });
    } else {
      finalArchMd = current.archMd;
    }
    const parsedFinal = parseArchMd(finalArchMd);

    // 布局合并规则：
    //  - 传了 layout.positions（对象）→ 整表覆盖（随后按当前节点清理僵尸坐标）
    //  - 传了 layout.edgeBends（对象或 null）→ 整表覆盖（随后按当前连线清理失效弯折）
    //  - 仅传 layout.viewport → positions / edgeBends 保持不动、viewport 更新
    //  - 字段缺省 → 保留旧值
    const baseLayout = normalizeLayout(current.layout);
    const layoutIn = body.layout && typeof body.layout === 'object' && !Array.isArray(body.layout) ? body.layout : null;
    let nextPositions = baseLayout.positions;
    let nextViewport = baseLayout.viewport;
    let nextEdgeBends = baseLayout.edgeBends || {};
    if (layoutIn) {
      if (layoutIn.positions && typeof layoutIn.positions === 'object' && !Array.isArray(layoutIn.positions)) {
        nextPositions = normalizeLayout({ positions: layoutIn.positions }).positions;
      }
      if (layoutIn.viewport === null) {
        nextViewport = null;
      } else if (layoutIn.viewport && typeof layoutIn.viewport === 'object') {
        nextViewport = normalizeLayout({ viewport: layoutIn.viewport }).viewport;
      }
      if (Object.prototype.hasOwnProperty.call(layoutIn, 'edgeBends')) {
        nextEdgeBends =
          layoutIn.edgeBends === null ? {} : normalizeLayout({ edgeBends: layoutIn.edgeBends }).edgeBends || {};
      }
    }
    const nextLayout = pruneLayoutToNodes(
      { positions: nextPositions, viewport: nextViewport, edgeBends: nextEdgeBends },
      parsedFinal.nodes,
      parsedFinal.edges,
    );

    const mdChanged = finalArchMd !== current.archMd;
    if (mdChanged) {
      const rev = computeRevision(finalArchMd, nextLayout);
      knownRevs.set(id, rev);
      await writeFileAtomic(mdPath(id), finalArchMd);
      await fsp.mkdir(layoutDir, { recursive: true });
      const layoutOut = { version: 1, positions: nextLayout.positions, viewport: nextLayout.viewport };
      if (nextLayout.edgeBends) layoutOut.edgeBends = nextLayout.edgeBends;
      await writeFileAtomic(layoutPath(id), JSON.stringify(layoutOut, null, 2) + '\n');
    } else {
      await writeBoardFiles(id, finalArchMd, nextLayout);
    }

    const board = await readBoard(id);
    broadcast({
      type: 'board.updated',
      id,
      revision: board.revision,
      updatedAt: board.updatedAt,
      source: 'api',
      clientId: body.clientId ? String(body.clientId) : null,
    });
    return { status: 200, body: board };
  }

  // 同一方案 id 的 PUT / DELETE 共用按 id 串行队列：
  // 并发 DELETE 不会重复备份/删除；删除后在途 PUT 取得锁时重新读取为不存在而返回 404，
  // 不会把已删方案写回复活。
  function handleDeleteBoard(id, body) {
    if (!isValidBoardId(id)) return Promise.reject(new HttpError(400, '方案 id 不合法'));
    return withBoardLock(id, () => performDeleteBoard(id, body));
  }

  async function performDeleteBoard(id, body) {
    if (!isValidBoardId(id)) throw new HttpError(400, '方案 id 不合法');
    const file = mdPath(id);
    if (!fs.existsSync(file)) throw new HttpError(404, `方案不存在：${id}`);

    await fsp.mkdir(backupDir, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const backups = [];

    const mdBackup = path.join(backupDir, `${id}.${stamp}.arch.md`);
    await fsp.copyFile(file, mdBackup);
    backups.push(mdBackup);

    const layFile = layoutPath(id);
    if (fs.existsSync(layFile)) {
      const layBackup = path.join(backupDir, `${id}.${stamp}.layout.json`);
      await fsp.copyFile(layFile, layBackup);
      backups.push(layBackup);
      await fsp.rm(layFile, { force: true });
    }
    await fsp.rm(file, { force: true });
    knownRevs.delete(id);
    try {
      await handleUiStateAfterDelete(id);
    } catch (err) {
      log(`清理 UI 状态失败：${err.message}`);
    }

    broadcast({
      type: 'board.deleted',
      id,
      source: 'api',
      clientId: body && body.clientId ? String(body.clientId) : null,
    });
    log(`已删除方案 ${id}（备份 ${backups.length} 个文件到 .backup/）`);
    return { status: 200, body: { ok: true, id, backup: backups } };
  }

  function handleSse(req, res) {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    res.flushHeaders?.();
    req.socket?.setNoDelay?.(true);
    res.write(`retry: 1500\n\n`);
    const client = { res };
    sseClients.add(client);
    // hello：连接即发（列出当前方案 id）
    listBoardIds()
      .then((ids) => {
        try {
          res.write(`data: ${JSON.stringify({ type: 'hello', ts: Date.now(), boards: ids })}\n\n`);
        } catch {
          /* 连接已断 */
        }
      })
      .catch(() => {});
    const cleanup = () => {
      sseClients.delete(client);
    };
    req.on('close', cleanup);
    res.on('close', cleanup);
    res.on('error', cleanup);
  }

  async function readJsonBody(req) {
    const chunks = [];
    let total = 0;
    let overflow = false;
    for await (const chunk of req) {
      total += chunk.length;
      if (total > MAX_BODY_BYTES) {
        // 超限后不再缓存，但继续排空剩余请求体，避免截断导致同连接下一请求 ECONNRESET
        overflow = true;
        chunks.length = 0;
        continue;
      }
      if (!overflow) chunks.push(chunk);
    }
    if (overflow) throw new HttpError(413, '请求体过大（上限 5MB）');
    const text = Buffer.concat(chunks).toString('utf8').trim();
    if (!text) return {};
    try {
      return JSON.parse(text);
    } catch {
      throw new HttpError(400, '请求体不是合法的 JSON');
    }
  }

  function sendJson(res, status, payload, extraHeaders = {}) {
    const data = JSON.stringify(payload);
    res.writeHead(status, {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Length': Buffer.byteLength(data),
      'Cache-Control': 'no-store',
      ...extraHeaders,
    });
    res.end(data);
  }

  function sendMethodNotAllowed(res, method, allow) {
    res.setHeader('Allow', allow);
    sendJson(res, 405, { error: `不支持的方法：${method}` });
  }

  // ---------- 静态前端 ----------
  const PLACEHOLDER_HTML = `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>ArchCanvas 服务已就绪</title>
<style>body{font-family:-apple-system,"PingFang SC",sans-serif;max-width:640px;margin:12vh auto;padding:0 24px;color:#2b2b2b;line-height:1.7}code{background:#f3f2ee;padding:2px 6px;border-radius:4px}h1{font-size:22px;font-weight:600}li{margin:6px 0}</style>
</head><body>
<h1>ArchCanvas 后端服务已启动</h1>
<p>前端构建产物（<code>web/dist</code>）尚未生成。开发模式请运行 Vite 开发服务器并把 <code>/api</code> 代理到本服务。</p>
<ul>
<li><code>GET /api/boards</code> 方案列表</li>
<li><code>GET /api/boards/:id</code> 读取方案（语义 + 布局合并）</li>
<li><code>POST /api/boards</code> 新建 / 复制方案</li>
<li><code>PUT /api/boards/:id</code> 保存方案</li>
<li><code>DELETE /api/boards/:id</code> 删除方案（先备份到 .backup/；最后一份也可删除）</li>
<li><code>GET /api/events</code> SSE 热同步</li>
</ul>
</body></html>`;

  async function serveStatic(req, res, pathname) {
    const distExists = fs.existsSync(path.join(webDistDir, 'index.html'));
    if (!distExists) {
      const html = PLACEHOLDER_HTML;
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Content-Length': Buffer.byteLength(html),
        'Cache-Control': 'no-store',
      });
      res.end(req.method === 'HEAD' ? undefined : html);
      return;
    }
    let rel;
    try {
      rel = decodeURIComponent(pathname);
    } catch {
      rel = pathname;
    }
    if (rel === '/') rel = '/index.html';
    const target = path.resolve(webDistDir, `.${rel}`);
    const within = target === webDistDir || target.startsWith(webDistDir + path.sep);
    let fileToServe = within ? target : null;
    let stat = null;
    if (fileToServe) {
      try {
        stat = await fsp.stat(fileToServe);
        if (stat.isDirectory()) {
          fileToServe = path.join(fileToServe, 'index.html');
          stat = await fsp.stat(fileToServe);
        }
      } catch {
        stat = null;
        fileToServe = null;
      }
    }
    // SPA 回退：无扩展名路径回退到 index.html
    if (!fileToServe && !path.extname(rel)) {
      fileToServe = path.join(webDistDir, 'index.html');
      try {
        stat = await fsp.stat(fileToServe);
      } catch {
        stat = null;
      }
    }
    if (!fileToServe || !stat) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not Found');
      return;
    }
    const ext = path.extname(fileToServe).toLowerCase();
    const headers = {
      'Content-Type': MIME[ext] || 'application/octet-stream',
      'Content-Length': stat.size,
      'Cache-Control': ext === '.html' ? 'no-store' : 'public, max-age=31536000, immutable',
    };
    res.writeHead(200, headers);
    if (req.method === 'HEAD') {
      res.end();
      return;
    }
    fs.createReadStream(fileToServe)
      .on('error', () => res.end())
      .pipe(res);
  }

  // ---------- 路由 ----------
  const server = http.createServer(async (req, res) => {
    const method = (req.method || 'GET').toUpperCase();

    // Host 必须是本机回环地址，防 DNS rebinding；Origin 仅允许同源或 loopback 开发源
    const hostInfo = parseLoopbackHostHeader(req.headers.host);
    if (!hostInfo) {
      sendJson(res, 403, {
        error: '拒绝访问：Host 必须是本机回环地址（127.0.0.1 / localhost / [::1]）',
      });
      return;
    }
    const originInfo = parseOriginHeader(req.headers.origin);
    if (originInfo.present && !originInfo.allowed) {
      sendJson(res, 403, {
        error: '跨源请求被拒绝：仅允许同源或本机回环开发源（127.0.0.1 / localhost / [::1]）',
      });
      return;
    }
    if (originInfo.present) {
      // 只回显具体合法来源，绝不发送通配符 *
      res.setHeader('Access-Control-Allow-Origin', originInfo.origin);
      res.setHeader('Vary', 'Origin');
    }

    let url;
    try {
      url = new URL(req.url || '/', 'http://localhost');
    } catch {
      sendJson(res, 400, { error: '非法请求地址' });
      return;
    }
    const pathname = url.pathname;

    if (method === 'OPTIONS') {
      if (originInfo.present && originInfo.allowed) {
        res.writeHead(204, {
          'Access-Control-Allow-Origin': originInfo.origin,
          'Access-Control-Allow-Methods': 'GET,POST,PUT,DELETE,OPTIONS',
          'Access-Control-Allow-Headers': 'Content-Type',
          'Access-Control-Max-Age': '86400',
          Vary: 'Origin',
        });
      } else {
        // 无 Origin 的本机直连 OPTIONS：允许探测能力，但不返回 ACAO
        res.writeHead(204, { Allow: 'GET,POST,PUT,DELETE,OPTIONS' });
      }
      res.end();
      return;
    }

    try {
      if (pathname === '/api/shutdown') {
        if (method !== 'POST') {
          sendMethodNotAllowed(res, method, 'POST');
          return;
        }
        // 关闭服务只允许同源调用：拒绝 loopback 开发源等其他来源
        const sameOrigin = !originInfo.present || originInfo.host === hostInfo.host;
        if (!sameOrigin) {
          sendJson(res, 403, { error: '跨源请求被拒绝：关闭服务仅允许同源调用' });
          return;
        }
        req.resume?.();
        res.once('finish', () => {
          setImmediate(triggerShutdown);
        });
        sendJson(res, 200, { ok: true, service: 'arch-canvas', stopping: true }, { Connection: 'close' });
        return;
      }
      if (pathname === '/api/health') {
        if (method !== 'GET') {
          sendMethodNotAllowed(res, method, 'GET');
          return;
        }
        // 跨源（含 loopback 开发源）不泄露 boardsDir；同源或无 Origin 的本机直连保留
        const sameOrigin = !originInfo.present || originInfo.host === hostInfo.host;
        const health = { ok: true, service: 'arch-canvas' };
        if (sameOrigin) health.boardsDir = boardsDir;
        sendJson(res, 200, health);
        return;
      }
      if (pathname === '/api/events') {
        if (method !== 'GET') {
          sendMethodNotAllowed(res, method, 'GET');
          return;
        }
        handleSse(req, res);
        return;
      }
      if (pathname === '/api/ui-state') {
        if (method === 'GET') {
          const out = await handleGetUiState();
          sendJson(res, out.status, out.body);
          return;
        }
        if (method === 'PUT') {
          assertJsonWriteRequest(req, method);
          const body = await readJsonBody(req);
          const out = await handlePutUiState(body);
          sendJson(res, out.status, out.body);
          return;
        }
        sendMethodNotAllowed(res, method, 'GET, PUT');
        return;
      }
      if (pathname === '/api/boards') {
        if (method === 'GET') {
          const out = await handleListBoards();
          sendJson(res, out.status, out.body);
          return;
        }
        if (method === 'POST') {
          assertJsonWriteRequest(req, method);
          const body = await readJsonBody(req);
          const out = await handleCreateBoard(body);
          sendJson(res, out.status, out.body);
          return;
        }
        sendMethodNotAllowed(res, method, 'GET, POST');
        return;
      }

      // /api/boards/:id  (id 可能含 URL 编码的中文)
      const boardMatch = pathname.match(/^\/api\/boards\/([^/]+)$/);
      if (boardMatch) {
        let id;
        try {
          id = decodeURIComponent(boardMatch[1]);
        } catch {
          sendJson(res, 400, { error: '方案 id 编码不合法' });
          return;
        }
        if (method === 'GET') {
          const out = await handleGetBoard(id);
          sendJson(res, out.status, out.body);
          return;
        }
        if (method === 'PUT') {
          assertJsonWriteRequest(req, method);
          const body = await readJsonBody(req);
          const out = await handlePutBoard(id, body);
          sendJson(res, out.status, out.body);
          return;
        }
        if (method === 'DELETE') {
          assertJsonWriteRequest(req, method);
          // 损坏的 JSON 请求体必须 400 且不删除方案
          const body = await readJsonBody(req);
          const out = await handleDeleteBoard(id, body);
          sendJson(res, out.status, out.body);
          return;
        }
        sendMethodNotAllowed(res, method, 'GET, PUT, DELETE');
        return;
      }

      if (pathname === '/api' || pathname.startsWith('/api/')) {
        sendJson(res, 404, { error: `接口不存在：${method} ${pathname}` });
        return;
      }

      if (method === 'GET' || method === 'HEAD') {
        await serveStatic(req, res, pathname);
        return;
      }
      sendMethodNotAllowed(res, method, 'GET, HEAD');
    } catch (err) {
      if (err instanceof HttpError) {
        sendJson(res, err.status, { error: err.message });
        return;
      }
      log(`请求处理异常 ${method} ${pathname}:`, err && err.stack ? err.stack : err);
      sendJson(res, 500, { error: '服务器内部错误：' + (err && err.message ? err.message : String(err)) });
    }
  });

  // 记录全部 TCP 连接，关闭时强制结束 SSE / keep-alive 连接，避免阻塞进程退出
  const sockets = new Set();
  server.on('connection', (socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
  });

  let closePromise = null;
  async function close() {
    if (closePromise) return closePromise;
    closePromise = (async () => {
      clearInterval(heartbeat);
      for (const timer of watchTimers.values()) clearTimeout(timer);
      watchTimers.clear();
      try {
        watcher?.close();
      } catch {
        /* ignore */
      }
      watcher = null;
      for (const client of sseClients) {
        try {
          client.res.end();
          client.res.destroy?.();
        } catch {
          /* ignore */
        }
      }
      sseClients.clear();
      const serverClosed = new Promise((resolve) => {
        if (!server.listening) {
          resolve();
          return;
        }
        server.close(() => resolve());
      });
      try {
        server.closeIdleConnections?.();
        server.closeAllConnections?.();
      } catch {
        /* ignore */
      }
      for (const socket of sockets) {
        try {
          socket.destroy();
        } catch {
          /* ignore */
        }
      }
      sockets.clear();
      await serverClosed;
    })();
    return closePromise;
  }

  let shutdownPromise = null;
  function triggerShutdown() {
    if (shutdownPromise) return shutdownPromise;
    shutdownPromise = (async () => {
      try {
        await close();
      } catch (err) {
        log(`关闭服务异常：${err && err.message ? err.message : err}`);
      }
      if (typeof options.onShutdown === 'function') {
        try {
          await options.onShutdown();
        } catch (err) {
          log(`onShutdown 回调异常：${err && err.message ? err.message : err}`);
        }
      }
    })();
    return shutdownPromise;
  }

  return {
    server,
    boardsDir,
    layoutDir,
    backupDir,
    webDistDir,
    uiStatePath,
    close,
    // 测试/嵌入用内部接口
    internals: { readBoard, listBoardIds, knownRevs, uiStatePath },
  };
}

/** 启动独立服务进程 */
export async function startServer(options = {}) {
  const host = options.host || process.env.HOST || DEFAULT_HOST;
  const port = options.port !== undefined ? options.port : Number(process.env.PORT || DEFAULT_PORT);
  const cleanupOwnPidFile = () => {
    const pidFile = path.join(PROJECT_ROOT, '.tmp', 'server.pid');
    try {
      const content = fs.readFileSync(pidFile, 'utf8').trim();
      if (content === String(process.pid)) fs.rmSync(pidFile, { force: true });
    } catch {
      /* PID 文件不存在或不可读时忽略 */
    }
  };
  const app = await createApp({
    ...options,
    onShutdown: async () => {
      try {
        if (typeof options.onShutdown === 'function') await options.onShutdown();
      } finally {
        cleanupOwnPidFile();
        process.exit(0);
      }
    },
  });
  await new Promise((resolve, reject) => {
    app.server.once('error', reject);
    app.server.listen(port, host, () => resolve());
  });
  const addr = app.server.address();
  const actualPort = typeof addr === 'object' && addr ? addr.port : port;
  console.log(`[arch-canvas] 服务已启动：http://${host}:${actualPort}`);
  console.log(`[arch-canvas] 方案目录：${app.boardsDir}`);
  console.log(`[arch-canvas] 备份目录：${app.backupDir}`);
  const distIndex = path.join(app.webDistDir, 'index.html');
  if (!fs.existsSync(distIndex)) {
    console.log('[arch-canvas] 提示：web/dist 尚未构建，当前仅提供 API 与占位页；开发模式请用 Vite 代理 /api。');
  }
  return { ...app, port: actualPort, host };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === __filename;
if (isMain) {
  startServer().catch((err) => {
    console.error('[arch-canvas] 启动失败：', err);
    process.exit(1);
  });
}
