/** 与本地后端通信的 REST 客户端（统一中文错误提示） */

export class ApiError extends Error {
  constructor(message, status = 0) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
  }
}

async function request(path, { method = 'GET', body, signal } = {}) {
  let res;
  try {
    res = await fetch(path, {
      method,
      headers: body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal,
    });
  } catch (err) {
    if (err && err.name === 'AbortError') throw new ApiError('请求已取消', 0);
    throw new ApiError('无法连接本地服务，请确认后端已启动（端口 4173）', 0);
  }

  let data = null;
  const text = await res.text();
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = null;
    }
  }
  if (!res.ok) {
    const msg = data && typeof data.error === 'string' && data.error.trim() ? data.error.trim() : `请求失败（状态码 ${res.status}）`;
    throw new ApiError(msg, res.status);
  }
  return data;
}

const enc = encodeURIComponent;

/** 读取本地服务健康信息；其中 boardsDir 为服务端实际使用的方案目录绝对路径 */
export async function getHealth() {
  return request('/api/health');
}

/** 列出全部方案摘要（按后端返回顺序，即 id 升序） */
export async function listBoards() {
  const data = await request('/api/boards');
  return Array.isArray(data?.boards) ? data.boards : [];
}

function normalizeUiState(data) {
  return {
    lastBoardId: typeof data?.lastBoardId === 'string' && data.lastBoardId ? data.lastBoardId : null,
    recentBoardIds: Array.isArray(data?.recentBoardIds)
      ? data.recentBoardIds.filter((id) => typeof id === 'string' && id)
      : [],
  };
}

/** 读取服务端持久化的界面状态：上次打开的方案、最近打开顺序 */
export async function getUiState() {
  return normalizeUiState(await request('/api/ui-state'));
}

/** 更新服务端界面状态（切换/新建/复制/删除方案后调用）；返回服务端对齐后的完整状态 */
export async function updateUiState(payload) {
  return normalizeUiState(await request('/api/ui-state', { method: 'PUT', body: payload || {} }));
}

/** 读取单个方案（顶层直接是 Board） */
export async function getBoard(id) {
  return request(`/api/boards/${enc(id)}`);
}

/** 新建或复制方案：body 可传 { title } 或 { copyFrom, title, clientId } */
export async function createBoard(payload) {
  return request('/api/boards', { method: 'POST', body: payload || {} });
}

/** 保存方案：结构化节点/连线、源码 archMd、或仅布局 layout 的任意组合 */
export async function updateBoard(id, patch) {
  return request(`/api/boards/${enc(id)}`, { method: 'PUT', body: patch || {} });
}

/** 删除方案（后端会先备份到 .backup 目录） */
export async function deleteBoard(id, clientId) {
  return request(`/api/boards/${enc(id)}`, { method: 'DELETE', body: clientId ? { clientId } : {} });
}

/** 请求本地服务优雅退出：仅同源 POST，无请求体；成功返回 { ok: true, service: 'arch-canvas', stopping: true } */
export async function shutdownService() {
  const data = await request('/api/shutdown', { method: 'POST' });
  if (!data || data.ok !== true) {
    throw new ApiError('本地服务未确认关闭，请稍后重试', 0);
  }
  return data;
}
