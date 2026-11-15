/**
 * 底模↔商品切换的 120~185ms 到底是谁的（2026-10-29，通道：真实 Chrome + CDP CPU Profile）
 *
 * 前情（tests/_editor_real_audit.mjs 真机读数）：
 *   点左栏换选中项时 selMs = gizMs = panelMs（一次提交同时落地，这是好的），但**这一跳
 *   本身要 123~185ms**（6~11 帧），落在只有 3~7 个 rAF 的窗口里；LoAF 把最长一段
 *   归给 react-dom 的一次同步提交（156.9ms，blocking 140.7）。
 *   ⇒ 用户说的「切换不利落」不是动画慢，是**点下去以后主线程被一次 React 提交占住 0.15 秒**。
 *
 * 为什么要这份探针：整个编辑器共用一个 Context（store.tsx:305 的 api useMemo 依赖 state），
 * 任何选择都会换掉 api 引用 ⇒ 9 个消费者全量重渲染，其中 SceneCanvas.tsx 5144 行、
 * Base3DViewer.tsx 3923 行且刻意不加 memo（:320 注释）。但「谁真的贵」不能靠读代码定罪——
 * 只有 CPU Profile 的 self-time 能分清是 React 提交本身、SceneCanvas 的 render 体、
 * 还是 three 侧的构造/几何。
 *
 * 做法：对「商品↔底模」往返各 4 轮，每轮把 Profiler 卡在点击的窗口上，聚合 self-time
 *       按函数名排序；同时留 LoAF 的 blocking 数做对照。DEV 构建不压缩 ⇒ 函数名即组件名。
 *
 * 用法：PROBE_HEADED=1 node tests/_switch_commit_probe.mjs
 */
import fs from 'node:fs';
import { openProbePage, gotoComposerAndAwaitSplat, installFidelityCollector } from './_browser_channel.mjs';

const URL = process.env.PROBE_URL ||
  'http://localhost:5173/admin/scene-composer?scene=7e461ffb-c992-4e8c-8c59-30e98dadfc73';
const OUT = 'D:/HBuilderProjects/web3D/tests/out/switch-commit';
fs.mkdirSync(OUT, { recursive: true });

const { kind, page, logs, close } = await openProbePage({});
console.log('CHANNEL =', kind);
await gotoComposerAndAwaitSplat({ page, logs, url: URL });
await page.waitForTimeout(6000);
await installFidelityCollector(page);

await page.evaluate(() => {
  /** 选中签名：selectedId | 面板选中 | gizmo 可见 —— 与 _editor_real_audit 同口径 */
  window.__sig = () => {
    const g = window.__scGizmo;
    return [g.selectedId ?? '', g.selectedPanelId ?? '', g.selectedNoteKey ?? ''].join('|');
  };
  /** 点一个元素并逐帧记录「签名何时变、何时稳定、相机是否被带走」 */
  window.__probeClick = (sel, budgetMs = 3000) => new Promise((resolve) => {
    const el = document.querySelector(sel);
    if (!el) return resolve({ ok: false, why: 'no-element', sel });
    const s0 = window.__sig();
    const cam0 = window.__editorCam.position.toArray();
    const t0 = performance.now();
    let last = t0; const out = { selMs: null, settleMs: null, frames: 0, gaps: [], loafFrom: +t0.toFixed(1) };
    let prev = s0; let stableSince = null;
    el.click();
    const tick = () => {
      const now = performance.now();
      out.frames += 1;
      out.gaps.push(+(now - last).toFixed(1));
      last = now;
      const s = window.__sig();
      if (s !== prev) { if (out.selMs == null) out.selMs = +(now - t0).toFixed(1); prev = s; stableSince = null; }
      else if (out.selMs != null && stableSince == null) stableSince = now;
      const cam = window.__editorCam.position.toArray();
      const drift = Math.hypot(...cam.map((v, i) => v - cam0[i]));
      if (stableSince && (now - stableSince > 260 || now - t0 > budgetMs)) {
        out.settleMs = +(stableSince - t0).toFixed(1);
        out.camDrift = +drift.toFixed(5);
        out.selTo = s;
        out.medianGap = out.gaps.slice(1).sort((a, b) => a - b)[Math.floor((out.gaps.length - 1) / 2)] ?? null;
        resolve(out);
        return;
      }
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
});

const cdp = await page.context().newCDPSession(page);
await cdp.send('Profiler.enable');
await cdp.send('Profiler.setSamplingInterval', { interval: 100 });   // 100µs：0.15 秒的提交要看得见

/** profile → 按函数名聚合 self-time（DEV 不压缩，函数名=组件名/钩子名） */
function aggregate(profile) {
  if (!profile?.nodes) return [];
  const byId = new Map(profile.nodes.map((n) => [n.id, n]));
  const acc = new Map();
  for (let i = 0; i < profile.samples.length; i += 1) {
    const n = byId.get(profile.samples[i]);
    if (!n) continue;
    const dt = profile.timeDeltas[i] ?? 0;
    const cf = n.callFrame || {};
    const key = `${cf.functionName || '(anonymous)'} @${(cf.url || '').split('/').pop()}:${cf.lineNumber ?? -1}`;
    acc.set(key, (acc.get(key) || 0) + dt / 1000);
  }
  return [...acc.entries()].map(([fn, ms]) => ({ fn, ms: +ms.toFixed(2) }))
    .sort((a, b) => b.ms - a.ms);
}

const pickers = [
  { name: '商品(inst#0)', sel: '.sc-institem__main', idx: 0 },
  { name: '底模(room#0)', sel: '.sc-roomcard__main', idx: 0 },
];

const report = { rounds: [] };
for (let round = 0; round < 4; round += 1) {
  for (const p of pickers) {
    await page.evaluate(() => { window.__fid.reset(); });
    const marked = await page.evaluate(([sel, idx]) => {
      const el = document.querySelectorAll(sel)[idx];
      if (!el) return null;
      const id = 'sc-' + Math.random().toString(36).slice(2);
      el.setAttribute('data-probe', id);
      return id;
    }, [p.sel, p.idx]);
    if (!marked) { console.log('SKIP  ', p.name, '元素不存在'); continue; }
    await cdp.send('Profiler.start');
    const r = await page.evaluate((id) => window.__probeClick(`[data-probe="${id}"]`), marked);
    const { profile } = await cdp.send('Profiler.stop');
    const top = aggregate(profile).slice(0, 14);
    const loaf = await page.evaluate(() => window.__fid.loaf
      .map((l) => ({ dur: l.dur, blocking: l.blocking, hits: (l.scripts || []).filter((s) => s.dur > 25)
        .map((s) => `${s.invoker}#${s.fn || ''}#${(s.src || '').split('/').pop()}#${s.dur}`) }))
      .filter((l) => l.hits.length).slice(0, 4));
    const totalSelf = +aggregate(profile).reduce((a, x) => a + x.ms, 0).toFixed(1);
    const row = { name: p.name, round: round + 1, ...r, totalSelfMs: totalSelf, top, loaf };
    report.rounds.push(row);
    console.log('CLICK ', `${p.name} #${round + 1}`, JSON.stringify({ selMs: r.selMs, settleMs: r.settleMs, frames: r.frames, medGap: r.medianGap, camDrift: r.camDrift, selfMs: totalSelf }));
    for (const t of top.slice(0, 8)) console.log('   ·  ', t.ms.toFixed(1).padStart(7), t.fn);
    fs.writeFileSync(`${OUT}/profile-${p.name.replace(/[^\w]+/g, '-')}-r${round + 1}.json`, JSON.stringify(profile));
  }
}
await page.evaluate(() => { document.querySelectorAll('[data-probe]').forEach((e) => e.removeAttribute('data-probe')); });

fs.writeFileSync(`${OUT}/report.json`, JSON.stringify(report, null, 2));
fs.writeFileSync(`${OUT}/console.log`, logs.join('\n'));
await close();
console.log('WROTE', `${OUT}/report.json`);
