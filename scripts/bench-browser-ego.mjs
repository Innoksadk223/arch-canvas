/**
 * 浏览器帧率基准（仅用 ego-browser，不碰 4173 与真实画板）：
 * 同步拖动枢纽卡片 n29（从卡片头部非 nodrag 区域起拖）与标题原地输入，记录 rAF 帧间隔与 longtask。
 *
 * 准备（独立 worktree 根目录，另开终端启动隔离服务后再运行本脚本）：
 *   node scripts/bench-browser-fixture.mjs .tmp/bench-boards
 *   node --input-type=module -e "import {createApp} from './server/index.mjs'; const app=await createApp({boardsDir:'.tmp/bench-boards',backupDir:'.tmp/bench-backup',quiet:true}); await new Promise(r=>app.server.listen(4199,'127.0.0.1',r));"
 *   ego-browser nodejs < scripts/bench-browser-ego.mjs
 * 可加 BENCH_URL=http://127.0.0.1:4199/ 指定地址；重复前先重建 fixture 还原坐标。
 */
const url = process.env.BENCH_URL || "http://127.0.0.1:4199/";
const spaces = await listTaskSpaces();
const existing = spaces.find((s) => s.name === "arch-canvas-bench");
const task = existing ? await useTaskSpace("arch-canvas-bench") : await createTaskSpace("arch-canvas-bench");
const page = task.page("p1");
await page.goto(url);
await page.waitForSelector(".react-flow__node", { timeout: 10000 });
await page.waitForTimeout(800);

async function installRecorder() {
  await page.evaluate(() => {
    window.__rec = false;
    window.__frames = [];
    window.__long = [];
    if (window.__po) { try { window.__po.disconnect(); } catch {} }
    try {
      window.__po = new PerformanceObserver((list) => {
        for (const e of list.getEntries()) window.__long.push({ start: Math.round(e.startTime), duration: Math.round(e.duration) });
      });
      window.__po.observe({ entryTypes: ["longtask"] });
    } catch {}
    window.__startRec = () => {
      window.__frames = []; window.__long = []; window.__rec = true;
      const loop = (t) => { if (!window.__rec) return; window.__frames.push(t); requestAnimationFrame(loop); };
      requestAnimationFrame(loop);
    };
    window.__stopRec = () => {
      window.__rec = false;
      const f = window.__frames;
      const deltas = [];
      for (let i = 1; i < f.length; i++) deltas.push(+(f[i] - f[i - 1]).toFixed(2));
      return { deltas, longTasks: window.__long, frames: f.length };
    };
  });
}

function stats(deltas) {
  if (!deltas.length) return { samples: 0 };
  const s = [...deltas].sort((a, b) => a - b);
  const pct = (p) => s[Math.min(s.length - 1, Math.ceil(p * s.length) - 1)];
  return {
    frames: s.length,
    medianMs: +pct(0.5).toFixed(2),
    p95Ms: +pct(0.95).toFixed(2),
    maxMs: +s[s.length - 1].toFixed(2),
    over20ms: s.filter((x) => x > 20).length,
    over33ms: s.filter((x) => x > 33.4).length,
  };
}

await installRecorder();
const rect = await page.evaluate(() => {
  const el = document.querySelector('.react-flow__node[data-id="n29"]');
  if (!el) return null;
  const r = el.getBoundingClientRect();
  return {
    x: Math.round(r.x + r.width / 2),
    y: Math.round(r.y + r.height * 0.25),
    count: document.querySelectorAll('.react-flow__node').length,
  };
});
if (!rect) throw new Error("fixture 中缺少卡片 n29");

await page.evaluate(() => window.__startRec());
const dragStart = Date.now();
await page.mouse.move(rect.x, rect.y, { label: "drag hub card" });
await page.mouse.down({ label: "grab hub card" });
for (let i = 0; i < 48; i += 1) {
  await page.mouse.move(rect.x + (i + 1) * 2, rect.y + (i + 1) * 0.5);
  await page.waitForTimeout(16);
}
await page.mouse.up({ label: "release hub card" });
const dragWallMs = Date.now() - dragStart;
await page.waitForTimeout(400);
const drag = await page.evaluate(() => window.__stopRec());

await page.dblclick('.react-flow__node[data-id="n29"] .node-title', { label: "edit card title" });
await page.waitForSelector(".react-flow__node[data-id='n29'] textarea, .react-flow__node[data-id='n29'] input", { timeout: 3000 }).catch(() => {});
await page.waitForTimeout(300);
await installRecorder();
await page.evaluate(() => window.__startRec());
const text = "新增输入文字连续测试性能";
const inputStart = Date.now();
for (const ch of text) {
  await page.keyboard.type(ch);
  await page.waitForTimeout(16);
}
const inputWallMs = Date.now() - inputStart;
await page.waitForTimeout(400);
const input = await page.evaluate(() => window.__stopRec());

console.log(JSON.stringify({
  graph: { nodes: rect.count, edges: 180 },
  drag: { wallMs: dragWallMs, ...stats(drag.deltas), longTasks: drag.longTasks },
  input: { chars: [...text].length, wallMs: inputWallMs, ...stats(input.deltas), longTasks: input.longTasks },
}, null, 2));
