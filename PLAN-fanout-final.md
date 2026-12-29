# PLAN · 扇出箭头与复制按钮 · 整合、独立验收与上线（Final Charlie）

基准：`03b51c4`；整合 worktree：`.tmp/legion-fanout-final`（分支 `legion/fanout-final`）；整合来源 `legion/fanout-foxtrot@523ecac` 与 `legion/fanout-bravo@7c24f21`。隔离验证：新构建端口 `4198`（虚构样板 `.tmp/legion-fanout-final-verify/boards`，5 张板 `fanin` / `fanin-tb` / `single` / `single-both` / `both`），`03b51c4` 基线端口 `4199`（独立样板副本 `.tmp/legion-fanout-final-verify-baseline/boards`）；证据目录 `.tmp/legion-fanout-final-evidence/`。不触碰真实 `boards/` 与 `4173`，不推送远端。

## 一、整合与构建

- [x] `.tmp/legion-fanout-final` 从 `03b51c4` 建分支 `legion/fanout-final`，依次 cherry-pick `523ecac`、`7c24f21`，零冲突（`a215bfc`、`097c45d`）。
- [x] 根 `package.json` 的 `test` 脚本接入 `node web/test-portFanout.mjs`（`8592864`）。
- [x] `npm test` 退出码 0：端口扇出单测 19 项通过、标签/几何等价性 8 项通过、磁斥 13 项通过等（完整日志 `json/npm-test.log`）。
- [x] `npm run build:web` 退出码 0：`dist/index.html` + `dist/assets/index-BOmiqnfh.css` + `dist/assets/index-C-paZfTA.js`。
- [x] `git diff 03b51c4 --stat -- ':!PLAN*'`：10 个文件，+1222 / −31，无依赖与 lockfile 变更。

## 二、独立浏览器验收（ego-browser；1440×900，窄屏 390×844）

### 1. 多线汇聚箭头

- [x] LR `fanin` 100%：6 条入边（5 forward + 1 both）汇入 `hub`；6 枚目标箭头 `d` 互异；全板 8 枚箭头 `d` 互异（含 `both` 边源端 1 枚与 `hub->next` 1 枚）。尖端屏幕 y = 398.62 / 407.82 / 417.02 / 426.22 / 435.42 / 444.62，间距恒 9.2px，中心 421.62 与 `hub` 中心重合；全部落在 `hub` 左缘 y ∈ [364, 479.24] 范围内；法向 x = 814.5，相对卡左缘偏移 −5.5px，与 `03b51c4` 单边基线一致（受卡高 40% 跨度上限约束，9.2px 为该上限内的均分间距）。
- [x] LR `fanin` 25%：zoom-readout = 25%，6 枚目标箭头 `d` 仍互异且与 100% 逐字相同，流坐标间距仍 9.2px；6 个屏幕尖端互异且全部落在 `hub` 边缘范围内。
- [x] 单边基线对照：`single`（forward）与 `single-both`（both）的 path、箭头 `d`、描边色/宽、标签落点与 `03b51c4` dist 逐字段 JSON 相等。
- [x] TB `fanin-tb` 100%：6 枚目标箭头 `d` 互异，尖端 x = 528.5 / 539.5 / 550.5 / 561.5 / 572.5 / 583.5（间距恒 11px），全部落在 `hubt` 顶边 x ∈ [460, 692] 范围内；法向偏移 −5.5px；`both` 边源端另有 1 枚箭头。
- [x] 三主题 100%：6 枚目标箭头 `d` 均互异；描边色 宣纸 `rgb(138,132,121)`、雾铝 `rgb(127,135,149)`、夜灯 `rgb(120,122,127)`；关系标签胶囊两两 0 重叠、0 压卡。
- [x] 390×844 窄屏：`scrollWidth=390=innerWidth` 无横向溢出；8 枚箭头 `d` 互异；右簇图标按钮 31×31。

### 2. 不回归

- [x] 悬停流墨脉冲：`s1->hub` 出现 `.arch-ink-pulse.direction-forward`，`.ink-pulse-core` / `.ink-pulse-halo` 的 `d` 与该边偏移后的 `arch-edge-path` 逐字相等；同组 3 条「证据汇合」同步 `is-hovered`。
- [x] 选中流墨脉冲：点击 `s5->hub` 再 Esc 保留选中，`.arch-ink-pulse.is-selected-cycle` 的 core `d` 等于偏移后 base path；箭头 `d` 为偏移后位置（y 308.23→316.21）。
- [x] 搜索「约束」命中 `s5->hub`：`path.arch-edge-search-hit` 的 `d` 等于偏移后 base path；箭头 `d` 与搜索前一致。
- [x] 局部聚焦 `hub`：7 条相关边（6 入 + 1 出）的 `.arch-edge-focus-mark` 的 `d` 均等于各自偏移后 base path；全板 8 枚箭头仍互异。
- [x] 导出 SVG（24,788 B）：8 枚箭头 `d` 互异；旧重合中心箭头 `d` 不存在；无 ink-pulse / controls / minimap / search / focus-mark / hover / selected / repelling 残留；5 个标签文案齐全。
- [x] 拖弯 `s3->hub`：路径改变，箭头尖 (754.5, 321.42) → (754.53, 321.64)（Δx 0.03 / Δy 0.22，贴近偏移锚点，不回中心 307.62）；⌘Z 后 path 与箭头 `d` 逐字还原。
- [x] 磁斥（`both` 板，拖动 `l2` 上移 180px）：拖拽中 `is-repelling=1`、`is-resisting=1`；松手后 7 张卡两两 0 重叠；`l2` y 384→224；3 条入边箭头互异、3 条出边箭头互异。
- [x] 证据截图与 JSON：`shots/01-*`、`shots/02-*`、`json/01-fanin.json`、`json/02-interactions.json`。

### 3. 「复制给 AI」按钮

- [x] 右簇 保存位置 / 复制给 AI / AI 用法 / 关闭服务：均 34×34、圆角 8px、y=21 对齐；画布背景按钮同为 34×34 / 8px。
- [x] `CopyIcon`：15px 图标下墨迹 10×10，墨迹中心相对 SVG 中心偏移 (0, 0)。
- [x] 三主题图标对比度（图标色对按钮有效底色）：默认 宣纸 7.55 / 雾铝 7.26 / 夜灯 7.34；悬停 5.43 / 4.82 / 5.44（均 ≥4.5:1）。
- [x] 悬停态三主题实测：accent-soft 底 + accent 图标 + accent-soft-strong 边。
- [x] focus-visible：键盘 Tab 4–6 步到达，三主题均命中 `:focus-visible`，outline 2px solid accent、offset 2px。
- [x] 点击复制 toast：「已复制精简 .arch.md（约 208 词元），可直接粘贴给 AI」。
- [x] 证据截图与 JSON：`shots/03-full-{theme}-1x.png`、`shots/03-right-cluster-{theme}-1x.png`、`shots/03-copy-{theme}-{default,hover,focus}-10x.png`、`shots/03-copy-click-toast.png`、`json/03-copy.json`。

## 三、边界与上线后只读复核

- 未推送远端。
- 隔离验证全程使用 `.tmp/` 下的虚构样板与独立端口 4198 / 4199，真实 `boards/` 与 `boards/.layout/` 零写入（上线前记录校验和，上线后复核一致）。
- 上线到 `main`、重启 `4173` 后，以 `ego-browser` 只读打开当前真实画板 `board-my6wfclm`，复核 `wb10` 6 条入边箭头互异与右上角复制按钮外观；结果记入交付回报。
