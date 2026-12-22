# arch-canvas 后端与共享协议说明

零外部依赖：仅用 Node.js 原生 `http` / `fs` / `path` / `url` / `crypto` 模块，Node >= 18。

## 启动

```bash
# 在 arch-canvas/ 目录下
node server/index.mjs          # http://127.0.0.1:4173
PORT=4180 node server/index.mjs
bash scripts/launch-arch-canvas.sh   # 一键启动（已有服务则复用并打开浏览器）
node server/test-core.mjs      # 核心自动化测试（解析 / 序列化 / 接口 / 备份 / SSE / 并发 / CORS / 启动脚本）
npm test                       # 同时运行 server/test-core.mjs 与 web/test-cardTypes.mjs
```

- 默认监听 `127.0.0.1:4173`，`PORT`、`HOST` 可覆盖。
- 安全策略：不再发送 `Access-Control-Allow-Origin: *`；仅允许同源或本机回环开发源（`http://127.0.0.1:*` / `http://localhost:*` / `http://[::1]:*`，含 Vite 5173），合法跨源请求只回显具体 Origin 并带 `Vary: Origin`；请求 `Host` 必须是 `127.0.0.1` / `localhost` / `[::1]`（防 DNS rebinding）；非法 `Host` / `Origin` 返回 403 中文错误。无 Origin 的本机直连与 Vite 代理 `/api` 均可正常使用。`POST /api/shutdown` 更严格：仅允许同源（无 Origin 的本机直连或 Origin host 与 Host 一致），跨源（含 loopback 开发源）返回 403 且不关闭服务。
- 写接口（`POST` / `PUT` / `DELETE`）带请求体（或声明了 `Content-Type`）时必须为 `application/json`，否则返回 415 中文错误且不产生副作用。
- 若存在 `web/dist/index.html`，自动托管前端静态产物并支持 SPA 回退；否则 `GET /` 返回后端就绪占位页。
- **空目录不自动播种**：启动时不会自动写入任何方案：`boards/` 为空就保持为空，由用户/界面手动新建；`server/presets/` 仅保留为预置示例母本，不会自动复制；删除最后一份方案后重启仍保持为空。
- **一键启动与锁**：`scripts/launch-arch-canvas.sh` 会先探测 4173 / 4178 上已有的健康服务并复用，否则选空闲端口后台启动并等健康检查；启动全程用目录锁 `$LOG_DIR/launch.lock` 串行化（防快速重复启动双起或覆盖 `$LOG_DIR/server.pid`），健康检查超时会杀掉刚启动的子进程并清理 PID 与锁。隔离测试可用环境变量覆盖：`ARCH_CANVAS_PROJECT_DIR`、`ARCH_CANVAS_LOG_DIR`、`ARCH_CANVAS_NODE_BIN`、`ARCH_CANVAS_PORT_PRIMARY`、`ARCH_CANVAS_PORT_FALLBACK`、`ARCH_CANVAS_OPEN_BROWSER=0`、`ARCH_CANVAS_HEALTH_ATTEMPTS`、`ARCH_CANVAS_HEALTH_INTERVAL`。

## 目录约定

| 路径 | 用途 |
| --- | --- |
| `boards/<id>.arch.md` | 极简语义文本（不含任何坐标/样式，给 AI 和人看） |
| `boards/.layout/<id>.layout.json` | 画布坐标与视口（给前端看，与语义严格分离） |
| `.backup/<id>.<时间戳>.arch.md` / `.layout.json` | `DELETE` 删除前的可恢复备份 |
| `shared/dsl.mjs` | 纯 ESM 双向解析/序列化器（零 Node 依赖，前端可打包复用） |
| `server/presets/` | 预置示例的原始母本（保留备用，启动时不会自动复制） |

## `.arch.md` 语法

```markdown
# 方案标题
> 一句话目标说明

## 节点
- [n1] 明确研究问题 | 一句话简介 #起点 #已确认
  - 缩进详情要点（可多条）
- [n2] 文献检索 | 收集一手资料 #并行

## 连线
n1 -> n2, n3
n2, n3 -> n4 : 证据汇合
n4 -> n5
```

- **串联**：`a -> b -> c` 或逐行 `a -> b`
- **并联分叉**：`a -> b, c, d`
- **并联汇合**：`b, c -> d`（可附 `: 关系标签`）
- **标签/状态**：行尾空白后的 `#标签`，支持自定义；标题中间的 `#` 不算标签。标签规则与前端 `validateTagInput` 一致：去首尾空白与行首 `#` 前缀后必须非空，且不含空白、`#`、`|`；结构化保存时非法标签被过滤丢弃，手写在正文里的 `#带 空格` / `#a#b` / `#a|b` 不会被当作标签，只作为正文保留。
- **隐藏标记**：形态 `#形态:通用` / `#形态:任务` / `#形态:想法` / `#形态:问题` / `#形态:列表` / `#形态:横排` / `#形态:对照`、颜色 `#颜色:松绿` / `#颜色:雾蓝` / `#颜色:杏黄` / `#颜色:藕紫` / `#颜色:陶红` / `#颜色:青灰`、任务完成态 `#状态:完成` 仍作为标签存在 `tags` 里；读取兼容全角冒号（`#形态：问题`、`#颜色：松绿`、`#状态：完成`）与旧标记 `#形态:要点`（读作列表卡·纵列）；写回由前端统一半角冒号，新写列表卡用 `#形态:列表`（横排写 `#形态:横排`），选「默认」移除 `#颜色:`，未完成不写 `#状态:`；隐藏标记不显示为普通标签；只有 `tags` 中的标记会生效，正文里的同名文本不触发形态/颜色/状态切换。
- **卡片形态自动判定（tags 无有效形态标记时）**：有简介→通用卡；无简介且标题以 `?`/`？` 结尾或为「问题」「待解问题」→问题卡；无简介且非空 details ≥ 2→列表卡·纵列；无简介且无 details→想法卡；其余（仅 1 条 details）→通用卡。
- **对照卡约定**：`#形态:对照`；两栏条目仍在标准 `details` 里，`左:` / `右:` 开头（兼容全角冒号与 `A:` / `B:`）分别归左右栏并去掉前缀；全部无前缀时前半入左栏、后半入右栏；编辑写回规范为 `左: 内容` / `右: 内容`（先左后右）。`detail` 为两段短标题（每段 ≤ 12 字）用 ` vs `、`｜` 或两侧带空格的 ` / ` 分隔时作为两栏栏头，否则作为普通简介。
- **转义与保留规则**（保证标题/简介结尾的 `#文本` 往返无损且向后兼容）：节点标题/简介里的字面 `\` 序列化为 `\\`；简介若以形似标签的 `#文本` 结尾，序列化为 `\#文本`（如 `简介 #重点` → `简介 \#重点`，`简介 #形态:想法` → `简介 \#形态:想法`），回读时 `\#` 还原为 `#`、`\\` 还原为 `\`。标题末尾形似 `#标签` 且无简介时补空简介分隔符 ` |`，有简介时标题里的 `#文本` 位于 `|` 之前不会被当成标签。旧 `.arch.md` 中未转义的 ` #标签` 仍按标签解析（普通标签语义不变）；标签本身不转义。
- **缩进详情**：节点行下方 `  - 详情`，支持多条，保留原序与重复项
- **容错**：支持全角 `→` / `：`；自动剥离起始 UTF-8 BOM（带 BOM 的标题正常识别）；跳过 ``` 或 ~~~ 围栏代码块中的全部内容；未知二级标题段内不解析节点与连线；忽略悬空边、自环、重复边与未知行；重复节点 id 保留先出现者；空板可解析
- **回写**：节点按原序、边按原序，连续同标签相邻边自动压缩成极简写法（`a -> b -> c`、`a -> b, c`、`b, c -> d : 标签`；仅相邻节点组的节点顺序完全一致时才串成链，否则保留多行以保证边顺序不变）；输出确定且幂等；不写入任何坐标

## 统一 JSON 结构

```jsonc
// Node
{ "id": "n1", "title": "明确研究问题", "detail": "一句话简介", "details": ["要点"], "tags": ["起点"] }
// Edge
{ "id": "n1->n2", "source": "n1", "target": "n2", "label": "证据汇合" }
// Board
{
  "id": "thesis-argument", "title": "…", "desc": "…",
  "nodes": [], "edges": [],
  "layout": { "positions": { "n1": { "x": 0, "y": 0 } }, "viewport": { "x": 0, "y": 0, "zoom": 1 } },
  "archMd": "原始极简文本", "revision": "8位hex", "updatedAt": "ISO 时间"
}
```

- 节点 id 与连线 id 均已规范化：连线 `id` 恒为 `source->target`；悬空边、自环、重复边自动剔除。
- `normalizeNodes` 对 `tags` 同样做校验与规范化：去首尾空白与行首 `#` 前缀，丢弃空标签及含空白/`#`/`|` 的标签并去重；隐藏标记（形态/颜色/状态，含全角冒号与旧 `#形态:要点`）作为合法标签保留。
- 新板 / 缺少 `.layout.json` 时 `layout` 稳定返回 `{ positions: {}, viewport: null }`，不会缺字段或报 500。

## HTTP API

错误统一 `{ "error": "中文说明" }`，状态码 400 / 403 / 404 / 405 / 409 / 413 / 415 / 500。

| 方法与路径 | 说明 |
| --- | --- |
| `GET /api/health` | `{ ok: true, service: "arch-canvas", boardsDir }`；其中 `boardsDir` 仅同源（或无 Origin 的本机直连）返回，跨源 loopback 开发源只返回 `{ ok: true, service: "arch-canvas" }`，不泄露绝对路径 |
| `GET /api/boards` | `{ boards: [{ id, title, desc, nodeCount, edgeCount, revision, updatedAt }] }`，按 `id` 码点升序 |
| `POST /api/boards` | body `{ title?, id?, desc?, copyFrom?, clientId? }` → 201 + 完整 Board；不传 id 自动生成 URL 安全 ASCII id；`copyFrom` 复制语义 + 布局 + 说明，标题用传入的 `title` |
| `GET /api/boards/:id` | 200 + 完整 Board |
| `PUT /api/boards/:id` | 见下方规则 → 200 + 合并后的完整 Board |
| `DELETE /api/boards/:id` | 无论剩几份（包括最后一份）都先把 `.arch.md` 与 `.layout.json` 复制到 `.backup/<id>.<时间戳>.*` 再删除 → `{ ok: true, id, backup: [...] }`；删除最后一份后 boards 列表为空（重启也保持为空，不自动补建） |
| `GET /api/events` | SSE 热同步（默认 message 事件） |
| `POST /api/shutdown` | 仅同源调用；成功先返回 `{ ok: true, service: "arch-canvas", stopping: true }`，响应 finish 后关闭 SSE 客户端、watch timer、watcher 与 server 并结束所有连接；`createApp()` 不退出进程（可注入 `onShutdown`），独立服务进程由 `startServer()` 退出（退出码 0，且仅当 `.tmp/server.pid` 内容等于当前 PID 时清理该文件） |

边界约定：
- `GET /api` 等未匹配的 `/api` 路径返回 404 JSON，不回退到 SPA 的 `index.html`；已匹配路由方法不符（如 `POST /api/health`、`PATCH /api/boards/:id`）统一返回 405 JSON 并带 `Allow` 头。
- `DELETE /api/boards/:id` 的请求体为空视为 `{}`；若带 JSON 请求体但格式损坏，返回 400 且不删除方案、不产生备份。
- 请求体超过 5MB 返回 413；服务端会先排空超限请求体再响应，同一 keep-alive 连接上的下一请求不会因截断出现 `ECONNRESET`。

### 并发与安全约定

- 同一方案 `id` 的 `PUT` / `DELETE` 共用按 id 串行队列：`PUT` 取得锁后重新读取文件并基于最新内容处理，若期间方案已被删除则返回 404 且绝不写回；`DELETE` 在锁内完成备份、删除 `.arch.md` / `.layout.json`、清理 `knownRevs` 与广播。
- 外部文件 watcher 只读不写：只读取磁盘变化、维护 `knownRevs` 并广播事件，且排入同一 id 队列避免与写操作竞态；不会写回任何文件。
- 跨源请求仅允许 loopback 开发源；`OPTIONS` 对非法来源返回 403，不返回 `Access-Control-Allow-Origin: *`。

### `PUT /api/boards/:id` 支持四种组合

1. **结构化保存**（画布推荐）：`{ nodes, edges, title?, desc?, layout?, clientId? }`
   - `.arch.md` 由 `serializeArchMd` 规范化生成。
2. **源码保存**：`{ archMd, layout?, clientId? }`
   - 原文落盘，响应按解析结果返回。
3. **仅布局保存**：`{ layout: { viewport?, positions? }, clientId? }`
   - 语义正文不变。
4. **仅标题/说明保存**：`{ title?, desc? }`（可与 `layout` 组合）
   - 只更新方案头部标题/说明，节点、连线与布局保留，`.arch.md` 会按新头部重建并使 `title`/`desc` 生效（`desc: ""` 可清空说明）。

布局合并规则：
- 传了 `layout.positions` 对象 → **整表覆盖**，再按当前节点表清理僵尸坐标；
- 仅传 `layout.viewport` → `positions` 保持不动，只更新 `viewport`；
- 未传字段 → 保留旧值；`viewport: null` 可显式置空。
- 响应始终是最新完整 Board（含 `archMd`、`revision`、`updatedAt`、`layout`）。

## SSE 事件

`GET /api/events` 使用默认 message 事件（前端 `es.onmessage`），响应不压缩不缓冲，每 25s 发送 `: ping` 心跳。

```jsonc
// 连接即发
{ "type": "hello", "ts": 1766224000000, "boards": ["ai-research-pipeline", "thesis-argument"] }
// 外部直接改 boards/<id>.arch.md，或接口保存成功
{ "type": "board.updated", "id": "…", "revision": "0f516545", "updatedAt": "ISO", "source": "external", "clientId": null }
// source 为 "api" 时带发起方 clientId
{ "type": "board.updated", "id": "…", "revision": "…", "updatedAt": "ISO", "source": "api", "clientId": "cli-xxx" }
{ "type": "board.created", "id": "…", "title": "…" }
{ "type": "board.deleted", "id": "…" }
```

前端协作约定：
- `source === "api" && clientId === 自己的 clientId` → 忽略回声；
- 其他 `board.updated` → 无未保存改动时重新 `GET /api/boards/:id` 刷新；正在保存时先挂起，PUT 返回后比对 `revision` 再决定是否刷新；
- `board.created` / `board.deleted` → 重新拉取 `GET /api/boards`；
- 外部事件携带的 `revision` 与随后 `GET /api/boards/:id` 返回的完全一致。

## 共享模块 `shared/dsl.mjs` 导出

`parseArchMd(text)`、`serializeArchMd(board)`、`compactEdgeLines(edges)`、`normalizeNodes(raw)`、`normalizeEdges(raw, nodeIds)`、`normalizeLayout(raw)`、`pruneLayoutToNodes(layout, nodes)`、`emptyLayout()`、`makeEdgeId(source, target)`、`sanitizeNodeId(raw)`、`sanitizeBoardId(raw)`、`containsLayoutData(mdText)`。
