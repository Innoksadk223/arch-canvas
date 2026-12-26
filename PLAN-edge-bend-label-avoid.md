# PLAN：画板连线拖动掰弯 + 关系标签自动避让

工作分支：`add-edge-bend-label-auto-avoidance`（基于 main `aae1ab1`）
工作目录：`/Users/uzxzander/alma/worktrees/archcanvas/liberal-finch`

## 任务边界

### 做
1. **拖动线身掰弯走线**：指针按住连线线身拖动 → 该连线曲线朝指针弯曲，两端仍锚在原节点手柄；松开保持；数据存进现有 `.layout.json`（新增可选字段 `edgeBends`，走现有 `PUT /api/boards/:id` 的 `layout` 合并规则与 `shared/dsl.mjs` 规范化）。
   - 区分点击与拖动（4px 屏幕阈值）；不明显移动仍是点击进入编辑。
   - 复位方式：① 选中连线后在右侧属性抽屉点「重置走线」；② 双击连线线身（已弯折时）直接复位。
   - 标签/引导线跟随新线位置。
   - 多线并存、缩放、平移时坐标不跑偏（用 `screenToFlowPosition` 转流坐标）。
2. **关系标签自动避让**：全部可见关系标签（含汇合组共用胶囊）在流坐标系里做确定性全局落位，两两不重叠（硬约束），尽量不压节点卡片与端口（软约束），贴近自己的线（按离曲线的距离排序取最近可用点），被推开时保留引导线。
   - 碰撞盒按实际渲染尺寸（DOM 实测胶囊宽高，回传后重排一次；估算值兜底）。
   - 节点拖动 / 连线弯折 / 增删边 / 改标签后自动重排。
   - 缩放级别无关（位置在流坐标系，缩放是统一缩放）。

### 不做 / 不能碰
- 不改 `.arch.md` 语法，不动用户已有 boards 的 `.arch.md`。
- 不绕过服务端 API 直接写 `.layout` 文件。
- 不保留/不破坏 `aae1ab1` 的连线↔标签双向悬停联动、汇合组联动、暗色主题。
- 不 git push。
- 不修改其他画板内容；临时测试产物清理干净；cleanup-flow 的视口测完用「适应画面」恢复。

## 数据契约（布局文件）

`.layout.json` 既有：`{ version, positions, viewport }`。
新增可选字段（无弯折时不写该 key，保持旧文件与旧断言完全不变）：

```json
"edgeBends": { "n1->n3": { "dx": 40, "dy": -18 } }
```

- key = 连线 id（`source->target`）；`dx/dy` = 曲线 t=0.5 中点相对默认贝塞尔中点的流坐标偏移（两位小数）。
- 服务端规则与 positions 一致：传了 `layout.edgeBends` → 整表覆盖；缺省 → 保留旧值；按当前 edges 清理已删除连线的残留；POST 复制方案一并复制。

## 执行步骤

- [x] 1. 读代码：ArchEdge / Canvas / useBoardStore / shared/dsl / server/index / 样式 / 现有测试
- [x] 2. 写本计划文档
- [x] 3. `shared/dsl.mjs`：`normalizeLayout` 增加 `edgeBends` 规范化（空则不带 key）；`pruneLayoutToNodes(layout, nodes, edges?)` 清理失效边弯折
- [x] 4. `server/index.mjs`：读写/合并/复制/revision 纳入 `edgeBends`
- [x] 5. `server/test-core.mjs`：补 edgeBends 规范化、PUT 往返、清理、复制的断言
- [x] 6. `web/src/utils/edgeGeometry.js`：贝塞尔控制点/弯曲路径/最近 t/拖拽解算（纯函数）
- [x] 7. `web/src/utils/labelLayout.js`：胶囊分组元数据 + 全局确定性避让算法（纯函数）
- [x] 8. `web/test-edgeLayout.mjs` + 接入 `npm test`：几何与避让单元测试（含随机压力 0 重叠）
- [x] 9. `useBoardStore.js`：`edgeBends` 状态、载入/保存/撤销/外部同步/删边清理、弯折预览/提交/复位 API
- [x] 10. `Canvas.jsx`：全局计算标签落位并下发；胶囊尺寸实测回传；弯折回调
- [x] 11. `ArchEdge.jsx`：弯曲路径渲染；线身拖动（指针捕获、阈值、点击透传）；按全局落位渲染胶囊与引导线
- [x] 12. `InspectorDrawer.jsx`：选中连线时「重置走线」按钮；样式微调（拖线光标/拖动态）
- [x] 13. `npm test`、`npm run build:web`（主仓合并后），重启 4173 服务（同端口）
- [x] 14. 真机浏览器验证（cleanup-flow）：拖线掰弯 + 标签跟随 + 刷新后仍在；100% / 非 100% 缩放标签两两重叠数 = 0；重置走线；回归悬停联动/点击编辑/节点拖动/暗色主题；console 0 error；截图存 `.tmp/`
- [x] 15. 清理临时产物、恢复 cleanup-flow 视口（适应画面）、提交并汇报

## 目的清单（验收对应）

1. 拖线身 → 线弯，两端不动；标签/引导线跟着走；刷新后保持（.layout.json 里有 `edgeBends`）。
2. 重置走线 → 恢复默认贝塞尔；再次刷新确认。
3. 全板标签 DOM 矩形两两求交 = 0（100% 与缩放后）；节点卡片碰撞尽量为 0。
4. 回归：悬停联动高亮仍工作、点击连线仍进入编辑、节点拖动与画布平移缩放正常、暗色主题正常、console 0 error、`npm test` 全过。

## 验证结果（2026-12-27 02:10，cleanup-flow 17 节点 / 23 连线 / 17 标签）

- 单测：`npm test` → server/test-core.mjs 56 项全过、web/test-cardTypes.mjs 62 项全过、web/test-edgeLayout.mjs 15 项全过。
- 构建：`npm run build:web` 成功；`curl /api/health` 返回 `{"ok":true,"service":"arch-canvas","boardsDir":"/Users/uzxzander/ArchCanvas/boards"}`（4173 同端口重启加载新代码）。
- 拖线掰弯（97% 缩放）：拖 edge n1->n3 → `.layout.json` 写入 `edgeBends: {"n1->n3":{"dx":-85.5,"dy":37.36}}`，两端锚点不动，标签/引导线跟随；**刷新页面后仍在**（同 path d、同 edgeBends）。
- 非 100% 缩放（62.1%）：拖 edge n1->n2 到屏幕指针处 → 弯折后曲线离指针目标最近 0.4px（坐标不跑偏），两端漂移 0.36 / 0.12px；空白处拖拽平移视口正常（translate 随拖动变化，scale 不变）。
- 复位：双击已弯折连线（CDP 快速双击）→ `edgeBends` 清空、路径回到默认贝塞尔、编辑框不闪现；属性抽屉「重置走线」按钮同样生效（重置后按钮消失）。
- 标签重叠（DOM getBoundingClientRect 两两求交）：
  - 31.1%（适应画面）：17 个标签 重叠 0，压节点 0
  - 96.8%：17 个标签 重叠 0，压节点 0
  - 节点拖动 n2 (370,835)→(495,900) 后：重叠 0，压节点 0；撤销后坐标复原
  - 拖线掰弯后：重叠 0；暗色主题（夜灯）：重叠 0，压节点 0
- 回归：悬停连线/标签双向联动、汇合组（登记候选 3 路）标签 ↔ 三条边联动、单击连线进入编辑（未弯折立即；已弯折等 320ms 双击窗）、节点拖动、画布平移缩放、暗色主题、console 0 error / 0 warning（开启 Runtime/Log 域后重载 + 交互）。
- 收尾：cleanup-flow.arch.md 内容未改（仅服务端按既有保存流程重写同字节）；`.layout.json` 无 edgeBends，视口经「适应画面」恢复（x=416.99,y=47.54,zoom=0.311）；测试备份移入废纸篓；ego-browser 任务空间已 finish。
- 截图（`/Users/uzxzander/ArchCanvas/.tmp/`）：edge-bend-01-baseline.png、02-zoomed.png、02c-before-crop.png、03-dragged.png、03c-dragged-crop.png、04-after-reload.png、05-click-edit.png、06-dblclick-reset.png、07-drawer-reset-button.png、08-drawer-reset-done.png、09-node-drag-label-reflow.png、10-merged-hover-fit.png、11-dark-fit.png、12-bend-at-zoom.png、13-final-fit.png。
- 提交：4d95128（主体）、deef9bf、b4b9003、9fda7ab（双击复位与单击延迟修复）、以及本计划文档提交；main 已快进到最新提交（未 push）。
