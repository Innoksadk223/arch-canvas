# arch-canvas（架构协同画板）

一个轻量、本地优先的架构协同画板：**用极简 `.arch.md` 文本描述结构，用独立 `.layout.json` 保存坐标**，配合零外部依赖的 Node HTTP/SSE 热同步服务和 React 画布，让你和 AI 助手可以各自读写、实时同步，互不踩踏排版。

## 特性

- **语义与布局分离**：AI 和人只改 `boards/<id>.arch.md`（不含坐标、视口或样式），画布拖拽结果单独存放在 `boards/.layout/<id>.layout.json`。
- **实时热同步**：零外部依赖的 Node.js 服务监听文件变更，通过 SSE 推送到前端，外部改完 `.arch.md` 画布自动刷新。
- **多种卡片形态**：支持通用、任务（含完成态）、想法、问题、纵列/横排列表、对照卡，以及 6 种配色标记。
- **附带 AI 技能**：内置 [`skill/SKILL.md`](skill/SKILL.md)，可安装到支持 `SKILL.md` 的 Agent（如 Claude Code、Codex、Pi、Alma），让 AI 直接按语法读写画板。
- **安全与备份**：默认仅监听本机回环地址 `127.0.0.1`（防 DNS rebinding 与跨源误调）；删除方案前自动备份到 `.backup/`；启动时不会自动覆写或播种个人画板目录。

## 环境要求

- Node.js >= 18
- npm（仅构建前端界面时需要；后端零外部依赖）

## 快速开始

```bash
# 1. 克隆仓库
git clone https://github.com/Innoksadk223/arch-canvas.git
cd arch-canvas

# 2. 安装前端依赖并构建
npm --prefix web install
npm run build:web

# 3. 启动服务（默认 http://127.0.0.1:4173）
npm start
# 或指定端口：
# PORT=4180 npm start
# 或 macOS / bash 一键启动并打开浏览器：
# bash scripts/launch-arch-canvas.sh
```

打开 `http://127.0.0.1:4173` 即可使用。

> 提示：首次启动时 `boards/` 为空（仓库不包含个人画板）。可以在界面里新建空白方案，或先复制 `server/presets/` 里的示例母本到 `boards/`：
>
> ```bash
> mkdir -p boards/.layout
> cp server/presets/thesis-argument.arch.md boards/
> cp server/presets/thesis-argument.layout.json boards/.layout/
> ```

## 安装 AI 技能（`arch-canvas`）

仓库的 [`skill/SKILL.md`](skill/SKILL.md) 定义了给 AI 使用的操作规范与 `.arch.md` 语法。

1. 将 `skill/` 目录复制到你的 Agent 技能目录（命名为 `arch-canvas`），例如：
   ```bash
   mkdir -p ~/.agents/skills/arch-canvas
   cp skill/SKILL.md ~/.agents/skills/arch-canvas/SKILL.md
   ```
   （也可以按你使用的 Agent 实际加载路径放置，如 `~/.claude/skills/arch-canvas/`。）
2. 打开你复制后的 `SKILL.md`，把顶部「工作目录与服务」里的 `<arch-canvas 仓库目录>` 替换为你本机的实际克隆路径（例如 `~/arch-canvas`）。
3. 重启或刷新 Agent 后，直接描述需求即可触发，例如：“用 arch-canvas 画一下这个系统的流程图”。

## `.arch.md` 极简语法速览

```markdown
# 论文研究路线
> 从界定问题到两路取证、交叉印证与终稿交付

## 节点
- [n1] 界定研究问题 | 明确核心论点与范围 #起点 #颜色:雾蓝
  - 确定研究对象与时间跨度
- [n2] 文献综述 | 梳理中外核心期刊路径 #并行
- [n3] 田野访谈 | 采集深度访谈一手材料 #并行
- [n4] 交叉印证 | 合并两路证据 #汇合 #形态:任务
- [n5] 成稿定稿 | 按论纲写作并校对 #终点

## 连线
n1 -> n2, n3
n2, n3 -> n4 : 证据汇合
n4 -> n5 : 定稿推进
```

更完整的语法、卡片形态、颜色标记、HTTP API 与 SSE 事件协议见 [server/README.md](server/README.md)。

## 目录结构

| 路径 | 说明 |
| --- | --- |
| `server/` | 零依赖 Node.js HTTP/SSE 后端与核心测试（`server/test-core.mjs`） |
| `server/presets/` | 内置示例方案母本（启动时不自动播种） |
| `shared/dsl.mjs` | `.arch.md` 双向解析与序列化器（前后端共享） |
| `web/` | Vite + React + `@xyflow/react` + `dagre` 前端 |
| `scripts/launch-arch-canvas.sh` | 一键启动脚本（探测复用/端口回退/锁保护） |
| `skill/SKILL.md` | 给 AI Agent 使用的 `arch-canvas` 技能说明 |
| `boards/` | 运行时本地画板数据（已被 `.gitignore` 忽略） |
| `.backup/` | 删除方案时的自动备份（已被 `.gitignore` 忽略） |

## 常用命令

```bash
npm start      # 启动服务（默认 http://127.0.0.1:4173）
npm run dev:web # 前端 Vite 开发模式（端口 5173）
npm run build:web # 构建前端产物到 web/dist/
npm test       # 运行核心与卡片形态自动化测试
```

## License

MIT（见 [LICENSE](LICENSE)）
