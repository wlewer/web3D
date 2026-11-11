/** A/B：编辑器档(performance) vs 展示档(quality) —— 同机位截图 + 交互帧率 */
import { chromium } from 'playwright';
import fs from 'node:fs';
// ★ 必须显式给场景 id：探针绝不能"默认打开某个场景"（2026-11-09 事故：残留标签页把错场景写脏）
const SCENE = process.env.SCENE;
if (!SCENE) { console.error('缺少 SCENE=<sceneId>（例：SCENE=7e461ffb-... node tests/_quality_ab.mjs）'); process.exit(2); }
const URL = `http://localhost:5173/spatial-editor?scene=${SCENE}`;
const PREF_KEY = 'web3d:scene-composer:editorPrefs:v1';
const b = await chromium.launch({ headless: false, channel: 'chrome', args: ['--use-gl=angle','--use-angle=d3d11','--window-size=1560,940'] });
const ctx = await b.newContext({ viewport: { width: 1500, height: 880 }, deviceScaleFactor: 2 });
const p = await ctx.newPage();
await p.goto('http://localhost:5173/admin/login', { waitUntil: 'domcontentloaded' });
await p.waitForTimeout(1000);
const q = p.locator('text=快速登录').first(); if (await q.count()) { await q.click(); await p.waitForTimeout(1800); }

let pose = null;
const out = {};
for (const profile of ['performance', 'quality']) {
  await p.goto(URL, { waitUntil: 'domcontentloaded' });
  await p.evaluate(([k, v]) => {
    const raw = localStorage.getItem(k);
    const prefs = raw ? JSON.parse(raw) : {};
    prefs.renderQuality = v;
    localStorage.setItem(k, JSON.stringify(prefs));
  }, [PREF_KEY, profile]);
  await p.goto(URL, { waitUntil: 'domcontentloaded' });
  // 就绪判定：progress=100 且加载浮层消失，再连续稳定 1.5s（流式底模 94% 时截图会误判"画质差"）
  let readyStreak = 0;
  for (let i = 0; i < 90; i++) {
    await p.waitForTimeout(1000);
    const s = await p.evaluate(() => window.__spViewer?.current?.getStats?.());
    const overlay = await p.locator('text=/加载模型数据/').count();
    if (s?.loaded && s?.progress >= 100 && overlay === 0) readyStreak += 1; else readyStreak = 0;
    if (readyStreak >= 3) break;
  }
  await p.waitForTimeout(1500);
  out[profile] = { waypoints: await p.locator('.sp-tl__kf').count(), pos: await p.locator('.sp-coord input').first().inputValue().catch(() => '') };

  // 固定机位（第一次取当前，之后复用，保证两张图同视角）
  if (!pose) {
    pose = await p.evaluate(() => { const c = window.__spViewer.current.getCamera(); const oc = window.__spViewer.current.getOrbitControls(); return { position: [c.position.x, c.position.y, c.position.z], target: [oc.target.x, oc.target.y, oc.target.z], zoom: 1 }; });
    console.log('pose', JSON.stringify(pose));
  } else {
    await p.evaluate((cfg) => window.__spViewer.current.loadCameraConfig(cfg), pose);
  }
  await p.waitForTimeout(3200);

  const canvas = p.locator('.sp-viewport canvas');
  const box = await canvas.boundingBox();
  await canvas.screenshot({ path: `tests/out/spatial/R-${profile}.png` });

  // 静止 1.5s 的帧增量（越低越省，不是画质指标）
  const f0 = await p.evaluate(() => window.__spViewer.current.getStats().frame);
  await p.waitForTimeout(1500);
  const f1 = await p.evaluate(() => window.__spViewer.current.getStats().frame);

  // 交互帧率：绕视角拖 3s，数 frame 增量
  const cx = box.x + box.width / 2, cy = box.y + box.height / 2;
  await p.mouse.move(cx, cy); await p.mouse.down();
  const t0 = Date.now();
  const g0 = await p.evaluate(() => window.__spViewer.current.getStats().frame);
  for (let i = 0; i < 30; i++) { await p.mouse.move(cx + Math.sin(i / 4) * 140, cy + Math.cos(i / 5) * 60); await p.waitForTimeout(100); }
  const g1 = await p.evaluate(() => window.__spViewer.current.getStats().frame);
  await p.mouse.up();
  const dt = (Date.now() - t0) / 1000;
  out[profile] = { staticFrames: f1 - f0, dragFps: Math.round((g1 - g0) / dt), img: `tests/out/spatial/R-${profile}.png` };
  console.log(profile, out[profile]);
}
fs.writeFileSync('tests/out/spatial/R-ab.json', JSON.stringify(out, null, 2));
await b.close();
