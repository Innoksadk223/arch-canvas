# PLAN · 汇聚箭头扇出接线与「复制给 AI」按钮修正（Bravo）

基准：`03b51c4`；隔离 worktree：`.tmp/legion-fanout-bravo`（分支 `legion/fanout-bravo`）；隔离端口 `4193`；虚构样板 `.tmp/legion-fanout-bravo-verify/`；证据 `.tmp/legion-fanout-bravo-evidence/`。不触碰 `main`、真实 `boards/`、`4173` 服务与原有未跟踪文件，不推送。

## 问题一：多线汇聚时箭头重叠

### 根因
- 每张卡只有一个 `in` Handle，`edgeGeometry.js controlFor` 让终点切线轴对齐，所有入边终点与箭头尖逐字节重合。
- Foxtrot 提供纯函数 `web/src/utils/portFanout.js`：`computePortFanout(nodes, edges, options)` 返回 `{ [edgeId]: { sourceOffset, targetOffset } }`；`edgeGeometry` 各函数新增可选 `portOffsets`，默认空时输出与旧版逐位一致。

### 接线步骤（Bravo 范围：`web/src/components/`、`web/src/styles/`；`labelLayout.js` 仅透传可选偏移以保证标签锚点不漂移）
1. `Canvas.jsx`：抽出 `nodeSizes`，`useMemo` 计算 `portOffsets = computePortFanout(doc.nodes, doc.edges, { layoutDir, positions, nodeSizes })`；把每条边的偏移作为 `data.portOffsets` 传入 `ArchEdge`，并纳入 `rfEdges` 缓存比较；`labelLayout` 透传 `portOffsets`。
2. `labelLayout.js`：`estimateEdgeAnchor` / `computeBoardLabelLayout` 接收可选 `portOffsets`，调用 `computeEdgeCenter({...endpoints, bend, portOffsets})`。
3. `ArchEdge.jsx`：`computeEdgeGeometry` 与 `bendFromPointer` 传入 `data.portOffsets`（默认 null）；箭头、流墨、拖拽带、聚焦/搜索高亮都沿 `trimmedPath`/`geom` 自动跟随偏移锚点。
4. 单边偏移为 0 时与 `03b51c4` 输出逐位一致（`test-labelEquivalence.mjs` + 单边样板 DOM 对比）。

### 验收
- [x] 同一目标 6 条入边在 100% 缩放下 DOM 断言：6 个箭头 `d` 互不相同、箭头尖互不重合、落点均贴在目标卡片左边缘范围内。
  - 实测（1440×900，100%）：6 枚箭头 `d` 互不相同，箭头尖 y = 398.62 / 407.82 / 417.02 / 426.22 / 435.42 / 444.62，相邻间距 9.2px，x 均为 814.5，均落在 hub 卡左缘（x=820，y 364–479.2）范围内；TB 布局 6 枚箭头 x 间距 11px 落在顶边；两端同时多边汇聚（`both` 样板）源端 3 条起始 y 296.55 / 307.62 / 318.62、目标端 3 枚箭头互异。
- [x] 单边样板连线路径 / 箭头 `d` 与 `03b51c4` 基线完全相同。
  - 实测（同主题宣纸、1440×900）：单边 path、箭头 `d`、描边色/宽、标签位置与基线 dist（4194 端口）逐字段 JSON 相等；`test-labelEquivalence.mjs` 8 项通过（未传偏移与传 0 偏移逐位一致），Foxtrot `test-portFanout.mjs` 19 项通过。
- [x] 流墨脉冲仍沿各自新路径流动；聚焦、搜索、导出、磁斥、拖弯、撤销不回归。
  - 悬停 `s1->hub`：`.arch-ink-pulse.direction-forward` 出现，`.ink-pulse-core` 的 `d` 与该边带偏移的 `arch-edge-path` 逐字相等；同组 3 条 `证据汇合` 边同步 `is-hovered`。
  - 搜索「约束」命中 `s5->hub`，高亮 `d` 与箭头 `d` 均为偏移后几何；局部聚焦 `hub` 的 7 条 `arch-edge-focus-mark` 均带各自偏移几何。
  - 导出 SVG（24,603 B）：7 条箭头路径 `d` 互异，6 条汇聚箭头逐一在文件中，无脉冲/导航/搜索残留，5 个标签文案齐全。
  - 拖弯 `s3->hub`：箭头尖保持偏移锚点（y 321.42 → 321.65，不跳回中心 307.62）；⌘Z 撤销后 path 与箭头逐字还原。
  - 磁斥：拖动 `l2` 靠近 `l1` 期间 `is-repelling=1 / is-resisting=1 / is-dragging=1`，松手后 7 卡两两 0 重叠，3 条入边箭头与 3 条出边起点偏移仍互异。
  - 三主题连线描边实测：宣纸 `rgb(138,132,121)`、雾铝 `rgb(127,135,149)`、夜灯 `rgb(120,122,127)`，与既有 token 一致；5 个标签胶囊 0 重叠、0 压卡。
- [x] 三主题 + 390px 窄屏目检截图。
  - 100% 三主题 `after/fanin-{atelier,aluminum,nocturne}-100.png`；25% 缩放 `after/fanin-25pct-atelier.png`（6 枚箭头 `d` 仍互异）；390×844 窄屏 `after/fanin-narrow-{atelier,nocturne}.png`（`scrollWidth=390=innerWidth` 无横向溢出，右簇可横滑，复制按钮 31×31）。

## 问题二：右上角「复制给 AI」按钮

### 根因
- 右簇唯一实心 `--accent` 色块 + `--shadow-xs` 的 `inset 0 1px 0 var(--surface-highlight)` 深色主题下形成亮白弧线；`CopyIcon` 后页缩成 L 形钩、墨迹偏小偏右下。

### 修复步骤
1. `TopBar.jsx`：移除「复制给 AI」按钮的 `accent-btn` 类，改用与右簇邻居一致的 `ai-btn ai-icon-btn copy-ai-btn`，图标收到 15px；点击复制仍由既有 toast 反馈（实测弹出「已复制精简 .arch.md（约 206 词元）」）。
2. `Icons.jsx`：重画 `CopyIcon` 为两张等大圆角纸（16×16 网格墨迹、15px 下 10×10、几何中心 (7.5, 7.5) 居中，1.75px 圆头笔宽同邻居）。
3. `styles/app.css`：`.ai-btn.copy-ai-btn:hover` 给克制的 accent-soft 底 + accent 图标 + accent-soft-strong 边；默认态与右簇邻居同一 chrome 面/细边/ink-2；focus-visible 走全局 2px accent 外框。
4. 截图对比修复前后（10× 放大 + 正常倍率，三主题全部覆盖）。

### 验收（问题二）
- [x] 默认态三主题实测合成对比度（10× 截图取真实像素）：宣纸 7.60:1、雾铝 7.24:1、夜灯 7.34:1（均 ≥4.5:1）；悬停态 5.43 / 4.88 / 5.45（均 ≥4.5:1）。
- [x] 右簇一致性：保存位置 / 复制给 AI / AI 用法 / 关闭服务均 34×34、圆角 8px、y=21 对齐、间距 8px、同 `--shadow-float`；窄屏 31×31。墨迹尺寸：10.75×8.5 / 10×10 / 9.57×9.57 / 9.25×9.9。
- [x] hover 态 3 主题 10× 截图；focus-visible 键盘 Tab 3–6 步到达，外框 2px accent 三主题实测。
- [x] 前后对比截图：`baseline/` 与 `after/` 下 `right-cluster-{atelier,aluminum,nocturne}-1x.png`、`copy-btn-{theme}-10x.png`、`copy-btn-{theme}-hover-10x.png`、`copy-btn-{theme}-focus-10x.png`。

## 验证环境
- `npm test`、`npm run build:web`（临时挂 `web/node_modules` 软链，收尾清理）。
- ego-browser 隔离端口 `4193` + 虚构样板：`fanin`（6 入边汇聚 + 标签）、`single`（单边）。
- 证据保存 `.tmp/legion-fanout-bravo-evidence/`；收尾停服务、删占位模块、软链与虚构样板，保留证据目录。
