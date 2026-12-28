# 三项体验优化计划：记住上次打开的图 + 方案切换器 + 移动模式悬停联动

工作目录：`/Users/uzxzander/ArchCanvas`  
基线：`main` 分支 `480749f`

## 任务边界

1. **记住上次打开的方案**
   - 服务端在 `boards/.layout/_ui-state.json` 持久化 `lastBoardId` 与 `recentBoardIds`，提供 `GET/PUT /api/ui-state`；新建、复制、删除方案时保持状态一致；不改变 `GET /api/boards` 的现有数组契约，不污染 `listBoards` 与布局清理。
   - 前端 `useBoardStore` 双写 `localStorage` 与服务端；首次进入 / `reloadBoards()` 选择顺序：URL hash/query → 服务端 `lastBoardId` → `localStorage` → 列表第一张；失效 ID 自动回退并立即清理。
2. **方案切换器**
   - 顶栏左侧横向标签改为「当前方案触发按钮 + 方案操作按钮」。
   - 点击触发器或 `Cmd/Ctrl + K` 展开锚定浮层：搜索过滤、垂直滚动列表、当前项标记、最近打开/更新时间排序、键盘导航、底部新建入口与快捷键提示；兼容三套主题与窄屏。
3. **移动模式悬停联动**
   - 移动模式（含空格临时抓手）下连线与关系标签双向悬停高亮恢复；拖动平移时清空悬停。
   - 移动模式在连线/标签上只保留抓取光标，点击/双击不进入编辑、不选中边、不复位弯折；按住拖拽可平移画布。
4. **非目标**
   - 不改 `.arch.md` 语义格式与连线几何算法；不改导出、AI 源码、保存位置、关闭服务等既有功能；不 push。

## 根因分析

### 任务 1：上次打开的图没有记住

- 前端只在 `localStorage` 的 `arch-canvas:last-board` 记录方案 ID；`localStorage` 按 origin（协议 + 主机 + 端口）隔离，换端口 `4173/4178`、换 `localhost/127.0.0.1`、换浏览器或清缓存后初始值丢失，只能落到排序第一张。
- 方案列表为空或清空画布时只清理了部分路径：初始加载遇到空列表不会重写 `localStorage`，残留的旧 ID（如 `board-my6wfclm`）会一直留在 Chrome 存储中；而且服务端没有记录，无法跨入口纠正。
- 删除/外部删除后的回退只更新了 `loadBoard` 路径；缺少服务端统一状态与删除回退，多个入口看到的上次方案可能不一致。
- 前端存在「界面是 A 图，记录停在 B」的可能：`reloadBoards()` 在当前 doc 仍有效时不重写持久化；初始选择与异步 SSE `board.created` 等路径缺少统一的持久化入口。

### 任务 2：图一多标签栏难用

- `TopBar.jsx` 用 `.tabs-wrap` 横排渲染全部方案按钮，每项 `.tab-title` 最大 176px，且容器 `overflow-x: auto`；4 张以上标题即截断，10~30 张只能横向滚动，既看不全也难以定位。

### 任务 3：移动模式悬停联动失效

- `app.css` 中 `.arch-flow.is-pan-mode .react-flow__edge { pointer-events: none !important; }` 让连线组完全收不到鼠标事件，React Flow 的 `onEdgeMouseEnter` 不触发。
- `Canvas.jsx` 的 `handleEdgeMouseEnter` 在 `isPanModeRef.current` 时直接 `return`；且 `useEffect` 在 `isPanMode` 变为 true 时调用 `clearHoveredEdgeId()`，切到移动模式即清空悬停。
- `EdgeLabelRenderer` 里的 `.edge-label-pill` 仍可接收悬停，但 `ArchEdge` 的点击/双击/`onMouseDown` 处理未区分移动模式；`Canvas` 只在 `isPanMode` 时做 capture 拦截，需确认标签与连线路径上的拖拽不会卡住画布平移。
- 现状 `isPanning` 在 pointerdown 就置 true，若按 `isPanning` 清悬停会把单击误判为拖拽；应在真正越过拖拽阈值开始平移时进入 `isPanning` 并清悬停。

## 执行步骤

- [x] 1.1 服务端 `server/index.mjs`：新增 UI 状态读写/校验/回退/串行写队列，`GET/PUT /api/ui-state`，新建/复制/删除与外部删除同步更新，确保不进入 `listBoards`。
- [x] 1.2 前端 `web/src/api/client.js` 增加 `getUiState/updateUiState`；新增 `web/src/utils/boardPrefs.js`（URL 解析、初始方案选择、排序、过滤）。
- [x] 1.3 `web/src/hooks/useBoardStore.js`：统一 `persistLastBoard`，`loadBoard`/`clearBoardState`/`reloadBoards`/`retryLoad`/`recoverRemovedCurrentBoard` 全链路一致；暴露 `recentBoardIds`。
- [x] 1.4 测试：`server/test-core.mjs` 增加 UI 状态读写、重启不丢失、删除回退、不污染 `listBoards`；新增 `web/test-boardPrefs.mjs` 覆盖选择优先级与失效 ID 回退，并接入 `npm test`。
- [x] 2.1 `TopBar.jsx`：改为触发器 + 浮层方案切换器（搜索、列表、排序、键盘导航、空状态、新建入口、`Cmd/Ctrl + K`、焦点归还），保留原有四个操作按钮与右侧工具区。
- [x] 2.2 `Icons.jsx` 增加所需图标；`app.css` 增加切换器与浮层样式，适配三套主题与窄屏。
- [x] 3.1 `Canvas.jsx`：移除移动模式清空悬停的副作用；`isPanning` 改为拖拽阈值触发并清理悬停；放开 `handleEdgeMouseEnter`；确保 capture 拦截在连线/标签上仍可平移。
- [x] 3.2 `ArchEdge.jsx`：移动模式下禁止点击/双击/弯折/`mousedown stopPropagation`，保留悬停联动；`app.css` 调整连线/标签 pointer-events 与 grab/grabbing 光标。
- [x] 4.1 运行 `npm test`、`npm run build:web`，重启 `127.0.0.1:4173`，验证 `/api/health` 与首页加载最新产物。
- [x] 4.2 浏览器实测三项体验（切换器/记住方案/移动模式悬停与平移），清理临时文件，更新本计划勾选并 commit。

## 验收清单

- [x] `GET /api/ui-state` 返回 `lastBoardId` 与 `recentBoardIds`；`GET /api/boards` 仍是 `{ boards: [...] }` 且不含 `_ui-state`。
- [x] 服务重启后 `lastBoardId` 保留；删除最后打开的方案自动回退到有效方案且清理死 ID。
- [x] 前端切换 / 新建 / 复制 / 删除 / SSE 外部同步后，`localStorage` 与服务端状态始终与当前画布一致；换端口或换主机仍能恢复上次打开的方案。
- [x] 顶栏显示当前方案名、当前卡片数、方案总数与展开箭头；操作按钮齐全。
- [x] 点击触发器或 `Cmd/Ctrl + K` 打开浮层并自动聚焦搜索；标题/ID/描述实时过滤；无结果有空状态与新建入口。
- [x] 列表垂直滚动、当前项高亮带勾选、按最近打开/最近更新排序；`↑/↓/Enter/Esc` 完整可用，外部点击/Esc 关闭并归还焦点。
- [x] 移动模式下悬停连线或关系标签双向高亮（含汇合组）；拖拽平移时清空高亮。
- [x] 移动模式在连线/标签上点击/双击不进入编辑、不选中边、不复位弯折；按住拖拽可平移；光标始终为 grab/grabbing。
- [x] 三套主题与窄屏视觉正常；现有测试全部通过并补充新测试通过。
- [x] `npm run build:web` 成功，4173 服务重启后 `/api/health` 200 且首页引用最新构建资产。
- [x] 工作区无临时脚本/垃圾文件；改动已 commit（未 push）。

## 执行记录

- **根因复核**：确认原实现只写 `localStorage`（按 origin 隔离），换端口 / 换主机 / 换浏览器即丢失；初始空列表不清理残留死 ID；服务端无持久化状态，删除/外部删除后的回退缺少统一兜底；`reloadBoards()` 当前 doc 有效时不重写持久化。另确认移动模式悬停失效来自 `.arch-flow.is-pan-mode .react-flow__edge { pointer-events: none !important; }` 与 `handleEdgeMouseEnter` 的 `isPanModeRef` 早退、`isPanMode` 切换清空悬停。
- **测试**：`npm test` 全通过：服务端 59 项断言组（含新增 UI 状态读写/重启保留/删除回退/不污染 listBoards 3 项）、卡片类型 62 项、连线布局 15 项、方案偏好 6 项。
- **构建**：`npm run build:web` 成功，产物 `web/dist/assets/index-BABJq2ql.js`（817.98 kB）与 `web/dist/assets/index-BCtv2PTR.css`（124.44 kB）。
- **服务**：`scripts/launch-arch-canvas.sh` 启动（`ARCH_CANVAS_OPEN_BROWSER=0`），PID `73780`，`GET /api/health` 返回 200，首页引用最新资产；`GET /api/ui-state` 返回当前状态。
- **浏览器实测**：触发按钮显示标题/卡片数/共 5 份；点击与 `Cmd+K` 打开并聚焦搜索；搜索大小写不敏感、空状态与新建入口正常；`↑↓/Enter/Esc` 与焦点归还正常；切换方案后 `localStorage` 与服务端一致；清空 `localStorage` 刷新与换 `localhost:4173` 均从服务端恢复上次方案；390px 窄屏浮层不越界；移动模式（含空格临时抓手）悬停连线/标签（含 2 路汇合组）双向高亮、光标 grab、拖动 grabbing 且清空悬停、点击/双击不进入编辑/不选中、从标签与连线抓取带拖拽可平移画布；选取模式点击标签编辑回归正常；宣纸/夜灯主题视觉正常。
- **收尾**：删除本轮 `.tmp/ux-*.png` 截图；工作区只保留本次改动与既有未跟踪计划文档。
